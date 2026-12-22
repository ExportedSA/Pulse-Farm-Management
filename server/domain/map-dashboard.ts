import { sql, and, eq, gte, lt, isNull, inArray } from 'drizzle-orm';
import { db } from '../db';
import { farmRecords, type FarmRecord } from '@shared/schema';
import { rowsOf, isoUtc } from './farm-map';
import { SYNTHETIC_N_CAP, num, productKg, recordHectares, seasonOf, seasonRange } from './season';

// The farm map as a dashboard (build guide M4): each paddock coloured by a value worked out from the
// farm's own records, with the date of the data behind it. Nothing is estimated: a paddock with no
// records has no value, and a record that can't be counted is listed as not counted.

export const DASHBOARD_LAYERS = ['cover', 'grazed', 'nitrogen', 'restrictions', 'soil'] as const;
export type DashboardLayer = typeof DASHBOARD_LAYERS[number];

export interface PaddockValue {
  pastureId: string;
  value: number | null;
  // For layers that are states rather than amounts (spray restrictions)
  state?: string;
  // When the data behind this paddock's value is from (a walk date, the last move, ...)
  date: string | null;
  detail: string;
}

export interface DashboardResult {
  layer: DashboardLayer;
  // The newest data on the layer, and when it was worked out
  dataDate: string | null;
  workedOutAt: string;
  values: PaddockValue[];
  notes: string[];
  season?: string;
  syntheticNCap?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const day = (v: unknown) => (v == null ? null : String(v instanceof Date ? v.toISOString() : v).slice(0, 10));
const maxDate = (dates: (string | null)[]) => dates.filter(Boolean).sort().pop() ?? null;

async function farmPaddocks(farmId: string) {
  return rowsOf(await db.execute(sql`
    SELECT p.id, p.name, p.last_grazed AS "lastGrazed", COALESCE(b.area_ha::float, p.area::float) AS ha
    FROM pastures p LEFT JOIN paddock_boundaries b ON b.pasture_id = p.id AND b.valid_to IS NULL
    WHERE p.farm_id = ${farmId} AND p.deleted_at IS NULL`)) as { id: string; name: string; lastGrazed: string | null; ha: number | null }[];
}

/**
 * Pasture cover: each paddock's latest reading from a pasture walk (kg DM/ha)
 */
async function coverLayer(farmId: string): Promise<Omit<DashboardResult, 'workedOutAt'>> {
  const rows = rowsOf(await db.execute(sql`
    SELECT DISTINCT ON (m.pasture_id) m.pasture_id AS "pastureId", m.cover_kg_dm_ha AS cover, m.measurement_date AS date
    FROM pasture_cover_measurements m JOIN pastures p ON p.id = m.pasture_id
    WHERE p.farm_id = ${farmId} AND p.deleted_at IS NULL
    ORDER BY m.pasture_id, m.measurement_date DESC, m.created_at DESC`));
  const values = rows.map(r => ({ pastureId: r.pastureId, value: Number(r.cover), date: day(r.date), detail: `${Number(r.cover).toLocaleString('en-NZ')} kg DM/ha, walked ${day(r.date)}` }));
  return {
    layer: 'cover', values, dataDate: maxDate(values.map(v => v.date)),
    notes: values.length ? ['Each paddock shows its latest pasture walk reading. Paddocks walked on different days show their own date.'] : ['No pasture walk readings recorded yet.'],
  };
}

/**
 * Days since grazed: the last time stock were in the paddock, from animal moves out of it, walk
 * readings taken while it was grazed or after (a residual), and the last-grazed date on the paddock.
 * A paddock stock are in now shows as being grazed.
 */
async function grazedLayer(farmId: string, now: Date): Promise<Omit<DashboardResult, 'workedOutAt'>> {
  const paddocks = await farmPaddocks(farmId);
  const movedOut = new Map(rowsOf(await db.execute(sql`
    SELECT m.from_pasture_id AS id, max(m.moved_at) AS at
    FROM pasture_movements m JOIN pastures p ON p.id = m.from_pasture_id
    WHERE p.farm_id = ${farmId} GROUP BY 1`)).map(r => [r.id as string, day(isoUtc(r.at))]));
  // Stock in each paddock now: mobs in it (their open stay, with its head count), and animals whose
  // latest move put them there on their own (an animal that moved with its mob is counted in the mob)
  const inNow = new Map(rowsOf(await db.execute(sql`
    SELECT x.to_pasture_id AS id, sum(x.n)::int AS n FROM (
      SELECT y.to_pasture_id, count(*) AS n FROM (
        SELECT DISTINCT ON (m.animal_id) m.animal_id, m.to_pasture_id, m.stay_id
        FROM pasture_movements m JOIN animals a ON a.id = m.animal_id
        WHERE a.farm_id = ${farmId} AND a.status = 'active'
        ORDER BY m.animal_id, m.moved_at DESC) y
      WHERE y.stay_id IS NULL GROUP BY 1
      UNION ALL
      SELECT m.to_pasture_id, coalesce(m.head_count, 0) FROM pasture_movements m
      JOIN animal_groups g ON g.id = m.group_id AND g.deleted_at IS NULL
      WHERE m.farm_id = ${farmId} AND m.animal_id IS NULL AND m.left_at IS NULL) x
    JOIN pastures p ON p.id = x.to_pasture_id AND p.deleted_at IS NULL
    GROUP BY 1`)).map(r => [r.id as string, Number(r.n)]));
  const walked = new Map(rowsOf(await db.execute(sql`
    SELECT m.pasture_id AS id, max(m.measurement_date) AS d
    FROM pasture_cover_measurements m JOIN pastures p ON p.id = m.pasture_id
    WHERE p.farm_id = ${farmId} AND (m.currently_grazing OR m.post_grazing_cover IS NOT NULL) GROUP BY 1`)).map(r => [r.id as string, day(r.d)]));

  const today = now.toISOString().slice(0, 10);
  const values: PaddockValue[] = [];
  for (const p of paddocks) {
    const stock = inNow.get(p.id);
    if (stock != null) {
      values.push({ pastureId: p.id, value: 0, state: 'grazing', date: today, detail: stock ? `Being grazed now (${stock} animal${stock === 1 ? '' : 's'} moved in)` : 'Being grazed now (a mob with no head count)' });
      continue;
    }
    const lastGrazed = p.lastGrazed && /^\d{4}-\d{2}-\d{2}/.test(p.lastGrazed) ? p.lastGrazed.slice(0, 10) : null;
    const sources = [
      { d: movedOut.get(p.id) ?? null, from: 'stock moved out' },
      { d: walked.get(p.id) ?? null, from: 'pasture walk' },
      { d: lastGrazed, from: 'last grazed date on the paddock' },
    ].filter(s => s.d && s.d <= today).sort((a, b) => (a.d! < b.d! ? 1 : -1));
    const latest = sources[0];
    if (!latest) continue;
    const days = Math.floor((Date.parse(today) - Date.parse(latest.d!)) / DAY_MS);
    values.push({ pastureId: p.id, value: days, date: latest.d, detail: `${days} day${days === 1 ? '' : 's'} since grazed (${latest.from}, ${latest.d})` });
  }
  return {
    layer: 'grazed', values, dataDate: maxDate(values.map(v => v.date)),
    notes: values.length ? ['From animal moves, pasture walks and the last-grazed date on each paddock, whichever is latest.'] : ['No grazing recorded yet: no animal moves, grazed walk readings or last-grazed dates.'],
  };
}

/**
 * Nitrogen applied this season (kg N/ha) on each paddock, from fertiliser and effluent records,
 * counted the same way as the season summary: only from an analysis entered on the record or the
 * product, never an assumed one
 */
async function nitrogenLayer(farmId: string, season: string): Promise<Omit<DashboardResult, 'workedOutAt'>> {
  const { from, to } = seasonRange(season);
  const paddocks = await farmPaddocks(farmId);
  const ha = new Map(paddocks.filter(p => p.ha).map(p => [p.id, Number(p.ha)]));
  const records = await db.select().from(farmRecords).where(and(
    eq(farmRecords.farmId, farmId), isNull(farmRecords.deletedAt),
    gte(farmRecords.occurredAt, from), lt(farmRecords.occurredAt, to),
    inArray(farmRecords.type, ['fertiliser', 'effluent']),
  ));
  const per = new Map<string, { synthetic: number; effluent: number; last: string | null; notCounted: number }>();
  const of = (id: string) => per.get(id) ?? per.set(id, { synthetic: 0, effluent: 0, last: null, notCounted: 0 }).get(id)!;
  let offPaddock = 0;
  let notCounted = 0;

  for (const r of records as FarmRecord[]) {
    const ids = r.pastureIds.filter(id => ha.has(id) || r.paddockSnapshot?.[id]?.areaHa);
    if (ids.length === 0) { offPaddock++; continue; }
    const d = r.details ?? {};
    const hectares = recordHectares(r, ha);
    let n: number | undefined;
    if (r.type === 'effluent') {
      const volume = num(d.volumeM3);
      if (volume !== undefined && num(d.nKgPerM3) !== undefined) n = volume * num(d.nKgPerM3)!;
      else if (num(d.nPercent) !== undefined) {
        const kg = productKg(r, hectares);
        if (kg !== undefined) n = kg * num(d.nPercent)! / 100;
      }
    } else if (!d.analysisUnverified) {
      const kg = productKg(r, hectares);
      if (kg !== undefined) n = kg * (num(d.nPercent) ?? 0) / 100;
    }
    if (n === undefined) {
      notCounted++;
      ids.forEach(id => { of(id).notCounted++; });
      continue;
    }
    // Spread over the paddocks it covers by their area: the same kg N/ha on each
    const total = ids.reduce((s, id) => s + (r.paddockSnapshot?.[id]?.areaHa ?? ha.get(id) ?? 0), 0);
    if (!(total > 0)) { notCounted++; continue; }
    const perHa = n / total;
    const when = day(r.occurredAt);
    for (const id of ids) {
      const row = of(id);
      if (r.type === 'effluent') row.effluent += perHa; else row.synthetic += perHa;
      if (!row.last || (when && when > row.last)) row.last = when;
    }
  }

  const round = (v: number) => Math.round(v * 10) / 10;
  const values: PaddockValue[] = [];
  per.forEach((v, id) => {
    const total = v.synthetic + v.effluent;
    const counted = v.last != null;
    const parts = [`${round(total)} kg N/ha this season`, `synthetic ${round(v.synthetic)}`, `effluent ${round(v.effluent)}`];
    if (v.synthetic > SYNTHETIC_N_CAP) parts.push(`synthetic N is over ${SYNTHETIC_N_CAP} kg N/ha`);
    if (v.notCounted) parts.push(`${v.notCounted} record${v.notCounted === 1 ? '' : 's'} not counted`);
    values.push({
      pastureId: id, value: counted ? round(total) : null, state: v.synthetic > SYNTHETIC_N_CAP ? 'over_cap' : undefined,
      date: v.last, detail: counted ? `${parts.join(' · ')} (last applied ${v.last})` : parts.slice(-1)[0],
    });
  });
  const notes = [`Season ${season}, from fertiliser and effluent records with a product or effluent analysis.`];
  if (notCounted) notes.push(`${notCounted} record${notCounted === 1 ? '' : 's'} not counted: no analysis, or no rate or amount (see the season summary in Records).`);
  if (offPaddock) notes.push(`${offPaddock} record${offPaddock === 1 ? '' : 's'} not on a mapped paddock.`);
  if (!values.length) notes.push('No fertiliser or effluent recorded on paddocks this season.');
  return { layer: 'nitrogen', season, syntheticNCap: SYNTHETIC_N_CAP, values, dataDate: maxDate(values.map(v => v.date)), notes };
}

/**
 * Spray restrictions in force now on each paddock (grazing and harvest), from completed spray jobs.
 * An unresolved restriction counts as in force.
 */
async function restrictionsLayer(farmId: string, now: Date): Promise<Omit<DashboardResult, 'workedOutAt'>> {
  const at = now.toISOString();
  const rows = rowsOf(await db.execute(sql`
    SELECT p.id AS "pastureId", r.kind, r.status, r.ends_at AT TIME ZONE 'UTC' AS "endsAt", a.completed_at AT TIME ZONE 'UTC' AS "appliedAt"
    FROM restrictions r
    JOIN applications a ON a.id = r.application_id
    JOIN application_lines l ON l.application_id = a.id
    JOIN pastures p ON p.farm_id = ${farmId} AND p.deleted_at IS NULL
    LEFT JOIN paddock_boundaries b ON b.pasture_id = p.id AND b.valid_to IS NULL
    WHERE r.farm_id = ${farmId} AND a.deleted_at IS NULL AND a.status = 'completed' AND a.completed_at <= ${at}::timestamp
      AND r.kind IN ('grazing', 'harvest')
      AND (r.status = 'unresolved' OR (r.status = 'confirmed' AND r.ends_at > ${at}::timestamp))
      AND (l.pasture_id = p.id OR (b.geom IS NOT NULL AND ST_Intersects(l.geom, b.geom) AND ST_Area(ST_Intersection(l.geom::geometry, b.geom::geometry)::geography) > 1))`));
  const by = new Map<string, any[]>();
  rows.forEach(r => by.set(r.pastureId, [...(by.get(r.pastureId) ?? []), r]));
  const values: PaddockValue[] = [];
  by.forEach((rs, id) => {
    const unresolved = rs.some(r => r.status === 'unresolved');
    const until = rs.filter(r => r.endsAt).map(r => isoUtc(r.endsAt)!).sort().pop() ?? null;
    const kinds = Array.from(new Set(rs.map(r => r.kind))).join(' and ');
    const applied = maxDate(rs.map(r => day(isoUtc(r.appliedAt))));
    values.push({
      pastureId: id, value: null, state: unresolved ? 'unresolved' : 'active', date: applied,
      detail: unresolved ? `${kinds} restriction not yet resolved (sprayed ${applied})` : `No ${kinds} until ${until?.slice(0, 10)} (sprayed ${applied})`,
    });
  });
  return {
    layer: 'restrictions', values, dataDate: at.slice(0, 10),
    notes: [values.length ? 'Restrictions in force now from completed spray jobs. Unresolved ones count as in force.' : 'No spray restrictions in force now.'],
  };
}

export async function dashboardLayer(farmId: string, layer: DashboardLayer, opts: { season?: string; now?: Date } = {}): Promise<DashboardResult> {
  const now = opts.now ?? new Date();
  const base = layer === 'cover' ? await coverLayer(farmId)
    : layer === 'grazed' ? await grazedLayer(farmId, now)
    : layer === 'nitrogen' ? await nitrogenLayer(farmId, opts.season ?? seasonOf(now))
    : layer === 'restrictions' ? await restrictionsLayer(farmId, now)
    // Soil tests aren't recorded in Pulse yet (build guide L5), so there is nothing to colour by
    : { layer: 'soil' as const, values: [], dataDate: null, notes: ['Soil tests aren\'t recorded in Pulse yet, so paddocks can\'t be coloured by them.'] };
  return { ...base, workedOutAt: now.toISOString() };
}
