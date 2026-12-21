import { sql } from 'drizzle-orm';
import { db, systemDb, withFarmDb } from '../db';
import { MapError, isoUtc, rowsOf } from './farm-map';
import { getPlan } from './emergency';
import { listFarmUserIds } from './farms';
import { notifyUsers } from './notifications';
import { eligibility } from './contractor-prequal';
import { sendSmsNotification } from '../services/notifications';
import logger from '../config/logger';

// Visitor and contractor check-in (build guide S4). A visitor checks in by the QR code at the gate,
// or by their phone's location inside the farm boundary. They say where they're going, see the
// hazards near there on the map and acknowledge them, read the farm's induction on a first visit,
// see the emergency plan, and are on the farm's live list of who's on site until they sign out.
// Pre-qualified contractors (P1) check in the same way (any other contractor is turned away).
// The biosecurity declaration is the one the sign-in already had.

// Hazards drawn within this distance of the paddock someone is going to are shown as near it
export const NEAR_M = 500;
// Safety documents shown as the induction on a first visit
const INDUCTION_TYPES = ['induction', 'safety_plan', 'emergency_plan'];

export interface Site { farmId: string; code: string; locationName: string; farmName: string }

/** The farm and gate a check-in code belongs to, if the code is live */
export async function siteOf(code: string): Promise<Site> {
  const [row] = rowsOf(await systemDb.execute(sql`
    SELECT q.farm_id AS "farmId", q.code, q.location_name AS "locationName", COALESCE(f.name, q.farm_name) AS "farmName"
    FROM qr_codes q JOIN farms f ON f.id = q.farm_id
    WHERE q.code = ${code} AND q.is_active AND (q.expires_at IS NULL OR q.expires_at > now())
      AND (q.max_usage IS NULL OR q.usage_count < q.max_usage)`));
  if (!row) throw new MapError('This check-in code is not in use. Ask the farm for the current one.', 404);
  return row as Site;
}

/** Farms whose boundary (or a mapped paddock) contains the spot and that take check-ins */
export async function farmsAt(lat: number, lng: number) {
  const point = sql`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)`;
  const rows = rowsOf(await systemDb.execute(sql`
    SELECT DISTINCT ON (f.id) q.code, f.name AS "farmName", q.location_name AS "locationName"
    FROM farms f
    JOIN qr_codes q ON q.farm_id = f.id AND q.is_active AND (q.expires_at IS NULL OR q.expires_at > now())
      AND (q.max_usage IS NULL OR q.usage_count < q.max_usage)
    WHERE f.is_active AND (
      EXISTS (SELECT 1 FROM map_features b JOIN map_layers l ON l.id = b.layer_id
              WHERE b.farm_id = f.id AND l.key = 'boundary' AND b.deleted_at IS NULL AND b.kind = 'polygon'
                AND ST_Covers(b.geom::geometry, ${point}))
      OR EXISTS (SELECT 1 FROM paddock_boundaries pb JOIN pastures p ON p.id = pb.pasture_id
              WHERE pb.farm_id = f.id AND pb.valid_to IS NULL AND p.deleted_at IS NULL
                AND ST_Covers(pb.geom::geometry, ${point})))
    ORDER BY f.id, q.created_at`));
  return rows as { code: string; farmName: string; locationName: string }[];
}

async function insideFarm(farmId: string, lat: number, lng: number) {
  const point = sql`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)`;
  return rowsOf(await db.execute(sql`
    SELECT 1 WHERE EXISTS (SELECT 1 FROM map_features b JOIN map_layers l ON l.id = b.layer_id
        WHERE b.farm_id = ${farmId} AND l.key = 'boundary' AND b.deleted_at IS NULL AND b.kind = 'polygon' AND ST_Covers(b.geom::geometry, ${point}))
      OR EXISTS (SELECT 1 FROM paddock_boundaries pb JOIN pastures p ON p.id = pb.pasture_id
        WHERE pb.farm_id = ${farmId} AND pb.valid_to IS NULL AND p.deleted_at IS NULL AND ST_Covers(pb.geom::geometry, ${point}))`)).length > 0;
}

