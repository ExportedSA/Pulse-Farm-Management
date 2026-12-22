// Farm map: data from /api/farm-map, basemaps, and reading/writing KML, KMZ and GeoJSON files
import { parseMapFile, type ImportItem, type MapFile, type ShapeStyle } from "./map-import";
import JSZip from "jszip";

export interface LayerStyle { color: string; fillColor: string; fillOpacity: number; weight: number; dashArray: string | null }
export interface MapLayer { id: string; key: string; name: string; kind: "system" | "custom"; sortOrder: number; visible: boolean; locked: boolean; style: LayerStyle }
export interface MapPaddock {
  id: string; name: string; paddockNumber: number | null; recordedAreaHa: number | null; status: string | null;
  boundaryId: string | null; areaHa: number | null; boundaryFrom: string | null; geometry: GeoJSON.MultiPolygon | null; versions: number;
  // Its own colours on the map (e.g. as drawn in Google My Maps); null uses the paddocks layer's
  mapStyle: ShapeStyle | null;
}
export interface MapFeature {
  id: string; layerId: string; kind: "point" | "line" | "polygon" | "circle"; name: string | null; notes: string | null;
  // Set for farm assets (trough, gate, bore, ...), see @shared/map-assets
  assetType?: string | null;
  properties: Record<string, any>; radiusM: number | null; version: number; updatedAt: string;
  geometry: GeoJSON.Geometry; areaHa: number | null; lengthM: number | null;
}
export interface MapView { id: string; name: string; lat: number; lng: number; zoom: number; basemap: string; layers: Record<string, boolean>; createdAt: string }
export interface Exclusion {
  id: string; name: string; reason: string | null; activities: string[]; sourceKind: "area" | "around" | "edge";
  featureId: string | null; pastureId: string | null; bufferM: number; permanent: boolean; startsOn: string | null; endsOn: string | null;
  requirementSource: string | null; confirmedBy: string | null; confirmedOn: string | null; version: number;
  geometry: GeoJSON.MultiPolygon; areaHa: number; status: "active" | "upcoming" | "ended";
}
export interface PlanSummary { id: string; name: string; activity: string; status: "draft" | "approved" | "cancelled"; plannedOn: string | null; approvedAt: string | null; zones: number }
export interface RateZone {
  id: string; pastureId: string | null; name: string | null; productName: string | null; productId: string | null;
  rate: number | null; rateUnit: string; grossHa: number | null; excludedHa: number | null; netHa: number | null;
  quantity: number | null; quantityUnit: string | null; sortOrder: number; geometry: GeoJSON.MultiPolygon;
}
export interface RatePlan {
  id: string; name: string; activity: string; status: PlanSummary["status"]; plannedOn: string | null; pastureIds: string[];
  notes: string | null; approvedAt: string | null; snapshot: any; zones: RateZone[];
  totals: { product: string; unit: string; quantity: number; netHa: number }[];
  check: null | {
    overlaps: { zones: string[]; names: string; ha: number; geometry: GeoJSON.Geometry }[];
    gapHa: number; gapGeometry: GeoJSON.Geometry | null; hasGaps: boolean; outsideHa: number; outsideGeometry: GeoJSON.Geometry | null;
  };
}
export interface AreaBreakdown { grossHa: number; excludedHa: number; netHa: number; exclusions: { id: string; name: string; bufferM: number; ha: number }[] }
// A hazard from the register that isn't resolved; geometry is null until it's drawn on the map
export interface MapHazard {
  id: string; title: string; type: string; riskLevel: number | null; status: string; location: string | null;
  controls: string | null; reviewDue: string | null; radiusM: number | null; geometry: GeoJSON.Geometry | null;
}
// A machine someone has put on the map
export interface MapEquipment { id: string; name: string; type: string; status: string; lat: number; lng: number; locatedAt: string | null }
export interface MapState { layers: MapLayer[]; paddocks: MapPaddock[]; features: MapFeature[]; views: MapView[]; exclusions: Exclusion[]; plans: PlanSummary[]; hazards: MapHazard[]; equipment?: MapEquipment[] }

