// The shed link's Pulse side (docs/shed-link-protocol.md): what Stride is told, and what it reports.
//
// compileSnapshot works out, from the farm's own records, which cows a Pulse draft rule sends to which
// lane and how many grams each is fed per bail visit. Nothing here supplies an amount or a rule of its
// own: every lane and gram comes from a rule or level the farm entered. storeEvents keeps what Stride
// reports, once per Stride event id.
import crypto from 'crypto';
import { z } from 'zod';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { db, systemDb, withFarmDb } from '../db';
import { animals, animalGroups, animalGroupMembers, animalTreatments, reproductionEvents, farms } from '@shared/schema';
import { hardwareGateways, shedDraftRules, shedEvents, shedFeedLevels } from '@shared/platform-schema';
import { hashSecret } from './accounts';
import { evaluateAnimalAgainstCriteria } from '../routes/groups';

export const LANES = ['LEFT', 'RIGHT', 'STRAIGHT'] as const;
export const CONDITIONS = [
  'milk_withholding', 'dose_due', 'in_group', 'heat', 'cow_numbers',
  // From the farm's records too (build guide X1): mated, on a vet visit, drying off, treated for lameness
  'mating', 'vet_check', 'dry_off', 'lameness',
] as const;
/** Conditions that look a number of hours back (or ahead, for a vet visit or dry-off) */
export const HOURS_CONDITIONS = ['dose_due', 'heat', 'mating', 'vet_check', 'dry_off', 'lameness'] as const;
const usesHours = (c: string) => (HOURS_CONDITIONS as readonly string[]).includes(c);
export type Lane = (typeof LANES)[number];

export type ShedSnapshot = {
  type: 'snapshot';
  version: string;
  generatedAt: string;
  herd: { eid: string; cowNumber: string | null; animalId: string; groups: string[] }[];
  draft: { eid: string; lane: Lane; reason: string; ruleId: string }[];
  feed: { eid: string; gramsPerVisit: number; reason: string }[];
  // Cows whose milk mustn't go in the vat: Stride raises an alert when one is read at a bail. Every
  // withheld cow is listed whether or not a draft rule uses withholding. An alert, not a guarantee:
  // a cow with no tag, or a tag that isn't read, raises none.
  bailAlerts: { eid: string; message: string }[];
};

export class ShedError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

// ── Link tokens ──

/** A new link token for a Stride gateway: shown once, only its hash is kept */
export function newLinkToken(): { token: string; hash: string } {
  const token = `pst_${crypto.randomBytes(32).toString('base64url')}`;
  return { token, hash: hashSecret(token) };
}

/** The gateway a link token belongs to, before any farm is known (so as the database owner) */
export async function gatewayForToken(token: string) {
  if (!token || token.length > 200) return null;
  const [gateway] = await systemDb
    .select({ id: hardwareGateways.id, farmId: hardwareGateways.farmId, kind: hardwareGateways.kind, isActive: hardwareGateways.isActive })
    .from(hardwareGateways)
    .where(eq(hardwareGateways.linkTokenHash, hashSecret(token)))
    .limit(1);
  return gateway ?? null;
}

export async function markSeen(gatewayId: string) {
  await systemDb.update(hardwareGateways).set({ lastSeenAt: new Date() }).where(eq(hardwareGateways.id, gatewayId));
}

export async function farmName(farmId: string): Promise<string> {
  const [farm] = await systemDb.select({ name: farms.name }).from(farms).where(eq(farms.id, farmId)).limit(1);
  return farm?.name ?? '';
}

// ── The snapshot ──

function farmDate(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(d); // YYYY-MM-DD
}

function farmTime(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-NZ', {
    timeZone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(d);
}

/** For a farm, from outside a request (the link) */
export function compileSnapshot(farmId: string, now = new Date()): Promise<ShedSnapshot> {
  return withFarmDb(farmId, () => compileSnapshotHere(now));
}

