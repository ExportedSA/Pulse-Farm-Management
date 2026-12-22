// Land and pasture reports (build guide L1, L2, L4, L6), all worked out from the farm's records:
// pasture walks, mob stays (A4), crops (L3), fertiliser and effluent records, feed records and the
// animal register. No growth rate, intake or target is assumed: targets and intakes are what the
// farmer enters (farms.settings), and a report says so when one is missing rather than guess.
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db';
import { farmRecords, farms, pastureMovements, type FarmRecord } from '@shared/schema';
import {
  feedBudgetRequest, feedBudgetSettings, pastureTargets, type PastureTargets,
} from '@shared/land';
import { rowsOf } from './farm-map';
import { NES_F_SOURCE } from './compliance-pack';
import { SYNTHETIC_N_CAP, num, productKg, rangeSummary, recordHectares, seasonOf } from './season';
import { farmToday, registerByClass } from './stock';
import type { z } from 'zod';

export class LandError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const DAY_MS = 86_400_000;
const r1 = (v: number) => Math.round(v * 10) / 10;
const dayDate = (day: string) => Date.parse(`${day}T00:00:00Z`);
const daysBetween = (from: string, to: string) => Math.round((dayDate(to) - dayDate(from)) / DAY_MS);
const addDays = (day: string, n: number) => new Date(dayDate(day) + n * DAY_MS).toISOString().slice(0, 10);

/** A dairy season's first and last day (1 June to 31 May) */
export function seasonDays(season: string): { from: string; to: string } {
  const m = /^(\d{4})\/(\d{2})$/.exec(season);
  if (!m || (Number(m[1]) + 1) % 100 !== Number(m[2])) throw new LandError('Season must look like 2026/27');
  return { from: `${m[1]}-06-01`, to: `${Number(m[1]) + 1}-05-31` };
}
export const seasonOfDay = (day: string) => seasonOf(new Date(dayDate(day) + 12 * 3600_000));

async function farmInfo(farmId: string) {
  const [farm] = await db.select({ settings: farms.settings, timezone: farms.timezone }).from(farms).where(eq(farms.id, farmId));
  const tz = farm?.timezone || 'Pacific/Auckland';
  return { settings: (farm?.settings ?? {}) as Record<string, any>, tz, localDay: (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d) };
}

// ===== Targets =====

export async function getTargets(farmId: string): Promise<PastureTargets | null> {
  const { settings } = await farmInfo(farmId);
  const parsed = pastureTargets.safeParse(settings.pasture);
  return parsed.success ? parsed.data : null;
}

export async function setTargets(farmId: string, input: unknown) {
  const targets = pastureTargets.parse(input);
  await db.execute(sql`UPDATE farms SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{pasture}', ${JSON.stringify(targets)}::jsonb),
    updated_at = now() WHERE id = ${farmId}`);
  return targets;
}

// ===== Paddocks, crops and stays =====

export interface Paddock { id: string; name: string; areaHa: number | null; pastureType: string }

/** The farm's paddocks, with the area of the current boundary (else the area entered) */
export async function paddockList(farmId: string): Promise<Paddock[]> {
  return rowsOf(await db.execute(sql`
    SELECT p.id, p.name, p.pasture_type AS "pastureType",
           COALESCE(b.area_ha::float, p.area::float) AS "areaHa"
    FROM pastures p
    LEFT JOIN paddock_boundaries b ON b.pasture_id = p.id AND b.valid_to IS NULL
    WHERE p.farm_id = ${farmId} AND p.deleted_at IS NULL
    ORDER BY p.paddock_number NULLS LAST, p.name`)).map(p => ({ ...p, areaHa: p.areaHa == null || Number(p.areaHa) <= 0 ? null : Number(p.areaHa) }));
}

export interface CropSpell { pastureId: string; crop: string; from: string; to: string | null }

