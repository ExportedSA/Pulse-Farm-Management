// Saved audit packs and the links shared with auditors (build guide C5). A link holds a random
// token; only its SHA-256 is stored. It opens the saved pack read-only until it expires or the farm
// turns it off, and every open or download through it is logged.
import crypto from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db, systemDb } from '../db';
import { auditLinks, auditLinkViews, auditPacks, users } from '@shared/schema';
import { buildTwelveMonthPack, twelveMonthsTo, type TwelveMonthPack } from './compliance-pack';
import { farmToday } from './stock';

export class AuditError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export const MAX_LINK_DAYS = 90;
/** Pulse's own limit on one pack's period, so it still builds well within a minute */
export const MAX_PACK_DAYS = 3 * 366;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

/**
 * Builds a pack for any period (the last 12 months unless one is given) and whoever it's for,
 * and saves it
 */
export async function buildAndSavePack(farmId: string, userId: string, options: { from?: string; to?: string; preparedFor?: string } = {}) {
  const today = await farmToday(farmId);
  let period: { from: string; to: string } | undefined;
  if (options.from || options.to) {
    if (!options.from || !options.to) throw new AuditError('Give both the first and the last day');
    if (options.from > options.to) throw new AuditError('The first day must be on or before the last day');
    if (options.to > today) throw new AuditError('The last day can’t be in the future');
    if (daysBetween(options.from, options.to) > MAX_PACK_DAYS) throw new AuditError('A pack can cover up to 3 years');
    period = { from: options.from, to: options.to };
  }
  const pack = await buildTwelveMonthPack(farmId, period ?? twelveMonthsTo(today));
  if (options.preparedFor) pack.preparedFor = options.preparedFor;
  const [row] = await db.insert(auditPacks).values({
    farmId, periodFrom: pack.from, periodTo: pack.to, pack, buildMs: pack.buildMs, builtBy: userId,
  }).returning({ id: auditPacks.id, builtAt: auditPacks.builtAt });
  return { id: row.id, builtAt: row.builtAt, ...summaryOf(pack) };
}

const summaryOf = (pack: TwelveMonthPack) => ({
  from: pack.from, to: pack.to, buildMs: pack.buildMs, preparedFor: pack.preparedFor ?? null,
  sections: pack.sections.map(s => ({ key: s.key, title: s.title, rows: s.rows.length })),
});

export async function getPack(farmId: string, id: string): Promise<TwelveMonthPack> {
  const [row] = await db.select({ pack: auditPacks.pack }).from(auditPacks)
    .where(and(eq(auditPacks.farmId, farmId), eq(auditPacks.id, id)));
  if (!row) throw new AuditError('Audit pack not found', 404);
  return row.pack as TwelveMonthPack;
}

/** The farm's packs, newest first, each with its links and how often they've been opened */
export async function listPacks(farmId: string) {
  const packs = await db.select({
    id: auditPacks.id, from: auditPacks.periodFrom, to: auditPacks.periodTo, buildMs: auditPacks.buildMs,
    builtAt: auditPacks.builtAt, builtBy: users.name,
    preparedFor: sql<string | null>`${auditPacks.pack}->>'preparedFor'`,
    sections: sql<{ key: string; title: string; rows: number }[]>`(SELECT json_agg(json_build_object('key', s->>'key', 'title', s->>'title',
      'rows', jsonb_array_length(s->'rows'))) FROM jsonb_array_elements(${auditPacks.pack}->'sections') s)`,
  }).from(auditPacks).leftJoin(users, eq(users.id, auditPacks.builtBy))
    .where(eq(auditPacks.farmId, farmId)).orderBy(desc(auditPacks.builtAt)).limit(20);
  const ids = packs.map(p => p.id);
  const links = ids.length ? await db.select({
    id: auditLinks.id, packId: auditLinks.packId, label: auditLinks.label, expiresAt: auditLinks.expiresAt,
    revokedAt: auditLinks.revokedAt, createdAt: auditLinks.createdAt, createdBy: users.name,
    views: sql<number>`(SELECT count(*)::int FROM audit_link_views v WHERE v.link_id = ${auditLinks.id})`,
    // viewed_at is stored as UTC (timestamp without time zone), so say so
    lastViewedAt: sql<string | null>`(SELECT to_char(max(v.viewed_at), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM audit_link_views v WHERE v.link_id = ${auditLinks.id})`,
  }).from(auditLinks).leftJoin(users, eq(users.id, auditLinks.createdBy))
    .where(and(eq(auditLinks.farmId, farmId), inArray(auditLinks.packId, ids))).orderBy(desc(auditLinks.createdAt)) : [];
  const now = Date.now();
  return packs.map(p => ({
    ...p,
    links: links.filter(l => l.packId === p.id).map(l => ({
      ...l,
      state: l.revokedAt ? 'turned off' : l.expiresAt.getTime() <= now ? 'expired' : 'open',
    })),
  }));
}

