// Satellite pasture layer (build guide X2): the calibration from a paddock's vegetation index (NDVI,
// from Sentinel-2) to pasture cover, fitted to the farm's own pasture walks. Always an estimate: it
// fills gaps between walks and never replaces them, and is never used in reports.

/** A reading counts only when at least this share of the paddock's pixels were clear */
export const CLEAR_MIN = 0.8;
/** A walk and an image pair up when they're at most this many days apart */
export const PAIR_DAYS = 3;
/** Pairs needed before an estimate is shown */
export const MIN_PAIRS = 6;

export interface CalibrationPair { pastureId: string; paddock: string; imageDate: string; walkDate: string; ndvi: number; cover: number }

export interface Calibration {
  pairs: number;
  /** cover ≈ intercept + slope × NDVI, kg DM/ha */
  intercept: number;
  slope: number;
  /** Leave-one-out error against the walks: each pair predicted from a fit to the others */
  meanAbsError: number;
  rootMeanSquareError: number;
  meanCover: number;
}

export type CalibrationResult =
  | { ok: true; calibration: Calibration }
  | { ok: false; pairs: number; reason: string };

function fit(points: { x: number; y: number }[]) {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  const sxx = points.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  const sxy = points.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0);
  const slope = sxx > 0 ? sxy / sxx : 0;
  return { slope, intercept: my - slope * mx, sxx };
}

/** Least-squares line through the pairs, with its leave-one-out error; null reasons when it can't be used */
export function calibrate(pairs: CalibrationPair[]): CalibrationResult {
  if (pairs.length < MIN_PAIRS) {
    return { ok: false, pairs: pairs.length, reason: `Needs ${MIN_PAIRS} pasture walks within ${PAIR_DAYS} days of a clear image; there are ${pairs.length}.` };
  }
  const points = pairs.map(p => ({ x: p.ndvi, y: p.cover }));
  const all = fit(points);
  if (all.sxx < 1e-6) return { ok: false, pairs: pairs.length, reason: 'The paired images show too little spread in NDVI to fit.' };
  if (all.slope <= 0) {
    return { ok: false, pairs: pairs.length, reason: 'On this farm, cover from the walks doesn\u2019t rise with NDVI yet, so no estimate is shown.' };
  }
  const errors = points.map((p, i) => {
    const rest = fit(points.filter((_, j) => j !== i));
    return p.y - (rest.intercept + rest.slope * p.x);
  });
  const mae = errors.reduce((s, e) => s + Math.abs(e), 0) / errors.length;
  const rmse = Math.sqrt(errors.reduce((s, e) => s + e * e, 0) / errors.length);
  return {
    ok: true,
    calibration: {
      pairs: pairs.length, intercept: all.intercept, slope: all.slope,
      meanAbsError: Math.round(mae), rootMeanSquareError: Math.round(rmse),
      meanCover: Math.round(points.reduce((s, p) => s + p.y, 0) / points.length),
    },
  };
}

/** The estimated cover for an NDVI, to the nearest 10 kg DM/ha, never below 0 */
export function estimateCover(c: Calibration, ndvi: number): number {
  return Math.max(0, Math.round((c.intercept + c.slope * ndvi) / 10) * 10);
}

export interface SatellitePaddock {
  pastureId: string;
  name: string;
  geometry: unknown | null;
  lastWalk: { date: string; cover: number } | null;
  /** The newest reading with enough clear pixels */
  latest: { imageDate: string; imageAt: string; sceneCloud: number | null; clearFraction: number; ndvi: number; estimate: number | null } | null;
  /** The image is newer than the last walk: the estimate fills the gap */
  fillsGap: boolean;
}

export interface SatelliteView {
  enabled: boolean;
  source: { name: string; url: string; licence: string };
  lastImage: { sceneId: string; imageAt: string; cloudCover: number | null } | null;
  calibration: CalibrationResult;
  pairs: CalibrationPair[];
  paddocks: SatellitePaddock[];
}

export const IMAGERY_SOURCE = {
  name: 'Copernicus Sentinel-2 (level 2A), from the Earth Search catalogue on AWS open data',
  url: 'https://earth-search.aws.element84.com/v1',
  licence: 'Contains modified Copernicus Sentinel data',
};