/** When each paddock was in crop: from sowing until it went back into the rotation */
export async function cropSpells(farmId: string): Promise<CropSpell[]> {
  return rowsOf(await db.execute(sql`
    SELECT pasture_id AS "pastureId", crop, to_char(sown_on, 'YYYY-MM-DD') AS "from", to_char(returned_on, 'YYYY-MM-DD') AS "to"
    FROM paddock_crops WHERE farm_id = ${farmId} AND sown_on IS NOT NULL AND status <> 'cancelled'`));
}
/** Whether a paddock was in crop on a day */
export const inCropOn = (spells: CropSpell[], pastureId: string, day: string) =>
  spells.find(s => s.pastureId === pastureId && s.from <= day && (s.to == null || s.to > day)) ?? null;

interface StayRow {
  id: string; pastureId: string; mob: string; head: number | null; in: Date; out: Date | null;
  inDay: string; outDay: string | null; pre: number | null; post: number | null;
}

async function mobStays(farmId: string, localDay: (d: Date) => string, pastureIds?: string[]): Promise<StayRow[]> {
  const rows = rowsOf(await db.execute(sql`
    SELECT m.id, m.to_pasture_id AS "pastureId", g.name AS mob, m.head_count AS head, m.moved_at AS "in", m.left_at AS "out",
           m.pre_grazing_cover AS pre, m.post_grazing_cover AS post
    FROM pasture_movements m JOIN animal_groups g ON g.id = m.group_id
    WHERE m.farm_id = ${farmId} AND m.animal_id IS NULL AND m.group_id IS NOT NULL
      ${pastureIds ? sql`AND m.to_pasture_id IN (${sql.join(pastureIds.map(id => sql`${id}`), sql`, `)})` : sql``}
    ORDER BY m.moved_at`));
  const asDate = (v: any) => (v == null ? null : v instanceof Date ? v : new Date(String(v).replace(' ', 'T') + (String(v).endsWith('Z') ? '' : 'Z')));
  return rows.map(r => {
    const inAt = asDate(r.in)!;
    const outAt = asDate(r.out);
    return {
      id: r.id, pastureId: r.pastureId, mob: r.mob, head: r.head == null ? null : Number(r.head), in: inAt, out: outAt,
      inDay: localDay(inAt), outDay: outAt ? localDay(outAt) : null,
      pre: r.pre == null ? null : Number(r.pre), post: r.post == null ? null : Number(r.post),
    };
  });
}

/** Sets a mob stay's pre- and post-grazing covers (kg DM/ha) */
export async function setStayCovers(farmId: string, stayId: string, covers: { preGrazingCover?: number | null; postGrazingCover?: number | null }) {
  const set: Record<string, number | null> = {};
  if (covers.preGrazingCover !== undefined) set.preGrazingCover = covers.preGrazingCover;
  if (covers.postGrazingCover !== undefined) set.postGrazingCover = covers.postGrazingCover;
  if (!Object.keys(set).length) throw new LandError('Enter a pre- or post-grazing cover');
  const [row] = await db.update(pastureMovements).set(set)
    .where(and(eq(pastureMovements.id, stayId), eq(pastureMovements.farmId, farmId), isNull(pastureMovements.animalId)))
    .returning({ id: pastureMovements.id, pre: pastureMovements.preGrazingCover, post: pastureMovements.postGrazingCover });
  if (!row) throw new LandError('Grazing not found', 404);
  return row;
}

// ===== L1: growth and wedge =====

interface Reading { pastureId: string; day: string; cover: number }

/** Each paddock's walk readings up to a day, one per day (the last entered that day) */
async function readings(farmId: string, toDay: string): Promise<Map<string, Reading[]>> {
  const rows = rowsOf(await db.execute(sql`
    SELECT DISTINCT ON (pasture_id, measurement_date) pasture_id AS "pastureId", to_char(measurement_date, 'YYYY-MM-DD') AS day,
           cover_kg_dm_ha AS cover
    FROM pasture_cover_measurements
    WHERE farm_id = ${farmId} AND measurement_date <= ${toDay}
    ORDER BY pasture_id, measurement_date, created_at DESC`));
  const by = new Map<string, Reading[]>();
  for (const r of rows) {
    const list = by.get(r.pastureId) ?? [];
    list.push({ pastureId: r.pastureId, day: r.day, cover: Number(r.cover) });
    by.set(r.pastureId, list);
  }
  return by;
}

