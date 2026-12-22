// Outside people's access to a farm (build guide P2). A vet, accountant, auditor, consultant or
// family member is invited by email with an end date; once they join they are a "viewer" member
// whose requests reach only their kind's area (middleware/guest-access.ts), every view recorded
// in the farm's activity log. The owner can end it at any time.
//
// A vet can also authorise a medicine's treatment plan: who, their registration as they give it,
// what for and until when.
import { sql } from 'drizzle-orm';
import { db, systemDb } from '../db';
import { MapError, isoUtc, rowsOf } from './farm-map';
import { createInvite, findUserByEmail, normaliseEmail, InviteError } from './accounts';
import { GUEST_KINDS, type GuestKind } from '@shared/guest-access';

const farmToday = (farmId: string) => sql`(SELECT (now() AT TIME ZONE COALESCE(timezone, 'Pacific/Auckland'))::date FROM farms WHERE id = ${farmId})`;
const day = (d: unknown) => (d == null ? null : String(d instanceof Date ? d.toISOString() : d).slice(0, 10));

export interface GuestState { id: string; kind: GuestKind; endsOn: string; active: boolean; revoked: boolean }

/** The person's guest access to the farm, if they're a guest there (checked on every request) */
export async function guestOf(farmId: string, userId: string): Promise<GuestState | undefined> {
  const [g] = rowsOf(await db.execute(sql`
    SELECT id, kind, ends_on AS "endsOn", revoked_at IS NOT NULL AS revoked,
      (revoked_at IS NULL AND ends_on > ${farmToday(farmId)}) AS active
    FROM farm_guest_access WHERE farm_id = ${farmId} AND user_id = ${userId}`)) as any[];
  return g ? { ...g, endsOn: day(g.endsOn)! } : undefined;
}

async function checkEnd(farmId: string, endsOn: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(endsOn)) throw new MapError('Give the end date as YYYY-MM-DD');
  const [{ ok }] = rowsOf(await db.execute(sql`SELECT ${endsOn}::date > ${farmToday(farmId)} AS ok`)) as any[];
  if (!ok) throw new MapError('The end date must be after today');
}

/** Invite an outside person by email, with their area and the day their access stops */
export async function inviteGuest(farmId: string, inviter: { userId: string; name?: string }, email: string, kind: GuestKind, endsOn: string) {
  if (!GUEST_KINDS.includes(kind)) throw new MapError('Choose who they are');
  await checkEnd(farmId, endsOn);
  const existing = await findUserByEmail(normaliseEmail(email));
  if (existing && await guestOf(farmId, existing.id)) {
    const [member] = rowsOf(await db.execute(sql`
      SELECT is_active AS active FROM farm_members WHERE farm_id = ${farmId} AND user_id = ${existing.id}`)) as any[];
    if (member?.active) throw new MapError(`${email} already has access: change their end date instead`, 409);
  }
  try {
    return await createInvite(farmId, inviter, email, 'viewer', { kind, endsOn });
  } catch (e) {
    if (e instanceof InviteError) throw new MapError(e.message, e.status);
    throw e;
  }
}

/** The farm's outside people: who, their area, when it ends, and how much they've opened */
export async function listGuests(farmId: string) {
  const guests = rowsOf(await db.execute(sql`
    SELECT g.id, g.user_id AS "userId", u.name, u.email, g.kind, g.ends_on AS "endsOn", g.revoked_at AS "revokedAt",
      (g.revoked_at IS NULL AND g.ends_on > ${farmToday(farmId)}) AS active, g.created_at AS "createdAt"
    FROM farm_guest_access g JOIN users u ON u.id = g.user_id
    WHERE g.farm_id = ${farmId} ORDER BY active DESC, g.ends_on DESC`)) as any[];
  const views = guests.length ? rowsOf(await systemDb.execute(sql`
    SELECT user_id AS "userId", count(*)::int AS views, max(created_at) AS "lastViewedAt" FROM audit_events
    WHERE farm_id = ${farmId} AND action = 'view' AND details->>'guest' IS NOT NULL
      AND user_id IN (SELECT user_id FROM farm_guest_access WHERE farm_id = ${farmId})
    GROUP BY user_id`)) as any[] : [];
  const pending = rowsOf(await db.execute(sql`
    SELECT id, email, guest_kind AS kind, access_ends_on AS "endsOn", expires_at AS "inviteExpiresAt"
    FROM farm_invitations WHERE farm_id = ${farmId} AND guest_kind IS NOT NULL
      AND accepted_at IS NULL AND revoked_at IS NULL ORDER BY created_at DESC`)) as any[];
  return {
    guests: guests.map(g => {
      const v = views.find(x => x.userId === g.userId);
      return { ...g, endsOn: day(g.endsOn), revokedAt: isoUtc(g.revokedAt), createdAt: isoUtc(g.createdAt),
        views: v?.views ?? 0, lastViewedAt: v ? new Date(v.lastViewedAt).toISOString() : null };
    }),
    invites: pending.map(i => ({ ...i, endsOn: day(i.endsOn), inviteExpiresAt: isoUtc(i.inviteExpiresAt) })),
  };
}

/** End someone's access now; they leave the farm */
export async function revokeGuest(farmId: string, id: string, by: string) {
  const [g] = rowsOf(await db.execute(sql`
    UPDATE farm_guest_access SET revoked_at = now(), revoked_by = ${by}, updated_at = now()
    WHERE id = ${id} AND farm_id = ${farmId} AND revoked_at IS NULL RETURNING user_id AS "userId"`)) as any[];
  if (!g) throw new MapError('Access not found, or already ended', 404);
  await db.execute(sql`UPDATE farm_members SET is_active = false, updated_at = now() WHERE farm_id = ${farmId} AND user_id = ${g.userId}`);
}