/** Open hazards for someone going to a paddock: those drawn near it, and those not on the map */
export async function hazardsFor(farmId: string, pastureId: string | null) {
  const near = pastureId ? sql`
    (h.geom IS NULL OR EXISTS (SELECT 1 FROM paddock_boundaries pb WHERE pb.pasture_id = ${pastureId} AND pb.valid_to IS NULL
      AND ST_DWithin(pb.geom, h.geom, ${NEAR_M} + COALESCE(h.radius_m, 0))))` : sql`true`;
  const rows = rowsOf(await db.execute(sql`
    SELECT h.id, h.title, h.type, h.risk_level AS "riskLevel", h.mitigation_description AS controls, h.location,
      h.radius_m::float AS "radiusM", ST_AsGeoJSON(h.geom, 7)::json AS geometry
    FROM farm_hazards h
    WHERE h.farm_id = ${farmId} AND h.status IN ('active', 'monitoring') AND ${near}
    ORDER BY h.risk_level DESC NULLS LAST, h.title`));
  return rows;
}

async function inductionDocuments(farmId: string, code: string) {
  const docs = rowsOf(await db.execute(sql`
    SELECT d.id, d.title, d.doc_type AS "docType", d.notes
    FROM safety_documents d WHERE d.farm_id = ${farmId} AND d.archived_at IS NULL AND d.doc_type IN (${sql.join(INDUCTION_TYPES.map(t => sql`${t}`), sql`, `)})
    ORDER BY array_position(ARRAY['induction', 'safety_plan', 'emergency_plan']::text[], d.doc_type::text), d.title`));
  if (docs.length === 0) return [];
  const files = rowsOf(await db.execute(sql`
    SELECT id, entity_id AS "docId", file_name AS "fileName", mime_type AS "mimeType"
    FROM attachments WHERE farm_id = ${farmId} AND entity_type = 'safety_document'
      AND entity_id IN (${sql.join(docs.map(d => sql`${d.id}`), sql`, `)}) ORDER BY created_at`));
  return docs.map(d => ({
    ...d,
    files: files.filter(f => f.docId === d.id).map(f => ({
      id: f.id, fileName: f.fileName, mimeType: f.mimeType, url: `/api/visitor/checkin/site/${encodeURIComponent(code)}/files/${f.id}`,
    })),
  }));
}

/** An induction file, only when it belongs to one of the farm's induction documents */
export async function inductionFile(farmId: string, attachmentId: string) {
  const [row] = rowsOf(await db.execute(sql`
    SELECT a.storage_key AS "storageKey", a.file_name AS "fileName", a.mime_type AS "mimeType"
    FROM attachments a JOIN safety_documents d ON d.id = a.entity_id AND a.entity_type = 'safety_document'
    WHERE a.id = ${attachmentId} AND a.farm_id = ${farmId} AND d.archived_at IS NULL
      AND d.doc_type IN (${sql.join(INDUCTION_TYPES.map(t => sql`${t}`), sql`, `)})`));
  return row as { storageKey: string; fileName: string; mimeType: string } | undefined;
}

/** What a visitor sees before checking in at this farm */
export async function siteInfo(site: Site) {
  const paddocks = rowsOf(await db.execute(sql`
    SELECT p.id, p.name, ST_AsGeoJSON(b.geom, 7)::json AS geometry
    FROM pastures p LEFT JOIN paddock_boundaries b ON b.pasture_id = p.id AND b.valid_to IS NULL
    WHERE p.farm_id = ${site.farmId} AND p.deleted_at IS NULL
    ORDER BY p.paddock_number NULLS LAST, p.name`));
  const boundary = rowsOf(await db.execute(sql`
    SELECT ST_AsGeoJSON(b.geom, 7)::json AS geometry
    FROM map_features b JOIN map_layers l ON l.id = b.layer_id
    WHERE b.farm_id = ${site.farmId} AND l.key = 'boundary' AND b.deleted_at IS NULL AND b.kind = 'polygon'`)).map(r => r.geometry);
  return {
    farmName: site.farmName,
    locationName: site.locationName,
    nearMetres: NEAR_M,
    paddocks,
    boundary,
    hazards: await hazardsFor(site.farmId, null),
    induction: await inductionDocuments(site.farmId, site.code),
    plan: await getPlan(site.farmId),
  };
}

const normPhone = (p: string | null | undefined) => (p ? p.replace(/[^\d+]/g, '') : '');

async function findVisitor(farmId: string, phone: string | null | undefined, email: string | null | undefined) {
  const digits = normPhone(phone);
  const [row] = rowsOf(await db.execute(sql`
    SELECT id FROM visitors WHERE farm_id = ${farmId} AND (
      (${digits} <> '' AND regexp_replace(COALESCE(phone, ''), '[^0-9+]', '', 'g') = ${digits})
      OR (${email ?? ''} <> '' AND lower(email) = lower(${email ?? ''})))
    ORDER BY updated_at DESC LIMIT 1`));
  return row?.id as string | undefined;
}

