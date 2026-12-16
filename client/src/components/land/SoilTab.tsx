// L5: soil tests per paddock, entered or imported from the lab's CSV, with trends.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Plus, Trash2, Upload } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SOIL_TEST_SUGGESTIONS } from "@shared/land";
import { fmt, landApi, localDay, shortDay, type PaddockOption } from "@/lib/land";

interface Result { test: string; value: number; unit: string | null }
interface SoilTest { id: string; pastureIds: string[]; paddocks: string[]; sampledOn: string; lab: string | null; labRef: string | null; results: Result[]; source: string; fileName: string | null }
interface Trend { pastureId: string; paddock: string; tests: number; series: { test: string; unit: string | null; points: { sampledOn: string; value: number }[]; change: number | null }[] }

const select = "h-9 rounded-md border bg-background px-2 text-sm";

export function SoilTab({ canManage, paddocks }: { canManage: boolean; paddocks: PaddockOption[] }) {
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["/api/land/soil-tests"], queryFn: () => landApi<{ tests: SoilTest[]; trends: Trend[] }>("/api/land/soil-tests") });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/land/soil-tests"] });
  const [mode, setMode] = useState<null | "enter" | "import">(null);
  const remove = useMutation({
    mutationFn: (id: string) => landApi(`/api/land/soil-tests/${id}`, { method: "DELETE" }),
    onSuccess: () => { toast.success("Soil test deleted"); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
          <div>
            <CardTitle className="text-lg">Soil tests</CardTitle>
            <CardDescription>Results as the lab reports them (test, value and unit), per paddock or block of paddocks.</CardDescription>
          </div>
          {canManage && !mode && (
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setMode("import")}><Upload className="h-4 w-4 mr-1" />Import a lab file</Button>
              <Button onClick={() => setMode("enter")}><Plus className="h-4 w-4 mr-1" />Enter results</Button>
            </div>
          )}
        </CardHeader>
        {mode === "enter" && <CardContent><EnterForm paddocks={paddocks} onClose={saved => { setMode(null); if (saved) refresh(); }} /></CardContent>}
        {mode === "import" && <CardContent><ImportForm onClose={saved => { setMode(null); if (saved) refresh(); }} /></CardContent>}
      </Card>

      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="text-sm text-red-700">{(error as Error).message}</p>}
      {data && data.trends.length === 0 && <p className="text-sm text-muted-foreground">No soil tests yet.</p>}
      {data && data.trends.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">Trends by paddock</CardTitle></CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/60 text-left"><tr><th className="px-2 py-1.5">Paddock</th><th className="px-2 py-1.5">Test</th><th className="px-2 py-1.5">Results, oldest first</th><th className="px-2 py-1.5">Change since the last</th></tr></thead>
              <tbody>
                {data.trends.flatMap(t => t.series.map((s, i) => (
                  <tr key={`${t.pastureId}-${s.test}-${s.unit}`} className="border-t">
                    <td className="px-2 py-1">{i === 0 ? t.paddock : ""}</td>
                    <td className="px-2 py-1">{s.test}{s.unit ? ` (${s.unit})` : ""}</td>
                    <td className="px-2 py-1">{s.points.map(p => `${fmt(p.value, 1)} (${shortDay(p.sampledOn)})`).join(" → ")}</td>
                    <td className="px-2 py-1">{s.change == null ? "—" : `${s.change > 0 ? "+" : ""}${s.change}`}</td>
                  </tr>
                )))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
      {data && data.tests.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">Every test</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {data.tests.map(t => (
              <div key={t.id} className="flex flex-wrap items-start justify-between gap-2 border-b pb-2 text-sm">
                <div>
                  <div className="font-medium">{shortDay(t.sampledOn)} · {t.paddocks.join(", ")}</div>
                  <div className="text-xs text-muted-foreground">{[t.lab, t.labRef, t.source === "imported" ? `imported from ${t.fileName ?? "a file"}` : null].filter(Boolean).join(" · ")}</div>
                  <div>{t.results.map(r => `${r.test} ${fmt(r.value, 1)}${r.unit ? ` ${r.unit}` : ""}`).join(" · ")}</div>
                </div>
                {canManage && <Button size="sm" variant="ghost" onClick={() => remove.mutate(t.id)} disabled={remove.isPending}><Trash2 className="h-4 w-4" /><span className="sr-only">Delete</span></Button>}
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function EnterForm({ paddocks, onClose }: { paddocks: PaddockOption[]; onClose: (saved: boolean) => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [f, setF] = useState({ sampledOn: localDay(), lab: "", labRef: "" });
  const [rows, setRows] = useState<{ test: string; value: string; unit: string }[]>([{ test: "Olsen P", value: "", unit: "" }]);
  const save = useMutation({
    mutationFn: () => landApi("/api/land/soil-tests", { method: "POST", json: {
      pastureIds: picked, sampledOn: f.sampledOn, lab: f.lab || null, labRef: f.labRef || null,
      results: rows.filter(r => r.test.trim() && r.value !== "").map(r => ({ test: r.test.trim(), value: Number(r.value), unit: r.unit.trim() || null })),
    } }),
    onSuccess: () => { toast.success("Soil test saved"); onClose(true); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <div className="space-y-3">
      <datalist id="soil-tests">{SOIL_TEST_SUGGESTIONS.map(s => <option key={s} value={s} />)}</datalist>
      <div>
        <Label>Paddocks the sample covers</Label>
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          {paddocks.map(p => (
            <label key={p.id} className="flex items-center gap-1 text-sm">
              <input type="checkbox" checked={picked.includes(p.id)} onChange={e => setPicked(e.target.checked ? [...picked, p.id] : picked.filter(x => x !== p.id))} />{p.name}
            </label>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap gap-3">
        <div className="space-y-1"><Label htmlFor="s-date">Sampled</Label><Input id="s-date" type="date" className="w-40" value={f.sampledOn} onChange={e => setF({ ...f, sampledOn: e.target.value })} /></div>
        <div className="space-y-1"><Label htmlFor="s-lab">Lab</Label><Input id="s-lab" className="w-48" value={f.lab} onChange={e => setF({ ...f, lab: e.target.value })} /></div>
        <div className="space-y-1"><Label htmlFor="s-ref">Lab reference</Label><Input id="s-ref" className="w-40" value={f.labRef} onChange={e => setF({ ...f, labRef: e.target.value })} /></div>
      </div>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <div className="space-y-1"><Label htmlFor={`r-t-${i}`}>Test</Label><Input id={`r-t-${i}`} list="soil-tests" className="w-56" value={r.test} onChange={e => setRows(rows.map((x, j) => j === i ? { ...x, test: e.target.value } : x))} /></div>
            <div className="space-y-1"><Label htmlFor={`r-v-${i}`}>Result</Label><Input id={`r-v-${i}`} type="number" step="any" className="w-28" value={r.value} onChange={e => setRows(rows.map((x, j) => j === i ? { ...x, value: e.target.value } : x))} /></div>
            <div className="space-y-1"><Label htmlFor={`r-u-${i}`}>Unit (as the lab gives it)</Label><Input id={`r-u-${i}`} className="w-36" value={r.unit} onChange={e => setRows(rows.map((x, j) => j === i ? { ...x, unit: e.target.value } : x))} /></div>
          </div>
        ))}
        <Button size="sm" variant="outline" onClick={() => setRows([...rows, { test: "", value: "", unit: "" }])}><Plus className="h-4 w-4 mr-1" />Another result</Button>
      </div>
      <div className="flex gap-2">
        <Button onClick={() => save.mutate()} disabled={!picked.length || !rows.some(r => r.test.trim() && r.value !== "") || save.isPending}>{save.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Save</Button>
        <Button variant="outline" onClick={() => onClose(false)}>Cancel</Button>
      </div>
    </div>
  );
}

interface ImportResult { rows: number; ready: number; saved: number; problems: { row: number; problem: string }[]; preview: { paddocks: string[]; sampledOn: string; results: Result[] }[] }

function ImportForm({ onClose }: { onClose: (saved: boolean) => void }) {
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [rows, setRows] = useState<string[][]>([]);
  const [headerRow, setHeaderRow] = useState(1);
  const [paddockColumn, setPaddockColumn] = useState(-1);
  const [dateColumn, setDateColumn] = useState(-1);
  const [sampledOn, setSampledOn] = useState("");
  const [labRefColumn, setLabRefColumn] = useState(-1);
  const [lab, setLab] = useState("");
  const [tests, setTests] = useState<Record<number, { test: string; unit: string }>>({});
  const [result, setResult] = useState<ImportResult | null>(null);

  const read = async (f: File) => {
    const text = await f.text();
    setFile({ name: f.name, text });
    try {
      const preview = await landApi<{ rows: string[][] }>("/api/land/soil-tests/import/preview", { method: "POST", json: { text } });
      setRows(preview.rows);
    } catch (e) { toast.error((e as Error).message); }
  };
  const headings = rows[headerRow - 1] ?? [];
  const body = () => ({
    fileName: file?.name, text: file?.text, headerRow, paddockColumn,
    dateColumn: dateColumn >= 0 ? dateColumn : null, sampledOn: dateColumn < 0 ? sampledOn || null : null,
    labRefColumn: labRefColumn >= 0 ? labRefColumn : null, lab: lab || null,
    tests: Object.entries(tests).filter(([, t]) => t.test.trim()).map(([c, t]) => ({ column: Number(c), test: t.test.trim(), unit: t.unit.trim() || null })),
  });
  const check = useMutation({
    mutationFn: (commit: boolean) => landApi<ImportResult>(`/api/land/soil-tests/import${commit ? "?commit=1" : ""}`, { method: "POST", json: body() }),
    onSuccess: (r, commit) => {
      setResult(r);
      if (commit && r.saved) { toast.success(`${r.saved} soil tests imported`); onClose(true); }
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const colSelect = (id: string, value: number, set: (n: number) => void, none: string) => (
    <select id={id} className={select} value={value} onChange={e => set(Number(e.target.value))}>
      <option value={-1}>{none}</option>{headings.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
    </select>
  );
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        A CSV from the lab. Say which column is which: Pulse doesn’t guess a lab’s layout. Paddocks are matched by name or number; a
        cell can list several (separated by ;) for a block. Every row is checked before anything is saved.
      </p>
      <Input type="file" accept=".csv,.txt,text/csv" onChange={e => e.target.files?.[0] && read(e.target.files[0])} />
      {rows.length > 0 && (
        <>
          <div className="overflow-x-auto rounded-md border max-h-48">
            <table className="text-xs">
              <tbody>{rows.map((r, i) => <tr key={i} className={`border-t ${i === headerRow - 1 ? "bg-muted font-medium" : ""}`}><td className="px-1 text-muted-foreground">{i + 1}</td>{r.map((c, j) => <td key={j} className="px-2 py-0.5 whitespace-nowrap">{c}</td>)}</tr>)}</tbody>
            </table>
          </div>
          <div className="flex flex-wrap gap-3">
            <div className="space-y-1"><Label htmlFor="i-head">Headings are on row</Label><Input id="i-head" type="number" min={1} className="w-20" value={headerRow} onChange={e => setHeaderRow(Math.max(1, Number(e.target.value)))} /></div>
            <div className="space-y-1"><Label htmlFor="i-pdk">Paddock column</Label>{colSelect("i-pdk", paddockColumn, setPaddockColumn, "Pick one")}</div>
            <div className="space-y-1"><Label htmlFor="i-date">Date column</Label>{colSelect("i-date", dateColumn, setDateColumn, "No date column")}</div>
            {dateColumn < 0 && <div className="space-y-1"><Label htmlFor="i-sampled">Sampled on</Label><Input id="i-sampled" type="date" value={sampledOn} onChange={e => setSampledOn(e.target.value)} /></div>}
            <div className="space-y-1"><Label htmlFor="i-ref">Lab reference column</Label>{colSelect("i-ref", labRefColumn, setLabRefColumn, "None")}</div>
            <div className="space-y-1"><Label htmlFor="i-lab">Lab</Label><Input id="i-lab" className="w-44" value={lab} onChange={e => setLab(e.target.value)} /></div>
          </div>
          <div>
            <Label>Result columns: name the test (and unit) for each column to import</Label>
            <datalist id="soil-tests-import">{SOIL_TEST_SUGGESTIONS.map(s => <option key={s} value={s} />)}</datalist>
            <div className="mt-1 grid gap-2 sm:grid-cols-2">
              {headings.map((h, i) => (i === paddockColumn || i === dateColumn || i === labRefColumn) ? null : (
                <div key={i} className="flex items-center gap-2 text-sm">
                  <span className="w-32 truncate" title={h}>{h || `Column ${i + 1}`}</span>
                  <Input list="soil-tests-import" placeholder="Test (blank to skip)" className="h-8" value={tests[i]?.test ?? ""} onChange={e => setTests({ ...tests, [i]: { test: e.target.value, unit: tests[i]?.unit ?? "" } })} />
                  <Input placeholder="Unit" className="h-8 w-24" value={tests[i]?.unit ?? ""} onChange={e => setTests({ ...tests, [i]: { test: tests[i]?.test ?? "", unit: e.target.value } })} />
                </div>
              ))}
            </div>
          </div>
          {result && (
            <div className={`rounded-md border p-2 text-sm ${result.problems.length ? "border-red-200 bg-red-50" : "border-green-200 bg-green-50"}`}>
              {result.problems.length
                ? <><p className="font-medium">Nothing saved: fix these rows first</p><ul className="list-disc pl-5">{result.problems.map((p, i) => <li key={i}>Row {p.row}: {p.problem}</li>)}</ul></>
                : <><p className="font-medium">{result.ready} of {result.rows} rows ready</p>
                    <ul className="text-xs">{result.preview.slice(0, 5).map((p, i) => <li key={i}>{p.paddocks.join(", ")} · {shortDay(p.sampledOn)} · {p.results.map(r => `${r.test} ${r.value}`).join(", ")}</li>)}</ul></>}
            </div>
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => check.mutate(false)} disabled={paddockColumn < 0 || check.isPending}>Check</Button>
            <Button onClick={() => check.mutate(true)} disabled={!result || result.problems.length > 0 || !result.ready || check.isPending}>
              {check.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Import {result?.ready ?? ""}
            </Button>
            <Button variant="ghost" onClick={() => onClose(false)}>Cancel</Button>
          </div>
        </>
      )}
    </div>
  );
}
