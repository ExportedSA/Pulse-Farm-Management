// Phones and partners (build guide R3–R6): bring in MINDA and Farm Source export files, check
// spreading files against fertiliser and effluent records, and send expenses to Xero.
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as XLSX from "xlsx";
import { MapContainer, TileLayer, GeoJSON as GeoJSONLayer, useMap } from "react-leaflet";
import L from "leaflet";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Download, FileUp, Link2, Loader2, Unlink } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFarm } from "@/lib/farm-context";
import { readMapFile } from "@/lib/farm-map";
import { IMPORT_KINDS, autoMatch, importKind, type ImportKind, type ImportReport } from "@shared/partner-imports";

async function call<T>(url: string, init?: { method?: string; json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? "GET", credentials: "include",
    headers: init?.json !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

const NONE = "__none";
const nz = (n: number, dp = 2) => n.toLocaleString("en-NZ", { maximumFractionDigits: dp, minimumFractionDigits: dp });

export default function PartnersPage() {
  const { currentFarm } = useFarm();
  const canManage = currentFarm?.role === "owner" || currentFarm?.role === "manager";
  const tab = new URLSearchParams(window.location.search).get("tab") ?? "files";
  if (!canManage) {
    return <div className="p-6 text-sm text-muted-foreground">Only farm owners and managers can bring in partner files or link Xero.</div>;
  }
  return (
    <div className="p-4 md:p-6 space-y-4 max-w-6xl">
      <div>
        <h1 className="text-2xl font-semibold">Partner files and links</h1>
        <p className="text-sm text-muted-foreground">Bring in what MINDA, Farm Source, TracMap and C-Dax let you download, and send expenses to Xero.</p>
      </div>
      <Tabs defaultValue={tab}>
        <TabsList>
          <TabsTrigger value="files">MINDA and Farm Source</TabsTrigger>
          <TabsTrigger value="spreading">Spreading proof</TabsTrigger>
          <TabsTrigger value="xero">Xero</TabsTrigger>
        </TabsList>
        <TabsContent value="files"><ImportFiles /></TabsContent>
        <TabsContent value="spreading"><SpreadingProof /></TabsContent>
        <TabsContent value="xero"><XeroLink isOwner={currentFarm?.role === "owner"} /></TabsContent>
      </Tabs>
    </div>
  );
}

// ===== R3, R4: export files =====

/** The first sheet of a CSV or Excel file, as rows keyed by heading. CSV text is kept as written
 * (raw), so 03/08/2026 stays day-first rather than being read as an American date. */
async function readTable(file: File): Promise<{ headings: string[]; rows: Record<string, unknown>[] }> {
  const csv = /\.(csv|txt)$/i.test(file.name);
  const wb = csv ? XLSX.read(await file.text(), { type: "string", raw: true }) : XLSX.read(await file.arrayBuffer(), { type: "array" });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) throw new Error("The file has no sheet");
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "", raw: true });
  const headings = (XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, range: 0 })[0] ?? []).map(h => String(h ?? "").trim()).filter(Boolean);
  return { headings, rows };
}

