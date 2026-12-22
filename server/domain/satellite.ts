// Satellite pasture layer (build guide X2). Finds Sentinel-2 images over the farm in the public Earth
// Search catalogue (AWS open data, no account), reads only the pixels over each paddock from the image's
// cloud-optimised GeoTIFFs, and keeps a mean NDVI per paddock per image, with the image's date, its
// cloud cover and the share of the paddock that was clear. Cover is estimated from these against the
// farm's own pasture walks (shared/satellite.ts), always labelled as an estimate, never in reports.
//
// Off for a farm until its owner turns it on: the farm's outline (as a bounding box) is sent to the
// public catalogue to find images.
import { sql } from 'drizzle-orm';
import { fromUrl } from 'geotiff';
import { db, systemDb, withFarmDb } from '../db';
import { MapError, rowsOf } from './farm-map';
import logger from '../config/logger';
import {
  CLEAR_MIN, IMAGERY_SOURCE, PAIR_DAYS, calibrate, estimateCover,
  type CalibrationPair, type SatellitePaddock, type SatelliteView,
} from '@shared/satellite';

export interface Scene {
  id: string;
  imageAt: string;
  cloudCover: number | null;
  epsg: number;
  bands: Record<'red' | 'nir' | 'scl', { href: string; transform: number[]; shape: [number, number]; scale: number; offset: number }>;
}

/** Where images come from. Tests swap in their own. */
export interface ImagerySource {
  search(bbox: [number, number, number, number], from: string, to: string): Promise<Scene[]>;
  /** Mean NDVI over the paddock's clear pixels; the polygon is in the image's projection */
  read(scene: Scene, polygon: number[][][][]): Promise<{ pixels: number; clear: number; ndvi: number | null } | null>;
}

// Sentinel-2 scene classification: vegetation, bare soil, water and unclassified count as clear;
// no data, defective, dark, cloud shadow, cloud, thin cirrus and snow don't
const CLEAR_CLASSES = new Set([4, 5, 6, 7]);

function asScene(f: any): Scene | null {
  const p = f?.properties ?? {};
  const epsg = Number(p['proj:epsg'] ?? String(p['proj:code'] ?? '').replace(/^EPSG:/, ''));
  // Earth Search removes the processing-baseline 04.00+ offset from the pixel values itself and says so
  // with earthsearch:boa_offset_applied, while the band metadata still lists the offset: apply it once
  const offsetDone = p['earthsearch:boa_offset_applied'] === true;
  const band = (key: 'red' | 'nir' | 'scl') => {
    const a = f?.assets?.[key];
    if (!a?.href || !Array.isArray(a['proj:transform']) || !Array.isArray(a['proj:shape'])) return null;
    const rb = a['raster:bands']?.[0] ?? {};
    return { href: a.href as string, transform: a['proj:transform'] as number[], shape: a['proj:shape'] as [number, number],
      scale: Number(rb.scale ?? 1), offset: offsetDone ? 0 : Number(rb.offset ?? 0) };
  };
  const red = band('red'), nir = band('nir'), scl = band('scl');
  if (!f?.id || !p.datetime || !epsg || !red || !nir || !scl) return null;
  return { id: f.id, imageAt: new Date(p.datetime).toISOString(), cloudCover: p['eo:cloud_cover'] == null ? null : Number(p['eo:cloud_cover']), epsg, bands: { red, nir, scl } };
}