/** Inside a farm's request or withFarmDb: the farm's row-level security limits every query */
export async function compileSnapshotHere(now = new Date()): Promise<ShedSnapshot> {
  const [farm] = await db.select({ timezone: farms.timezone }).from(farms)
    .where(sql`${farms.id} = NULLIF(current_setting('app.farm_id', true), '')::uuid`).limit(1);
  const timeZone = farm?.timezone || 'Pacific/Auckland';
  const today = farmDate(now, timeZone);

  const herdRows = await db.select().from(animals).where(eq(animals.status, 'active'));
  const groups = await db.select({ id: animalGroups.id, name: animalGroups.name, groupType: animalGroups.groupType, criteria: animalGroups.criteria })
    .from(animalGroups)
    .where(isNull(animalGroups.deletedAt)); // a removed group or mob no longer drafts or feeds anyone
  const members = await db.select({ groupId: animalGroupMembers.groupId, animalId: animalGroupMembers.animalId })
    .from(animalGroupMembers);

  // Group membership: listed members, plus the animals a dynamic group's criteria select
  const groupsOf = new Map<string, Set<string>>(); // animal id -> group ids
  const add = (animalId: string, groupId: string) => {
    if (!groupsOf.has(animalId)) groupsOf.set(animalId, new Set());
    groupsOf.get(animalId)!.add(groupId);
  };
  const liveGroups = new Set(groups.map(g => g.id));
  for (const m of members) if (liveGroups.has(m.groupId)) add(m.animalId, m.groupId);
  for (const g of groups) {
    if (g.groupType !== 'dynamic' || !g.criteria) continue;
    for (const a of herdRows) {
      try {
        if (evaluateAnimalAgainstCriteria(a, g.criteria as any)) add(a.id, g.id);
      } catch {
        // a malformed criteria list selects nobody
      }
    }
  }
  const groupName = new Map(groups.map(g => [g.id, g.name]));

  const withEid = herdRows.filter(a => a.eid && a.eid.trim());
  const herd = withEid.map(a => ({
    eid: a.eid!.trim(),
    cowNumber: a.visualId || a.cowId || null,
    animalId: a.id,
    groups: Array.from(groupsOf.get(a.id) ?? new Set<string>()).map(id => groupName.get(id) ?? '').filter(Boolean).sort(),
  }));

  // ── Draft rules, highest priority first ──
  const rules = await db.select().from(shedDraftRules)
    .where(eq(shedDraftRules.enabled, true))
    .orderBy(desc(shedDraftRules.priority), asc(shedDraftRules.createdAt));

  // Only what the rules in use need
  const types = new Set(rules.map(r => r.conditionType));
  const milkReason = new Map<string, string>();
  {
    const rows = await db.select({ animalId: animalTreatments.animalId, milkClearAt: animalTreatments.milkClearAt })
      .from(animalTreatments)
      .where(and(
        sql`${animalTreatments.deletedAt} IS NULL`,
        eq(animalTreatments.status, 'active'),
        sql`coalesce(${animalTreatments.awaitingTreatment}, false) = false`,
        sql`${animalTreatments.returnedToVatAt} IS NULL`,
        sql`(${animalTreatments.milkClearAt} IS NULL OR ${animalTreatments.milkClearAt} > ${now})`,
        sql`coalesce(${animalTreatments.milkWithholdingHours}, 0) > 0`,
        isNotNull(animalTreatments.animalId),
      ));
    // A cow with several treatments is withheld until the latest clear time; a treatment with doses
    // still to give (no clear time yet) outlasts them all
    const latest = new Map<string, Date | null>();
    for (const r of rows) {
      const id = r.animalId!;
      const clear = r.milkClearAt ? new Date(r.milkClearAt) : null;
      if (!latest.has(id)) latest.set(id, clear);
      else {
        const prev = latest.get(id)!;
        if (prev !== null && (clear === null || clear > prev)) latest.set(id, clear);
      }
    }
    for (const [id, clear] of Array.from(latest.entries())) {
      milkReason.set(id, clear ? `Milk withholding until ${farmTime(clear, timeZone)}` : 'Milk withholding (doses still to give)');
    }
  }

  const maxHours = Math.max(0, ...rules.filter(r => r.conditionType === 'dose_due').map(r => r.withinHours ?? 0));
  const dosesDue: { animalId: string; due: Date }[] = [];
  if (maxHours > 0) {
    const rows = await db.select({ animalId: animalTreatments.animalId, due: animalTreatments.nextDoseDueAt })
      .from(animalTreatments)
      .where(and(
        sql`${animalTreatments.deletedAt} IS NULL`,
        eq(animalTreatments.status, 'active'),
        isNotNull(animalTreatments.animalId),
        isNotNull(animalTreatments.nextDoseDueAt),
        lte(animalTreatments.nextDoseDueAt, new Date(now.getTime() + maxHours * 3600_000)),
        sql`coalesce(${animalTreatments.dosesGiven}, 0) < coalesce(${animalTreatments.totalDoses}, 1)`,
      ));
    for (const r of rows) dosesDue.push({ animalId: r.animalId!, due: new Date(r.due!) });
  }

  const heatHours = Math.max(0, ...rules.filter(r => r.conditionType === 'heat').map(r => r.withinHours ?? 0));
  const heats: { animalId: string; date: string }[] = [];
  if (heatHours > 0) {
    // Heats are recorded by date, so "within N hours" counts whole farm days back from today
    const from = farmDate(new Date(now.getTime() - heatHours * 3600_000), timeZone);
    const rows = await db.select({ animalId: reproductionEvents.animalId, date: reproductionEvents.eventDate })
      .from(reproductionEvents)
      .where(and(eq(reproductionEvents.eventType, 'heat'), gte(reproductionEvents.eventDate, from), lte(reproductionEvents.eventDate, today)));
    heats.push(...rows);
  }

  // Records for the X1 conditions, each only when a rule uses it; "within N hours" counts whole farm days
  const hoursFor = (type: string) => Math.max(0, ...rules.filter(r => r.conditionType === type).map(r => r.withinHours ?? 0));
  const daysBack = (hours: number) => farmDate(new Date(now.getTime() - hours * 3600_000), timeZone);
  const daysAhead = (hours: number) => farmDate(new Date(now.getTime() + hours * 3600_000), timeZone);
  const dated = async (type: string, query: (from: string, to: string) => any) => {
    const hours = hoursFor(type);
    if (!hours) return [] as { animal_id: string; day: string }[];
    const ahead = type === 'vet_check' || type === 'dry_off';
    const from = ahead ? today : daysBack(hours);
    const to = ahead ? daysAhead(hours) : today;
    return (await db.execute(query(from, to)) as any).rows as { animal_id: string; day: string }[];
  };
  const matings = await dated('mating', (from, to) => sql`
    SELECT animal_id, breeding_date::text AS day FROM breeding_records WHERE breeding_date BETWEEN ${from}::date AND ${to}::date
    UNION ALL
    SELECT animal_id, event_date AS day FROM reproduction_events WHERE event_type = 'ai' AND event_date BETWEEN ${from} AND ${to}`);
  const vetChecks = await dated('vet_check', (from, to) => sql`
    SELECT a.id AS animal_id, v.scheduled_date::text AS day
    FROM vet_visits v CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(v.animal_ids, '[]'::jsonb)) AS x(id)
    JOIN animals a ON a.id::text = x.id
    WHERE v.status IN ('scheduled', 'confirmed') AND v.scheduled_date BETWEEN ${from}::date AND ${to}::date`);
  const dryOffs = await dated('dry_off', (from, to) => sql`
    SELECT animal_id, dry_off_date::text AS day FROM lactation_records
    WHERE status IN ('milking', 'fresh') AND dry_off_date BETWEEN ${from}::date AND ${to}::date`);
  const lameness = await dated('lameness', (from, to) => sql`
    SELECT t.animal_id, left(t.date_time, 10) AS day
    FROM animal_treatments t JOIN conditions c ON c.id = t.condition_id
    WHERE t.deleted_at IS NULL AND t.animal_id IS NOT NULL AND c.category = 'Lameness'
      AND (t.status = 'active' OR left(t.date_time, 10) BETWEEN ${from} AND ${to})`);
  const latestFor = (rows: { animal_id: string; day: string }[], animalId: string, from: string, to: string, first = false) => {
    const days = rows.filter(r => r.animal_id === animalId && r.day >= from && r.day <= to).map(r => r.day).sort();
    return days.length ? (first ? days[0] : days[days.length - 1]) : null;
  };

  const draft: ShedSnapshot['draft'] = [];
  for (const cow of herd) {
    for (const rule of rules) {
      let reason: string | null = null;
      switch (rule.conditionType) {
        case 'milk_withholding':
          reason = milkReason.get(cow.animalId) ?? null;
          break;
        case 'dose_due': {
          const limit = now.getTime() + (rule.withinHours ?? 0) * 3600_000;
          const due = dosesDue.filter(d => d.animalId === cow.animalId && d.due.getTime() <= limit)
            .sort((a, b) => a.due.getTime() - b.due.getTime())[0];
          if (due) reason = due.due.getTime() <= now.getTime() ? 'Dose overdue' : `Dose due ${farmTime(due.due, timeZone)}`;
          break;
        }
        case 'in_group':
          if (rule.groupId && groupsOf.get(cow.animalId)?.has(rule.groupId)) reason = `In ${groupName.get(rule.groupId) ?? 'group'}`;
          break;
        case 'heat': {
          const from = farmDate(new Date(now.getTime() - (rule.withinHours ?? 0) * 3600_000), timeZone);
          const heat = heats.filter(h => h.animalId === cow.animalId && h.date >= from).sort((a, b) => b.date.localeCompare(a.date))[0];
          if (heat) reason = `Heat recorded ${heat.date}`;
          break;
        }
        case 'mating': {
          const day = latestFor(matings, cow.animalId, daysBack(rule.withinHours ?? 0), today);
          if (day) reason = `Mated ${day}`;
          break;
        }
        case 'vet_check': {
          const day = latestFor(vetChecks, cow.animalId, today, daysAhead(rule.withinHours ?? 0), true);
          if (day) reason = day === today ? 'Vet visit today' : `Vet visit ${day}`;
          break;
        }
        case 'dry_off': {
          const day = latestFor(dryOffs, cow.animalId, today, daysAhead(rule.withinHours ?? 0), true);
          if (day) reason = day === today ? 'Drying off today' : `Drying off ${day}`;
          break;
        }
        case 'lameness': {
          const day = latestFor(lameness, cow.animalId, '0000-00-00', '9999-99-99');
          if (day) reason = `Lameness treatment ${day}`;
          break;
        }
        case 'cow_numbers':
          if (cow.cowNumber && (rule.cowNumbers ?? []).some(n => n.trim().toLowerCase() === cow.cowNumber!.trim().toLowerCase())) {
            reason = 'On the list';
          }
          break;
      }
      if (reason) {
        draft.push({ eid: cow.eid, lane: rule.lane as Lane, reason: `${rule.name}: ${reason}`, ruleId: rule.id });
        break; // the first matching rule decides
      }
    }
  }

  // ── Feed levels in force today: the animal's own beats a group's; then highest priority ──
  const levels = await db.select().from(shedFeedLevels)
    .where(and(
      eq(shedFeedLevels.enabled, true),
      sql`(${shedFeedLevels.validFrom} IS NULL OR ${shedFeedLevels.validFrom} <= ${today})`,
      sql`(${shedFeedLevels.validTo} IS NULL OR ${shedFeedLevels.validTo} >= ${today})`,
    ))
    .orderBy(desc(shedFeedLevels.priority), desc(shedFeedLevels.createdAt));
  const feed: ShedSnapshot['feed'] = [];
  for (const cow of herd) {
    const own = levels.find(l => l.animalId === cow.animalId);
    const group = own ? undefined : levels.find(l => l.groupId && groupsOf.get(cow.animalId)?.has(l.groupId));
    const level = own ?? group;
    if (!level) continue;
    feed.push({
      eid: cow.eid,
      gramsPerVisit: level.gramsPerVisit,
      reason: own ? 'Her own level' : `${groupName.get(level.groupId!) ?? 'Group'} level`,
    });
  }

  const bailAlerts: ShedSnapshot['bailAlerts'] = herd
    .filter(cow => milkReason.has(cow.animalId))
    .map(cow => ({ eid: cow.eid, message: `Cow ${cow.cowNumber ?? cow.eid}: ${milkReason.get(cow.animalId)}. Keep her milk out of the vat.` }));

  const content = { herd, draft, feed, bailAlerts };
  const version = crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 16);
  return { type: 'snapshot', version, generatedAt: now.toISOString(), ...content };
}