export interface GrowthRow {
  pastureId: string; paddock: string; areaHa: number | null;
  from: string; to: string; days: number; coverFrom: number; coverTo: number;
  growth: number | null;             // kg DM/ha/day
  method: 'walks' | 'pre and post covers' | null;
  grazed: boolean;                   // grazed between the two walks
  note: string | null;               // why it's left out, or how it was worked out
  stays: { id: string; mob: string; in: string; out: string | null; pre: number | null; post: number | null }[];
}

/**
 * Growth per paddock between consecutive walks in a season: the change in cover over the days
 * between. A paddock grazed in between uses the stay's pre-grazing cover (growth up to the mob
 * going in) and post-grazing cover (growth after it came out), else it's left out and flagged.
 */
export async function growthReport(farmId: string, season: string) {
  const { from, to } = seasonDays(season);
  const { localDay } = await farmInfo(farmId);
  const [paddocks, byPaddock, spells] = await Promise.all([paddockList(farmId), readings(farmId, to), cropSpells(farmId)]);
  const stays = await mobStays(farmId, localDay);
  const rows: GrowthRow[] = [];

  for (const p of paddocks) {
    const list = byPaddock.get(p.id) ?? [];
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1], b = list[i];
      if (b.day < from) continue;
      const days = daysBetween(a.day, b.day);
      const base = { pastureId: p.id, paddock: p.name, areaHa: p.areaHa, from: a.day, to: b.day, days, coverFrom: a.cover, coverTo: b.cover };
      const crop = spells.find(s => s.pastureId === p.id && s.from < b.day && (s.to == null || s.to > a.day));
      if (crop) {
        rows.push({ ...base, growth: null, method: null, grazed: false, note: `In crop (${crop.crop}): not pasture growth`, stays: [] });
        continue;
      }
      // Grazed between the walks: in before the second walk's day and out after the first's
      const between = stays.filter(s => s.pastureId === p.id && s.inDay < b.day && (s.outDay == null || s.outDay > a.day));
      const stayList = between.map(s => ({ id: s.id, mob: s.mob, in: s.inDay, out: s.outDay, pre: s.pre, post: s.post }));
      if (!between.length) {
        rows.push({ ...base, growth: r1((b.cover - a.cover) / days), method: 'walks', grazed: false, note: null, stays: [] });
        continue;
      }
      const first = between[0];
      const last = between[between.length - 1];
      if (last.outDay == null || last.outDay > b.day) {
        rows.push({ ...base, growth: null, method: null, grazed: true, note: 'Still being grazed at the second walk: left out', stays: stayList });
        continue;
      }
      let gain = 0, spanDays = 0;
      const used: string[] = [];
      if (first.pre != null && first.inDay > a.day) {
        gain += first.pre - a.cover; spanDays += daysBetween(a.day, first.inDay);
        used.push(`up to ${first.inDay} from the pre-grazing cover`);
      }
      if (last.post != null && b.day > last.outDay) {
        gain += b.cover - last.post; spanDays += daysBetween(last.outDay, b.day);
        used.push(`after ${last.outDay} from the post-grazing cover`);
      }
      if (!spanDays) {
        rows.push({ ...base, growth: null, method: null, grazed: true,
          note: 'Grazed between the walks: left out. Enter the pre- and post-grazing covers to count it.', stays: stayList });
        continue;
      }
      rows.push({ ...base, growth: r1(gain / spanDays), method: 'pre and post covers', grazed: true,
        note: `Grazed between the walks: growth ${used.join(' and ')}`, stays: stayList });
    }
  }

  // The farm's average growth for each walk: weighted by paddock area when every paddock counted has one
  const byWalk = new Map<string, GrowthRow[]>();
  for (const r of rows) if (r.growth != null) byWalk.set(r.to, [...(byWalk.get(r.to) ?? []), r]);
  const chart = Array.from(byWalk, ([day, list]) => {
    const weighted = list.every(r => r.areaHa);
    const total = weighted ? list.reduce((s, r) => s + r.areaHa!, 0) : list.length;
    const avg = list.reduce((s, r) => s + r.growth! * (weighted ? r.areaHa! : 1), 0) / total;
    return { day, growth: r1(avg), paddocks: list.length, weighting: weighted ? 'area' as const : 'paddock count' as const };
  }).sort((x, y) => x.day.localeCompare(y.day));

  return {
    season, from, to,
    rows: rows.sort((x, y) => x.to.localeCompare(y.to) || x.paddock.localeCompare(y.paddock)),
    chart,
    flagged: rows.filter(r => r.grazed).length,
    leftOut: rows.filter(r => r.growth == null).length,
  };
}