function inRing(x: number, y: number, ring: number[][]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
/** A point in a MultiPolygon's coordinates (outer ring in, holes out) */
export function inPolygons(x: number, y: number, polygons: number[][][][]) {
  return polygons.some(rings => inRing(x, y, rings[0]) && !rings.slice(1).some(h => inRing(x, y, h)));
}

const tiffs = new Map<string, Promise<any>>();
function image(href: string) {
  if (!tiffs.has(href)) {
    if (tiffs.size > 30) tiffs.clear();
    tiffs.set(href, fromUrl(href).then(t => t.getImage()));
  }
  return tiffs.get(href)!;
}

/** Earth Search on AWS open data: no account, no key */
export const earthSearch: ImagerySource = {
  async search(bbox, from, to) {
    const scenes: Scene[] = [];
    const res = await fetch(`${IMAGERY_SOURCE.url}/search`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        collections: ['sentinel-2-l2a'], bbox, datetime: `${from}T00:00:00Z/${to}T23:59:59Z`, limit: 50,
        query: { 'eo:cloud_cover': { lt: 80 } }, sortby: [{ field: 'properties.datetime', direction: 'desc' }],
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`The imagery catalogue answered ${res.status}`);
    const body = await res.json() as any;
    for (const f of body.features ?? []) {
      const s = asScene(f);
      if (s) scenes.push(s);
    }
    return scenes;
  },

  async read(scene, polygons) {
    const xs = polygons.flatMap(p => p[0].map(c => c[0])), ys = polygons.flatMap(p => p[0].map(c => c[1]));
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const window = (b: Scene['bands']['red']) => {
      const [a, , c, , e, f] = b.transform; // x = c + col·a, y = f + row·e (e < 0)
      const x0 = Math.floor((minX - c) / a), x1 = Math.ceil((maxX - c) / a);
      const y0 = Math.floor((maxY - f) / e), y1 = Math.ceil((minY - f) / e);
      if (x0 < 0 || y0 < 0 || x1 > b.shape[1] || y1 > b.shape[0] || x1 <= x0 || y1 <= y0) return null;
      return [x0, y0, x1, y1] as const;
    };
    const w = window(scene.bands.red), ws = window(scene.bands.scl);
    if (!w || !ws) return null; // the paddock isn't (wholly) in this image's tile
    const [redImg, nirImg, sclImg] = await Promise.all([image(scene.bands.red.href), image(scene.bands.nir.href), image(scene.bands.scl.href)]);
    const [[red], [nir], [scl]] = await Promise.all([
      redImg.readRasters({ window: [...w] }), nirImg.readRasters({ window: [...w] }), sclImg.readRasters({ window: [...ws] }),
    ]) as any[];
    const [a, , c, , e, f] = scene.bands.red.transform;
    const [sa, , sc, , se, sf] = scene.bands.scl.transform;
    const width = w[2] - w[0], sWidth = ws[2] - ws[0];
    const r = scene.bands.red, n = scene.bands.nir;
    let pixels = 0, clear = 0, sum = 0;
    for (let row = 0; row < w[3] - w[1]; row++) {
      for (let col = 0; col < width; col++) {
        const x = c + (w[0] + col + 0.5) * a, y = f + (w[1] + row + 0.5) * e;
        if (!inPolygons(x, y, polygons)) continue;
        pixels++;
        const sCol = Math.floor((x - sc) / sa) - ws[0], sRow = Math.floor((y - sf) / se) - ws[1];
        const cls = scl[sRow * sWidth + sCol];
        const dnRed = red[row * width + col], dnNir = nir[row * width + col];
        if (!CLEAR_CLASSES.has(cls) || !dnRed || !dnNir) continue;
        const vr = dnRed * r.scale + r.offset, vn = dnNir * n.scale + n.offset;
        if (vr + vn <= 0) continue;
        clear++;
        sum += (vn - vr) / (vn + vr);
      }
    }
    return { pixels, clear, ndvi: clear ? sum / clear : null };
  },
};

let source: ImagerySource = earthSearch;
/** Tests only */
export function useImagerySource(s: ImagerySource | null) { source = s ?? earthSearch; }

export async function satelliteEnabled(farmId: string): Promise<boolean> {
  const [f] = rowsOf(await db.execute(sql`SELECT settings->>'satelliteLayer' AS on FROM farms WHERE id = ${farmId}`)) as any[];
  return f?.on === 'true';
}

export async function setSatelliteEnabled(farmId: string, on: unknown) {
  if (typeof on !== 'boolean') throw new MapError('Say whether to use satellite imagery', 400);
  await db.execute(sql`UPDATE farms SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{satelliteLayer}', ${JSON.stringify(on)}::jsonb), updated_at = now() WHERE id = ${farmId}`);
  return { enabled: on };
}

const day = (iso: string) => iso.slice(0, 10);

/**
 * Looks for images over the farm in the last `days` days that haven't been read, and reads each
 * paddock's NDVI from them. At most `maxScenes` new images per run.
 */
export async function refreshSatellite(farmId: string, opts: { days?: number; maxScenes?: number; today?: string } = {}) {
  if (!(await satelliteEnabled(farmId))) throw new MapError('Satellite imagery is off for this farm. The owner can turn it on.', 409);
  const [{ n: drawn }] = rowsOf(await db.execute(sql`
    SELECT count(*)::int AS n FROM pastures p
    JOIN paddock_boundaries b ON b.pasture_id = p.id AND b.valid_to IS NULL
    WHERE p.farm_id = ${farmId} AND p.deleted_at IS NULL`)) as any[];
  if (!drawn) throw new MapError('No paddocks are drawn on the farm map yet', 400);
  const [ext] = rowsOf(await db.execute(sql`
    SELECT ST_XMin(e) AS x0, ST_YMin(e) AS y0, ST_XMax(e) AS x1, ST_YMax(e) AS y1
    FROM (SELECT ST_Extent(b.geom::geometry) AS e FROM paddock_boundaries b JOIN pastures p ON p.id = b.pasture_id
          WHERE b.farm_id = ${farmId} AND b.valid_to IS NULL AND p.deleted_at IS NULL) x`)) as any[];
  const bbox: [number, number, number, number] = [ext.x0, ext.y0, ext.x1, ext.y1].map(Number) as any;
  const to = opts.today ?? new Date().toISOString().slice(0, 10);
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - (opts.days ?? 60) * 86_400_000).toISOString().slice(0, 10);

  const scenes = await source.search(bbox, from, to);
  const seen = new Set((rowsOf(await db.execute(sql`SELECT scene_id FROM satellite_scenes WHERE farm_id = ${farmId}`)) as any[]).map(r => r.scene_id));
  const fresh = scenes.filter(s => !seen.has(s.id)).slice(0, opts.maxScenes ?? 8);
  let readings = 0;
  for (const scene of fresh) {
    let read = 0, error: string | null = null;
    try {
      const shapes = rowsOf(await db.execute(sql`
        SELECT p.id, ST_AsGeoJSON(ST_Multi(ST_Transform(b.geom::geometry, ${scene.epsg}::int)))::json AS g
        FROM pastures p JOIN paddock_boundaries b ON b.pasture_id = p.id AND b.valid_to IS NULL
        WHERE p.farm_id = ${farmId} AND p.deleted_at IS NULL`)) as any[];
      for (const shape of shapes) {
        const r = await source.read(scene, shape.g.coordinates);
        if (!r || !r.pixels) continue;
        await db.execute(sql`
          INSERT INTO satellite_readings (pasture_id, scene_id, image_at, cloud_cover, clear_fraction, pixels, ndvi)
          VALUES (${shape.id}, ${scene.id}, ${scene.imageAt}, ${scene.cloudCover}, ${r.clear / r.pixels}, ${r.pixels},
                  ${r.ndvi == null ? null : Math.round(r.ndvi * 10_000) / 10_000})
          ON CONFLICT (pasture_id, scene_id) DO NOTHING`);
        read++;
      }
    } catch (e: any) {
      error = String(e?.message ?? e).slice(0, 500);
      logger.warn({ err: e, farmId, scene: scene.id }, 'Satellite image could not be read');
    }
    await db.execute(sql`
      INSERT INTO satellite_scenes (scene_id, image_at, cloud_cover, paddocks_read, error)
      VALUES (${scene.id}, ${scene.imageAt}, ${scene.cloudCover}, ${read}, ${error})
      ON CONFLICT (farm_id, scene_id) DO NOTHING`);
    readings += read;
  }
  return { found: scenes.length, read: fresh.length, readings, remaining: Math.max(0, scenes.filter(s => !seen.has(s.id)).length - fresh.length) };
}

