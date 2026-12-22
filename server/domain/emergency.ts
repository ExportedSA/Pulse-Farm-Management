import { sql } from 'drizzle-orm';
import { db } from '../db';
import { EMERGENCY_KINDS, poiType, type EmergencyContact, type MedicalHelp } from '@shared/safety';
import { MapError, isoUtc, rowsOf } from './farm-map';

// The farm's emergency plan (build guide S2): one per farm. Contacts, what to do for fire, flood,
// a chemical spill, effluent pond failure and injury, and the nearest medical help, all as the
// farmer enters them. Assembly points, first aid and the rest are the points on the farm map.
// Shown to staff (and kept on their phone for when there's no signal), printed with the hazard
// map, and shown to visitors and contractors when they check in.

export const EMERGENCY_KEYS = EMERGENCY_KINDS.map(k => k.key) as [string, ...string[]];

export interface PlanInput {
  contacts: EmergencyContact[];
  procedures: Record<string, string>;
  medical: MedicalHelp;
  notes?: string | null;
}

const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The points on the farm map's points-of-interest layer, with where they are */
export async function emergencyPoints(farmId: string) {
  const rows = rowsOf(await db.execute(sql`
    SELECT f.id, f.name, f.properties->>'poiType' AS "poiType",
      ST_Y(f.geom::geometry) AS lat, ST_X(f.geom::geometry) AS lng
    FROM map_features f JOIN map_layers l ON l.id = f.layer_id
    WHERE f.farm_id = ${farmId} AND l.key = 'poi' AND f.kind = 'point' AND f.deleted_at IS NULL AND l.archived_at IS NULL
    ORDER BY f.name`));
  return rows.map(r => {
    const t = poiType(r.poiType);
    return { id: r.id, name: r.name || t.label, type: t.key, label: t.label, mark: t.mark, colour: t.colour, lat: Number(r.lat), lng: Number(r.lng) };
  });
}

export async function getPlan(farmId: string) {
  const [farm] = rowsOf(await db.execute(sql`
    SELECT name, address, contact_phone AS "contactPhone", settings FROM farms WHERE id = ${farmId}`));
  const [row] = rowsOf(await db.execute(sql`
    SELECT p.contacts, p.procedures, p.medical, p.notes, p.updated_at AS "updatedAt", u.name AS "updatedByName"
    FROM emergency_plans p LEFT JOIN users u ON u.id = p.updated_by WHERE p.farm_id = ${farmId}`));
  const fromSettings = farm?.settings?.emergency ?? {};
  const medical: MedicalHelp = row?.medical ?? {};
  // The farm profile already had the nearest medical centre: show it until the plan has its own
  const medicalHelp = medical.name || medical.phone ? medical : {
    ...medical, name: clean(fromSettings.medicalCentre), phone: clean(fromSettings.medicalPhone),
  };
  return {
    farmName: farm?.name ?? null,
    site: {
      address: clean(fromSettings.address111) ?? clean(farm?.address),
      rapidNumber: clean(fromSettings.rapidNumber),
      farmPhone: clean(farm?.contactPhone),
    },
    contacts: (row?.contacts ?? []) as EmergencyContact[],
    procedures: (row?.procedures ?? {}) as Record<string, string>,
    medical: medicalHelp,
    notes: row?.notes ?? null,
    updatedAt: isoUtc(row?.updatedAt),
    updatedByName: row?.updatedByName ?? null,
    saved: !!row,
    points: await emergencyPoints(farmId),
  };
}

export async function savePlan(farmId: string, userId: string, input: PlanInput) {
  const contacts = input.contacts
    .map(c => ({ name: clean(c.name), role: clean(c.role), phone: clean(c.phone) }))
    .filter(c => c.name || c.phone);
  if (contacts.some(c => !c.name || !c.phone)) throw new MapError('Give each contact a name and a phone number');
  const procedures: Record<string, string> = {};
  for (const key of EMERGENCY_KEYS) {
    const text = clean(input.procedures?.[key]);
    if (text) procedures[key] = text;
  }
  const medical: MedicalHelp = {
    name: clean(input.medical?.name), address: clean(input.medical?.address), phone: clean(input.medical?.phone),
    directions: clean(input.medical?.directions), hours: clean(input.medical?.hours),
  };
  await db.execute(sql`
    INSERT INTO emergency_plans (farm_id, contacts, procedures, medical, notes, updated_by, updated_at)
    VALUES (${farmId}, ${JSON.stringify(contacts)}::jsonb, ${JSON.stringify(procedures)}::jsonb, ${JSON.stringify(medical)}::jsonb,
      ${clean(input.notes)}, ${userId}, now())
    ON CONFLICT (farm_id) DO UPDATE SET contacts = EXCLUDED.contacts, procedures = EXCLUDED.procedures, medical = EXCLUDED.medical,
      notes = EXCLUDED.notes, updated_by = EXCLUDED.updated_by, updated_at = now()`);
  return getPlan(farmId);
}