// What tapping an asset or a machine shows (build guide M1)
export interface LinkedJob { id: string; title: string; status: string; priority: string; startDate: string | null; completedAt: string | null; completionNote: string | null; completedByName: string | null }
export interface AssetPhoto { id: string; url: string; fileName: string | null; kind: string; createdAt: string }
export interface AssetDetail {
  id: string; assetType: string; label: string; kind: string; name: string | null; notes: string | null; version: number;
  geometry: GeoJSON.Geometry; lat: number; lng: number; photos: AssetPhoto[]; jobs: LinkedJob[]; maintenance: LinkedJob[]; channelId: string | null;
}
export interface EquipmentDetail {
  id: string; name: string; type: string; status: string; model: string | null; manufacturer: string | null; location: string | null;
  lat: number | null; lng: number | null; locatedAt: string | null; lastServiceDate: string | null; nextServiceDue: string | null;
  service: { id: string; serviceDate: string; serviceType: string; description: string | null; performedBy: string | null }[];
  plans: { id: string; maintenanceType: string; frequency: string; nextDue: string }[];
  jobs: LinkedJob[]; doneJobs: LinkedJob[]; channelId: string | null;
}

export const EXCLUSION_ACTIVITIES = [
  { key: "all", label: "Everything" },
  { key: "fertiliser", label: "Fertiliser" },
  { key: "effluent", label: "Effluent" },
  { key: "slurry", label: "Slurry" },
  { key: "spraying", label: "Spraying" },
];
export const PLAN_ACTIVITIES = EXCLUSION_ACTIVITIES.filter(a => a.key !== "all");
export const RATE_UNITS = ["kg/ha", "t/ha", "g/ha", "L/ha", "mL/ha", "m3/ha"];

export type ExclusionInput = {
  name: string; reason?: string | null; activities: string[]; sourceKind: Exclusion["sourceKind"];
  geometry?: GeoJSON.Geometry | null; featureId?: string | null; pastureId?: string | null; bufferM: number;
  permanent: boolean; startsOn?: string | null; endsOn?: string | null; requirementSource?: string | null;
  confirmedBy?: string | null; confirmedOn?: string | null;
};
export type ZoneInput = { geometry?: GeoJSON.Geometry | null; wholePaddockId?: string | null; name?: string | null; productName?: string | null; productId?: string | null; rate?: number | null; rateUnit?: string };
export interface BoundaryVersion { id: string; areaHa: number; validFrom: string; validTo: string | null; note: string | null; by: string | null; geometry: GeoJSON.MultiPolygon }

export const FARM_MAP_KEY = ["/api/farm-map"];