/** Change when someone's access ends (also gives back access that ended or was revoked) */
export async function setGuestEnd(farmId: string, id: string, endsOn: string) {
  await checkEnd(farmId, endsOn);
  const [g] = rowsOf(await db.execute(sql`
    UPDATE farm_guest_access SET ends_on = ${endsOn}::date, revoked_at = NULL, revoked_by = NULL, updated_at = now()
    WHERE id = ${id} AND farm_id = ${farmId} RETURNING user_id AS "userId"`)) as any[];
  if (!g) throw new MapError('Access not found', 404);
  await db.execute(sql`UPDATE farm_members SET is_active = true, updated_at = now() WHERE farm_id = ${farmId} AND user_id = ${g.userId}`);
}

/** What someone has opened, newest first */
export async function guestViews(farmId: string, id: string, limit = 200) {
  const [g] = rowsOf(await db.execute(sql`SELECT user_id AS "userId" FROM farm_guest_access WHERE id = ${id} AND farm_id = ${farmId}`)) as any[];
  if (!g) throw new MapError('Access not found', 404);
  const rows = rowsOf(await systemDb.execute(sql`
    SELECT created_at AS at, record_type AS "recordType", record_id AS "recordId", path FROM audit_events
    WHERE farm_id = ${farmId} AND user_id = ${g.userId} AND action = 'view'
    ORDER BY created_at DESC LIMIT ${Math.min(Math.max(limit, 1), 500)}`)) as any[];
  return rows.map(r => ({ ...r, at: new Date(r.at).toISOString() }));
}

// ---- A vet's authorisation of a treatment plan ----

export interface AuthorisationInput {
  productId: string;
  plan: string;
  conditions?: string | null;
  validUntil: string;
  vetRegistration?: string | null;
}

const AUTH_COLS = sql`a.id, a.product_id AS "productId", p.name AS "productName", a.plan, a.conditions, a.valid_until AS "validUntil",
  a.vet_user_id AS "vetUserId", a.vet_name AS "vetName", a.vet_registration AS "vetRegistration", a.authorised_at AS "authorisedAt",
  a.revoked_at AS "revokedAt"`;

const authView = (a: any, today: string) => ({
  ...a, validUntil: day(a.validUntil), authorisedAt: isoUtc(a.authorisedAt), revokedAt: isoUtc(a.revokedAt),
  current: !a.revokedAt && day(a.validUntil)! >= today,
});

async function today(farmId: string): Promise<string> {
  const [{ d }] = rowsOf(await db.execute(sql`SELECT ${farmToday(farmId)}::text AS d`)) as any[];
  return d;
}

export async function listAuthorisations(farmId: string, productId?: string) {
  const t = await today(farmId);
  return (rowsOf(await db.execute(sql`
    SELECT ${AUTH_COLS} FROM vet_authorisations a JOIN products p ON p.id = a.product_id
    WHERE a.farm_id = ${farmId} AND (${productId ?? null}::uuid IS NULL OR a.product_id = ${productId ?? null}::uuid)
    ORDER BY a.authorised_at DESC`)) as any[]).map(a => authView(a, t));
}

/** A vet (a guest of kind "vet") authorises a medicine's treatment plan */
export async function authorise(farmId: string, vetUserId: string, input: AuthorisationInput) {
  const g = await guestOf(farmId, vetUserId);
  if (!g || g.kind !== 'vet' || !g.active) throw new MapError("Only the farm's vet can authorise a treatment plan", 403);
  const plan = input.plan?.trim();
  if (!plan) throw new MapError('Write the treatment plan');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.validUntil ?? '')) throw new MapError('Give the date the authorisation is valid until');
  const t = await today(farmId);
  if (input.validUntil < t) throw new MapError('The authorisation must be valid until today or later');
  const [p] = rowsOf(await db.execute(sql`SELECT id FROM products WHERE id = ${input.productId} AND farm_id = ${farmId} AND deleted_at IS NULL`));
  if (!p) throw new MapError('Medicine not found on this farm', 404);
  const [vet] = rowsOf(await db.execute(sql`SELECT name FROM users WHERE id = ${vetUserId}`)) as any[];
  const [row] = rowsOf(await db.execute(sql`
    WITH a AS (
      INSERT INTO vet_authorisations (farm_id, product_id, plan, conditions, valid_until, vet_user_id, vet_name, vet_registration)
      VALUES (${farmId}, ${input.productId}, ${plan.slice(0, 5000)}, ${input.conditions?.trim().slice(0, 2000) || null},
        ${input.validUntil}::date, ${vetUserId}, ${vet?.name ?? 'Vet'}, ${input.vetRegistration?.trim().slice(0, 40) || null})
      RETURNING *)
    SELECT ${AUTH_COLS} FROM a JOIN products p ON p.id = a.product_id`)) as any[];
  return authView(row, t);
}

/** The owner, or the vet who gave it, withdraws an authorisation */
export async function revokeAuthorisation(farmId: string, id: string, by: string, isOwner: boolean) {
  const rows = rowsOf(await db.execute(sql`
    UPDATE vet_authorisations SET revoked_at = now(), revoked_by = ${by}
    WHERE id = ${id} AND farm_id = ${farmId} AND revoked_at IS NULL AND (${isOwner} OR vet_user_id = ${by})
    RETURNING id`));
  if (!rows.length) throw new MapError('Authorisation not found, or not yours to withdraw', 404);
}