/** A first visit: no earlier check-in at this farm in which they did the induction */
export async function isFirstVisit(farmId: string, phone?: string | null, email?: string | null) {
  const visitorId = await findVisitor(farmId, phone, email);
  if (!visitorId) return true;
  return rowsOf(await db.execute(sql`
    SELECT 1 FROM visitor_sign_ins WHERE visitor_id = ${visitorId} AND farm_id = ${farmId} AND induction_completed LIMIT 1`)).length === 0;
}

export interface CheckInInput {
  name: string;
  company?: string | null;
  phone?: string | null;
  email?: string | null;
  emergencyContact?: string | null;
  emergencyPhone?: string | null;
  purpose: string;
  hostPerson?: string | null;
  vehicleRegistration?: string | null;
  contractor?: boolean;
  destinationPastureId?: string | null;
  destinationNote?: string | null;
  hazardIds: string[];
  inductionCompleted?: boolean;
  planShown: boolean;
  biosecurityAcknowledged: boolean;
  expectedOutAt?: string | null;
  method: 'qr' | 'location';
  lat?: number | null;
  lng?: number | null;
  notes?: string | null;
}

export async function checkIn(site: Site, input: CheckInInput) {
  const farmId = site.farmId;
  if (input.method === 'location') {
    if (input.lat == null || input.lng == null) throw new MapError('Your phone needs to share where you are to check in by location');
    if (!(await insideFarm(farmId, input.lat, input.lng))) throw new MapError(`You don't look to be inside ${site.farmName}'s boundary. Use the QR code at the gate.`);
  }
  if (input.destinationPastureId) {
    const [p] = rowsOf(await db.execute(sql`SELECT 1 FROM pastures WHERE id = ${input.destinationPastureId} AND farm_id = ${farmId} AND deleted_at IS NULL`));
    if (!p) throw new MapError('Pick a paddock on this farm', 400);
  }
  if (!input.biosecurityAcknowledged) throw new MapError('Confirm the biosecurity declaration');
  if (!input.planShown) throw new MapError('Look over the emergency plan first');
  const hazards = await hazardsFor(farmId, input.destinationPastureId ?? null);
  const acknowledged = new Set(input.hazardIds);
  const missing = hazards.filter(h => !acknowledged.has(h.id));
  if (missing.length) throw new MapError(`Acknowledge the hazards near where you're going: ${missing.map(h => h.title).join(', ')}`);
  const first = await isFirstVisit(farmId, input.phone, input.email);
  const induction = await inductionDocuments(farmId, site.code);
  if (first && induction.length > 0 && !input.inductionCompleted) {
    throw new MapError('This is your first visit: read the farm\'s induction first', 400);
  }

  // Pre-qualified contractors (P1): matched on the company they give
  let contractor: { id: string; companyName: string; status: string; expiry: string | null } | undefined;
  if (input.contractor) {
    if (!input.company?.trim()) throw new MapError('Give your company name');
    [contractor] = rowsOf(await db.execute(sql`
      SELECT id, company_name AS "companyName", pre_qualification_status AS status, pre_qualification_expiry_date AS expiry
      FROM contractors WHERE farm_id = ${farmId} AND is_active AND lower(trim(company_name)) = lower(trim(${input.company}))
      ORDER BY (pre_qualification_status = 'approved') DESC, created_at LIMIT 1`)) as any[];
  }
  // Only an approved contractor whose documents are all current can check in; the farm is told
  // when one is turned away, since they're at the gate
  if (input.contractor) {
    const reasons = contractor
      ? (await eligibility(farmId, contractor.id)).reasons
      : [`${input.company!.trim()} is not on this farm's contractor list`];
    if (reasons.length) {
      const managers = await listFarmUserIds(farmId, ['owner', 'manager']);
      await notifyUsers(managers, {
        farmId, type: 'visitor_check_in', title: 'Contractor could not check in',
        message: `${input.name} (${input.company!.trim()}) tried to check in as a contractor: ${reasons.join('; ')}.`,
        link: '/app/operations/contractors', priority: 'high', metadata: { contractorId: contractor?.id ?? null },
      }).catch(error => logger.error({ err: error }, 'Failed to tell managers about a refused check-in'));
      throw new MapError(`You can't check in as a contractor here yet: ${reasons.join('; ')}. Contact the farm.`, 403);
    }
  }
  const prequalified = !!contractor;

  const signIn = await db.transaction(async tx => {
    let visitorId = await findVisitor(farmId, input.phone, input.email);
    if (visitorId) {
      await tx.execute(sql`
        UPDATE visitors SET name = ${input.name}, company = ${input.company?.trim() || ''}, phone = ${input.phone?.trim() || ''},
          email = COALESCE(${input.email?.trim() || null}, email), emergency_contact = ${input.emergencyContact?.trim() || ''},
          emergency_phone = ${input.emergencyPhone?.trim() || ''}, updated_at = now()
        WHERE id = ${visitorId}`);
    } else {
      [{ id: visitorId }] = rowsOf(await tx.execute(sql`
        INSERT INTO visitors (farm_id, name, company, email, phone, emergency_contact, emergency_phone)
        VALUES (${farmId}, ${input.name}, ${input.company?.trim() || ''}, ${input.email?.trim() || null}, ${input.phone?.trim() || ''},
          ${input.emergencyContact?.trim() || ''}, ${input.emergencyPhone?.trim() || ''})
        RETURNING id`)) as any;
    }
    const [row] = rowsOf(await tx.execute(sql`
      INSERT INTO visitor_sign_ins (visitor_id, farm_id, farm_name, location_code, purpose, host_person, vehicle_registration,
        safety_acknowledged, biosecurity_acknowledged, emergency_acknowledged, destination_pasture_id, destination_note,
        hazards_acknowledged, hazards_acknowledged_at, induction_completed, plan_shown, contractor_id, is_contractor, check_in_method, expected_out_at, notes,
        compliance_version)
      VALUES (${visitorId}, ${farmId}, ${site.farmName}, ${site.code}, ${input.purpose}, ${input.hostPerson?.trim() || ''},
        ${input.vehicleRegistration?.trim() || null}, true, true, true, ${input.destinationPastureId || null}, ${input.destinationNote?.trim() || null},
        ${JSON.stringify(hazards.map(h => ({ id: h.id, title: h.title })))}::jsonb, now(), ${!!input.inductionCompleted || !first},
        true, ${contractor?.id ?? null}, ${!!input.contractor}, ${input.method}, ${input.expectedOutAt ? new Date(input.expectedOutAt).toISOString() : null}, ${input.notes?.trim() || null},
        '2.0')
      RETURNING id, sign_in_time AS "signInTime"`));
    await tx.execute(sql`UPDATE qr_codes SET usage_count = usage_count + 1 WHERE code = ${site.code}`);
    return row;
  });

  // Tell the owners and managers someone's on site
  const managers = await listFarmUserIds(farmId, ['owner', 'manager']);
  const who = `${input.name}${input.company ? ` (${input.company})` : ''}`;
  await notifyUsers(managers, {
    farmId, type: 'visitor_check_in', title: 'Checked in on site', message: `${who} checked in: ${input.purpose}.`,
    link: '/app/on-site', priority: 'low', metadata: { signInId: signIn.id },
  }).catch(error => logger.error({ err: error }, 'Failed to tell managers about a check-in'));

  return {
    signInId: signIn.id as string,
    signInTime: isoUtc(signIn.signInTime),
    firstVisit: first,
    contractor: input.contractor ? { matched: !!contractor, prequalified, companyName: contractor?.companyName ?? input.company } : null,
  };
}

