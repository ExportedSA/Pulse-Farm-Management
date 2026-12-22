// Performance and cull ranking (build guide X4). Each cow is ranked from her own records only: herd
// tests, treatments (MINDA's mastitis codes and Lameness group), mating and pregnancy checks, age,
// and LIC's Breeding Worth once imported. Each factor turns into points (0 to 100) by where she sits
// in the herd on it; her score is the farmer-weighted average of the factors she has a record for.
// The same function runs on the page (so the order changes as the weightings move) and on the
// server (when a season's keep and cull list is saved).

export const RANK_FACTORS = [
  { key: 'milkSolids', label: 'Milk solids', short: 'milk solids', better: 'higher', help: 'Average kg milk solids a day across her herd tests this season' },
  { key: 'scc', label: 'Somatic cell count (SCC)', short: 'SCC', better: 'lower', help: 'Average SCC (000 cells/ml) across her herd tests this season' },
  { key: 'mastitis', label: 'Mastitis cases', short: 'mastitis', better: 'lower', help: 'Treatments this season for MINDA mastitis (MB, MC, MK), not counting retreatments' },
  { key: 'lameness', label: 'Lameness cases', short: 'lameness', better: 'lower', help: "Treatments this season for a condition in MINDA's Lameness group, not counting retreatments" },
  { key: 'reproduction', label: 'Reproduction', short: 'reproduction', better: 'lower', help: 'Days from calving to the mating she held to; an empty cow ranks below every cow in calf' },
  { key: 'age', label: 'Age', short: 'age', better: 'lower', help: 'Age in years at the end of the season (older ranks lower)' },
  { key: 'breedingWorth', label: 'Breeding Worth (BW)', short: 'BW', better: 'higher', help: "LIC's Breeding Worth, once imported" },
] as const;

export type RankFactor = typeof RANK_FACTORS[number]['key'];
export type RankWeights = Record<RankFactor, number>;

/** Every factor counts the same until the farmer changes it (0 leaves a factor out) */
export const DEFAULT_WEIGHTS: RankWeights = {
  milkSolids: 5, scc: 5, mastitis: 5, lameness: 5, reproduction: 5, age: 5, breedingWorth: 5,
};
export const DEFAULT_CULL_PERCENT = 10;
export const MAX_WEIGHT = 10;

/** What the records say about one cow; null means no record this season */
export interface CowRecords {
  animalId: string;
  tag: string;
  milkSolids: number | null;      // kg MS a day, average of herd tests
  herdTests: number;
  scc: number | null;             // 000 cells/ml, average of herd tests
  mastitis: number;               // cases
  lameness: number;               // cases
  daysToConception: number | null;
  empty: boolean;                 // pregnancy-tested empty with no later positive this season
  age: number | null;             // years at the season's end
  breedingWorth: number | null;
}

export interface FactorResult {
  factor: RankFactor;
  value: string;        // what her record says
  herd: string;         // the herd's average, for comparison
  points: number | null; // 0 to 100, null when she has no record for it
  weight: number;
}

