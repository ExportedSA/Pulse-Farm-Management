// The farm map as a dashboard (build guide M4): colour paddocks by pasture cover, days since grazed,
// nitrogen applied this season, spray restrictions in force, or latest soil test, each worked out
// from the farm's own records, with a legend and the date of the data. Ranges come from the farm's
// own values (no outside targets); a paddock with no records is left uncoloured.
import type { DashboardLayer, DashboardResult, MapState } from "@/lib/farm-map";
import type { Overlay } from "./FarmMapCanvas";

export const DASHBOARD_LAYERS: { key: DashboardLayer; label: string; unit: string; short: (v: number) => string; ramp: string[] }[] = [
  { key: "cover", label: "Pasture cover", unit: "kg DM/ha", short: v => v.toLocaleString("en-NZ"), ramp: ["#edf8e9", "#bae4b3", "#74c476", "#31a354", "#006d2c"] },
  { key: "grazed", label: "Days since grazed", unit: "days", short: v => `${v} d`, ramp: ["#eff3ff", "#bdd7e7", "#6baed6", "#3182bd", "#08519c"] },
  { key: "nitrogen", label: "Nitrogen this season", unit: "kg N/ha", short: v => `${v} kg N`, ramp: ["#fff5eb", "#fdd0a2", "#fd8d3c", "#d94801", "#7f2704"] },
  { key: "restrictions", label: "Spray restrictions", unit: "", short: () => "", ramp: [] },
  { key: "soil", label: "Latest soil test", unit: "", short: () => "", ramp: [] },
];
const GRAZING_NOW = "#f59f00";
const RESTRICTION = { unresolved: "#e03131", active: "#f76707" };

export const layerDef = (key: DashboardLayer) => DASHBOARD_LAYERS.find(l => l.key === key)!;

interface Bin { from: number; to: number; colour: string }

/**
 * Up to five equal steps across the farm's own range of values
 */
export function binsFor(result: DashboardResult): Bin[] {
  const def = layerDef(result.layer);
  if (!def.ramp.length) return [];
  const values = result.values.filter(v => v.value != null && v.state !== "grazing").map(v => v.value!);
  if (!values.length) return [];
  const min = Math.min(...values), max = Math.max(...values);
  if (min === max) return [{ from: min, to: max, colour: def.ramp[2] }];
  const steps = Math.min(5, values.length);
  const size = (max - min) / steps;
  const ramp = steps === 5 ? def.ramp : def.ramp.slice(5 - steps);
  return Array.from({ length: steps }, (_, i) => ({ from: min + i * size, to: i === steps - 1 ? max : min + (i + 1) * size, colour: ramp[i] }));
}

const colourOf = (bins: Bin[], v: number) => (bins.find((b, i) => v <= b.to || i === bins.length - 1) ?? bins[0]).colour;

export function dashboardOverlays(state: MapState, result: DashboardResult | undefined): Overlay[] {
  if (!result) return [];
  const def = layerDef(result.layer);
  const bins = binsFor(result);
  const by = new Map(result.values.map(v => [v.pastureId, v]));
  const out: Overlay[] = [];
  for (const p of state.paddocks) {
    if (!p.geometry) continue;
    const v = by.get(p.id);
    let fill: string | null = null;
    let label = "";
    if (v?.state === "grazing") { fill = GRAZING_NOW; label = "Grazing now"; }
    else if (v?.state === "unresolved" || v?.state === "active") { fill = RESTRICTION[v.state as "unresolved" | "active"]; label = v.state === "unresolved" ? "Unresolved" : "Restricted"; }
    else if (v?.value != null && bins.length) { fill = colourOf(bins, v.value); label = def.short(v.value); }
    out.push({
      key: `dash-${p.id}`, geometry: p.geometry, rank: 6, label: fill ? label : undefined, labelWithToggle: true,
      pickLabel: `${p.name}: ${v?.detail ?? "no records"}`,
      style: fill
        ? { color: v?.state === "over_cap" ? "#c92a2a" : "#ffffff", weight: v?.state === "over_cap" ? 4 : 1, dashArray: v?.state === "over_cap" ? "6 4" : undefined, fillColor: fill, fillOpacity: 0.7 }
        : { color: "#adb5bd", weight: 1, dashArray: "3 4", fillOpacity: 0 },
    });
  }
  return out;
}

const fmtDate = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric" }) : "no data");

/**
 * The legend: what the colours mean, the date of the data, and anything not counted
 */
export function DashboardLegend({ result, state, onClose }: { result: DashboardResult | undefined; state: MapState; onClose: () => void }) {
  if (!result) return null;
  const def = layerDef(result.layer);
  const bins = binsFor(result);
  const round = (n: number) => (def.key === "cover" ? Math.round(n).toLocaleString("en-NZ") : def.key === "grazed" ? String(Math.round(n)) : (Math.round(n * 10) / 10).toString());
  const mapped = state.paddocks.filter(p => p.geometry).length;
  const withData = result.values.filter(v => state.paddocks.some(p => p.id === v.pastureId && p.geometry)).length;
  const swatch = (colour: string, text: string, outline?: string) => (
    <li key={text} className="flex items-center gap-2"><span className="inline-block h-3 w-4 rounded-sm border" style={{ background: colour, borderColor: outline ?? "#ffffff" }} />{text}</li>
  );
  return (
    <div className="absolute bottom-8 right-2 z-[500] w-64 rounded-md bg-background/95 p-2 text-xs shadow space-y-1" role="region" aria-label={`${def.label} legend`}>
      <div className="flex items-start justify-between gap-2">
        <p className="font-semibold text-sm">{def.label}{result.season ? ` ${result.season}` : ""}{def.unit ? ` (${def.unit})` : ""}</p>
        <button className="text-muted-foreground" onClick={onClose} aria-label="Stop colouring paddocks">×</button>
      </div>
      <ul className="space-y-0.5">
        {bins.map(b => swatch(b.colour, b.from === b.to ? round(b.from) : `${round(b.from)} to ${round(b.to)}`))}
        {result.layer === "grazed" && result.values.some(v => v.state === "grazing") && swatch(GRAZING_NOW, "Being grazed now")}
        {result.layer === "nitrogen" && result.values.some(v => v.state === "over_cap") && swatch("transparent", `Synthetic N over ${result.syntheticNCap} kg N/ha`, "#c92a2a")}
        {result.layer === "restrictions" && (
          <>
            {swatch(RESTRICTION.active, "Restriction in force")}
            {swatch(RESTRICTION.unresolved, "Restriction not yet resolved")}
          </>
        )}
        {swatch("transparent", "No records", "#adb5bd")}
      </ul>
      <p className="text-muted-foreground">
        {result.layer === "restrictions" ? `As at ${fmtDate(result.dataDate)}` : `Data to ${fmtDate(result.dataDate)}`} · {withData} of {mapped} mapped paddocks
      </p>
      {result.notes.map(n => <p key={n} className="text-muted-foreground">{n}</p>)}
      <p className="text-muted-foreground">Tap a paddock for its value and the date behind it.</p>
    </div>
  );
}