/** What a checked-in visitor's page shows: still on site, the sign-out reminder, and broadcasts */
export async function visitorStatus(signInId: string) {
  const [row] = rowsOf(await db.execute(sql`
    SELECT s.id, s.farm_id AS "farmId", s.farm_name AS "farmName", s.location_code AS code, s.sign_in_time AS "signInTime",
      s.sign_out_time AS "signOutTime", s.expected_out_at AS "expectedOutAt", v.name
    FROM visitor_sign_ins s JOIN visitors v ON v.id = s.visitor_id WHERE s.id = ${signInId}`));
  if (!row) throw new MapError('Check-in not found', 404);
  const broadcasts = rowsOf(await db.execute(sql`
    SELECT b.id, b.message, b.sent_at AS "sentAt", r.seen_at AS "seenAt"
    FROM safety_broadcast_recipients r JOIN safety_broadcasts b ON b.id = r.broadcast_id
    WHERE r.sign_in_id = ${signInId} ORDER BY b.sent_at DESC`));
  await db.execute(sql`UPDATE safety_broadcast_recipients SET seen_at = now() WHERE sign_in_id = ${signInId} AND seen_at IS NULL`);
  const expected = isoUtc(row.expectedOutAt);
  return {
    name: row.name,
    farmName: row.farmName,
    code: row.code,
    signInTime: isoUtc(row.signInTime),
    signedOut: !!row.signOutTime,
    signOutTime: isoUtc(row.signOutTime),
    expectedOutAt: expected,
    signOutDue: !row.signOutTime && !!expected && new Date(expected) <= new Date(),
    broadcasts: broadcasts.map(b => ({ id: b.id, message: b.message, sentAt: isoUtc(b.sentAt), isNew: !b.seenAt })),
  };
}