/** The farm's latest measured average growth on or before a day (kg DM/ha/day) */
export async function latestGrowth(farmId: string, day: string) {
  const report = await growthReport(farmId, seasonOfDay(day));
  let point = report.chart.filter(c => c.day <= day).pop();
  if (!point) {
    // Early in a season: the last walk of the season before
    const prev = await growthReport(farmId, seasonOfDay(addDays(seasonDays(seasonOfDay(day)).from, -1)));
    point = prev.chart.filter(c => c.day <= day).pop();
  }
  return point ?? null;
}

/**
 * The wedge: paddocks in the rotation (pasture, not in crop) sorted by their latest cover, against
 * a target line from the farmer's pre-grazing target down to the residual. A paddock's place on
 * the line is the share of the grazing area ahead of it; at the target rotation length it is
 * grazed in about that share of the rotation's days.
 */
export async function wedge(farmId: string, asOf?: string) {
  const day = asOf ?? await farmToday(farmId);
  const { localDay } = await farmInfo(farmId);
  const [targets, paddocks, byPaddock, spells, stays] = await Promise.all([
    getTargets(farmId), paddockList(farmId), readings(farmId, day), cropSpells(farmId), mobStays(farmId, (d) => localDay(d)),
  ]);
  const inCrop: { pastureId: string; paddock: string; crop: string }[] = [];
  const notPasture: { pastureId: string; paddock: string; type: string }[] = [];
  const notMeasured: { pastureId: string; paddock: string }[] = [];
  const bars: { pastureId: string; paddock: string; areaHa: number | null; cover: number; measuredOn: string; grazingNow: boolean }[] = [];
  for (const p of paddocks) {
    if (p.pastureType && p.pastureType !== 'pasture') { notPasture.push({ pastureId: p.id, paddock: p.name, type: p.pastureType }); continue; }
    const crop = inCropOn(spells, p.id, day);
    if (crop) { inCrop.push({ pastureId: p.id, paddock: p.name, crop: crop.crop }); continue; }
    const last = (byPaddock.get(p.id) ?? []).at(-1);
    if (!last) { notMeasured.push({ pastureId: p.id, paddock: p.name }); continue; }
    const grazingNow = stays.some(s => s.pastureId === p.id && s.inDay <= day && (s.outDay == null || s.outDay > day));
    bars.push({ pastureId: p.id, paddock: p.name, areaHa: p.areaHa, cover: last.cover, measuredOn: last.day, grazingNow });
  }
  bars.sort((a, b) => b.cover - a.cover || a.paddock.localeCompare(b.paddock));

  const byArea = bars.length > 0 && bars.every(b => b.areaHa);
  const total = byArea ? bars.reduce((s, b) => s + b.areaHa!, 0) : bars.length;
  let ahead = 0;
  const placed = bars.map(b => {
    const size = byArea ? b.areaHa! : 1;
    const position = total ? (ahead + size / 2) / total : 0;
    ahead += size;
    const target = targets ? Math.round(targets.preGrazingTarget - (targets.preGrazingTarget - targets.residualTarget) * position) : null;
    return {
      ...b, position: Math.round(position * 1000) / 1000, target,
      againstTarget: target == null ? null : b.cover - target,
      grazedInDays: targets ? Math.round(position * targets.rotationDays) : null,
    };
  });
  const weightedCover = bars.length
    ? Math.round(bars.reduce((s, b) => s + b.cover * (byArea ? b.areaHa! : 1), 0) / total)
    : null;
  return {
    asOf: day, targets,
    missingTargets: targets ? [] : ['pre-grazing target', 'residual', 'rotation length'],
    placedBy: byArea ? 'area' : 'paddock count',
    bars: placed,
    averageCover: weightedCover,
    // The line's average, from the farmer's own targets
    targetAverageCover: targets ? Math.round((targets.preGrazingTarget + targets.residualTarget) / 2) : null,
    grazingAreaHa: byArea ? r1(total) : null,
    inCrop, notPasture, notMeasured,
    oldestReading: bars.length ? bars.reduce((m, b) => (b.measuredOn < m ? b.measuredOn : m), bars[0].measuredOn) : null,
  };
}

