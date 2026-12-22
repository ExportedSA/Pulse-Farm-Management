// L2 grazing days and L4 paddock nutrients: read-only reports worked out from records.
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Download } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { fmt, landApi, shortDay } from "@/lib/land";

interface GrazingRow { pastureId: string; paddock: string; areaHa: number | null; stays: number; daysGrazed: number; animalGrazingDays: number; perHa: number | null; headUnknown: number }
interface Grazing { season: string; from: string; to: string; rows: GrazingRow[]; totals: { daysGrazed: number; animalGrazingDays: number }; noArea: string[]; headUnknown: number }

export function GrazingDaysTab({ season }: { season: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["/api/land/grazing-days", season],
    queryFn: () => landApi<Grazing>(`/api/land/grazing-days?season=${encodeURIComponent(season)}`),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Grazing days, {season}</CardTitle>
        <CardDescription>
          From mob moves: the days each paddock had stock in (two mobs together count once), and animal grazing days per hectare
          (head × days ÷ hectares).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {error && <p className="text-sm text-red-700">{(error as Error).message}</p>}
        {data && (
          <>
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="bg-muted/60 text-left">
                  <tr><th className="px-2 py-1.5">Paddock</th><th className="px-2 py-1.5">Area (ha)</th><th className="px-2 py-1.5">Grazings</th><th className="px-2 py-1.5">Days grazed</th><th className="px-2 py-1.5">Animal grazing days</th><th className="px-2 py-1.5">Per ha</th></tr>
                </thead>
                <tbody>
                  {data.rows.map(r => (
                    <tr key={r.pastureId} className="border-t">
                      <td className="px-2 py-1">{r.paddock}</td>
                      <td className="px-2 py-1">{fmt(r.areaHa, 1)}</td>
                      <td className="px-2 py-1">{r.stays}</td>
                      <td className="px-2 py-1">{fmt(r.daysGrazed, 1)}</td>
                      <td className="px-2 py-1">{fmt(r.animalGrazingDays, 1)}{r.headUnknown > 0 && <Badge variant="outline" className="ml-2">{r.headUnknown} without a head count</Badge>}</td>
                      <td className="px-2 py-1 font-medium">{fmt(r.perHa, 1)}</td>
                    </tr>
                  ))}
                  <tr className="border-t bg-muted/30 font-medium">
                    <td className="px-2 py-1">Farm</td><td /><td /><td className="px-2 py-1">{fmt(data.totals.daysGrazed, 1)}</td><td className="px-2 py-1">{fmt(data.totals.animalGrazingDays, 1)}</td><td />
                  </tr>
                </tbody>
              </table>
            </div>
            {data.noArea.length > 0 && <p className="text-xs text-muted-foreground">No area, so no per-hectare figure: {data.noArea.join(", ")}</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}

interface NutrientRow {
  pastureId: string; paddock: string; areaHa: number | null; applications: number; syntheticN: number; effluentN: number; totalN: number;
  p: number; k: number; s: number; notStated: string[]; nitrogenYearSyntheticN: number; overCap: boolean; inCropThisNitrogenYear: string | null;
}
interface Nutrients {
  season: string; nitrogenYear: { from: string; to: string }; capKgPerHa: number; capSource: string; rows: NutrientRow[];
  incomplete: { id: string; title: string; date: string; reason: string }[]; notByPaddock: { id: string; title: string; date: string }[];
  patchy?: { id: string; title: string; date: string; missedHa: number; plannedHa: number }[];
}

export function NutrientsTab({ season }: { season: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["/api/land/nutrients", season],
    queryFn: () => landApi<Nutrients>(`/api/land/nutrients?season=${encodeURIComponent(season)}`),
  });
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-lg">Paddock nutrients, {season}</CardTitle>
          <CardDescription>
            kg/ha applied, from fertiliser and effluent records and the analysis saved on each (from the product catalogue, or the
            effluent analysis entered). Nothing is estimated: a record without what’s needed is listed below.
          </CardDescription>
        </div>
        <Button variant="outline" asChild><a href={`/api/land/nutrients.csv?season=${encodeURIComponent(season)}`}><Download className="h-4 w-4 mr-1" />CSV</a></Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {error && <p className="text-sm text-red-700">{(error as Error).message}</p>}
        {data && (
          <>
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="bg-muted/60 text-left">
                  <tr>
                    <th className="px-2 py-1.5">Paddock</th><th className="px-2 py-1.5">Synthetic N</th><th className="px-2 py-1.5">Effluent N</th>
                    <th className="px-2 py-1.5">P</th><th className="px-2 py-1.5">K</th><th className="px-2 py-1.5">S</th>
                    <th className="px-2 py-1.5">Synthetic N, {shortDay(data.nitrogenYear.from)} to {shortDay(data.nitrogenYear.to)} (cap {data.capKgPerHa})</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map(r => (
                    <tr key={r.pastureId} className="border-t align-top">
                      <td className="px-2 py-1">{r.paddock}{r.applications === 0 && <span className="text-xs text-muted-foreground"> · nothing applied</span>}</td>
                      <td className="px-2 py-1">{fmt(r.syntheticN, 1)}</td>
                      <td className="px-2 py-1">{fmt(r.effluentN, 1)}</td>
                      <td className="px-2 py-1">{fmt(r.p, 1)}</td>
                      <td className="px-2 py-1">{fmt(r.k, 1)}</td>
                      <td className="px-2 py-1">{fmt(r.s, 1)}{r.notStated.length > 0 && <div className="text-xs text-muted-foreground">{r.notStated.join(", ")} not stated in an analysis</div>}</td>
                      <td className={`px-2 py-1 ${r.overCap ? "text-red-700 font-medium" : ""}`}>
                        {fmt(r.nitrogenYearSyntheticN, 1)}{r.overCap && " (over the cap)"}
                        {r.inCropThisNitrogenYear && <div className="text-xs text-muted-foreground">In crop that year ({r.inCropThisNitrogenYear})</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.incomplete.length > 0 && (
              <div className="rounded-md border border-orange-200 bg-orange-50 p-3 text-sm">
                <p className="font-medium inline-flex items-center gap-1"><AlertTriangle className="h-4 w-4" />Not counted</p>
                <ul className="list-disc pl-5">{data.incomplete.map(x => <li key={x.id}>{x.title} ({shortDay(x.date)}): {x.reason}</li>)}</ul>
              </div>
            )}
            {(data.patchy?.length ?? 0) > 0 && (
              <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm">
                <p className="font-medium inline-flex items-center gap-1"><AlertTriangle className="h-4 w-4" />Spreading proof shows missed areas</p>
                <p className="text-xs text-muted-foreground">These are counted as if the whole area was spread. Check the figures against the proof.</p>
                <ul className="list-disc pl-5">{data.patchy!.map(x => <li key={x.id}>{x.title} ({shortDay(x.date)}): {x.missedHa.toFixed(2)} ha of {x.plannedHa.toFixed(2)} ha missed</li>)}</ul>
              </div>
            )}
            {data.notByPaddock.length > 0 && (
              <p className="text-xs text-muted-foreground">Drawn as an area with no paddock, so not in a paddock’s figures: {data.notByPaddock.map(x => `${x.title} (${shortDay(x.date)})`).join(", ")}</p>
            )}
            <p className="text-xs text-muted-foreground">Source for the cap: {data.capSource}</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
