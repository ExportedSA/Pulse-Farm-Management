// L1: the wedge against the farmer's own target line, and pasture growth from walks.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Bar, CartesianGrid, ComposedChart, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis, Cell } from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fmt, landApi, shortDay, type Targets } from "@/lib/land";

interface WedgeBar {
  pastureId: string; paddock: string; areaHa: number | null; cover: number; measuredOn: string; grazingNow: boolean;
  position: number; target: number | null; againstTarget: number | null; grazedInDays: number | null;
}
interface Wedge {
  asOf: string; targets: Targets | null; placedBy: string; bars: WedgeBar[]; averageCover: number | null; targetAverageCover: number | null;
  grazingAreaHa: number | null; inCrop: { paddock: string; crop: string }[]; notPasture: { paddock: string; type: string }[];
  notMeasured: { paddock: string }[]; oldestReading: string | null;
}
interface StayRef { id: string; mob: string; in: string; out: string | null; pre: number | null; post: number | null }
interface GrowthRow {
  pastureId: string; paddock: string; from: string; to: string; days: number; coverFrom: number; coverTo: number;
  growth: number | null; method: string | null; grazed: boolean; note: string | null; stays: StayRef[];
}
interface Growth { season: string; rows: GrowthRow[]; chart: { day: string; growth: number; paddocks: number; weighting: string }[]; flagged: number; leftOut: number }