// ===== L2: grazing days =====

/**
 * Days grazed and animal grazing days per paddock in a season, from mob stays: days grazed counts
 * each day with any mob in once (two mobs together don't double it); animal grazing days are
 * head × days for each stay; per hectare is that over the paddock's area.
 */
export async function grazingDaysReport(farmId: string, season: string, now = new Date()) {
  const { from, to } = seasonDays(season);
  const { localDay, tz: tzName } = await farmInfo(farmId);
  const [paddocks, stays] = await Promise.all([paddockList(farmId), mobStays(farmId, localDay)]);
  // Season bounds as instants in the farm's time zone: midnight at the start of the first and after the last day
  const tzStart = (day: string) => {
    const guess = new Date(dayDate(day));
    const shown = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' })).getTime();
    const local = new Date(guess.toLocaleString('en-US', { timeZone: tzName })).getTime();
    return new Date(guess.getTime() - (local - shown));
  };
  const start = tzStart(from).getTime();
  const end = Math.min(tzStart(addDays(to, 1)).getTime(), now.getTime());

  const rows = paddocks.map(p => {
    const clipped = stays.filter(s => s.pastureId === p.id)
      .map(s => ({ s, a: Math.max(s.in.getTime(), start), b: Math.min((s.out ?? now).getTime(), end) }))
      .filter(x => x.b > x.a);
    // Union of the stays' time, for days grazed
    const spans = clipped.map(x => [x.a, x.b] as [number, number]).sort((x, y) => x[0] - y[0]);
    let union = 0, curA = -1, curB = -1;
    for (const [a, b] of spans) {
      if (a > curB) { if (curB > curA) union += curB - curA; curA = a; curB = b; } else curB = Math.max(curB, b);
    }
    if (curB > curA) union += curB - curA;
    const known = clipped.filter(x => x.s.head != null);
    const animalDays = known.reduce((sum, x) => sum + x.s.head! * (x.b - x.a) / DAY_MS, 0);
    return {
      pastureId: p.id, paddock: p.name, areaHa: p.areaHa,
      stays: clipped.length,
      daysGrazed: r1(union / DAY_MS),
      animalGrazingDays: r1(animalDays),
      perHa: p.areaHa ? r1(animalDays / p.areaHa) : null,
      headUnknown: clipped.length - known.length,
    };
  });
  return {
    season, from, to,
    rows,
    totals: {
      daysGrazed: r1(rows.reduce((s, r) => s + r.daysGrazed, 0)),
      animalGrazingDays: r1(rows.reduce((s, r) => s + r.animalGrazingDays, 0)),
    },
    noArea: rows.filter(r => r.stays && !r.areaHa).map(r => r.paddock),
    headUnknown: rows.reduce((s, r) => s + r.headUnknown, 0),
  };
}

// ===== L4: paddock nutrients =====

const NUTRIENTS = ['syntheticN', 'effluentN', 'p', 'k', 's'] as const;
type Nutrient = typeof NUTRIENTS[number];

async function nutrientRecords(farmId: string, from: string, to: string, tz: string) {
  return db.select().from(farmRecords).where(and(
    eq(farmRecords.farmId, farmId), isNull(farmRecords.deletedAt), inArray(farmRecords.type, ['fertiliser', 'effluent']),
    sql`(${farmRecords.occurredAt} AT TIME ZONE 'UTC' AT TIME ZONE ${tz})::date BETWEEN ${from}::date AND ${to}::date`,
  ));
}