// ── Draft rules and feed levels (set in Pulse) ──

const uuid = z.string().uuid();

export const draftRuleInput = z.object({
  name: z.string().trim().min(1).max(100),
  lane: z.enum(LANES),
  priority: z.number().int().min(-1000).max(1000).default(0),
  enabled: z.boolean().default(true),
  conditionType: z.enum(CONDITIONS),
  groupId: uuid.nullable().optional(),
  withinHours: z.number().int().min(1).max(720).nullable().optional(),
  cowNumbers: z.array(z.string().trim().min(1).max(50)).max(2000).nullable().optional(),
}).superRefine((r, ctx) => {
  if (r.conditionType === 'in_group' && !r.groupId) ctx.addIssue({ code: 'custom', message: 'Choose the group or mob' });
  if (usesHours(r.conditionType) && !r.withinHours) {
    ctx.addIssue({ code: 'custom', message: 'Say how many hours' });
  }
  if (r.conditionType === 'cow_numbers' && !(r.cowNumbers ?? []).length) ctx.addIssue({ code: 'custom', message: 'List at least one cow number' });
});

/** Keep only the fields the condition uses */
export function draftRuleValues(input: z.infer<typeof draftRuleInput>) {
  return {
    name: input.name,
    lane: input.lane,
    priority: input.priority,
    enabled: input.enabled,
    conditionType: input.conditionType,
    groupId: input.conditionType === 'in_group' ? input.groupId ?? null : null,
    withinHours: usesHours(input.conditionType) ? input.withinHours ?? null : null,
    cowNumbers: input.conditionType === 'cow_numbers' ? input.cowNumbers ?? null : null,
  };
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const feedLevelInput = z.object({
  animalId: uuid.nullable().optional(),
  groupId: uuid.nullable().optional(),
  gramsPerVisit: z.number().int().min(1).max(20000),
  priority: z.number().int().min(-1000).max(1000).default(0),
  enabled: z.boolean().default(true),
  validFrom: day.nullable().optional(),
  validTo: day.nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
}).superRefine((l, ctx) => {
  if (!l.animalId === !l.groupId) ctx.addIssue({ code: 'custom', message: 'Choose one animal or one group' });
  if (l.validFrom && l.validTo && l.validTo < l.validFrom) ctx.addIssue({ code: 'custom', message: 'The end date is before the start date' });
});

// ── Events from Stride ──

const eventInput = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(['eid', 'draft', 'feed']),
  at: z.string().datetime({ offset: true }),
  eid: z.string().trim().max(50).nullable().optional(),
  reader: z.string().trim().max(20).nullable().optional(),
  lane: z.enum(LANES).nullable().optional(),
  source: z.enum(['pulse', 'local', 'default', 'manual', 'remote']).nullable().optional(),
  reason: z.string().max(500).nullable().optional(),
  bail: z.number().int().min(1).max(99).nullable().optional(),
  targetGrams: z.number().int().min(0).max(100000).nullable().optional(),
  actualGrams: z.number().int().min(0).max(100000).nullable().optional(),
});