function ImportFiles() {
  const qc = useQueryClient();
  const [kind, setKind] = useState<ImportKind>("minda-herd-tests");
  const def = importKind(kind)!;
  const [file, setFile] = useState<{ name: string; headings: string[]; rows: Record<string, unknown>[] } | null>(null);
  const [match, setMatch] = useState<Record<string, string>>({});
  const [report, setReport] = useState<ImportReport | null>(null);
  const [busy, setBusy] = useState<"check" | "save" | null>(null);

  useEffect(() => { setReport(null); if (file) setMatch(autoMatch(def, file.headings)); }, [kind, file]); // eslint-disable-line react-hooks/exhaustive-deps

  const missing = def.fields.filter(f => f.required && !match[f.key]);
  const mapped = useMemo(() => (file?.rows ?? []).map(r => Object.fromEntries(Object.entries(match).map(([k, h]) => [k, r[h]]))), [file, match]);

  const run = async (save: boolean) => {
    setBusy(save ? "save" : "check");
    try {
      const r = await call<ImportReport>(`/api/partner-imports/${kind}${save ? "" : "/check"}`, { method: "POST", json: { rows: mapped } });
      setReport(r);
      if (save) {
        toast.success(`${r.saved ?? 0} ${def.label.toLowerCase()} records brought in`);
        qc.invalidateQueries();
      }
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Bring in an export file</CardTitle>
        <CardDescription>
          Download the file from MINDA or Farm Source as CSV or Excel, then match its columns. Nothing is saved until you press Bring in.
          The column names Pulse looks for haven't been checked against every export yet, so check each match.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1">
            <Label>What's in the file</Label>
            <Select value={kind} onValueChange={v => setKind(v as ImportKind)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {IMPORT_KINDS.map(k => <SelectItem key={k.kind} value={k.kind}>{k.source}: {k.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{def.description}</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="partner-file">File (CSV or Excel)</Label>
            <Input id="partner-file" type="file" accept=".csv,.txt,.xlsx,.xls" onChange={async e => {
              const f = e.target.files?.[0];
              if (!f) return;
              try {
                const t = await readTable(f);
                if (!t.rows.length) throw new Error("The file has no rows");
                setFile({ name: f.name, ...t });
              } catch (err) { toast.error((err as Error).message); setFile(null); }
            }} />
            {file && <p className="text-xs text-muted-foreground">{file.name}: {file.rows.length.toLocaleString()} {file.rows.length === 1 ? "row" : "rows"}, {file.headings.length} {file.headings.length === 1 ? "column" : "columns"}</p>}
          </div>
        </div>

        {file && (
          <>
            <div>
              <p className="text-sm font-medium mb-2">Match the columns</p>
              <div className="grid gap-2 md:grid-cols-2">
                {def.fields.map(f => (
                  <div key={f.key} className="flex items-center gap-2">
                    <span className="w-44 shrink-0 text-sm">{f.label}{f.required && <span className="text-red-600"> *</span>}</span>
                    <Select value={match[f.key] ?? NONE} onValueChange={v => { setReport(null); setMatch(m => { const n = { ...m }; if (v === NONE) delete n[f.key]; else n[f.key] = v; return n; }); }}>
                      <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>Not in the file</SelectItem>
                        {file.headings.map(h => <SelectItem key={h} value={h}>{h}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
              {missing.length > 0 && <p className="text-sm text-red-700 mt-2">Match {missing.map(f => f.label).join(" and ")} to go on.</p>}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" disabled={missing.length > 0 || !!busy} onClick={() => run(false)}>
                {busy === "check" && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Check the file
              </Button>
              <Button disabled={missing.length > 0 || !!busy || !report || report.ready === 0 || report.saved !== undefined} onClick={() => run(true)}>
                {busy === "save" && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Bring in {report && report.saved === undefined ? report.ready.toLocaleString() : ""} records
              </Button>
            </div>
          </>
        )}

        {report && (
          <div className="space-y-2 text-sm">
            <p className="flex items-center gap-2">
              {report.saved !== undefined ? <CheckCircle2 className="h-4 w-4 text-green-700" /> : null}
              {report.rows.toLocaleString()} rows: {report.saved !== undefined ? `${report.saved.toLocaleString()} brought in` : `${report.ready.toLocaleString()} ready`}
              {report.skipped > 0 && (kind === "farm-source-milk" ? `, ${report.skipped} days already in Pulse (their figures are replaced)` : `, ${report.skipped.toLocaleString()} already in Pulse (skipped)`)}
              {report.problemCount > 0 && `, ${report.problemCount.toLocaleString()} can't be brought in`}
            </p>
            {report.problemCount > 0 && (
              <Table>
                <TableHeader><TableRow><TableHead className="w-20">Row</TableHead><TableHead className="w-28">Cow</TableHead><TableHead>Why not</TableHead></TableRow></TableHeader>
                <TableBody>
                  {report.problems.map(p => (
                    <TableRow key={p.row}><TableCell>{p.row}</TableCell><TableCell>{p.animal || ""}</TableCell><TableCell>{p.problems.join("; ")}</TableCell></TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {report.problemCount > report.problems.length && <p className="text-xs text-muted-foreground">Showing the first {report.problems.length}.</p>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ===== R6: spreading proof =====

type ProofRecord = { id: string; type: string; title: string; occurredAt: string; areaHa: number | null; hasArea: boolean; paddocks: number; lastProof: { missedHa: number; flagged: boolean } | null };
type Proof = {
  id: string; source: string; fileName: string; swathM: number | null; plannedHa: number; coveredHa: number; missedHa: number; outsideHa: number;
  flagged: boolean; createdAt: string; planned: GeoJSON.Geometry | null; covered: GeoJSON.Geometry | null; missed: GeoJSON.Geometry | null;
};

function FitTo({ geom }: { geom: GeoJSON.Geometry | null }) {
  const map = useMap();
  useEffect(() => {
    if (!geom) return;
    const b = L.geoJSON(geom as any).getBounds();
    if (b.isValid()) map.fitBounds(b, { padding: [20, 20] });
  }, [geom, map]);
  return null;
}

function ProofMap({ proof }: { proof: Proof }) {
  return (
    <div className="h-80 rounded-md overflow-hidden border">
      <MapContainer center={[-38, 175.5]} zoom={14} className="h-full w-full">
        <TileLayer url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}" attribution="Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community" maxNativeZoom={19} maxZoom={21} />
        {proof.planned && <GeoJSONLayer key={`p-${proof.id}`} data={proof.planned as any} style={{ color: "#2563eb", weight: 2, fillOpacity: 0 }} />}
        {proof.covered && <GeoJSONLayer key={`c-${proof.id}`} data={proof.covered as any} style={{ color: "#16a34a", weight: 1, fillColor: "#22c55e", fillOpacity: 0.35 }} />}
        {proof.missed && <GeoJSONLayer key={`m-${proof.id}`} data={proof.missed as any} style={{ color: "#dc2626", weight: 1, fillColor: "#ef4444", fillOpacity: 0.55 }} />}
        <FitTo geom={proof.planned} />
      </MapContainer>
    </div>
  );
}

function SpreadingProof() {
  const qc = useQueryClient();
  const records = useQuery({ queryKey: ["/api/spreading-proofs/records"], queryFn: () => call<ProofRecord[]>("/api/spreading-proofs/records") });
  const [recordId, setRecordId] = useState("");
  const [source, setSource] = useState("tracmap");
  const [shapes, setShapes] = useState<{ name: string; geoms: GeoJSON.Geometry[] } | null>(null);
  const [swath, setSwath] = useState("");
  const [busy, setBusy] = useState(false);
  const proofs = useQuery({ queryKey: ["/api/spreading-proofs", recordId], enabled: !!recordId, queryFn: () => call<Proof[]>(`/api/spreading-proofs?recordId=${recordId}`) });
  const hasLines = !!shapes?.geoms.some(g => g.type === "LineString" || g.type === "MultiLineString");
  const latest = proofs.data?.[0];

  const check = async () => {
    if (!shapes) return;
    setBusy(true);
    try {
      await call("/api/spreading-proofs", { method: "POST", json: { recordId, source, fileName: shapes.name, shapes: shapes.geoms, swathM: hasLines ? Number(swath) : null } });
      qc.invalidateQueries({ queryKey: ["/api/spreading-proofs", recordId] });
      qc.invalidateQueries({ queryKey: ["/api/spreading-proofs/records"] });
      toast.success("Spreading checked");
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Check spreading against a record</CardTitle>
        <CardDescription>
          Load the coverage file from TracMap, C-Dax or another proof-of-placement system (KML, KMZ, GeoJSON or a zipped shapefile).
          Pulse compares it with the record's drawn area or its paddocks, and flags the record when more than 2% of that area was missed
          (Pulse's own line, not an industry standard).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 md:grid-cols-3">
          <div className="space-y-1 md:col-span-2">
            <Label>Fertiliser or effluent record</Label>
            <Select value={recordId} onValueChange={setRecordId}>
              <SelectTrigger><SelectValue placeholder={records.isLoading ? "Loading…" : records.data?.length ? "Choose a record" : "No fertiliser or effluent records in the last year"} /></SelectTrigger>
              <SelectContent>
                {(records.data ?? []).map(r => (
                  <SelectItem key={r.id} value={r.id}>
                    {new Date(r.occurredAt).toLocaleDateString("en-NZ")} · {r.title}{r.areaHa ? ` · ${nz(r.areaHa, 1)} ha` : ""}{r.lastProof?.flagged ? " · flagged" : r.lastProof ? " · checked" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>From</Label>
            <Select value={source} onValueChange={setSource}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="tracmap">TracMap</SelectItem>
                <SelectItem value="cdax">C-Dax</SelectItem>
                <SelectItem value="other">Another system</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1 md:col-span-2">
            <Label htmlFor="spread-file">Spreading file</Label>
            <Input id="spread-file" type="file" accept=".kml,.kmz,.zip,.geojson,.json,.gpx" onChange={async e => {
              const f = e.target.files?.[0];
              if (!f) return;
              try {
                const m = await readMapFile(f);
                const geoms = m.items.map(i => i.geometry).filter(g => g && g.type !== "Point" && g.type !== "MultiPoint");
                if (!geoms.length) throw new Error("No areas or driven lines in that file");
                setShapes({ name: f.name, geoms });
              } catch (err) { toast.error((err as Error).message); setShapes(null); }
            }} />
            {shapes && <p className="text-xs text-muted-foreground">{shapes.name}: {shapes.geoms.length} {shapes.geoms.length === 1 ? "shape" : "shapes"}{hasLines ? ", including driven lines" : ""}</p>}
          </div>
          {hasLines && (
            <div className="space-y-1">
              <Label htmlFor="swath">Spread width (m)</Label>
              <Input id="swath" type="number" min={1} max={60} step="0.5" value={swath} onChange={e => setSwath(e.target.value)} placeholder="e.g. 24" />
              <p className="text-xs text-muted-foreground">The file has driven lines; each is widened by this to make the covered area.</p>
            </div>
          )}
        </div>
        <Button disabled={!recordId || !shapes || busy || (hasLines && !(Number(swath) > 0))} onClick={check}>
          {busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <FileUp className="h-4 w-4 mr-1" />}Check spreading
        </Button>

        {latest && (
          <div className="space-y-2">
            <div className={`rounded-md border p-3 text-sm ${latest.flagged ? "border-red-300 bg-red-50" : "border-green-300 bg-green-50"}`}>
              <p className="font-medium flex items-center gap-2">
                {latest.flagged ? <AlertTriangle className="h-4 w-4 text-red-700" /> : <CheckCircle2 className="h-4 w-4 text-green-700" />}
                {latest.flagged ? `Flagged: ${nz(latest.missedHa)} ha of ${nz(latest.plannedHa)} ha missed (${nz(latest.missedHa / latest.plannedHa * 100, 1)}%)` : `Covered: ${nz(latest.coveredHa)} of ${nz(latest.plannedHa)} ha`}
              </p>
              <p className="text-muted-foreground">
                {latest.fileName}{latest.swathM ? `, lines widened to ${latest.swathM} m` : ""}. Spread outside the planned area: {nz(latest.outsideHa)} ha.
                {latest.flagged && " The record's nutrient figures assume the whole area was spread; check them."}
              </p>
            </div>
            <ProofMap proof={latest} />
            <p className="text-xs text-muted-foreground">Blue: planned area. Green: covered by the file. Red: missed.</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ===== R5: Xero =====

type XeroStatus = { configured: boolean; connected: boolean; tenantName: string | null; connectedAt: string | null; connectedBy: string | null };
type Expense = { id: string; date: string; category: string; description: string; amount: number; vendor: string | null; invoiceNumber: string | null };

function XeroLink({ isOwner }: { isOwner: boolean }) {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["/api/xero/status"], queryFn: () => call<XeroStatus>("/api/xero/status") });
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(`${Number(today.slice(0, 4)) - 1}${today.slice(4)}`);
  const [to, setTo] = useState(today);
  const connected = !!status.data?.connected;
  const expenses = useQuery({ queryKey: ["/api/xero/expenses", from, to], enabled: connected, queryFn: () => call<Expense[]>(`/api/xero/expenses?from=${from}&to=${to}`) });
  const accounts = useQuery({ queryKey: ["/api/xero/accounts"], enabled: connected, retry: false, queryFn: () => call<{ code: string; name: string }[]>("/api/xero/accounts") });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [account, setAccount] = useState("");
  const [amountType, setAmountType] = useState("Inclusive");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const r = new URLSearchParams(window.location.search).get("xero");
    if (r === "connected") toast.success("Xero is connected");
    else if (r === "cancelled") toast("Xero wasn't connected");
    else if (r === "wrong-farm") toast.error("Xero was signed in for a different farm or person. Try again from this farm.");
    else if (r === "failed") toast.error("Xero couldn't be connected. Try again.");
  }, []);

  const connect = async () => {
    try { window.location.href = (await call<{ url: string }>("/api/xero/connect")).url; } catch (e) { toast.error((e as Error).message); }
  };
  const send = async () => {
    setBusy(true);
    try {
      const r = await call<{ sent: number; failed: { reason: string }[] }>("/api/xero/send", { method: "POST", json: { expenseIds: Array.from(picked), accountCode: account, amountType } });
      if (r.sent) toast.success(`${r.sent} expenses sent to Xero as draft bills`);
      if (r.failed.length) toast.error(`${r.failed.length} not sent: ${r.failed[0].reason}`);
      setPicked(new Set());
      qc.invalidateQueries({ queryKey: ["/api/xero/expenses"] });
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };

  const csvHref = `/api/xero/expenses.csv?from=${from}&to=${to}`;
  const list = expenses.data ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Xero</CardTitle>
        <CardDescription>Send farm expenses to Xero as draft bills, for your bookkeeper to check and approve there. Nothing is approved or paid from Pulse.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1"><Label htmlFor="x-from">From</Label><Input id="x-from" type="date" value={from} onChange={e => setFrom(e.target.value)} className="h-8" /></div>
          <div className="space-y-1"><Label htmlFor="x-to">To</Label><Input id="x-to" type="date" value={to} onChange={e => setTo(e.target.value)} className="h-8" /></div>
          <Button variant="outline" size="sm" asChild><a href={csvHref}><Download className="h-4 w-4 mr-1" />Download expenses (CSV)</a></Button>
        </div>

        {status.isLoading ? <p className="text-muted-foreground">Loading…</p>
          : !status.data?.configured ? (
            <p className="text-muted-foreground">
              Sending straight to Xero needs the business's own Xero app, made free at developer.xero.com, and its details set on the Pulse server.
              Until then, the CSV above lists the same expenses for your bookkeeper.
            </p>
          ) : !connected ? (
            isOwner
              ? <Button onClick={connect}><Link2 className="h-4 w-4 mr-1" />Connect Xero</Button>
              : <p className="text-muted-foreground">The farm owner can connect Xero.</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span>Connected to <strong>{status.data.tenantName ?? "Xero"}</strong>{status.data.connectedBy ? ` by ${status.data.connectedBy}` : ""}.</span>
                {isOwner && (
                  <Button size="sm" variant="ghost" onClick={async () => { try { await call("/api/xero", { method: "DELETE" }); qc.invalidateQueries({ queryKey: ["/api/xero/status"] }); } catch (e) { toast.error((e as Error).message); } }}>
                    <Unlink className="h-4 w-4 mr-1" />Disconnect
                  </Button>
                )}
              </div>
              {accounts.isError && <p className="text-red-700">{(accounts.error as Error).message}</p>}
              <div className="flex flex-wrap items-end gap-2">
                <div className="space-y-1 min-w-64">
                  <Label>Xero expense account</Label>
                  <Select value={account} onValueChange={setAccount}>
                    <SelectTrigger className="h-8"><SelectValue placeholder="Choose an account" /></SelectTrigger>
                    <SelectContent>{(accounts.data ?? []).map(a => <SelectItem key={a.code} value={a.code}>{a.code} {a.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>Amounts</Label>
                  <Select value={amountType} onValueChange={setAmountType}>
                    <SelectTrigger className="h-8 w-44"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Inclusive">Include GST</SelectItem>
                      <SelectItem value="Exclusive">Exclude GST</SelectItem>
                      <SelectItem value="NoTax">No GST</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Button size="sm" disabled={!picked.size || !account || busy} onClick={send}>
                  {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Send {picked.size || ""} as draft bills
                </Button>
              </div>
              {list.length === 0 ? <p className="text-muted-foreground">No expenses waiting to be sent in these dates.</p> : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-8"><Checkbox checked={picked.size === list.length} onCheckedChange={v => setPicked(v ? new Set(list.map(e => e.id)) : new Set())} aria-label="Pick all" /></TableHead>
                      <TableHead>Date</TableHead><TableHead>Supplier</TableHead><TableHead>Description</TableHead><TableHead className="text-right">Amount</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {list.map(e => (
                      <TableRow key={e.id}>
                        <TableCell><Checkbox checked={picked.has(e.id)} onCheckedChange={v => setPicked(s => { const n = new Set(s); if (v) n.add(e.id); else n.delete(e.id); return n; })} aria-label={`Pick ${e.description}`} /></TableCell>
                        <TableCell>{e.date}</TableCell><TableCell>{e.vendor ?? ""}</TableCell><TableCell>{e.description}</TableCell>
                        <TableCell className="text-right">${nz(e.amount)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </>
          )}
      </CardContent>
    </Card>
  );
}