/** kg/ha of each nutrient a record put on each of its paddocks, or why it can't be worked out */
function perHectare(r: FarmRecord, paddockHa: Map<string, number>): { kgHa: Partial<Record<Nutrient, number>>; unknown: string[] } | { problem: string } {
  const d = r.details ?? {};
  const pct = (key: string) => num(d[key]);
  if (r.type === 'fertiliser') {
    if (d.analysisUnverified) return { problem: "the product's analysis isn't verified, so its nutrients aren't counted" };
    const ha = recordHectares(r, paddockHa);
    const rate = num(d.rate) ?? (() => { const kg = productKg(r, ha); return kg !== undefined && ha ? kg / ha : undefined; })();
    if (rate === undefined) return { problem: 'needs a rate, or the amount applied and the paddock areas' };
    const unknown = Array.isArray(d.nutrientsNotStated) ? d.nutrientsNotStated.map(String) : [];
    return {
      kgHa: {
        syntheticN: rate * (pct('nPercent') ?? 0) / 100,
        p: rate * (pct('pPercent') ?? 0) / 100,
        k: rate * (pct('kPercent') ?? 0) / 100,
        s: rate * (pct('sPercent') ?? 0) / 100,
      },
      unknown,
    };
  }
  // Effluent: nutrients only from an analysis entered on the record
  const ha = recordHectares(r, paddockHa);
  const m3PerHa = num(d.depthMm) !== undefined ? num(d.depthMm)! * 10 : num(d.volumeM3) !== undefined && ha ? num(d.volumeM3)! / ha : undefined;
  if (num(d.nKgPerM3) !== undefined) {
    if (m3PerHa === undefined) return { problem: 'needs the depth, or the volume and the paddock areas' };
    return { kgHa: { effluentN: m3PerHa * num(d.nKgPerM3)!, p: m3PerHa * (num(d.pKgPerM3) ?? 0), k: m3PerHa * (num(d.kKgPerM3) ?? 0) }, unknown: ['S'] };
  }
  if (pct('nPercent') !== undefined) {
    // 1 mm over 1 ha is 10 m³, about 10,000 kg
    const kgHa = m3PerHa !== undefined ? m3PerHa * 1000 : undefined;
    if (kgHa === undefined) return { problem: 'needs the depth, or the volume and the paddock areas' };
    return { kgHa: { effluentN: kgHa * pct('nPercent')! / 100, p: kgHa * (pct('pPercent') ?? 0) / 100, k: kgHa * (pct('kPercent') ?? 0) / 100 }, unknown: ['S'] };
  }
  return { problem: 'no effluent analysis entered, so its nutrients are unknown (not estimated)' };
}

function sumByPaddock(records: FarmRecord[], paddockHa: Map<string, number>) {
  const by = new Map<string, Record<Nutrient, number> & { applications: number; unknown: Set<string> }>();
  const incomplete: { id: string; title: string; date: string; reason: string }[] = [];
  const notByPaddock: { id: string; title: string; date: string }[] = [];
  for (const r of records) {
    const date = r.occurredAt.toISOString().slice(0, 10);
    if (!r.pastureIds.length) { notByPaddock.push({ id: r.id, title: r.title, date }); continue; }
    const res = perHectare(r, paddockHa);
    if ('problem' in res) { incomplete.push({ id: r.id, title: r.title, date, reason: res.problem }); continue; }
    for (const id of r.pastureIds) {
      const row = by.get(id) ?? { syntheticN: 0, effluentN: 0, p: 0, k: 0, s: 0, applications: 0, unknown: new Set<string>() };
      for (const n of NUTRIENTS) row[n] += res.kgHa[n] ?? 0;
      row.applications++;
      res.unknown.forEach(u => row.unknown.add(u));
      by.set(id, row);
    }
  }
  return { by, incomplete, notByPaddock };
}

/** NES-F nitrogen years run 1 July to 30 June: the one a season falls mostly in */
export function nitrogenYearOf(season: string) {
  const start = Number(season.slice(0, 4));
  return { from: `${start}-07-01`, to: `${start + 1}-06-30` };
}

/**
 * Nitrogen, phosphorus, potassium and sulphur applied per paddock in a season (kg/ha), from
 * fertiliser and effluent records and the analysis saved on each (from the product catalogue).
 * Synthetic N is also shown for the NES-F nitrogen year (1 July to 30 June) against the 190 cap.
 */