export const MAX_EVENTS_PER_MESSAGE = 200;

/**
 * Keeps a batch of Stride's events for its farm, each id once. Returns every id it can acknowledge:
 * the stored ones, ones it already had, and malformed ones (which would otherwise be resent forever).
 */
export type BailAlert = { id: string; eid: string | null; animalId: string | null; cowNumber: string | null; bail: number | null; at: string; message: string };

export async function storeEvents(farmId: string, gatewayId: string, raw: unknown[]): Promise<{ acked: string[]; rejected: number; alerts: BailAlert[] }> {
  const acked: string[] = [];
  let alerts: BailAlert[] = [];
  const valid: z.infer<typeof eventInput>[] = [];
  let rejected = 0;
  for (const item of raw.slice(0, MAX_EVENTS_PER_MESSAGE)) {
    const parsed = eventInput.safeParse(item);
    if (parsed.success) valid.push(parsed.data);
    else {
      rejected++;
      const id = (item as any)?.id;
      if (typeof id === 'string' && id.length <= 64) acked.push(id);
    }
  }
  if (!valid.length) return { acked, rejected, alerts };

  await withFarmDb(farmId, async () => {
    const eids = Array.from(new Set(valid.map(e => e.eid?.trim()).filter((e): e is string => !!e)));
    const byEid = new Map<string, string>();
    if (eids.length) {
      const rows = await db.select({ id: animals.id, eid: animals.eid }).from(animals).where(inArray(animals.eid, eids));
      for (const r of rows) if (r.eid) byEid.set(r.eid.trim(), r.id);
    }
    await db.insert(shedEvents).values(valid.map(e => ({
      farmId,
      gatewayId,
      clientId: e.id,
      kind: e.kind,
      occurredAt: new Date(e.at),
      eid: e.eid?.trim() || null,
      animalId: e.eid ? byEid.get(e.eid.trim()) ?? null : null,
      reader: e.reader ?? null,
      lane: e.lane ?? null,
      source: e.source ?? null,
      reason: e.reason ?? null,
      bail: e.bail ?? null,
      targetGrams: e.targetGrams ?? null,
      actualGrams: e.actualGrams ?? null,
    }))).onConflictDoNothing({ target: [shedEvents.gatewayId, shedEvents.clientId] });

    // A cow read at a bail while her milk is withheld raises an alert (X1), once per read
    const bailReads = valid.filter(e => e.kind === 'eid' && e.eid && byEid.has(e.eid.trim()) && /^bail/i.test(e.reader ?? ''))
      .map(e => ({
        client_id: e.id, animal_id: byEid.get(e.eid!.trim())!, eid: e.eid!.trim(), at: e.at,
        bail: e.bail ?? (Number((e.reader ?? '').replace(/\D/g, '')) || null),
      }));
    if (bailReads.length) alerts = await raiseBailAlerts(gatewayId, bailReads);
  });
  acked.push(...valid.map(e => e.id));
  return { acked, rejected, alerts };
}

