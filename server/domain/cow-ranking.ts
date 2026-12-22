// Performance and cull ranking (build guide X4): reads each cow's records for a season, and keeps the
// farmer's weightings and each season's saved keep and cull list. The scoring is in shared/cow-ranking.
import { sql } from 'drizzle-orm';
import { db } from '../db';
import { MapError, rowsOf } from './farm-map';
import { balanceDateOf, farmToday } from './stock';
import { seasonFor } from '@shared/stock';
import {
  DEFAULT_CULL_PERCENT, DEFAULT_WEIGHTS, rankCows, validWeights,
  type CowRecords, type RankingView, type RankWeights, type SavedEntry,
} from '@shared/cow-ranking';

const num = (v: unknown) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

export async function seasonOfDay(farmId: string, day?: string) {
  const [today, balanceDate] = await Promise.all([farmToday(farmId), balanceDateOf(farmId)]);
  if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new MapError('Give the season as a date, YYYY-MM-DD', 400);
  return seasonFor(day ?? today, balanceDate);
}

/**
 * The cows in the milking herd (active females that have calved, been herd tested or had a lactation)
 * and what their records say for the season.
 */
export async function cowRecords(farmId: string, season: { startsOn: string; endsOn: string }): Promise<CowRecords[]> {
  const { startsOn: from, endsOn: to } = season;
  const rows = rowsOf(await db.execute(sql`
    WITH cows AS (
      SELECT a.id, COALESCE(NULLIF(a.visual_id, ''), NULLIF(a.name, ''), NULLIF(a.lifetime_id, ''), left(a.id::text, 8)) AS tag,
             a.date_of_birth, a.year_born, a.breeding_values
      FROM animals a
      WHERE a.farm_id = ${farmId} AND a.status = 'active' AND a.sex = 'female'
        AND (EXISTS (SELECT 1 FROM calving_records c WHERE c.dam_id = a.id)
          OR EXISTS (SELECT 1 FROM herd_test_results h WHERE h.animal_id = a.id)
          OR EXISTS (SELECT 1 FROM lactation_records l WHERE l.animal_id = a.id))
    ),
    tests AS (
      SELECT animal_id, avg(milk_solids_kg) AS ms, avg(scc) AS scc, count(*) AS n
      FROM herd_test_results WHERE farm_id = ${farmId} AND test_date BETWEEN ${from}::date AND ${to}::date
      GROUP BY animal_id
    ),
    cases AS (
      -- New cases only: a retreatment is the same case
      SELECT t.animal_id,
        count(*) FILTER (WHERE COALESCE(c.code, c2.code) IN ('MB', 'MC', 'MK')) AS mastitis,
        count(*) FILTER (WHERE COALESCE(c.category, c2.category) = 'Lameness') AS lameness
      FROM animal_treatments t
      LEFT JOIN conditions c ON c.id = t.condition_id
      LEFT JOIN LATERAL (
        SELECT code, category FROM conditions x
        WHERE t.condition_id IS NULL AND x.name = t.condition AND (x.farm_id IS NULL OR x.farm_id = ${farmId})
        ORDER BY x.farm_id NULLS LAST LIMIT 1
      ) c2 ON true
      WHERE t.farm_id = ${farmId} AND t.deleted_at IS NULL AND t.retreatment_of IS NULL
        AND left(t.date_time, 10) BETWEEN ${from} AND ${to}
      GROUP BY t.animal_id
    ),
    calved AS (
      SELECT dam_id AS animal_id, min(calving_date) AS calved_on
      FROM calving_records WHERE farm_id = ${farmId} AND calving_date BETWEEN ${from}::date AND ${to}::date
      GROUP BY dam_id
    ),
    held AS (
      -- The mating she held to: the first one this season confirmed or tested in calf
      SELECT animal_id, min(breeding_date) AS held_on
      FROM breeding_records
      WHERE farm_id = ${farmId} AND breeding_date BETWEEN ${from}::date AND ${to}::date
        AND (conception_confirmed OR pregnancy_result = 'pregnant')
      GROUP BY animal_id
    ),
    empty AS (
      SELECT animal_id FROM breeding_records
      WHERE farm_id = ${farmId} AND pregnancy_result = 'not_pregnant'
        AND COALESCE(pregnancy_check_date, breeding_date) BETWEEN ${from}::date AND ${to}::date
      GROUP BY animal_id
    )
    SELECT cows.id, cows.tag, cows.date_of_birth, cows.year_born, cows.breeding_values->>'bw' AS bw,
           tests.ms, tests.scc, COALESCE(tests.n, 0)::int AS n,
           COALESCE(cases.mastitis, 0)::int AS mastitis, COALESCE(cases.lameness, 0)::int AS lameness,
           (held.held_on - calved.calved_on)::int AS days_to_conception,
           (held.animal_id IS NULL AND empty.animal_id IS NOT NULL) AS is_empty
    FROM cows
    LEFT JOIN tests ON tests.animal_id = cows.id
    LEFT JOIN cases ON cases.animal_id = cows.id
    LEFT JOIN calved ON calved.animal_id = cows.id
    LEFT JOIN held ON held.animal_id = cows.id
    LEFT JOIN empty ON empty.animal_id = cows.id
  `)) as any[];

  const endYear = Number(to.slice(0, 4));
  return rows.map(r => {
    const dob = typeof r.date_of_birth === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.date_of_birth) ? r.date_of_birth.slice(0, 10) : null;
    // Whole years at the season's end, from the birth date (or the year born)
    let age: number | null = null;
    if (dob) age = endYear - Number(dob.slice(0, 4)) - (dob.slice(5) > to.slice(5) ? 1 : 0);
    else if (num(r.year_born)) age = endYear - Number(r.year_born);
    const days = num(r.days_to_conception);
    return {
      animalId: r.id, tag: String(r.tag),
      milkSolids: num(r.ms), herdTests: Number(r.n), scc: num(r.scc),
      mastitis: Number(r.mastitis), lameness: Number(r.lameness),
      daysToConception: days != null && days >= 0 ? days : null,
      empty: !!r.is_empty,
      age: age != null && age >= 0 ? age : null,
      breedingWorth: num(r.bw),
    } satisfies CowRecords;
  });
}

