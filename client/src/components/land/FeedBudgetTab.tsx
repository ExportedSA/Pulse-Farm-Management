// L6: a weekly feed budget. Demand is the register's head count in each class × the intake the
// farmer enters; supply is pasture above the residual, growth (measured, or entered per week) and
// the supplement planned to be fed.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fmt, landApi, localDay, shortDay } from "@/lib/land";

interface Week {
  week: number; from: string; to: string; growthRate: number | null; growthSource: string | null; growth: number | null;
  supplementFed: number; demand: number | null; balance: number | null; state: "surplus" | "deficit" | null;
  pastureAvailableAtEnd: number | null; supplementLeft: number;
}
interface Budget {
  start: string; weeks: Week[]; classes: { stockClass: string; head: number; intake: number | null; kgDmPerDay: number | null }[];
  demandPerDay: number | null; grazingAreaHa: number; averageCover: number | null; residual: number | null; pastureAvailableKgDm: number | null;
  measuredGrowth: { day: string; growth: number } | null;
  supplements: { key: string; product: string; unit: string; quantity: number; kgDmPerUnit: number | null; kgDm: number | null }[];
  supplementKgDm: number; supplementOverplanned: boolean; missing: string[];
  leftOut: { inCrop: { paddock: string }[]; notMeasured: { paddock: string }[] };
}
interface Settings { intakes: Record<string, number>; supplementDm: Record<string, number> }

