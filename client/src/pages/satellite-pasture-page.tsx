// Satellite pasture layer (build guide X2): each paddock's vegetation index from Sentinel-2, turned into
// an estimated cover calibrated against the farm's own pasture walks. Always an estimate, with its image
// date and cloud cover; it fills gaps between walks and never replaces them, and isn't used in reports.
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { RefreshCw, Satellite } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFarm } from "@/lib/farm-context";
import { safetyApi as api } from "@/lib/safety-people";
import { CLEAR_MIN, MIN_PAIRS, PAIR_DAYS, type SatellitePaddock, type SatelliteView } from "@shared/satellite";

const KEY = ["/api/satellite"] as const;
const dateLabel = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric" });
const kg = (n: number) => `${n.toLocaleString("en-NZ")} kg DM/ha`;

// Low to high cover: pale to deep green; paddocks with no clear image stay grey
function shade(value: number | null, min: number, max: number) {
  if (value == null) return "#d4d4d8";
  const t = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0.5;
  const light = 88 - t * 58;
  return `hsl(120 45% ${light}%)`;
}

function rings(geometry: any): number[][][] {
  if (!geometry) return [];
  if (geometry.type === "Polygon") return [geometry.coordinates[0]];
  if (geometry.type === "MultiPolygon") return geometry.coordinates.map((p: number[][][]) => p[0]);
  return [];
}