// Record types shown on each activity layer
export const LAYER_RECORD_TYPES: Record<string, string[]> = {
  fertiliser: ["fertiliser"],
  effluent: ["effluent"],
  spraying: ["spray"],
  baleage: ["baleage"],
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", ...init });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body?.error ?? `Request failed (${res.status})`), { status: res.status });
  return body as T;
}
const send = <T,>(method: string, url: string, body?: unknown) =>
  api<T>(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

// Fence and capital works planner (build guide M3)
export type WorksKind = "fence" | "race" | "water_line";
export const WORKS_KINDS: { key: WorksKind; label: string; colour: string }[] = [
  { key: "fence", label: "Fence", colour: "#ff922b" },
  { key: "race", label: "Race", colour: "#fab005" },
  { key: "water_line", label: "Water line", colour: "#339af0" },
];
export interface CapitalWorks {
  id: string; kind: WorksKind; name: string | null; lengthM: number; ratePerM: number | null; cost: number | null; fenceType: string | null;
  splitsPastureId: string | null; splitsPastureName: string | null; newPaddockName: string | null;
  jobId: string | null; jobTitle: string | null; jobStatus: string | null; featureId: string | null;
  status: "planned" | "scheduled" | "done" | "cancelled";
  result: { split?: { kept: { id: string; areaHa: number }; created: { id: string; name: string; areaHa: number } }; splitError?: string; mapError?: string } | null;
  notes: string | null; createdAt: string; completedAt: string | null; geometry: GeoJSON.LineString;
}
export interface WorksPreview {
  lengthM: number; ratePerM: number | null; cost: number | null; crosses: { id: string; name: string }[];
  split: { pastureId: string; pastureName: string; kept: { geometry: GeoJSON.Geometry; areaHa: number }; created: { geometry: GeoJSON.Geometry; areaHa: number } } | null;
  splitError: string | null;
}
export interface WorksInput {
  kind: WorksKind; name?: string | null; geometry: GeoJSON.LineString; ratePerM?: number | null; fenceType?: string | null;
  splitsPastureId?: string | null; newPaddockName?: string | null; notes?: string | null;
}
export const WORKS_KEY = ["/api/farm-map/works"];
export const worksApi = {
  list: () => api<CapitalWorks[]>("/api/farm-map/works"),
  get: (id: string) => api<CapitalWorks>(`/api/farm-map/works/${id}`),
  preview: (b: { kind: WorksKind; geometry: GeoJSON.LineString; ratePerM?: number | null; splitsPastureId?: string | null }) => send<WorksPreview>("POST", "/api/farm-map/works/preview", b),
  create: (b: WorksInput) => send<CapitalWorks>("POST", "/api/farm-map/works", b),
  update: (id: string, b: Partial<Omit<WorksInput, "kind">>) => send<CapitalWorks>("PATCH", `/api/farm-map/works/${id}`, b),
  cancel: (id: string) => send<{ ok: true }>("DELETE", `/api/farm-map/works/${id}`),
  makeJob: (id: string, dueDate?: string | null) => send<{ jobId: string; works: CapitalWorks }>("POST", `/api/farm-map/works/${id}/job`, { dueDate: dueDate || null }),
  retrySplit: (id: string) => send<CapitalWorks>("POST", `/api/farm-map/works/${id}/split`, {}),
  // Marking the works' job done on the Jobs board is what builds it on the map
  completeJob: (jobId: string, note?: string) => send<unknown>("POST", `/api/jobs/${jobId}/complete`, { note: note || null }),
};

// The map as a dashboard (build guide M4): paddocks coloured by a value from the farm's records
export type DashboardLayer = "cover" | "grazed" | "nitrogen" | "restrictions" | "soil";
export interface DashboardResult {
  layer: DashboardLayer; dataDate: string | null; workedOutAt: string; season?: string; syntheticNCap?: number; notes: string[];
  values: { pastureId: string; value: number | null; state?: string; date: string | null; detail: string }[];
}
export const dashboardApi = {
  layer: (layer: DashboardLayer, season?: string) =>
    api<DashboardResult>(`/api/farm-map/dashboard/${layer}${season ? `?season=${encodeURIComponent(season)}` : ""}`),
};

export const farmMap = {
  state: () => api<MapState>("/api/farm-map"),
  createAsset: (b: { assetType: string; kind: "point" | "line" | "polygon"; name?: string | null; notes?: string | null; geometry: GeoJSON.Geometry }) => send<{ id: string }>("POST", "/api/farm-map/assets", b),
  asset: (id: string) => api<AssetDetail>(`/api/farm-map/assets/${id}`),
  addAssetPhotos: (id: string, files: File[]) => {
    const form = new FormData();
    files.forEach(f => form.append("files", f));
    return api<AssetPhoto[]>(`/api/farm-map/assets/${id}/photos`, { method: "POST", body: form });
  },
  assetChat: (id: string) => send<{ channelId: string }>("POST", `/api/farm-map/assets/${id}/chat`),
  machines: () => api<{ id: string; name: string; type: string; lat: number | null; lng: number | null }[]>("/api/farm-map/equipment"),
  machine: (id: string) => api<EquipmentDetail>(`/api/farm-map/equipment/${id}`),
  placeMachine: (id: string, at: { lat: number; lng: number } | null) => send("PUT", `/api/farm-map/equipment/${id}/location`, at ?? { lat: null }),
  machineChat: (id: string) => send<{ channelId: string }>("POST", `/api/farm-map/equipment/${id}/chat`),
  // A job on the Jobs board made from an asset or machine: pinned where it is
  jobAt: (b: { title: string; mapFeatureId?: string; equipmentId?: string; priority?: string; startDate?: string; description?: string }) =>
    send<{ id: string; latitude: number | null; longitude: number | null }>("POST", "/api/jobs", b),
  createPaddock: (b: { name: string; paddockNumber?: number | null; geometry: GeoJSON.Geometry; note?: string }) => send<{ id: string; areaHa: number }>("POST", "/api/farm-map/paddocks", b),
  setBoundary: (id: string, b: { geometry: GeoJSON.Geometry | null; note?: string; updateRecordedArea?: boolean }) => send<{ areaHa: number }>("PUT", `/api/farm-map/paddocks/${id}/boundary`, b),
  updatePaddock: (id: string, b: { name?: string; paddockNumber?: number | null; mapStyle?: ShapeStyle | null }) => send("PATCH", `/api/farm-map/paddocks/${id}`, b),
  archivePaddock: (id: string) => send("DELETE", `/api/farm-map/paddocks/${id}`),
  split: (id: string, line: GeoJSON.LineString, newName: string) => send<{ kept: { areaHa: number }; created: { id: string; name: string; areaHa: number } }>("POST", `/api/farm-map/paddocks/${id}/split`, { line, newName }),
  merge: (keepId: string, otherIds: string[]) => send<{ areaHa: number }>("POST", "/api/farm-map/paddocks/merge", { keepId, otherIds }),
  history: (id: string) => api<BoundaryVersion[]>(`/api/farm-map/paddocks/${id}/history`),
  createFeature: (b: { layerId: string; kind: MapFeature["kind"]; assetType?: string | null; name?: string | null; notes?: string | null; geometry: GeoJSON.Geometry; radiusM?: number | null; properties?: Record<string, unknown> }) => send<{ id: string }>("POST", "/api/farm-map/features", b),
  updateFeature: (id: string, b: Partial<{ layerId: string; name: string | null; notes: string | null; geometry: GeoJSON.Geometry; radiusM: number | null; version: number; properties: Record<string, unknown> }>) => send("PATCH", `/api/farm-map/features/${id}`, b),
  deleteFeature: (id: string) => send("DELETE", `/api/farm-map/features/${id}`),
  createLayer: (b: { name: string; color?: string }) => send<{ id: string }>("POST", "/api/farm-map/layers", b),
  updateLayer: (id: string, b: Partial<{ name: string; visible: boolean; locked: boolean; sortOrder: number; style: Partial<LayerStyle> }>) => send("PATCH", `/api/farm-map/layers/${id}`, b),
  deleteLayer: (id: string) => send("DELETE", `/api/farm-map/layers/${id}`),
  saveView: (b: Omit<MapView, "id" | "createdAt">) => send<{ id: string }>("POST", "/api/farm-map/views", b),
  deleteView: (id: string) => send("DELETE", `/api/farm-map/views/${id}`),
  importShapes: (b: { as: "paddocks" | "layer"; layerId?: string; items: ImportItem[] }) => send<{ created: number; updated: number; skipped: { name: string | null; reason: string }[]; saved: { index: number; id: string; name: string | null; areaHa: number | null; outlineFor: boolean }[] }>("POST", "/api/farm-map/import", b),
  exportGeoJSON: (opts?: { layers?: string[]; paddocks?: boolean; exclusions?: boolean }) => {
    const q = new URLSearchParams();
    if (opts?.layers) q.set("layers", opts.layers.join(","));
    if (opts?.paddocks === false) q.set("paddocks", "0");
    if (opts?.exclusions === false) q.set("exclusions", "0");
    return api<GeoJSON.FeatureCollection>(`/api/farm-map/export.geojson${q.toString() ? `?${q}` : ""}`);
  },
  areas: (pastureId: string, activity: string, date?: string) => api<AreaBreakdown>(`/api/farm-map/paddocks/${pastureId}/areas?activity=${activity}${date ? `&date=${date}` : ""}`),
  createExclusion: (b: ExclusionInput) => send<{ id: string; areaHa: number }>("POST", "/api/farm-map/exclusions", b),
  updateExclusion: (id: string, b: Partial<ExclusionInput> & { version?: number }) => send("PATCH", `/api/farm-map/exclusions/${id}`, b),
  deleteExclusion: (id: string) => send("DELETE", `/api/farm-map/exclusions/${id}`),
  createPlan: (b: { name: string; activity: string; plannedOn?: string | null; pastureIds: string[]; notes?: string | null }) => send<{ id: string }>("POST", "/api/farm-map/plans", b),
  plan: (id: string) => api<RatePlan>(`/api/farm-map/plans/${id}`),
  updatePlan: (id: string, b: Partial<{ name: string; activity: string; plannedOn: string | null; pastureIds: string[]; notes: string | null }>) => send("PATCH", `/api/farm-map/plans/${id}`, b),
  addZone: (planId: string, b: ZoneInput) => send<{ id: string }>("POST", `/api/farm-map/plans/${planId}/zones`, b),
  updateZone: (id: string, b: ZoneInput) => send("PATCH", `/api/farm-map/zones/${id}`, b),
  deleteZone: (id: string) => send("DELETE", `/api/farm-map/zones/${id}`),
  approvePlan: (id: string, acceptGaps: boolean) => send<RatePlan>("POST", `/api/farm-map/plans/${id}/approve`, { acceptGaps }),
  copyPlan: (id: string) => send<{ id: string }>("POST", `/api/farm-map/plans/${id}/copy`),
  cancelPlan: (id: string) => send("DELETE", `/api/farm-map/plans/${id}`),
};

// ===== Basemaps =====

export interface Basemap {
  key: string;
  label: string;
  available: boolean;
  why?: string;
  attribution: string;
  captureNote: string;
  url?: string;
  maxNativeZoom: number;
}

const env = (import.meta as any).env ?? {};

export const BASEMAPS: Basemap[] = [
  {
    key: "esri",
    label: "Esri World Imagery",
    available: true,
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community",
    captureNote: "Capture dates vary and aren't shown by this source.",
    maxNativeZoom: 19,
  },
  {
    key: "linz",
    label: "LINZ aerial (NZ)",
    available: !!env.VITE_LINZ_BASEMAPS_KEY,
    why: "Needs a LINZ Basemaps API key (free) in VITE_LINZ_BASEMAPS_KEY",
    url: env.VITE_LINZ_BASEMAPS_KEY
      ? `https://basemaps.linz.govt.nz/v1/tiles/aerial/WebMercatorQuad/{z}/{x}/{y}.webp?api=${env.VITE_LINZ_BASEMAPS_KEY}`
      : undefined,
    attribution: "© Toitū Te Whenua Land Information New Zealand, CC BY 4.0",
    captureNote: "Capture dates vary by region; see the LINZ Data Service for each survey.",
    maxNativeZoom: 21,
  },
  {
    key: "google",
    label: "Google satellite",
    available: !!env.VITE_GOOGLE_MAPS_API_KEY,
    why: "Needs a Google Maps Platform key with the Map Tiles API enabled in VITE_GOOGLE_MAPS_API_KEY",
    attribution: "Google",
    captureNote: "Imagery dates are shown by Google in the attribution where available.",
    maxNativeZoom: 20,
  },
];

const GOOGLE_KEY: string | undefined = env.VITE_GOOGLE_MAPS_API_KEY;
const SESSION_KEY = "pulse-google-tiles-session";

/**
 * A Google Map Tiles API session for satellite imagery. A session lasts about two weeks, so it's
 * kept on the device and reused instead of starting a new one each time the map opens.
 */
export async function googleSession(): Promise<{ session: string; key: string }> {
  if (!GOOGLE_KEY) throw new Error("No Google Maps key");
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null");
    // Reuse it if it's for this key and has more than an hour left
    if (saved?.key === GOOGLE_KEY && Number(saved.expiry) * 1000 > Date.now() + 3600_000) return { session: saved.session, key: GOOGLE_KEY };
  } catch { /* not readable: start a new one */ }
  const res = await fetch(`https://tile.googleapis.com/v1/createSession?key=${GOOGLE_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mapType: "satellite", language: "en-NZ", region: "NZ" }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.session) throw new Error(body?.error?.message ?? "Google imagery couldn't be loaded");
  try { localStorage.setItem(SESSION_KEY, JSON.stringify({ key: GOOGLE_KEY, session: body.session, expiry: body.expiry })); } catch { /* private mode */ }
  return { session: body.session, key: GOOGLE_KEY };
}
export function forgetGoogleSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch { /* nothing kept */ }
}
export const googleTileUrl = (s: { session: string; key: string }) => `https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=${s.session}&key=${s.key}`;

/**
 * The imagery everyone starts on: Google satellite when the farm's app has a key, then LINZ, then Esri
 */
export const defaultBasemap = () => (BASEMAPS.find(b => b.key === "google")?.available ? "google" : BASEMAPS.find(b => b.key === "linz")?.available ? "linz" : "esri");

// Fence lines carry their type (and wires) so lengths can be totalled by type. The list is shared
// with fencing records, so it lives with the record rules.
export { FENCE_TYPES } from "./record-checks";

// ===== Files: KML, KMZ, GeoJSON =====

export type { ImportItem, MapFile } from "./map-import";
export { applyFields, matchPaddocks } from "./map-import";

/**
 * Read a .kml, .kmz, zipped shapefile, .gpx or .geojson file into shapes with names (lib/map-import.ts)
 */
export async function readMapFile(file: File): Promise<MapFile> {
  return parseMapFile(file.name, await file.arrayBuffer(), t => new DOMParser().parseFromString(t, "text/xml"));
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]!));
const coords = (ring: number[][]) => ring.map(c => `${c[0]},${c[1]},0`).join(" ");

function kmlGeometry(g: GeoJSON.Geometry): string {
  switch (g.type) {
    case "Point": return `<Point><coordinates>${g.coordinates[0]},${g.coordinates[1]},0</coordinates></Point>`;
    case "LineString": return `<LineString><coordinates>${coords(g.coordinates)}</coordinates></LineString>`;
    case "Polygon": return `<Polygon>${g.coordinates.map((r, i) => `<${i === 0 ? "outerBoundaryIs" : "innerBoundaryIs"}><LinearRing><coordinates>${coords(r)}</coordinates></LinearRing></${i === 0 ? "outerBoundaryIs" : "innerBoundaryIs"}>`).join("")}</Polygon>`;
    case "MultiPolygon": return `<MultiGeometry>${g.coordinates.map(p => kmlGeometry({ type: "Polygon", coordinates: p })).join("")}</MultiGeometry>`;
    case "MultiLineString": return `<MultiGeometry>${g.coordinates.map(l => kmlGeometry({ type: "LineString", coordinates: l })).join("")}</MultiGeometry>`;
    default: return "";
  }
}

/**
 * GeoJSON to KML, one folder per layer, with the farm's details as extended data
 */
export function toKml(collection: GeoJSON.FeatureCollection, title: string): string {
  const folders = new Map<string, GeoJSON.Feature[]>();
  for (const f of collection.features) {
    const layer = String(f.properties?.layer ?? "Map");
    folders.set(layer, [...(folders.get(layer) ?? []), f]);
  }
  const placemark = (f: GeoJSON.Feature) => {
    const p = f.properties ?? {};
    const data = Object.entries(p).filter(([, v]) => v != null && typeof v !== "object")
      .map(([k, v]) => `<Data name="${esc(k)}"><value>${esc(v)}</value></Data>`).join("");
    return `<Placemark><name>${esc(p.name ?? "")}</name><ExtendedData>${data}</ExtendedData>${kmlGeometry(f.geometry)}</Placemark>`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${esc(title)}</name>${
    Array.from(folders.entries()).map(([name, fs]) => `<Folder><name>${esc(name)}</name>${fs.map(placemark).join("")}</Folder>`).join("")
  }</Document></kml>`;
}

export async function toKmz(collection: GeoJSON.FeatureCollection, title: string): Promise<Blob> {
  const zip = new JSZip();
  zip.file("doc.kml", toKml(collection, title));
  return zip.generateAsync({ type: "blob", mimeType: "application/vnd.google-earth.kmz" });
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