export interface RankedCow {
  animalId: string;
  tag: string;
  rank: number;
  score: number;        // 0 to 100
  list: 'keep' | 'cull';
  factors: FactorResult[];
  why: string;          // her place in a sentence
  counted: number;      // factors her score is based on
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// The value used to place a cow on a factor (bigger is not always better: see `better`)
function measure(c: CowRecords, f: RankFactor): number | null {
  switch (f) {
    case 'milkSolids': return c.milkSolids;
    case 'scc': return c.scc;
    case 'mastitis': return c.mastitis;
    case 'lameness': return c.lameness;
    case 'reproduction': return c.empty ? Number.POSITIVE_INFINITY : c.daysToConception;
    case 'age': return c.age;
    case 'breedingWorth': return c.breedingWorth;
  }
}

function describe(c: CowRecords, f: RankFactor): string {
  switch (f) {
    case 'milkSolids': return c.milkSolids == null ? 'No herd test' : `${round1(c.milkSolids)} kg/day (${c.herdTests} test${c.herdTests === 1 ? '' : 's'})`;
    case 'scc': return c.scc == null ? 'No herd test' : `${Math.round(c.scc)}`;
    case 'mastitis': return `${c.mastitis} case${c.mastitis === 1 ? '' : 's'}`;
    case 'lameness': return `${c.lameness} case${c.lameness === 1 ? '' : 's'}`;
    case 'reproduction': return c.empty ? 'Empty' : c.daysToConception == null ? 'No mating result' : `In calf, ${c.daysToConception} days from calving`;
    case 'age': return c.age == null ? 'No birth date' : `${c.age} years`;
    case 'breedingWorth': return c.breedingWorth == null ? 'Not imported' : `${round1(c.breedingWorth)}`;
  }
}

function herdAverage(cows: CowRecords[], f: RankFactor): string {
  if (f === 'reproduction') {
    const tested = cows.filter(c => c.empty || c.daysToConception != null);
    if (!tested.length) return 'No results';
    const empties = tested.filter(c => c.empty).length;
    const days = avg(tested.filter(c => !c.empty).map(c => c.daysToConception!));
    return `${days == null ? '' : `${Math.round(days)} days; `}${empties} empty of ${tested.length}`;
  }
  const values = cows.map(c => measure(c, f)).filter((v): v is number => v != null);
  const a = avg(values);
  if (a == null) return 'No records';
  if (f === 'mastitis' || f === 'lameness') return `${round1(a)} cases`;
  if (f === 'milkSolids') return `${round1(a)} kg/day`;
  if (f === 'age') return `${round1(a)} years`;
  return f === 'scc' ? `${Math.round(a)}` : `${round1(a)}`;
}

/**
 * Points for each cow on one factor: the share of the other cows with a record that she beats,
 * ties counting half. 100 is the best in the herd, 0 the worst; a lone cow gets 50.
 */
function pointsFor(cows: CowRecords[], f: RankFactor, better: 'higher' | 'lower'): Map<string, number> {
  const placed = cows.map(c => ({ id: c.animalId, v: measure(c, f) })).filter((x): x is { id: string; v: number } => x.v != null);
  const out = new Map<string, number>();
  for (const me of placed) {
    if (placed.length === 1) { out.set(me.id, 50); continue; }
    let beats = 0;
    for (const other of placed) {
      if (other.id === me.id) continue;
      if (other.v === me.v) beats += 0.5;
      else if (better === 'higher' ? me.v > other.v : me.v < other.v) beats += 1;
    }
    out.set(me.id, Math.round((100 * beats) / (placed.length - 1)));
  }
  return out;
}

const short = (f: RankFactor) => RANK_FACTORS.find(x => x.key === f)!.short;

/** Ranks the herd: best first, the bottom `cullPercent` per cent on the cull list */
export function rankCows(cows: CowRecords[], weights: RankWeights, cullPercent: number): RankedCow[] {
  const points = new Map(RANK_FACTORS.map(f => [f.key, pointsFor(cows, f.key, f.better)] as const));
  const scored = cows.map(c => {
    const factors: FactorResult[] = RANK_FACTORS.map(f => ({
      factor: f.key, value: describe(c, f.key), herd: herdAverage(cows, f.key),
      points: points.get(f.key)!.get(c.animalId) ?? null, weight: Math.max(0, weights[f.key] ?? 0),
    }));
    const counted = factors.filter(x => x.points != null && x.weight > 0);
    const total = counted.reduce((s, x) => s + x.weight, 0);
    const score = total ? counted.reduce((s, x) => s + x.weight * x.points!, 0) / total : 0;
    return { c, factors, counted, score: Math.round(score * 10) / 10 };
  });
  // Best first; equal scores in tag order so the list doesn't shuffle
  scored.sort((a, b) => b.score - a.score || a.c.tag.localeCompare(b.c.tag, undefined, { numeric: true }));
  const cullCount = Math.round((cows.length * Math.min(100, Math.max(0, cullPercent))) / 100);
  return scored.map((s, i) => {
    // Every weighted factor where she's clearly above or below the herd explains her place
    const strong = s.counted.filter(x => x.points! >= 60).sort((a, b) => b.points! - a.points!);
    const weak = s.counted.filter(x => x.points! <= 40).sort((a, b) => a.points! - b.points!);
    const say = (x: FactorResult) => `${short(x.factor)}: ${x.value.charAt(0).toLowerCase()}${x.value.slice(1)} (herd ${x.herd})`;
    const join = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0]);
    const parts: string[] = [];
    if (strong.length) parts.push(`stronger on ${join(strong.map(say))}`);
    if (weak.length) parts.push(`weaker on ${join(weak.map(say))}`);
    const why = s.counted.length
      ? `${i + 1} of ${cows.length}${parts.length ? `: ${parts.join('; ')}` : ': close to the herd on everything weighted'}.`
      : `${i + 1} of ${cows.length}: no weighted records this season.`;
    return {
      animalId: s.c.animalId, tag: s.c.tag, rank: i + 1, score: s.score,
      list: i >= cows.length - cullCount ? 'cull' : 'keep',
      factors: s.factors, why, counted: s.counted.length,
    } satisfies RankedCow;
  });
}

export function validWeights(input: unknown): RankWeights | null {
  if (!input || typeof input !== 'object') return null;
  const out = {} as RankWeights;
  for (const f of RANK_FACTORS) {
    const v = (input as Record<string, unknown>)[f.key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX_WEIGHT) return null;
    out[f.key] = v;
  }
  return out;
}

export interface RankingView {
  season: { startsOn: string; endsOn: string };
  weights: RankWeights;
  cullPercent: number;
  cows: CowRecords[];
  saved: { savedAt: string; savedBy: string | null; weights: RankWeights; cullPercent: number; entries: SavedEntry[] } | null;
}

export interface SavedEntry { animalId: string; tag: string; rank: number; score: number; list: 'keep' | 'cull'; changedByHand: boolean; why: string }