export function GrowthTab({ season, canManage }: { season: string; canManage: boolean }) {
  const queryClient = useQueryClient();
  const wedge = useQuery({ queryKey: ["/api/land/wedge"], queryFn: () => landApi<Wedge>("/api/land/wedge") });
  const growth = useQuery({
    queryKey: ["/api/land/growth", season],
    queryFn: () => landApi<Growth>(`/api/land/growth?season=${encodeURIComponent(season)}`),
  });
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/land/wedge"] });
    queryClient.invalidateQueries({ queryKey: ["/api/land/growth"] });
    queryClient.invalidateQueries({ queryKey: ["/api/land/feed-budget"] });
  };
  const [covers, setCovers] = useState<StayRef | null>(null);

  const w = wedge.data;
  const g = growth.data;
  return (
    <div className="space-y-4">
      <TargetsCard targets={w?.targets ?? null} canManage={canManage} onSaved={refresh} />

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Feed wedge</CardTitle>
          <CardDescription>
            Paddocks in the rotation by their latest cover{w?.oldestReading ? ` (oldest reading ${shortDay(w.oldestReading)})` : ""}.
            {w?.targets
              ? ` The line runs from your pre-grazing target (${fmt(w.targets.preGrazingTarget)}) down to your residual (${fmt(w.targets.residualTarget)}) across the ${w.placedBy === "area" ? "grazing area" : "paddocks"}.`
              : " Enter your targets to draw the target line."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {wedge.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
          {wedge.error && <p className="text-sm text-red-700">{(wedge.error as Error).message}</p>}
          {w && w.bars.length === 0 && <p className="text-sm text-muted-foreground">No paddock in the rotation has a walk reading yet.</p>}
          {w && w.bars.length > 0 && (
            <>
              <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                <span>Average cover <strong>{fmt(w.averageCover)}</strong> kg DM/ha</span>
                {w.targetAverageCover != null && <span>Line’s average <strong>{fmt(w.targetAverageCover)}</strong></span>}
                {w.grazingAreaHa != null && <span>Grazing area <strong>{fmt(w.grazingAreaHa, 1)}</strong> ha</span>}
              </div>
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={w.bars} margin={{ top: 8, right: 8, bottom: 40, left: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="paddock" angle={-45} textAnchor="end" interval={0} height={60} tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip formatter={(v: any, name: string) => [`${fmt(Number(v))} kg DM/ha`, name === "cover" ? "Cover" : "Target"]} />
                    <Bar dataKey="cover" name="cover">
                      {w.bars.map(b => <Cell key={b.pastureId} fill={b.againstTarget == null ? "#64748b" : b.againstTarget >= 0 ? "#2f9e44" : "#e8590c"} />)}
                    </Bar>
                    {w.targets && <Line dataKey="target" name="target" stroke="#1c7ed6" strokeWidth={2} dot={false} />}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/60 text-left">
                    <tr><th className="px-2 py-1.5">Paddock</th><th className="px-2 py-1.5">Cover</th><th className="px-2 py-1.5">Target</th><th className="px-2 py-1.5">Against target</th><th className="px-2 py-1.5">Grazed in about</th><th className="px-2 py-1.5">Measured</th></tr>
                  </thead>
                  <tbody>
                    {w.bars.map(b => (
                      <tr key={b.pastureId} className="border-t">
                        <td className="px-2 py-1">{b.paddock}{b.grazingNow && <Badge variant="secondary" className="ml-2">Grazing now</Badge>}</td>
                        <td className="px-2 py-1">{fmt(b.cover)}</td>
                        <td className="px-2 py-1">{fmt(b.target)}</td>
                        <td className={`px-2 py-1 ${b.againstTarget == null ? "" : b.againstTarget >= 0 ? "text-green-700" : "text-orange-700"}`}>
                          {b.againstTarget == null ? "—" : `${b.againstTarget >= 0 ? "+" : ""}${fmt(b.againstTarget)}`}
                        </td>
                        <td className="px-2 py-1">{b.grazedInDays == null ? "—" : `${b.grazedInDays} days`}</td>
                        <td className="px-2 py-1 text-muted-foreground">{shortDay(b.measuredOn)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {w && (w.inCrop.length > 0 || w.notMeasured.length > 0 || w.notPasture.length > 0) && (
            <ul className="text-xs text-muted-foreground space-y-0.5">
              {w.inCrop.length > 0 && <li>In crop, so out of the wedge: {w.inCrop.map(c => `${c.paddock} (${c.crop})`).join(", ")}</li>}
              {w.notMeasured.length > 0 && <li>No walk reading yet: {w.notMeasured.map(p => p.paddock).join(", ")}</li>}
              {w.notPasture.length > 0 && <li>Not pasture: {w.notPasture.map(p => `${p.paddock} (${p.type})`).join(", ")}</li>}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Pasture growth, {season}</CardTitle>
          <CardDescription>
            Each paddock’s change in cover divided by the days between walks. A paddock grazed in between is flagged: it counts only
            when the grazing’s pre- and post-grazing covers are entered.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {growth.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
          {growth.error && <p className="text-sm text-red-700">{(growth.error as Error).message}</p>}
          {g && g.chart.length > 0 && (
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={g.chart} margin={{ top: 8, right: 8, bottom: 8, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="day" tickFormatter={shortDay} tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} unit="" />
                  <Tooltip labelFormatter={(d: any) => shortDay(String(d))} formatter={(v: any, _n: any, p: any) => [`${v} kg DM/ha/day (${p.payload.paddocks} paddocks, by ${p.payload.weighting})`, "Farm average"]} />
                  <Line dataKey="growth" stroke="#2f9e44" strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
          {g && g.rows.length === 0 && <p className="text-sm text-muted-foreground">No paddock has two walks in this season yet.</p>}
          {g && g.flagged > 0 && (
            <p className="text-sm inline-flex items-center gap-1 text-orange-800"><AlertTriangle className="h-4 w-4" />{g.flagged} grazed between walks</p>
          )}
          {g && g.rows.length > 0 && (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="bg-muted/60 text-left">
                  <tr><th className="px-2 py-1.5">Paddock</th><th className="px-2 py-1.5">Walks</th><th className="px-2 py-1.5">Covers</th><th className="px-2 py-1.5">Growth (kg DM/ha/day)</th><th className="px-2 py-1.5">Note</th></tr>
                </thead>
                <tbody>
                  {g.rows.slice().reverse().map(r => (
                    <tr key={`${r.pastureId}-${r.to}`} className={`border-t align-top ${r.grazed ? "bg-orange-50" : ""}`}>
                      <td className="px-2 py-1">{r.paddock}</td>
                      <td className="px-2 py-1 whitespace-nowrap">{shortDay(r.from)} → {shortDay(r.to)} ({r.days} d)</td>
                      <td className="px-2 py-1 whitespace-nowrap">{fmt(r.coverFrom)} → {fmt(r.coverTo)}</td>
                      <td className="px-2 py-1 font-medium">{r.growth == null ? "Left out" : fmt(r.growth, 1)}</td>
                      <td className="px-2 py-1 text-xs">
                        {r.note?.replace(/\d{4}-\d{2}-\d{2}/g, d => shortDay(d))}
                        {r.stays.map(s => (
                          <div key={s.id} className="mt-1">
                            {s.mob}: in {shortDay(s.in)}{s.out ? `, out ${shortDay(s.out)}` : ""} · pre {fmt(s.pre)} · post {fmt(s.post)}{" "}
                            <button type="button" className="underline underline-offset-2 text-primary" onClick={() => setCovers(s)}>Enter covers</button>
                          </div>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
      {covers && <CoversForm stay={covers} onClose={saved => { setCovers(null); if (saved) refresh(); }} />}
    </div>
  );
}

function CoversForm({ stay, onClose }: { stay: StayRef; onClose: (saved: boolean) => void }) {
  const [pre, setPre] = useState(stay.pre?.toString() ?? "");
  const [post, setPost] = useState(stay.post?.toString() ?? "");
  const save = useMutation({
    mutationFn: () => landApi(`/api/land/stays/${stay.id}/covers`, {
      method: "PATCH", json: { preGrazingCover: pre === "" ? null : Number(pre), postGrazingCover: post === "" ? null : Number(post) },
    }),
    onSuccess: () => { toast.success("Covers saved"); onClose(true); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Card className="border-primary">
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Covers for {stay.mob}’s grazing ({shortDay(stay.in)}{stay.out ? ` to ${shortDay(stay.out)}` : ""})</CardTitle>
        <CardDescription>kg DM/ha: the cover when the mob went in, and the residual it left.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-end gap-3">
        <div className="space-y-1"><Label htmlFor="pre-cover">Pre-grazing cover</Label><Input id="pre-cover" type="number" min={0} max={10000} className="w-36" value={pre} onChange={e => setPre(e.target.value)} /></div>
        <div className="space-y-1"><Label htmlFor="post-cover">Post-grazing cover</Label><Input id="post-cover" type="number" min={0} max={10000} className="w-36" value={post} onChange={e => setPost(e.target.value)} /></div>
        <Button onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Save</Button>
        <Button variant="outline" onClick={() => onClose(false)}>Cancel</Button>
      </CardContent>
    </Card>
  );
}

function TargetsCard({ targets, canManage, onSaved }: { targets: Targets | null; canManage: boolean; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ pre: "", residual: "", rotation: "" });
  const start = () => {
    setForm({ pre: targets?.preGrazingTarget.toString() ?? "", residual: targets?.residualTarget.toString() ?? "", rotation: targets?.rotationDays.toString() ?? "" });
    setEditing(true);
  };
  const save = useMutation({
    mutationFn: () => landApi("/api/land/targets", {
      method: "PUT", json: { preGrazingTarget: Number(form.pre), residualTarget: Number(form.residual), rotationDays: Number(form.rotation) },
    }),
    onSuccess: () => { toast.success("Targets saved"); setEditing(false); onSaved(); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-lg">Your targets</CardTitle>
          <CardDescription>Pulse doesn’t assume these: enter the ones you farm to. They draw the wedge’s line and set the residual in the feed budget.</CardDescription>
        </div>
        {canManage && !editing && <Button variant="outline" onClick={start}>{targets ? "Change" : "Enter targets"}</Button>}
      </CardHeader>
      <CardContent>
        {!editing ? (
          targets ? (
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              <span>Pre-grazing <strong>{fmt(targets.preGrazingTarget)}</strong> kg DM/ha</span>
              <span>Residual <strong>{fmt(targets.residualTarget)}</strong> kg DM/ha</span>
              <span>Rotation <strong>{targets.rotationDays}</strong> days</span>
            </div>
          ) : <p className="text-sm text-muted-foreground">No targets entered yet.{canManage ? "" : " An owner or manager can enter them."}</p>
        ) : (
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1"><Label htmlFor="t-pre">Pre-grazing target (kg DM/ha)</Label><Input id="t-pre" type="number" className="w-40" value={form.pre} onChange={e => setForm({ ...form, pre: e.target.value })} /></div>
            <div className="space-y-1"><Label htmlFor="t-res">Residual (kg DM/ha)</Label><Input id="t-res" type="number" className="w-40" value={form.residual} onChange={e => setForm({ ...form, residual: e.target.value })} /></div>
            <div className="space-y-1"><Label htmlFor="t-rot">Rotation length (days)</Label><Input id="t-rot" type="number" className="w-32" value={form.rotation} onChange={e => setForm({ ...form, rotation: e.target.value })} /></div>
            <Button onClick={() => save.mutate()} disabled={save.isPending || !form.pre || !form.residual || !form.rotation}>
              {save.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Save
            </Button>
            <Button variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