export async function nutrientReport(farmId: string, season: string) {
  const { from, to } = seasonDays(season);
  const nYear = nitrogenYearOf(season);
  const { tz } = await farmInfo(farmId);
  const [paddocks, records, nRecords, spells] = await Promise.all([
    paddockList(farmId), nutrientRecords(farmId, from, to, tz), nutrientRecords(farmId, nYear.from, nYear.to, tz), cropSpells(farmId),
  ]);
  const paddockHa = new Map(paddocks.map(p => [p.id, p.areaHa ?? 0]));
  const season_ = sumByPaddock(records, paddockHa);
  const year = sumByPaddock(nRecords.filter(r => r.type === 'fertiliser'), paddockHa);
  const rows = paddocks.map(p => {
    const s = season_.by.get(p.id);
    const yN = year.by.get(p.id)?.syntheticN ?? 0;
    const crop = spells.find(c => c.pastureId === p.id && c.from <= nYear.to && (c.to == null || c.to >= nYear.from));
    return {
      pastureId: p.id, paddock: p.name, areaHa: p.areaHa,
      applications: s?.applications ?? 0,
      syntheticN: r1(s?.syntheticN ?? 0), effluentN: r1(s?.effluentN ?? 0), totalN: r1((s?.syntheticN ?? 0) + (s?.effluentN ?? 0)),
      p: r1(s?.p ?? 0), k: r1(s?.k ?? 0), s: r1(s?.s ?? 0),
      notStated: s ? Array.from(s.unknown) : [],
      nitrogenYearSyntheticN: r1(yN),
      overCap: yN > SYNTHETIC_N_CAP,
      inCropThisNitrogenYear: crop ? crop.crop : null,
    };
  });
  return {
    season, from, to, nitrogenYear: nYear, capKgPerHa: SYNTHETIC_N_CAP, capSource: NES_F_SOURCE,
    rows,
    incomplete: season_.incomplete,
    notByPaddock: season_.notByPaddock,
    // Records a spreading file (R6) shows were spread patchily: still counted over the whole area
    patchy: records.filter(r => r.details?.spreadingProof?.flagged).map(r => ({
      id: r.id, title: r.title, date: r.occurredAt.toISOString().slice(0, 10),
      missedHa: Number(r.details.spreadingProof.missedHa), plannedHa: Number(r.details.spreadingProof.plannedHa),
    })),
  };
}

export function nutrientCsv(report: Awaited<ReturnType<typeof nutrientReport>>) {
  const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['Paddock', 'Area (ha)', 'Applications', 'Synthetic N (kg/ha)', 'Effluent N (kg/ha)', 'Total N (kg/ha)',
    'P (kg/ha)', 'K (kg/ha)', 'S (kg/ha)', 'Not stated in an analysis',
    `Synthetic N ${report.nitrogenYear.from} to ${report.nitrogenYear.to} (kg/ha)`, `Over the ${report.capKgPerHa} kg cap`, 'In crop that year'];
  const lines = [head, ...report.rows.map(r => [r.paddock, r.areaHa ?? '', r.applications, r.syntheticN, r.effluentN, r.totalN, r.p, r.k, r.s,
    r.notStated.join('; '), r.nitrogenYearSyntheticN, r.overCap ? 'Yes' : 'No', r.inCropThisNitrogenYear ?? ''])];
  return '﻿' + lines.map(l => l.map(esc).join(',')).join('\r\n') + '\r\n';
}

// ===== L6: feed budget =====

export async function getFeedBudgetSettings(farmId: string) {
  const { settings } = await farmInfo(farmId);
  return feedBudgetSettings.parse(settings.feedBudget ?? {});
}

export async function setFeedBudgetSettings(farmId: string, input: unknown) {
  const value = feedBudgetSettings.parse(input);
  await db.execute(sql`UPDATE farms SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{feedBudget}', ${JSON.stringify(value)}::jsonb),
    updated_at = now() WHERE id = ${farmId}`);
  return value;
}

/**
 * A weekly feed budget from a start day: demand is the register's head count in each class × the
 * intake the farmer entered; supply is pasture cover above the residual, plus growth (the latest
 * measured, L1, unless the farmer enters a week's own), plus the supplement planned to be fed.
 */