/** Inside a farm's withFarmDb: the reads whose cow was on milk withholding at the time become alerts */
async function raiseBailAlerts(gatewayId: string,
  reads: { client_id: string; animal_id: string; eid: string; at: string; bail: number | null }[]): Promise<BailAlert[]> {
  const [farm] = await db.select({ timezone: farms.timezone }).from(farms)
    .where(sql`${farms.id} = NULLIF(current_setting('app.farm_id', true), '')::uuid`).limit(1);
  const timeZone = farm?.timezone || 'Pacific/Auckland';
  const withheld = (await db.execute(sql`
    SELECT r.client_id, r.animal_id, r.eid, r.at, r.bail, w.clear_at, w.open,
           COALESCE(NULLIF(a.visual_id, ''), NULLIF(a.cow_id, '')) AS cow_number
    FROM jsonb_to_recordset(${JSON.stringify(reads)}::jsonb) AS r(client_id text, animal_id uuid, eid text, at timestamptz, bail int)
    JOIN animals a ON a.id = r.animal_id
    CROSS JOIN LATERAL (
      SELECT max(t.milk_clear_at) FILTER (WHERE t.milk_clear_at > r.at) AS clear_at,
             bool_or(t.milk_clear_at IS NULL AND t.status = 'active') AS open
      FROM animal_treatments t
      WHERE t.animal_id = r.animal_id AND t.deleted_at IS NULL
        AND coalesce(t.milk_withholding_hours, 0) > 0 AND coalesce(t.awaiting_treatment, false) = false
        AND (t.returned_to_vat_at IS NULL OR t.returned_to_vat_at > r.at)
        AND (t.milk_clear_at > r.at OR (t.milk_clear_at IS NULL AND t.status = 'active'))
    ) w
    WHERE w.clear_at IS NOT NULL OR w.open`) as any).rows as any[];
  if (!withheld.length) return [];
  const rows = withheld.map(w => {
    const until = w.open ? 'doses still to give' : `until ${farmTime(new Date(w.clear_at), timeZone)}`;
    return {
      gatewayId, eventClientId: w.client_id as string, animalId: w.animal_id as string, eid: w.eid as string,
      bail: w.bail as number | null, occurredAt: new Date(w.at), cowNumber: (w.cow_number as string | null) ?? null,
      message: `Cow ${w.cow_number ?? w.eid} at bail ${w.bail ?? '?'} is on milk withholding (${until}). Keep her milk out of the vat.`,
    };
  });
  const inserted = (await db.execute(sql`
    INSERT INTO shed_alerts (gateway_id, event_client_id, animal_id, eid, bail, occurred_at, message)
    SELECT x.gateway_id, x.event_client_id, x.animal_id, x.eid, x.bail, x.occurred_at, x.message
    FROM jsonb_to_recordset(${JSON.stringify(rows.map(r => ({
      gateway_id: r.gatewayId, event_client_id: r.eventClientId, animal_id: r.animalId, eid: r.eid, bail: r.bail,
      occurred_at: r.occurredAt.toISOString(), message: r.message,
    })))}::jsonb) AS x(gateway_id uuid, event_client_id text, animal_id uuid, eid text, bail int, occurred_at timestamptz, message text)
    ON CONFLICT (gateway_id, event_client_id) DO NOTHING
    RETURNING id, event_client_id`) as any).rows as { id: string; event_client_id: string }[];
  return inserted.map(i => {
    const r = rows.find(x => x.eventClientId === i.event_client_id)!;
    return { id: i.id, eid: r.eid, animalId: r.animalId, cowNumber: r.cowNumber, bail: r.bail, at: r.occurredAt.toISOString(), message: r.message };
  });
}

