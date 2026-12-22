// Performance and cull ranking (build guide X4): every cow ranked from her own records, with the
// farmer's weightings. The order changes as a weighting moves; each cow's line says why she sits
// where she does. The season's keep and cull list is saved once the farmer is happy with it.
import { Fragment, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Download, Save } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Slider } from "@/components/ui/slider";
import { useFarm } from "@/lib/farm-context";
import { safetyApi as api } from "@/lib/safety-people";
import {
  MAX_WEIGHT, RANK_FACTORS, rankCows, type RankingView, type RankWeights,
} from "@shared/cow-ranking";

const fmt = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric" });
const shiftYear = (d: string, by: number) => `${Number(d.slice(0, 4)) + by}${d.slice(4)}`;

export default function CowRankingPage() {
  const { currentFarm } = useFarm();
  const canChange = currentFarm?.role === "owner" || currentFarm?.role === "manager";
  const qc = useQueryClient();
  const [day, setDay] = useState<string | undefined>();
  const key = ["/api/cow-ranking", day ?? "today"];
  const { data, isLoading, error } = useQuery({
    queryKey: key,
    queryFn: () => api<RankingView>(`/api/cow-ranking${day ? `?day=${day}` : ""}`),
  });

  const [weights, setWeights] = useState<RankWeights | null>(null);
  const [cullPercent, setCullPercent] = useState(10);
  const [moved, setMoved] = useState<Record<string, "keep" | "cull">>({});
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!data) return;
    setWeights(data.weights);
    setCullPercent(data.cullPercent);
    setMoved({});
  }, [data]);

  const ranked = useMemo(
    () => (data && weights ? rankCows(data.cows, weights, cullPercent) : []),
    [data, weights, cullPercent],
  );
  const listOf = (id: string, suggested: "keep" | "cull") => moved[id] ?? suggested;
  const culls = ranked.filter(r => listOf(r.animalId, r.list) === "cull").length;

  async function saveWeights() {
    if (!weights) return;
    setBusy(true);
    try {
      await api("/api/cow-ranking/settings", { method: "PUT", json: { weights, cullPercent } });
      toast.success("Weightings saved");
      qc.invalidateQueries({ queryKey: ["/api/cow-ranking"] });
    } catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function saveList() {
    if (!weights || !data) return;
    setBusy(true);
    try {
      await api("/api/cow-ranking/list", { method: "POST", json: { day: data.season.startsOn, weights, cullPercent, moved } });
      toast.success("Keep and cull list saved for the season");
      qc.invalidateQueries({ queryKey: ["/api/cow-ranking"] });
    } catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  }

  function downloadCsv() {
    const rows = [["Rank", "Cow", "Score", "List", "Why"], ...ranked.map(r => [
      String(r.rank), r.tag, String(r.score), listOf(r.animalId, r.list) === "cull" ? "Cull" : "Keep", r.why,
    ])];
    const csv = rows.map(r => r.map(v => `"${v.replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `keep-and-cull-${data!.season.startsOn.slice(0, 4)}-${data!.season.endsOn.slice(2, 4)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  if (isLoading || (!error && !weights)) return <div className="p-6 text-muted-foreground">Loading…</div>;
  if (error || !data || !weights) return <div className="p-6 text-red-700">{(error as Error)?.message ?? "Could not load the ranking"}</div>;

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Keep and cull ranking</h1>
          <p className="text-muted-foreground">
            Each cow ranked from her own records for the {fmt(data.season.startsOn)} to {fmt(data.season.endsOn)} season.
            You set what counts and by how much.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => setDay(shiftYear(data.season.startsOn, -1))}>Previous season</Button>
          <Button variant="outline" size="sm" onClick={() => setDay(shiftYear(data.season.startsOn, 1))}>Next season</Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>What counts</CardTitle>
          <CardDescription>
            A cow gets points on each factor by where she sits in the herd (100 is the best cow, 0 the worst). Her score is the
            weighted average of the factors she has a record for. 0 leaves a factor out.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
            {RANK_FACTORS.map(f => (
              <div key={f.key} className="space-y-1">
                <div className="flex items-center justify-between">
                  <Label htmlFor={`w-${f.key}`}>{f.label}</Label>
                  <span className="w-6 text-right text-sm tabular-nums">{weights[f.key]}</span>
                </div>
                <Slider
                  id={`w-${f.key}`} aria-label={`Weighting for ${f.label}`} min={0} max={MAX_WEIGHT} step={1}
                  value={[weights[f.key]]} disabled={!canChange}
                  onValueChange={([v]) => setWeights(w => (w ? { ...w, [f.key]: v } : w))}
                />
                <p className="text-xs text-muted-foreground">{f.help}</p>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-end gap-4 border-t pt-4">
            <div className="space-y-1">
              <Label htmlFor="cull-percent">Cull list: the bottom</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="cull-percent" type="number" min={0} max={100} className="w-20" value={cullPercent} disabled={!canChange}
                  onChange={e => setCullPercent(Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))))}
                />
                <span className="text-sm">per cent of the herd</span>
              </div>
            </div>
            {canChange && <Button variant="outline" disabled={busy} onClick={saveWeights}>Keep these weightings</Button>}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>The herd, best first</CardTitle>
            <CardDescription>
              {ranked.length} cows; {culls} on the cull list.{" "}
              {data.saved
                ? `This season's list was saved ${new Date(data.saved.savedAt).toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric" })}${data.saved.savedBy ? ` by ${data.saved.savedBy}` : ""}.`
                : "No list saved for this season yet."}
            </CardDescription>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={!ranked.length} onClick={downloadCsv}><Download className="mr-1 h-4 w-4" />CSV</Button>
            {canChange && (
              <Button size="sm" className="bg-pulse-forest" disabled={busy || !ranked.length} onClick={saveList}>
                <Save className="mr-1 h-4 w-4" />Save the season's list
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {!ranked.length ? (
            <p className="text-muted-foreground">No cows in the milking herd have records yet. Cows that have calved, been herd tested or had a lactation recorded show here.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 pr-2">#</th><th className="pr-2">Cow</th><th className="pr-2">Score</th><th className="pr-2">List</th><th>Why</th>
                  </tr>
                </thead>
                <tbody>
                  {ranked.map(r => {
                    const list = listOf(r.animalId, r.list);
                    const isOpen = open === r.animalId;
                    return (
                      <Fragment key={r.animalId}>
                        <tr className="border-b align-top">
                          <td className="py-2 pr-2 tabular-nums">{r.rank}</td>
                          <td className="pr-2">
                            <button className="flex items-center gap-1 font-medium" onClick={() => setOpen(isOpen ? null : r.animalId)} aria-expanded={isOpen}>
                              {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}{r.tag}
                            </button>
                          </td>
                          <td className="pr-2 tabular-nums">{r.score}</td>
                          <td className="pr-2">
                            <div className="flex items-center gap-1">
                              <Badge variant={list === "cull" ? "destructive" : "secondary"}>{list === "cull" ? "Cull" : "Keep"}</Badge>
                              {canChange && (
                                <button
                                  className="text-xs underline"
                                  onClick={() => setMoved(m => {
                                    const next = { ...m }, to = list === "cull" ? "keep" : "cull";
                                    if (to === r.list) delete next[r.animalId]; else next[r.animalId] = to;
                                    return next;
                                  })}
                                >{list === "cull" ? "Keep her" : "Cull her"}</button>
                              )}
                              {moved[r.animalId] && <span className="text-xs text-muted-foreground">(by hand)</span>}
                            </div>
                          </td>
                          <td className="text-muted-foreground">{r.why}</td>
                        </tr>
                        {isOpen && (
                          <tr className="border-b bg-muted/30">
                            <td />
                            <td colSpan={4} className="py-2">
                              <table className="w-full text-xs">
                                <thead>
                                  <tr className="text-left text-muted-foreground">
                                    <th className="pr-2">Factor</th><th className="pr-2">Her record</th><th className="pr-2">Herd</th><th className="pr-2">Points</th><th>Weighting</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {r.factors.map(f => (
                                    <tr key={f.factor}>
                                      <td className="pr-2">{RANK_FACTORS.find(x => x.key === f.factor)!.label}</td>
                                      <td className="pr-2">{f.value}</td>
                                      <td className="pr-2">{f.herd}</td>
                                      <td className="pr-2 tabular-nums">{f.points ?? "not counted"}</td>
                                      <td className="tabular-nums">{f.weight}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                              <p className="mt-1 text-xs text-muted-foreground">Her score is based on {r.counted} of {RANK_FACTORS.length} factors.</p>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
