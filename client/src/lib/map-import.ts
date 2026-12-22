// Bringing an existing farm map in (build guide M2): Google Earth KML or KMZ, a zipped shapefile,
// GPX or GeoJSON, read on the device into shapes that keep their names and the file's own fields.
// Kept free of browser-only and app imports so the backend tests can read the same files.
import { gpx as gpxToGeoJSON, kmlWithFolders } from "@tmcw/togeojson";
import JSZip from "jszip";
import shp from "shpjs";

export interface ImportItem {
  geometry: GeoJSON.Geometry;
  name?: string | null;
  paddockNumber?: number | null;
  // Every field the file gave this shape, so the farmer can choose which one holds the names
  props?: Record<string, unknown>;
  // An existing paddock this shape is the outline for (instead of a new paddock)
  pastureId?: string | null;
  // The layer (folder) it was drawn in, e.g. a Google My Maps layer, and the colours it was drawn with
  group?: string | null;
  style?: ShapeStyle | null;
}

/** The colours and line a shape was drawn with in Google Maps or Google Earth */
export interface ShapeStyle { color?: string; weight?: number; opacity?: number; fillColor?: string; fillOpacity?: number }

export interface MapFile { items: ImportItem[]; fields: string[]; nameField: string | null; numberField: string | null; groups: string[] }

type ParseXml = (text: string) => Document;

const NAME_FIELDS = ["name", "Name", "NAME", "title", "paddock", "Paddock", "PADDOCK", "PADDOCK_NA", "PDK_NAME", "label", "Label"];
const NUMBER_FIELDS = ["paddockNumber", "number", "Number", "NUMBER", "paddock_no", "PADDOCK_NO", "PDK_NO", "PDK_NUM", "no", "No"];

// KML coordinates often carry a height; the farm map is 2D
function dropHeights(g: GeoJSON.Geometry): GeoJSON.Geometry {
  const strip = (c: any): any => (typeof c[0] === "number" ? [c[0], c[1]] : c.map(strip));
  return g.type === "GeometryCollection" ? g : ({ ...g, coordinates: strip((g as any).coordinates) } as GeoJSON.Geometry);
}

const text = (v: unknown) => (v == null ? null : String(v).trim().slice(0, 200) || null);
const whole = (v: unknown) => (v != null && String(v).trim() !== "" && Number.isInteger(Number(v)) ? Number(v) : null);

/**
 * The shape's name and paddock number from the chosen fields of the file
 */
export function applyFields(items: ImportItem[], nameField: string | null, numberField: string | null): ImportItem[] {
  return items.map(i => ({
    ...i,
    name: nameField ? text(i.props?.[nameField]) : null,
    paddockNumber: numberField ? whole(i.props?.[numberField]) : null,
  }));
}

const HEX = /^#[0-9a-f]{6}$/i;
const unit = (v: unknown) => (typeof v === "number" && v >= 0 && v <= 1 ? v : undefined);

/** The drawn colours from a KML style (as the KML reader gives them), for points the icon's colour */
function styleOf(props: Record<string, unknown>, point: boolean): ShapeStyle | null {
  const pick = (v: unknown) => (typeof v === "string" && HEX.test(v) ? v.toLowerCase() : undefined);
  const width = typeof props["stroke-width"] === "number" && props["stroke-width"] > 0 ? Math.min(props["stroke-width"] as number, 12) : undefined;
  const style: ShapeStyle = point
    ? { color: pick(props["icon-color"]) ?? pick(props.stroke), fillColor: pick(props["icon-color"]) ?? pick(props.fill) }
    : { color: pick(props.stroke), weight: width, opacity: unit(props["stroke-opacity"]), fillColor: pick(props.fill), fillOpacity: unit(props["fill-opacity"]) };
  const kept = Object.fromEntries(Object.entries(style).filter(([, v]) => v !== undefined)) as ShapeStyle;
  return Object.keys(kept).length ? kept : null;
}

type Grouped = GeoJSON.Feature & { group?: string | null };

/** A KML's placemarks with the folder (Google My Maps layer) each sits in */
function kmlFeatures(doc: Document): Grouped[] {
  const out: Grouped[] = [];
  const walk = (node: any, group: string | null) => {
    for (const child of node.children ?? []) {
      if (child.type === "folder") walk(child, (child.meta?.name ?? "").trim() || group);
      else if (child.type === "Feature") out.push({ ...child, group });
    }
  };
  walk(kmlWithFolders(doc), null);
  return out;
}