export async function createLink(farmId: string, userId: string, packId: string, label: string, days: number) {
  await getPack(farmId, packId);
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const [link] = await db.insert(auditLinks).values({
    farmId, packId, tokenHash: hashToken(token), label, expiresAt, createdBy: userId,
  }).returning({ id: auditLinks.id, expiresAt: auditLinks.expiresAt });
  // The token is shown this once; Pulse keeps only its hash
  return { id: link.id, label, expiresAt: link.expiresAt, path: `/audit/${token}` };
}

export async function revokeLink(farmId: string, userId: string, linkId: string) {
  const [row] = await db.update(auditLinks).set({ revokedAt: new Date(), revokedBy: userId })
    .where(and(eq(auditLinks.farmId, farmId), eq(auditLinks.id, linkId), sql`${auditLinks.revokedAt} IS NULL`))
    .returning({ id: auditLinks.id });
  if (!row) {
    const [exists] = await db.select({ id: auditLinks.id }).from(auditLinks).where(and(eq(auditLinks.farmId, farmId), eq(auditLinks.id, linkId)));
    if (!exists) throw new AuditError('Link not found', 404);
  }
}

export async function linkViews(farmId: string, linkId: string) {
  const [link] = await db.select({ id: auditLinks.id }).from(auditLinks).where(and(eq(auditLinks.farmId, farmId), eq(auditLinks.id, linkId)));
  if (!link) throw new AuditError('Link not found', 404);
  return db.select({ viewedAt: auditLinkViews.viewedAt, what: auditLinkViews.what, ip: auditLinkViews.ip, userAgent: auditLinkViews.userAgent })
    .from(auditLinkViews).where(eq(auditLinkViews.linkId, linkId)).orderBy(desc(auditLinkViews.viewedAt)).limit(500);
}

// ----- Opening a link (no sign-in) -----

/**
 * The link a token belongs to. Looked up as the database owner because the auditor isn't signed
 * in to any farm; everything after this runs limited to the link's farm.
 */
export async function findLink(token: string) {
  if (!TOKEN.test(token)) throw new AuditError('This link isn’t valid', 404);
  const [link] = await systemDb.select({
    id: auditLinks.id, farmId: auditLinks.farmId, packId: auditLinks.packId, label: auditLinks.label,
    expiresAt: auditLinks.expiresAt, revokedAt: auditLinks.revokedAt,
  }).from(auditLinks).where(eq(auditLinks.tokenHash, hashToken(token)));
  if (!link) throw new AuditError('This link isn’t valid', 404);
  if (link.revokedAt) throw new AuditError('The farm has turned this link off', 410);
  if (link.expiresAt.getTime() <= Date.now()) {
    throw new AuditError(`This link expired on ${link.expiresAt.toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Pacific/Auckland' })}`, 410);
  }
  return link;
}

/** Records one open or download through a link (run limited to the link's farm) */
export async function logView(link: { id: string; farmId: string }, what: string, ip: string | undefined, userAgent: string | undefined) {
  await db.insert(auditLinkViews).values({
    farmId: link.farmId, linkId: link.id, what: what.slice(0, 80), ip: ip?.slice(0, 64) ?? null, userAgent: userAgent?.slice(0, 300) ?? null,
  });
}