export function FeedBudgetTab({ canManage }: { canManage: boolean }) {
  const queryClient = useQueryClient();
  const [start, setStart] = useState(localDay());
  const [weeks, setWeeks] = useState(8);
  const [growth, setGrowth] = useState<string[]>([]);
  const [fed, setFed] = useState<string[]>([]);
  const request = {
    start, weeks,
    growth: Array.from({ length: weeks }, (_, i) => (growth[i] ? Number(growth[i]) : null)),
    supplementFed: Array.from({ length: weeks }, (_, i) => (fed[i] ? Number(fed[i]) : null)),
  };
  const budget = useQuery({
    queryKey: ["/api/land/feed-budget", request],
    queryFn: () => landApi<Budget>("/api/land/feed-budget", { method: "POST", json: request }),
  });
  const settings = useQuery({ queryKey: ["/api/land/feed-budget/settings"], queryFn: () => landApi<Settings>("/api/land/feed-budget/settings") });
  const [intakes, setIntakes] = useState<Record<string, string>>({});
  const [dm, setDm] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!settings.data) return;
    setIntakes(Object.fromEntries(Object.entries(settings.data.intakes).map(([k, v]) => [k, String(v)])));
    setDm(Object.fromEntries(Object.entries(settings.data.supplementDm).map(([k, v]) => [k, String(v)])));
  }, [settings.data]);
  const save = useMutation({
    mutationFn: () => landApi("/api/land/feed-budget/settings", { method: "PUT", json: {
      intakes: Object.fromEntries(Object.entries(intakes).filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)])),
      supplementDm: Object.fromEntries(Object.entries(dm).filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)])),
    } }),
    onSuccess: () => { toast.success("Feed budget inputs saved"); queryClient.invalidateQueries({ queryKey: ["/api/land/feed-budget"] }); queryClient.invalidateQueries({ queryKey: ["/api/land/feed-budget/settings"] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  const b = budget.data;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Feed budget</CardTitle>
          <CardDescription>
            Demand is the animal register’s head count in each class × the intake you enter. Supply is pasture above your residual,
            plus growth (the latest measured from walks, unless you enter a week’s own), plus the supplement you plan to feed.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1"><Label htmlFor="fb-start">Starting</Label><Input id="fb-start" type="date" className="w-40" value={start} onChange={e => setStart(e.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor="fb-weeks">Weeks</Label>
              <select id="fb-weeks" className="h-9 rounded-md border bg-background px-2 text-sm" value={weeks} onChange={e => setWeeks(Number(e.target.value))}>
                {[4, 6, 8, 10, 12, 16].map(n => <option key={n} value={n}>{n}</option>)}
              </select></div>
          </div>

          {b && (
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <h3 className="text-sm font-semibold mb-1">Intake per head (kg DM/day)</h3>
                <table className="w-full text-sm">
                  <thead className="text-left text-muted-foreground"><tr><th>Class</th><th>Head</th><th>Intake</th><th>kg DM/day</th></tr></thead>
                  <tbody>
                    {b.classes.map(c => (
                      <tr key={c.stockClass} className="border-t">
                        <td className="py-1">{c.stockClass}</td><td>{c.head}</td>
                        <td>{canManage
                          ? <Input aria-label={`Intake for ${c.stockClass}`} type="number" min={0} step="0.1" className="h-8 w-24" value={intakes[c.stockClass] ?? ""} onChange={e => setIntakes({ ...intakes, [c.stockClass]: e.target.value })} />
                          : fmt(c.intake, 1)}</td>
                        <td>{fmt(c.kgDmPerDay, 1)}</td>
                      </tr>
                    ))}
                    {b.classes.length === 0 && <tr><td colSpan={4} className="py-1 text-muted-foreground">No animals in the register on that day.</td></tr>}
                  </tbody>
                </table>
              </div>
              <div>
                <h3 className="text-sm font-semibold mb-1">Supplements on hand</h3>
                <table className="w-full text-sm">
                  <thead className="text-left text-muted-foreground"><tr><th>Feed</th><th>On hand</th><th>kg DM per unit</th><th>kg DM</th></tr></thead>
                  <tbody>
                    {b.supplements.map(s => (
                      <tr key={s.key} className="border-t">
                        <td className="py-1">{s.product}</td><td>{fmt(s.quantity, 2)} {s.unit}</td>
                        <td>{s.unit === "kg DM" ? "1" : canManage
                          ? <Input aria-label={`kg DM per ${s.unit} of ${s.product}`} type="number" min={0} className="h-8 w-24" value={dm[s.key] ?? ""} onChange={e => setDm({ ...dm, [s.key]: e.target.value })} />
                          : fmt(s.kgDmPerUnit)}</td>
                        <td>{fmt(s.kgDm)}</td>
                      </tr>
                    ))}
                    {b.supplements.length === 0 && <tr><td colSpan={4} className="py-1 text-muted-foreground">No supplements on hand in feed records.</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {canManage && b && <Button variant="outline" onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Save intakes and DM</Button>}
        </CardContent>
      </Card>

      {budget.isLoading && <p className="text-sm text-muted-foreground">Working it out…</p>}
      {budget.error && <p className="text-sm text-red-700">{(budget.error as Error).message}</p>}
      {b && (
        <Card>
          <CardContent className="pt-4 space-y-3">
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              <span>Demand <strong>{fmt(b.demandPerDay)}</strong> kg DM/day</span>
              <span>Grazing area <strong>{fmt(b.grazingAreaHa, 1)}</strong> ha</span>
              <span>Average cover <strong>{fmt(b.averageCover)}</strong></span>
              <span>Above the residual ({fmt(b.residual)}) <strong>{fmt(b.pastureAvailableKgDm)}</strong> kg DM</span>
              <span>Supplements <strong>{fmt(b.supplementKgDm)}</strong> kg DM</span>
              <span>Measured growth {b.measuredGrowth ? <strong>{fmt(b.measuredGrowth.growth, 1)} to {shortDay(b.measuredGrowth.day)}</strong> : "none yet"}</span>
            </div>
            {b.missing.length > 0 && (
              <p className="text-sm text-orange-800 inline-flex items-start gap-1"><AlertTriangle className="h-4 w-4 mt-0.5" />Still needed: {b.missing.join("; ")}</p>
            )}
            {b.supplementOverplanned && <p className="text-sm text-red-700">More supplement is planned than is on hand.</p>}
            {b.weeks.some(w => w.balance != null) && (
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={b.weeks} margin={{ top: 8, right: 8, bottom: 8, left: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="week" tickFormatter={(w: any) => `Wk ${w}`} tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <ReferenceLine y={0} stroke="#495057" />
                    <Tooltip formatter={(v: any) => [`${fmt(Number(v))} kg DM`, "Balance"]} labelFormatter={(w: any) => `Week ${w}`} />
                    <Bar dataKey="balance">{b.weeks.map(w => <Cell key={w.week} fill={(w.balance ?? 0) >= 0 ? "#2f9e44" : "#e03131"} />)}</Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="bg-muted/60 text-left">
                  <tr><th className="px-2 py-1.5">Week</th><th className="px-2 py-1.5">Growth (kg DM/ha/day)</th><th className="px-2 py-1.5">Growth (kg DM)</th><th className="px-2 py-1.5">Supplement fed (kg DM)</th><th className="px-2 py-1.5">Demand</th><th className="px-2 py-1.5">Balance</th><th className="px-2 py-1.5">Pasture above residual at the end</th></tr>
                </thead>
                <tbody>
                  {b.weeks.map((w, i) => (
                    <tr key={w.week} className="border-t">
                      <td className="px-2 py-1 whitespace-nowrap">{w.week}: {shortDay(w.from)}</td>
                      <td className="px-2 py-1">
                        <Input aria-label={`Growth for week ${w.week}`} type="number" min={0} className="h-8 w-24" placeholder={w.growthSource === "entered" ? "" : fmt(b.measuredGrowth?.growth ?? null, 1)}
                          value={growth[i] ?? ""} onChange={e => { const next = [...growth]; next[i] = e.target.value; setGrowth(next); }} />
                      </td>
                      <td className="px-2 py-1">{fmt(w.growth)}</td>
                      <td className="px-2 py-1">
                        <Input aria-label={`Supplement fed in week ${w.week}`} type="number" min={0} className="h-8 w-28" value={fed[i] ?? ""} onChange={e => { const next = [...fed]; next[i] = e.target.value; setFed(next); }} />
                      </td>
                      <td className="px-2 py-1">{fmt(w.demand)}</td>
                      <td className="px-2 py-1">{w.state ? <Badge variant={w.state === "surplus" ? "secondary" : "destructive"}>{w.state === "surplus" ? "+" : ""}{fmt(w.balance)} {w.state}</Badge> : "—"}</td>
                      <td className={`px-2 py-1 ${(w.pastureAvailableAtEnd ?? 0) < 0 ? "text-red-700 font-medium" : ""}`}>{fmt(w.pastureAvailableAtEnd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {(b.leftOut.inCrop.length > 0 || b.leftOut.notMeasured.length > 0) && (
              <p className="text-xs text-muted-foreground">
                Not in the grazing area: {[...b.leftOut.inCrop.map(p => `${p.paddock} (in crop)`), ...b.leftOut.notMeasured.map(p => `${p.paddock} (no walk reading)`)].join(", ")}
              </p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