function flatten(features: Grouped[]): MapFile {
  const items: ImportItem[] = [];
  const add = (geometry: GeoJSON.Geometry | null, props: Record<string, unknown>, group: string | null) => {
    if (!geometry) return;
    if (geometry.type === "GeometryCollection") {
      geometry.geometries.forEach(g => add(g, props, group));
      return;
    }
    items.push({ geometry: dropHeights(geometry), props, group, style: styleOf(props, geometry.type.includes("Point")) });
  };
  features.forEach(f => add(f.geometry, (f.properties ?? {}) as Record<string, unknown>, f.group ?? null));
  // Fields with something in them, for choosing which holds the names
  const fields = Array.from(new Set(items.flatMap(i => Object.keys(i.props ?? {}))))
    .filter(k => !k.startsWith("_") && !k.startsWith("icon") && !["styleUrl", "styleHash", "styleMapHash", "stroke", "stroke-opacity", "stroke-width", "fill", "fill-opacity", "visibility"].includes(k))
    .filter(k => items.some(i => text(i.props?.[k])));
  const nameField = NAME_FIELDS.find(f => fields.includes(f)) ?? null;
  const numberField = NUMBER_FIELDS.find(f => fields.includes(f)) ?? null;
  // The file's own layers (folders), in the order they appear; empty when it has none
  const groups = Array.from(new Set(items.map(i => i.group).filter((g): g is string => !!g)));
  return { items: applyFields(items, nameField, numberField), fields, nameField, numberField, groups };
}

/**
 * Read a .kml, .kmz, .gpx, .geojson/.json or zipped shapefile (.zip) into shapes with names
 */
export async function parseMapFile(fileName: string, bytes: ArrayBuffer, parseXml: ParseXml): Promise<MapFile> {
  const name = fileName.toLowerCase();
  const decode = (b: ArrayBuffer) => new TextDecoder().decode(b);
  let features: Grouped[];
  if (name.endsWith(".kmz")) {
    const zip = await JSZip.loadAsync(bytes);
    const entry = Object.values(zip.files).find(f => !f.dir && f.name.toLowerCase().endsWith(".kml"));
    if (!entry) throw new Error("That KMZ file has no KML map inside it");
    features = kmlFeatures(parseXml(await entry.async("text")));
  } else if (name.endsWith(".kml")) {
    features = kmlFeatures(parseXml(decode(bytes)));
  } else if (name.endsWith(".gpx")) {
    features = (gpxToGeoJSON(parseXml(decode(bytes))) as GeoJSON.FeatureCollection).features;
  } else if (name.endsWith(".zip")) {
    // A shapefile: .shp with its .dbf (fields) and .prj (coordinate system, e.g. NZTM2000), which
    // is used to bring the shapes to latitude and longitude
    const zip = await JSZip.loadAsync(bytes);
    const names = Object.values(zip.files).filter(f => !f.dir).map(f => f.name.toLowerCase());
    if (!names.some(n => n.endsWith(".shp"))) throw new Error("That zip file has no shapefile (.shp) in it");
    if (!names.some(n => n.endsWith(".prj"))) throw new Error("The shapefile has no .prj file, so its coordinate system isn't known. Export it again with the .prj included.");
    const result = await shp(bytes);
    features = (Array.isArray(result) ? result : [result]).flatMap(c => c.features);
  } else if (name.endsWith(".geojson") || name.endsWith(".json")) {
    const data = JSON.parse(decode(bytes));
    features = data.type === "FeatureCollection" ? data.features
      : data.type === "Feature" ? [data]
      : [{ type: "Feature", geometry: data, properties: {} }];
  } else if (name.endsWith(".shp")) {
    throw new Error("Zip the shapefile first: the .shp, .dbf, .shx and .prj files together in one .zip");
  } else {
    throw new Error("Choose a .kml, .kmz, zipped shapefile (.zip), .gpx or .geojson file");
  }
  const file = flatten(features ?? []);
  if (file.items.length === 0) throw new Error("No shapes found in that file");
  return file;
}

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/\b(paddock|pdk|pad)\b/g, "").replace(/[^a-z0-9]+/g, "");

/**
 * Match shapes to the farm's paddocks by number, then by name (ignoring "Paddock", spaces and
 * case). Each paddock is matched once; a shape with no match becomes a new paddock.
 */
export function matchPaddocks(items: ImportItem[], paddocks: { id: string; name: string; paddockNumber: number | null }[]): ImportItem[] {
  const used = new Set<string>();
  return items.map(i => {
    if (!i.geometry.type.includes("Polygon")) return { ...i, pastureId: null };
    const byNumber = i.paddockNumber != null ? paddocks.find(p => !used.has(p.id) && p.paddockNumber === i.paddockNumber) : undefined;
    const key = norm(i.name);
    const byName = !byNumber && key ? paddocks.find(p => !used.has(p.id) && norm(p.name) === key) : undefined;
    const match = byNumber ?? byName;
    if (match) used.add(match.id);
    return { ...i, pastureId: match?.id ?? null };
  });
}
