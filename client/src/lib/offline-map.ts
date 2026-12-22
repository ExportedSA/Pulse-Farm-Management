// Farm map with no signal (build guide R1). The service worker (public/sw.js) keeps the map's
// records (paddocks, hazards, assets) from the last visit online, and LINZ aerial tiles in the
// cache below. This file fills that cache for the whole farm in one go.
//
// Only LINZ tiles are kept: LINZ Basemaps are licensed CC BY 4.0, which allows copies as long as
// the credit shows (LINZ, "Attributing LINZ Basemaps data"). Google's Map Tiles terms forbid
// pre-fetching or storing tiles, and Esri's terms weren't checked, so those stay online-only.

import { BASEMAPS } from "@/lib/farm-map";

export const MAP_TILE_CACHE = "pulse-map-tiles-v1"; // must match public/sw.js
export const OFFLINE_MIN_ZOOM = 12;
export const OFFLINE_MAX_ZOOM = 18;
/** At most this many tiles for one farm (about 20 KB each, so roughly 80 MB) */
export const OFFLINE_TILE_LIMIT = 4000;

export type Bounds = [number, number, number, number]; // west, south, east, north
export type Tile = { z: number; x: number; y: number };
export type OfflineRecord = { savedAt: string; tiles: number; minZoom: number; maxZoom: number; bounds: Bounds };

/** Web Mercator tile holding a point (the scheme LINZ's WebMercatorQuad uses) */
export function tileOf(lng: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const rad = (clampedLat * Math.PI) / 180;
  const x = Math.floor(((lng + 180) / 360) * n);
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return { x: Math.min(n - 1, Math.max(0, x)), y: Math.min(n - 1, Math.max(0, y)) };
}

/** Every tile covering the box at each zoom, plus a small margin (a 150 m-ish ring round the farm) */
export function tilesFor(bounds: Bounds, minZoom: number, maxZoom: number): Tile[] {
  const pad = 0.0015;
  const [w, s, e, n] = [bounds[0] - pad, bounds[1] - pad, bounds[2] + pad, bounds[3] + pad];
  const tiles: Tile[] = [];
  for (let z = minZoom; z <= maxZoom; z++) {
    const a = tileOf(w, n, z);
    const b = tileOf(e, s, z);
    for (let x = a.x; x <= b.x; x++) for (let y = a.y; y <= b.y; y++) tiles.push({ z, x, y });
  }
  return tiles;
}

/**
 * The tiles to keep: zoom 12 to 18, dropping the closest zooms first if a big farm would go past
 * the limit. Null when even zoom 12 alone is too many (not a single farm).
 */
export function offlinePlan(bounds: Bounds): { tiles: Tile[]; maxZoom: number } | null {
  for (let maxZoom = OFFLINE_MAX_ZOOM; maxZoom >= OFFLINE_MIN_ZOOM + 2; maxZoom--) {
    const tiles = tilesFor(bounds, OFFLINE_MIN_ZOOM, maxZoom);
    if (tiles.length <= OFFLINE_TILE_LIMIT) return { tiles, maxZoom };
  }
  return null;
}

export function linzUrl(t: Tile): string | null {
  const linz = BASEMAPS.find(b => b.key === "linz");
  if (!linz?.available || !linz.url) return null;
  return linz.url.replace("{z}", String(t.z)).replace("{x}", String(t.x)).replace("{y}", String(t.y));
}

const recordKey = (farmId: string) => `pulse.offline-map.${farmId}`;

export function offlineRecord(farmId: string | undefined): OfflineRecord | null {
  if (!farmId) return null;
  try { return JSON.parse(localStorage.getItem(recordKey(farmId)) ?? "null"); } catch { return null; }
}

/**
 * Fetch and keep every tile for the farm. Tiles already kept are skipped, so running it again
 * after an interruption only fetches what's missing. Reports progress as (done, total).
 */
export async function keepForOffline(
  farmId: string, bounds: Bounds, onProgress: (done: number, total: number) => void, signal?: AbortSignal,
): Promise<{ kept: number; failed: number; maxZoom: number }> {
  if (!("caches" in window)) throw new Error("This browser can't keep files for offline use");
  const plan = offlinePlan(bounds);
  if (!plan) throw new Error("The farm is too big to keep at this detail");
  const urls = plan.tiles.map(linzUrl).filter((u): u is string => !!u);
  if (urls.length === 0) throw new Error("LINZ aerial needs a LINZ Basemaps key first");
  // Ask the phone not to clear these when storage runs low (it may still say no)
  await navigator.storage?.persist?.().catch(() => false);
  const cache = await caches.open(MAP_TILE_CACHE);
  let done = 0, failed = 0, next = 0;
  const worker = async () => {
    while (next < urls.length) {
      if (signal?.aborted) return;
      const url = urls[next++];
      try {
        if (!(await cache.match(url))) {
          const res = await fetch(url, { mode: "cors", credentials: "omit", signal });
          if (res.ok) await cache.put(url, res); else failed++;
        }
      } catch { if (!signal?.aborted) failed++; }
      onProgress(++done, urls.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  if (signal?.aborted) throw new Error("Stopped");
  const record: OfflineRecord = { savedAt: new Date().toISOString(), tiles: urls.length - failed, minZoom: OFFLINE_MIN_ZOOM, maxZoom: plan.maxZoom, bounds };
  localStorage.setItem(recordKey(farmId), JSON.stringify(record));
  return { kept: urls.length - failed, failed, maxZoom: plan.maxZoom };
}

/** Remove this farm's kept map photos from this phone (other farms' stay) */
export async function forgetOfflineMap(farmId: string) {
  const record = offlineRecord(farmId);
  localStorage.removeItem(recordKey(farmId));
  if (!record || !("caches" in window)) return;
  const cache = await caches.open(MAP_TILE_CACHE);
  for (const t of tilesFor(record.bounds, record.minZoom, record.maxZoom)) {
    const url = linzUrl(t);
    if (url) await cache.delete(url);
  }
}