export async function feedBudget(farmId: string, input: z.input<typeof feedBudgetRequest>) {
  const req = feedBudgetRequest.parse(input);
  const [settings, targets, herd, w, measured, onHand] = await Promise.all([
    getFeedBudgetSettings(farmId), getTargets(farmId), registerByClass(farmId, req.start), wedge(farmId, req.start),
    latestGrowth(farmId, req.start), rangeSummary(farmId, new Date(2000, 0, 1), new Date(dayDate(addDays(req.start, 1)))),
  ]);

  const missing: string[] = [];
  const classes = Object.entries(herd).filter(([, head]) => head > 0).map(([stockClass, head]) => {
    const intake = settings.intakes[stockClass];
    if (intake === undefined) missing.push(`intake for ${stockClass}`);
    return { stockClass, head, intake: intake ?? null, kgDmPerDay: intake === undefined ? null : r1(head * intake) };
  });
  if (!targets) missing.push('residual (pasture targets)');
  if (w.bars.some(b => !b.areaHa)) missing.push(`area of ${w.bars.filter(b => !b.areaHa).map(b => b.paddock).join(', ')}`);

  const areaHa = w.bars.reduce((s, b) => s + (b.areaHa ?? 0), 0);
  const pastureAvailable = targets ? w.bars.reduce((s, b) => s + Math.max(0, b.cover - targets.residualTarget) * (b.areaHa ?? 0), 0) : null;
  const totalCover = w.bars.reduce((s, b) => s + b.cover * (b.areaHa ?? 0), 0);
  const demandPerDay = classes.every(c => c.kgDmPerDay != null) ? classes.reduce((s, c) => s + c.kgDmPerDay!, 0) : null;

  const supplements = onHand.feedOnHand.map(f => {
    const key = `${f.product}|${f.unit}`;
    const per = f.unit === 'kg DM' ? 1 : settings.supplementDm[key];
    return { key, product: f.product, unit: f.unit, quantity: f.quantity, kgDmPerUnit: per ?? null, kgDm: per == null ? null : Math.round(f.quantity * per) };
  });
  const supplementKgDm = supplements.reduce((s, x) => s + (x.kgDm ?? 0), 0);

  let running = pastureAvailable;
  let suppLeft = supplementKgDm;
  const weeks = [];
  for (let i = 0; i < req.weeks; i++) {
    const wFrom = addDays(req.start, i * 7);
    const growthRate = req.growth[i] ?? measured?.growth ?? null;
    const growth = growthRate == null ? null : Math.round(growthRate * areaHa * 7);
    const demand = demandPerDay == null ? null : Math.round(demandPerDay * 7);
    const fed = Math.round(req.supplementFed[i] ?? 0);
    suppLeft -= fed;
    const balance = growth == null || demand == null ? null : growth + fed - demand;
    if (running != null && balance != null) running += balance;
    weeks.push({
      week: i + 1, from: wFrom, to: addDays(wFrom, 6),
      growthRate, growthSource: req.growth[i] != null ? 'entered' : measured ? `measured to ${measured.day}` : null,
      growth, supplementFed: fed, demand, balance,
      state: balance == null ? null : balance >= 0 ? 'surplus' as const : 'deficit' as const,
      pastureAvailableAtEnd: running == null || balance == null ? null : Math.round(running),
      supplementLeft: Math.round(suppLeft),
    });
  }
  if (weeks.some(x => x.growthRate == null)) missing.push('growth: no walks measured yet, so enter each week\'s expected growth');

  return {
    start: req.start, weeks: weeks, classes, demandPerDay: demandPerDay == null ? null : r1(demandPerDay),
    grazingAreaHa: r1(areaHa), averageCover: w.averageCover, totalCoverKgDm: Math.round(totalCover),
    residual: targets?.residualTarget ?? null, pastureAvailableKgDm: pastureAvailable == null ? null : Math.round(pastureAvailable),
    measuredGrowth: measured, supplements, supplementKgDm: Math.round(supplementKgDm),
    supplementOverplanned: suppLeft < 0,
    leftOut: { inCrop: w.inCrop, notMeasured: w.notMeasured, notPasture: w.notPasture },
    missing,
  };
}