// ── What the shed recorded: cows milked, and bail alerts ──

/**
 * The cows read at a bail on a farm day, by milking (AM before midday on the farm's clock, PM after),
 * and the cows with a tag that weren't read. Inside a farm's request: row-level security applies.
 */
export async function milkingsOn(day: string) {
  const [farm] = await db.select({ timezone: farms.timezone }).from(farms)
    .where(sql`${farms.id} = NULLIF(current_setting('app.farm_id', true), '')::uuid`).limit(1);
  const timeZone = farm?.timezone || 'Pacific/Auckland';
  const reads = (await db.execute(sql`
    SELECT CASE WHEN extract(hour FROM e.occurred_at AT TIME ZONE ${timeZone}) < 12 THEN 'AM' ELSE 'PM' END AS milking,
           e.animal_id, e.eid, min(e.occurred_at) AS at, (array_agg(e.bail ORDER BY e.occurred_at))[1] AS bail,
           COALESCE(NULLIF(a.visual_id, ''), NULLIF(a.cow_id, ''), e.eid) AS cow_number,
           EXISTS (SELECT 1 FROM shed_alerts s WHERE s.gateway_id = e.gateway_id AND s.eid = e.eid
                   AND (s.occurred_at AT TIME ZONE ${timeZone})::date = ${day}::date
                   AND (extract(hour FROM s.occurred_at AT TIME ZONE ${timeZone}) < 12) = (extract(hour FROM min(e.occurred_at) AT TIME ZONE ${timeZone}) < 12)) AS alert
    FROM shed_events e LEFT JOIN animals a ON a.id = e.animal_id
    WHERE e.kind = 'eid' AND e.reader ILIKE 'bail%' AND (e.occurred_at AT TIME ZONE ${timeZone})::date = ${day}::date
    GROUP BY 1, e.animal_id, e.eid, e.gateway_id, a.visual_id, a.cow_id
    ORDER BY 1, min(e.occurred_at)`) as any).rows as any[];
  const herd = await db.select({ id: animals.id, eid: animals.eid, visualId: animals.visualId, cowId: animals.cowId })
    .from(animals).where(and(eq(animals.status, 'active'), isNotNull(animals.eid)));
  const tagged = herd.filter(a => a.eid && a.eid.trim());
  const milkings = (['AM', 'PM'] as const).map(milking => {
    const cows = reads.filter(r => r.milking === milking).map(r => ({
      animalId: r.animal_id as string | null, eid: r.eid as string, cowNumber: r.cow_number as string,
      at: new Date(r.at).toISOString(), bail: r.bail as number | null, alert: r.alert === true,
    }));
    const read = new Set(cows.map(c => c.eid));
    return {
      milking, cows,
      notRead: cows.length ? tagged.filter(a => !read.has(a.eid!.trim())).map(a => a.visualId || a.cowId || a.eid!).sort() : [],
    };
  }).filter(m => m.cows.length);
  return { day, timeZone, taggedHerd: tagged.length, milkings };
}

/** Bail alerts in the last N hours, newest first. Inside a farm's request. */
export async function recentAlerts(hours = 24) {
  const rows = (await db.execute(sql`
    SELECT s.id, s.eid, s.animal_id, s.bail, s.occurred_at, s.message, s.seen_at, u.name AS seen_by
    FROM shed_alerts s LEFT JOIN users u ON u.id = s.seen_by
    WHERE s.occurred_at >= now() - make_interval(hours => ${hours})
    ORDER BY s.occurred_at DESC LIMIT 200`) as any).rows as any[];
  return rows.map(r => ({
    id: r.id, eid: r.eid, animalId: r.animal_id, bail: r.bail, at: new Date(r.occurred_at).toISOString(), message: r.message,
    seenAt: r.seen_at ? new Date(r.seen_at).toISOString() : null, seenBy: r.seen_by ?? null,
  }));
}

export async function markAlertSeen(id: string, userId: string) {
  const rows = (await db.execute(sql`
    UPDATE shed_alerts SET seen_by = ${userId}, seen_at = now() WHERE id = ${id} AND seen_at IS NULL RETURNING id`) as any).rows;
  return rows.length > 0;
}