function PaddockMap({ paddocks, valueOf }: { paddocks: SatellitePaddock[]; valueOf: (p: SatellitePaddock) => number | null }) {
  const shapes = paddocks.map(p => ({ p, rings: rings(p.geometry) })).filter(s => s.rings.length);
  if (!shapes.length) return <p className="text-sm text-muted-foreground">No paddocks are drawn on the farm map yet.</p>;
  const pts = shapes.flatMap(s => s.rings.flat());
  const lat0 = pts.reduce((s, c) => s + c[1], 0) / pts.length;
  const k = Math.cos((lat0 * Math.PI) / 180);
  const xs = pts.map(c => c[0] * k), ys = pts.map(c => -c[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const W = 640, H = Math.max(200, Math.min(520, (W * (maxY - minY)) / Math.max(maxX - minX, 1e-9)));
  const sx = (x: number) => ((x * k - minX) / Math.max(maxX - minX, 1e-9)) * (W - 20) + 10;
  const sy = (y: number) => ((-y - minY) / Math.max(maxY - minY, 1e-9)) * (H - 20) + 10;
  const values = shapes.map(s => valueOf(s.p)).filter((v): v is number => v != null);
  const [lo, hi] = [Math.min(...values), Math.max(...values)];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded border bg-muted/30" role="img" aria-label="Paddocks shaded by satellite estimate">
      {shapes.map(({ p, rings: rs }) => {
        const v = valueOf(p);
        const all = rs.flat();
        const cx = all.reduce((s, c) => s + sx(c[0]), 0) / all.length, cy = all.reduce((s, c) => s + sy(c[1]), 0) / all.length;
        return (
          <g key={p.pastureId}>
            {rs.map((r, i) => (
              <polygon key={i} points={r.map(c => `${sx(c[0])},${sy(c[1])}`).join(" ")} fill={shade(v, lo, hi)} stroke="#3f3f46" strokeWidth={1}>
                <title>{`${p.name}: ${v == null ? "no clear image" : p.latest?.estimate != null ? `estimate ${kg(p.latest.estimate)}` : `NDVI ${p.latest?.ndvi.toFixed(2)}`}`}</title>
              </polygon>
            ))}
            <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" fontSize={11} fill="#18181b">{p.name}</text>
          </g>
        );
      })}
    </svg>
  );
}

export default function SatellitePasturePage() {
  const { currentFarm } = useFarm();
  const isOwner = currentFarm?.role === "owner";
  const canFetch = isOwner || currentFarm?.role === "manager";
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: KEY, queryFn: () => api<SatelliteView>("/api/satellite") });
  const [busy, setBusy] = useState(false);

  const calibrated = data?.calibration.ok ? data.calibration.calibration : null;
  const valueOf = useMemo(() => (p: SatellitePaddock) => p.latest ? (calibrated ? p.latest.estimate : p.latest.ndvi) : null, [calibrated]);

  async function act(work: () => Promise<any>, done: (r: any) => string) {
    setBusy(true);
    try { const r = await work(); toast.success(done(r)); qc.invalidateQueries({ queryKey: KEY }); } catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  }

  if (isLoading) return <div className="p-6 text-muted-foreground">Loading…</div>;
  if (error || !data) return <div className="p-6 text-red-700">{(error as Error)?.message ?? "Could not load the satellite layer"}</div>;

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold"><Satellite className="h-6 w-6" />Satellite pasture estimate</h1>
          <p className="max-w-3xl text-muted-foreground">
            A vegetation index (NDVI) for each paddock from Sentinel-2, turned into an estimated cover using your own pasture walks.
            It's an estimate: it fills the gaps between walks and never replaces them, and it isn't used in reports.
          </p>
        </div>
        {canFetch && data.enabled && (
          <Button variant="outline" size="sm" disabled={busy}
            onClick={() => act(() => api("/api/satellite/refresh", { method: "POST", json: { days: 60 } }),
              r => r.read ? `Read ${r.read} new image${r.read === 1 ? "" : "s"} (${r.readings} paddock readings)${r.remaining ? `; ${r.remaining} more next time` : ""}` : "No new images")}>
            <RefreshCw className="mr-1 h-4 w-4" />Fetch new images
          </Button>
        )}
      </div>

      {isOwner && (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6">
            <div className="max-w-2xl text-sm">
              <Label htmlFor="sat-on" className="font-medium">Use satellite imagery</Label>
              <p className="text-muted-foreground">
                To find images, Pulse sends the rectangle around your paddocks to the public Earth Search catalogue. Nothing else about the farm is sent.
              </p>
            </div>
            <Switch id="sat-on" checked={data.enabled} disabled={busy}
              onCheckedChange={v => act(() => api("/api/satellite/settings", { method: "PUT", json: { enabled: v } }), () => (v ? "Satellite imagery on" : "Satellite imagery off"))} />
          </CardContent>
        </Card>
      )}
      {!data.enabled && !isOwner && (
        <Card><CardContent className="py-6 text-muted-foreground">Satellite imagery is off for this farm. The owner can turn it on.</CardContent></Card>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <Card>
          <CardHeader>
            <CardTitle>{calibrated ? "Estimated cover" : "Vegetation index (NDVI)"}</CardTitle>
            <CardDescription>
              Each paddock's newest image with at least {Math.round(CLEAR_MIN * 100)}% of it clear of cloud.
              {data.lastImage && <> Newest image checked: {dateLabel(data.lastImage.imageAt.slice(0, 10))}{data.lastImage.cloudCover != null && `, ${Math.round(data.lastImage.cloudCover)}% cloud over the whole image`}.</>}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <PaddockMap paddocks={data.paddocks} valueOf={valueOf} />
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Paddock</TableHead>
                  <TableHead>Last walk</TableHead>
                  <TableHead>Satellite</TableHead>
                  <TableHead>Image</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.paddocks.map(p => (
                  <TableRow key={p.pastureId}>
                    <TableCell className="font-medium">{p.name}</TableCell>
                    <TableCell>{p.lastWalk ? <>{kg(p.lastWalk.cover)}<div className="text-xs text-muted-foreground">{dateLabel(p.lastWalk.date)}</div></> : <span className="text-muted-foreground">No walk</span>}</TableCell>
                    <TableCell>
                      {!p.latest ? <span className="text-muted-foreground">No clear image</span> : (
                        <div className="space-y-1">
                          {p.latest.estimate != null && <div><Badge variant="outline" className="mr-1 border-amber-500 text-amber-800">Estimate</Badge>{kg(p.latest.estimate)}</div>}
                          <div className="text-xs text-muted-foreground">NDVI {p.latest.ndvi.toFixed(2)}{p.fillsGap && " · newer than the last walk"}</div>
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {p.latest && <>{dateLabel(p.latest.imageDate)}<div className="text-muted-foreground">
                        {p.latest.sceneCloud != null && `${Math.round(p.latest.sceneCloud)}% cloud in image, `}{Math.round(p.latest.clearFraction * 100)}% of paddock clear
                      </div></>}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">How good the estimate is</CardTitle>
              <CardDescription>Checked against your own pasture walks taken within {PAIR_DAYS} days of a clear image.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              {calibrated ? (
                <>
                  <p>From <strong>{calibrated.pairs}</strong> walk and image pairs, the estimate is off from the walk by <strong>{kg(calibrated.meanAbsError)}</strong> on average
                    ({Math.round((calibrated.meanAbsError / Math.max(calibrated.meanCover, 1)) * 100)}% of the average walked cover of {kg(calibrated.meanCover)}).</p>
                  <p className="text-muted-foreground">Root mean square error {kg(calibrated.rootMeanSquareError)}. Each pair was predicted from a fit to the others, so these figures aren't flattered by the pair itself.</p>
                </>
              ) : (
                <p>No estimate yet. {data.calibration.ok ? "" : data.calibration.reason} Until then the layer shows NDVI only.</p>
              )}
              <p className="text-xs text-muted-foreground">It gets better with more walks. At least {MIN_PAIRS} pairs are needed.</p>
            </CardContent>
          </Card>
          {data.pairs.length > 0 && (
            <Card>
              <CardHeader><CardTitle className="text-base">Walk and image pairs</CardTitle></CardHeader>
              <CardContent>
                <ul className="space-y-1 text-xs">
                  {data.pairs.slice(0, 30).map((p, i) => (
                    <li key={i}>{p.paddock}: walked {kg(p.cover)} on {dateLabel(p.walkDate)}, NDVI {p.ndvi.toFixed(2)} on {dateLabel(p.imageDate)}</li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
          <p className="text-xs text-muted-foreground">{data.source.licence}. Images: {data.source.name}.</p>
        </div>
      </div>
    </div>
  );
}