async function settingsOf(farmId: string): Promise<{ weights: RankWeights; cullPercent: number }> {
  const [s] = rowsOf(await db.execute(sql`SELECT weights, cull_percent FROM cow_ranking_settings WHERE farm_id = ${farmId}`)) as any[];
  return { weights: validWeights(s?.weights) ?? DEFAULT_WEIGHTS, cullPercent: s ? Number(s.cull_percent) : DEFAULT_CULL_PERCENT };
}

export async function rankingView(farmId: string, day?: string): Promise<RankingView> {
  const season = await seasonOfDay(farmId, day);
  const [cows, settings, saved] = await Promise.all([
    cowRecords(farmId, season),
    settingsOf(farmId),
    db.execute(sql`
      SELECT l.weights, l.cull_percent, l.entries, l.saved_at, u.name AS saved_by
      FROM cow_ranking_lists l LEFT JOIN users u ON u.id = l.saved_by
      WHERE l.farm_id = ${farmId} AND l.season_starts_on = ${season.startsOn}::date`).then(rowsOf),
  ]);
  const s = saved[0] as any;
  return {
    season, ...settings, cows,
    saved: s ? {
      savedAt: new Date(s.saved_at).toISOString(), savedBy: s.saved_by ?? null,
      weights: validWeights(s.weights) ?? DEFAULT_WEIGHTS, cullPercent: Number(s.cull_percent), entries: s.entries as SavedEntry[],
    } : null,
  };
}

function checkSettings(input: { weights: unknown; cullPercent: unknown }) {
  const weights = validWeights(input.weights);
  if (!weights) throw new MapError('Each weighting must be a number from 0 to 10', 400);
  const cullPercent = Number(input.cullPercent);
  if (!Number.isInteger(cullPercent) || cullPercent < 0 || cullPercent > 100) throw new MapError('The cull share must be a whole per cent from 0 to 100', 400);
  if (!Object.values(weights).some(w => w > 0)) throw new MapError('Weight at least one thing', 400);
  return { weights, cullPercent };
}

export async function saveSettings(farmId: string, userId: string, input: { weights: unknown; cullPercent: unknown }) {
  const { weights, cullPercent } = checkSettings(input);
  await db.execute(sql`
    INSERT INTO cow_ranking_settings (farm_id, weights, cull_percent, updated_by, updated_at)
    VALUES (${farmId}, ${JSON.stringify(weights)}::jsonb, ${cullPercent}, ${userId}, now())
    ON CONFLICT (farm_id) DO UPDATE SET weights = EXCLUDED.weights, cull_percent = EXCLUDED.cull_percent,
      updated_by = EXCLUDED.updated_by, updated_at = now()`);
  return { weights, cullPercent };
}

/**
 * Saves the season's keep and cull list: the ranking worked out again on the server from the records,
 * with the cows the farmer moved by hand. Saving again replaces it.
 */
export async function saveList(farmId: string, userId: string, input: { day?: string; weights: unknown; cullPercent: unknown; moved?: unknown }) {
  const { weights, cullPercent } = checkSettings(input);
  const season = await seasonOfDay(farmId, input.day);
  const ranked = rankCows(await cowRecords(farmId, season), weights, cullPercent);
  if (!ranked.length) throw new MapError('There are no cows with records to rank this season', 400);
  const moved = (input.moved && typeof input.moved === 'object' ? input.moved : {}) as Record<string, unknown>;
  const entries: SavedEntry[] = ranked.map(r => {
    const hand = moved[r.animalId] === 'keep' || moved[r.animalId] === 'cull' ? (moved[r.animalId] as 'keep' | 'cull') : null;
    return {
      animalId: r.animalId, tag: r.tag, rank: r.rank, score: r.score, why: r.why,
      list: hand ?? r.list, changedByHand: !!hand && hand !== r.list,
    };
  });
  await saveSettings(farmId, userId, { weights, cullPercent });
  await db.execute(sql`
    INSERT INTO cow_ranking_lists (farm_id, season_starts_on, season_ends_on, weights, cull_percent, entries, saved_by, saved_at)
    VALUES (${farmId}, ${season.startsOn}::date, ${season.endsOn}::date, ${JSON.stringify(weights)}::jsonb, ${cullPercent},
            ${JSON.stringify(entries)}::jsonb, ${userId}, now())
    ON CONFLICT (farm_id, season_starts_on) DO UPDATE SET weights = EXCLUDED.weights, cull_percent = EXCLUDED.cull_percent,
      entries = EXCLUDED.entries, saved_by = EXCLUDED.saved_by, saved_at = now(), season_ends_on = EXCLUDED.season_ends_on`);
  return { season, entries };
}