export async function signOut(signInId: string) {
  const [row] = rowsOf(await db.execute(sql`
    UPDATE visitor_sign_ins SET sign_out_time = COALESCE(sign_out_time, now()), updated_at = now() WHERE id = ${signInId}
    RETURNING sign_out_time AS "signOutTime"`));
  if (!row) throw new MapError('Check-in not found', 404);
  return { signOutTime: isoUtc(row.signOutTime) };
}

/** Everyone checked in at the farm and not signed out (for the on-site list and broadcasts) */
export async function visitorsOnSite(farmId: string) {
  const rows = rowsOf(await db.execute(sql`
    SELECT s.id, v.name, v.company, v.phone, s.purpose, s.host_person AS "hostPerson", s.sign_in_time AS "signInTime",
      s.expected_out_at AS "expectedOutAt", s.check_in_method AS method, s.destination_note AS "destinationNote",
      p.name AS "destinationName", jsonb_array_length(s.hazards_acknowledged) AS "hazardsAcknowledged", s.induction_completed AS "inductionCompleted",
      s.contractor_id AS "contractorId", s.is_contractor AS "isContractor", c.company_name AS "contractorName", c.pre_qualification_status AS "contractorStatus"
    FROM visitor_sign_ins s JOIN visitors v ON v.id = s.visitor_id
    LEFT JOIN pastures p ON p.id = s.destination_pasture_id
    LEFT JOIN contractors c ON c.id = s.contractor_id
    WHERE s.farm_id = ${farmId} AND s.sign_out_time IS NULL AND s.sign_in_time > (now() AT TIME ZONE 'UTC') - interval '7 days'
    ORDER BY s.sign_in_time DESC`));
  return rows.map(r => ({
    ...r,
    signInTime: isoUtc(r.signInTime),
    expectedOutAt: isoUtc(r.expectedOutAt),
    overdue: !!r.expectedOutAt && new Date(isoUtc(r.expectedOutAt)!) <= new Date(),
  }));
}

/** Sign-out reminders: once, when someone's past the time they said they'd leave */
export async function runSignOutReminders(now = new Date()) {
  const due = rowsOf(await systemDb.execute(sql`
    SELECT s.id, s.farm_id AS "farmId", s.farm_name AS "farmName", v.name, v.phone
    FROM visitor_sign_ins s JOIN visitors v ON v.id = s.visitor_id
    WHERE s.sign_out_time IS NULL AND s.reminder_sent_at IS NULL AND s.expected_out_at IS NOT NULL AND s.expected_out_at <= ${now.toISOString()}::timestamp
      AND s.sign_in_time > ${now.toISOString()}::timestamp - interval '7 days'`));
  const base = process.env.APP_URL?.replace(/\/+$/, '') ?? '';
  for (const r of due) {
    await withFarmDb(r.farmId, async () => {
      const [claimed] = rowsOf(await db.execute(sql`
        UPDATE visitor_sign_ins SET reminder_sent_at = now() WHERE id = ${r.id} AND reminder_sent_at IS NULL RETURNING id`));
      if (!claimed) return;
      if (r.phone) {
        await sendSmsNotification(r.phone, `Still at ${r.farmName}? Please sign out when you leave: ${base}/visitor-checked-in/${r.id}`, 'normal')
          .catch(error => logger.error({ err: error }, 'Sign-out reminder text failed'));
      }
      const managers = await listFarmUserIds(r.farmId, ['owner', 'manager']);
      await notifyUsers(managers, {
        farmId: r.farmId, type: 'visitor_sign_out_due', title: 'Visitor not signed out',
        message: `${r.name} is past the time they expected to leave and hasn't signed out.`, link: '/app/on-site', priority: 'normal',
      }).catch(error => logger.error({ err: error }, 'Sign-out reminder failed'));
    });
  }
  return { reminded: due.length };
}