/** The layer: each paddock's newest clear reading, the calibration against the walks, and the estimate */
export async function satelliteView(farmId: string): Promise<SatelliteView> {
  const enabled = await satelliteEnabled(farmId);
  const paddocks = rowsOf(await db.execute(sql`
    SELECT p.id, p.name, ST_AsGeoJSON(b.geom, 6)::json AS geometry
    FROM pastures p LEFT JOIN paddock_boundaries b ON b.pasture_id = p.id AND b.valid_to IS NULL
    WHERE p.farm_id = ${farmId} AND p.deleted_at IS NULL ORDER BY p.paddock_number NULLS LAST, p.name`)) as any[];
  const readings = rowsOf(await db.execute(sql`
    SELECT r.pasture_id, r.scene_id, r.image_at, r.cloud_cover::float AS cloud, r.clear_fraction::float AS clear, r.ndvi::float AS ndvi,
           (r.image_at AT TIME ZONE COALESCE(f.timezone, 'Pacific/Auckland'))::date::text AS day
    FROM satellite_readings r JOIN farms f ON f.id = r.farm_id
    WHERE r.farm_id = ${farmId} AND r.ndvi IS NOT NULL AND r.clear_fraction >= ${CLEAR_MIN}
    ORDER BY r.image_at DESC`)) as any[];
  const walks = rowsOf(await db.execute(sql`
    SELECT pasture_id, measurement_date::text AS day, cover_kg_dm_ha AS cover FROM pasture_cover_measurements
    WHERE farm_id = ${farmId} ORDER BY measurement_date DESC`)) as any[];
  const [last] = rowsOf(await db.execute(sql`
    SELECT scene_id, image_at, cloud_cover::float AS cloud FROM satellite_scenes WHERE farm_id = ${farmId} ORDER BY image_at DESC LIMIT 1`)) as any[];

  // Pairs: each clear reading with the same paddock's nearest walk within PAIR_DAYS days
  const name = new Map(paddocks.map(p => [p.id, p.name as string]));
  const gap = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
  const pairs: CalibrationPair[] = [];
  for (const r of readings) {
    const near = walks.filter(w => w.pasture_id === r.pasture_id && gap(w.day, r.day) <= PAIR_DAYS)
      .sort((a, b) => gap(a.day, r.day) - gap(b.day, r.day))[0];
    if (near) pairs.push({ pastureId: r.pasture_id, paddock: name.get(r.pasture_id) ?? '', imageDate: r.day, walkDate: near.day, ndvi: r.ndvi, cover: Number(near.cover) });
  }
  const calibration = calibrate(pairs);

  const out: SatellitePaddock[] = paddocks.map(p => {
    const walk = walks.find(w => w.pasture_id === p.id);
    const r = readings.find(x => x.pasture_id === p.id);
    const latest = r ? {
      imageDate: r.day, imageAt: new Date(r.image_at).toISOString(), sceneCloud: r.cloud, clearFraction: r.clear, ndvi: r.ndvi,
      estimate: calibration.ok ? estimateCover(calibration.calibration, r.ndvi) : null,
    } : null;
    return {
      pastureId: p.id, name: p.name, geometry: p.geometry ?? null,
      lastWalk: walk ? { date: walk.day, cover: Number(walk.cover) } : null,
      latest, fillsGap: !!latest && (!walk || latest.imageDate > walk.day),
    };
  });
  return {
    enabled, source: IMAGERY_SOURCE,
    lastImage: last ? { sceneId: last.scene_id, imageAt: new Date(last.image_at).toISOString(), cloudCover: last.cloud } : null,
    calibration, pairs, paddocks: out,
  };
}

let lastRun = 0;
/** Daily: new images for farms that have the layer on */
export async function runSatelliteRefresh() {
  if (Date.now() - lastRun < 24 * 3600_000) return;
  lastRun = Date.now();
  const farms = rowsOf(await systemDb.execute(sql`SELECT id FROM farms WHERE settings->>'satelliteLayer' = 'true'`)) as any[];
  for (const f of farms) {
    try {
      await withFarmDb(f.id, () => refreshSatellite(f.id, { days: 14 }));
    } catch (error) {
      logger.warn({ err: error, farmId: f.id }, 'Satellite refresh failed');
    }
  }
}
