// Farm environment plan / freshwater farm plan (build guide C4). The plan follows the region's
// template (from the council's current guidance or the national regulations), lists the waterways
// and other features drawn on the farm map by paddock and land unit, pulls evidence from records,
// and turns actions with due dates into jobs. Certification and audit stay with approved people.
import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, CircleDashed, Download, ExternalLink, FileText, Loader2, Map as MapIcon, Plus, Trash2, Wrench } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { STOCK_EXCLUDED, type FarmPlanTemplate } from "@shared/farm-plan";

// ----- Shapes from /api/farm-plans -----
interface TemplateSummary {
  key: string; region: string; council: string; title: string; kind: string; version: string; checkedOn: string;
  status: string; councilPageRead: boolean; councilUrl: string | null; areaCount: number;
}
interface Feature {
  id: string; name: string; waterType: string; label: string; kind: string; lengthM: number | null; areaHa: number | null;
  stockExcluded: string | null; flow: string | null; crossingType: string | null; risk: string | null; plantedOn: string | null;
  notes: string | null; paddocks: { id: string; name: string }[];
}
interface Unit {
  id: string; name: string; pastureIds: string[]; paddocks: { id: string; name: string; areaHa: number | null }[]; areaHa: number | null;
  landUse: string | null; irrigated: boolean; winterGrazing: boolean; effluent: boolean; risks: Record<string, string>;
  strengths: string | null; weaknesses: string | null; notes: string | null;
  features: { id: string; name: string; waterType: string; label: string; stockExcluded: string | null }[]; waterbodies: number;
}
interface Action {
  id: string; text: string; areaKey: string | null; areaTitle: string | null; targetCode: string | null; category: string | null; existing: boolean;
  unitIds: string[]; unitNames: string[]; mapFeatureId: string | null; featureName: string | null; dueDate: string | null; notes: string | null;
  state: "planned" | "in_progress" | "done" | "cancelled"; doneAt: string | null; overdue: boolean;
  job: { id: string; title: string; status: string; completedAt: string | null } | null;
}
interface PlanView {
  plan: { id: string; name: string; status: string; templateKey: string; templateVersion: string; details: Record<string, string>; areas: string[];
    answers: Record<string, { practices: string[]; notes?: string }> };
  template: FarmPlanTemplate; templateChanged: boolean; period: { from: string; to: string }; today: string;
  units: Unit[]; features: Feature[]; paddocks: { id: string; name: string; areaHa: number | null; hasBoundary: boolean }[];
  mapChecklist: { key: string; label: string; required: boolean; ref: string | null; inPulse: boolean; count: number; present: boolean | null }[];
  actions: Action[]; evidence: { key: string; title: string; lines: string[] }[]; includedAreas: string[];
}

const KEY = ["/api/farm-plans"];

async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(url, {
    credentials: "include", ...rest,
    ...(json !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) } : {}),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
  return body as T;
}

const select = "h-9 w-full rounded-md border bg-background px-2 text-sm";
const STATE: Record<Action["state"], { label: string; className: string }> = {
  planned: { label: "Planned", className: "bg-slate-100 text-slate-800 border-slate-300" },
  in_progress: { label: "Under way", className: "bg-amber-50 text-amber-900 border-amber-300" },
  done: { label: "Done", className: "bg-emerald-50 text-emerald-900 border-emerald-300" },
  cancelled: { label: "Cancelled", className: "bg-slate-50 text-slate-500 border-slate-200" },
};
const size = (f: { lengthM: number | null; areaHa: number | null }) =>
  f.lengthM != null ? `${f.lengthM.toLocaleString("en-NZ")} m` : f.areaHa != null ? `${f.areaHa.toLocaleString("en-NZ")} ha` : "";

export default function FarmPlanPage() {
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: KEY,
    queryFn: () => api<{ plan: PlanView | null; archived: { id: string; name: string }[]; canEdit: boolean }>("/api/farm-plans"),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: KEY });
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      await refresh();
      if (ok) toast.success(ok);
      return true;
    } catch (e: any) {
      toast.error(e.message);
      return false;
    }
  };

  return (
    <div className="max-w-6xl mx-auto p-4 sm:p-6 space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-pulse-forest">Farm plan</h1>
        <p className="text-sm text-muted-foreground">
          Farm environment plan or freshwater farm plan, in your region's template. Built on the farm map; actions become jobs.
          Certification and auditing are done by people your council approves, not by Pulse. This isn't legal advice.
        </p>
      </div>
      {isLoading ? <p className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" />Loading…</p>
        : error ? <p className="text-sm text-red-700">{(error as Error).message}</p>
        : !data?.plan ? <StartPlan canEdit={!!data?.canEdit} run={run} />
        : <PlanTabs view={data.plan} canEdit={data.canEdit} run={run} />}
    </div>
  );
}

// ----- Choosing the region -----

function StartPlan({ canEdit, run }: { canEdit: boolean; run: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean> }) {
  const { data } = useQuery({ queryKey: ["/api/farm-plans/templates"], queryFn: () => api<{ templates: TemplateSummary[] }>("/api/farm-plans/templates") });
  const [key, setKey] = useState("canterbury");
  const t = data?.templates.find(x => x.key === key);
  const { data: full } = useQuery({ queryKey: ["/api/farm-plans/templates", key], queryFn: () => api<FarmPlanTemplate>(`/api/farm-plans/templates/${key}`), enabled: !!key });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Start your farm plan</CardTitle>
        <CardDescription>Choose your region. Each template comes from that council's current guidance or the national regulations; the sources are listed.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1 max-w-sm">
          <Label htmlFor="fp-region">Region</Label>
          <select id="fp-region" className={select} value={key} onChange={e => setKey(e.target.value)}>
            {data?.templates.map(x => <option key={x.key} value={x.key}>{x.region}</option>)}
          </select>
        </div>
        {t && (
          <div className="rounded-lg border p-4 space-y-2 text-sm">
            <p className="font-semibold">{t.title}</p>
            <p className="text-muted-foreground">{t.council} · {t.version} · checked {t.checkedOn}{t.areaCount ? ` · ${t.areaCount} management areas` : ""}</p>
            <p>{t.status}</p>
            {!t.councilPageRead && <p className="flex items-start gap-1 text-amber-800"><AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />Pulse couldn't read this council's own page when the template was made; check with the council before relying on it.</p>}
            {full && (
              <ul className="list-disc pl-5 space-y-0.5">
                {full.sources.map(s => <li key={s.url}><a className="underline" href={s.url} target="_blank" rel="noreferrer">{s.title}</a> – {s.publisher}{s.version ? `, ${s.version}` : ""}</li>)}
              </ul>
            )}
          </div>
        )}
        {canEdit
          ? <Button className="bg-pulse-forest hover:bg-pulse-forest-dark" onClick={() => run(() => api("/api/farm-plans", { method: "POST", json: { templateKey: key } }), "Farm plan started")}>
              <Plus className="h-4 w-4 mr-1" />Start the {t?.region ?? ""} plan
            </Button>
          : <p className="text-sm text-muted-foreground">An owner or manager starts the farm plan.</p>}
      </CardContent>
    </Card>
  );
}

// ----- The plan -----

type Run = (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;

function PlanTabs({ view, canEdit, run }: { view: PlanView; canEdit: boolean; run: Run }) {
  const t = view.template;
  const p = view.plan;
  const open = view.actions.filter(a => a.state !== "done" && a.state !== "cancelled");
  return (
    <>
      <Card>
        <CardContent className="pt-5 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold mr-auto">{p.name}</h2>
            <Badge variant="outline">{t.region}</Badge>
            <Badge variant="outline">{p.status === "active" ? "In use" : "Draft"}</Badge>
            {canEdit && (
              <select aria-label="Plan status" className="h-8 rounded-md border bg-background px-2 text-sm" value={p.status}
                onChange={e => {
                  if (e.target.value === "archived" && !window.confirm("Archive this plan? You can then start a new one.")) return;
                  run(() => api(`/api/farm-plans/${p.id}`, { method: "PATCH", json: { status: e.target.value } }), "Saved");
                }}>
                <option value="draft">Draft</option><option value="active">In use</option><option value="archived">Archive</option>
              </select>
            )}
          </div>
          <p className="text-sm text-muted-foreground">{t.title} · {t.council} · template {p.templateVersion}</p>
          <p className="text-sm">{t.status}</p>
          {view.templateChanged && (
            <p className="text-sm text-amber-800 flex items-center gap-2"><AlertTriangle className="h-4 w-4" />
              The {t.region} template has changed since this plan was started (now {t.version}).
              {canEdit && <Button size="sm" variant="outline" onClick={() => run(() => api(`/api/farm-plans/${p.id}/adopt-template`, { method: "POST" }), "Using the current template")}>Use the current template</Button>}
            </p>
          )}
          <p className="text-sm">{view.features.length} features on the map · {view.units.length} land units · {open.length} open actions{view.actions.some(a => a.overdue) ? ` (${view.actions.filter(a => a.overdue).length} overdue)` : ""}</p>
        </CardContent>
      </Card>
      <Tabs defaultValue="map">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="property">Property</TabsTrigger>
          <TabsTrigger value="map">Map & waterways</TabsTrigger>
          <TabsTrigger value="units">Land units</TabsTrigger>
          {t.areas.length > 0 && <TabsTrigger value="areas">Management areas</TabsTrigger>}
          <TabsTrigger value="actions">Actions</TabsTrigger>
          <TabsTrigger value="evidence">Records</TabsTrigger>
          <TabsTrigger value="export">Export</TabsTrigger>
        </TabsList>
        <TabsContent value="property"><PropertyTab view={view} canEdit={canEdit} run={run} /></TabsContent>
        <TabsContent value="map"><MapTab view={view} /></TabsContent>
        <TabsContent value="units"><UnitsTab view={view} canEdit={canEdit} run={run} /></TabsContent>
        {t.areas.length > 0 && <TabsContent value="areas"><AreasTab view={view} canEdit={canEdit} run={run} /></TabsContent>}
        <TabsContent value="actions"><ActionsTab view={view} canEdit={canEdit} run={run} /></TabsContent>
        <TabsContent value="evidence"><EvidenceTab view={view} /></TabsContent>
        <TabsContent value="export"><ExportTab view={view} /></TabsContent>
      </Tabs>
    </>
  );
}

function PropertyTab({ view, canEdit, run }: { view: PlanView; canEdit: boolean; run: Run }) {
  const t = view.template;
  const fields = [...t.property, ...t.certificationFields];
  const [values, setValues] = useState<Record<string, string>>(() => ({ ...view.plan.details }));
  const changed = fields.some(f => (values[f.key] ?? "") !== (view.plan.details[f.key] ?? ""));
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Property details</CardTitle><CardDescription>What the {t.region} template asks for.</CardDescription></CardHeader>
      <CardContent className="space-y-3">
        {fields.map(f => (
          <div key={f.key} className="space-y-1">
            <Label htmlFor={`pd-${f.key}`}>{f.label}{"ref" in f && f.ref ? <span className="text-muted-foreground font-normal"> ({String(f.ref)})</span> : null}</Label>
            <Input id={`pd-${f.key}`} disabled={!canEdit} value={values[f.key] ?? ""} onChange={e => setValues(v => ({ ...v, [f.key]: e.target.value }))} />
          </div>
        ))}
        {canEdit && <Button disabled={!changed} onClick={() => run(() => api(`/api/farm-plans/${view.plan.id}`, { method: "PATCH", json: { details: Object.fromEntries(fields.map(f => [f.key, values[f.key] ?? ""])) } }), "Saved")}>Save</Button>}
      </CardContent>
    </Card>
  );
}

function MapTab({ view }: { view: PlanView }) {
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2"><MapIcon className="h-4 w-4" />Waterways and features on the map</CardTitle>
          <CardDescription>
            Draw rivers, streams, drains, wetlands, springs, critical source areas, erosion-prone areas and the rest on the farm map's
            "Freshwater (farm plan)" layer. Waterways not fully fenced from stock are drawn dashed.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Button variant="outline" asChild><Link href="/app/farm-map"><MapIcon className="h-4 w-4 mr-1" />Open the farm map</Link></Button>
          {view.features.length === 0 ? <p className="text-sm text-muted-foreground">Nothing is on the freshwater layer yet.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="plan-features">
                <thead><tr className="text-left border-b"><th className="py-1 pr-3">Type</th><th className="pr-3">Name</th><th className="pr-3">Paddocks</th><th className="pr-3">Size</th><th>Stock exclusion / details</th></tr></thead>
                <tbody>
                  {view.features.map(f => (
                    <tr key={f.id} className="border-b last:border-0 align-top">
                      <td className="py-1 pr-3">{f.label}</td>
                      <td className="pr-3">{f.name}</td>
                      <td className="pr-3">{f.paddocks.map(p => p.name).join(", ") || <span className="text-muted-foreground">Outside the paddocks</span>}</td>
                      <td className="pr-3 tabular-nums">{size(f)}</td>
                      <td>{[STOCK_EXCLUDED.find(s => s.key === f.stockExcluded)?.label, f.flow, f.crossingType, f.risk ? `${f.risk} risk` : null, f.plantedOn ? `planted ${f.plantedOn}` : null].filter(Boolean).join(" · ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">What the plan's maps must show</CardTitle><CardDescription>From the {view.template.region} template.</CardDescription></CardHeader>
        <CardContent>
          <ul className="space-y-1 text-sm">
            {view.mapChecklist.map(m => (
              <li key={m.key} className="flex items-start gap-2">
                {m.present == null ? <CircleDashed className="h-4 w-4 text-slate-400 shrink-0 mt-0.5" /> : m.present ? <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" /> : <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />}
                <span>{m.label}{m.ref ? <span className="text-muted-foreground"> ({m.ref})</span> : null}{m.required ? "" : <span className="text-muted-foreground"> – if present</span>}
                  <span className="text-muted-foreground"> · {m.present == null ? "not held in Pulse: add it to the plan maps yourself" : m.present ? `on the map (${m.count})` : "not on the map yet"}</span></span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}

function UnitForm({ view, unit, onDone, run }: { view: PlanView; unit?: Unit; onDone: () => void; run: Run }) {
  const t = view.template;
  const [name, setName] = useState(unit?.name ?? "");
  const [ids, setIds] = useState<string[]>(unit?.pastureIds ?? []);
  const [landUse, setLandUse] = useState(unit?.landUse ?? "");
  const [flags, setFlags] = useState({ irrigated: unit?.irrigated ?? false, winterGrazing: unit?.winterGrazing ?? false, effluent: unit?.effluent ?? false });
  const [risks, setRisks] = useState<Record<string, string>>(unit?.risks ?? {});
  const [strengths, setStrengths] = useState(unit?.strengths ?? "");
  const [weaknesses, setWeaknesses] = useState(unit?.weaknesses ?? "");
  const taken = new Set(view.units.filter(u => u.id !== unit?.id).flatMap(u => u.pastureIds));
  const save = async () => {
    const body = { name, pastureIds: ids, landUse, ...flags, risks, strengths, weaknesses };
    const ok = await run(() => unit ? api(`/api/farm-plans/units/${unit.id}`, { method: "PATCH", json: body }) : api(`/api/farm-plans/${view.plan.id}/units`, { method: "POST", json: body }), "Land unit saved");
    if (ok) onDone();
  };
  return (
    <div className="rounded-lg border p-3 space-y-3">
      <div className="grid sm:grid-cols-2 gap-3">
        <div className="space-y-1"><Label htmlFor="u-name">Land unit</Label><Input id="u-name" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Flats (irrigated)" /></div>
        <div className="space-y-1"><Label htmlFor="u-use">Land use</Label><Input id="u-use" value={landUse} onChange={e => setLandUse(e.target.value)} placeholder="e.g. Dairy milking platform" /></div>
      </div>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">Paddocks</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1 max-h-40 overflow-y-auto">
          {view.paddocks.map(p => (
            <label key={p.id} className={`flex items-center gap-1 text-sm ${taken.has(p.id) ? "text-muted-foreground" : ""}`}>
              <input type="checkbox" checked={ids.includes(p.id)} onChange={e => setIds(v => e.target.checked ? [...v, p.id] : v.filter(x => x !== p.id))} />
              {p.name}{taken.has(p.id) ? " (in another unit)" : ""}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-4 text-sm">
        {([["irrigated", "Irrigated"], ["winterGrazing", "Winter grazing"], ["effluent", "Effluent applied"]] as const).map(([k, l]) => (
          <label key={k} className="flex items-center gap-1"><input type="checkbox" checked={flags[k]} onChange={e => setFlags(f => ({ ...f, [k]: e.target.checked }))} />{l}</label>
        ))}
      </div>
      {t.riskColumns.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          {t.riskColumns.map(c => (
            <div key={c.key} className="space-y-1">
              <Label htmlFor={`u-risk-${c.key}`}>{c.label}</Label>
              <select id={`u-risk-${c.key}`} className={select} value={risks[c.key] ?? ""} onChange={e => setRisks(r => ({ ...r, [c.key]: e.target.value }))}>
                <option value="">Not assessed</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
              </select>
            </div>
          ))}
        </div>
      )}
      {t.riskGuidance && <p className="text-xs text-muted-foreground">{t.riskGuidance}</p>}
      <div className="grid sm:grid-cols-2 gap-3">
        <div className="space-y-1"><Label htmlFor="u-str">Strengths</Label><Textarea id="u-str" rows={2} value={strengths} onChange={e => setStrengths(e.target.value)} /></div>
        <div className="space-y-1"><Label htmlFor="u-weak">Weaknesses</Label><Textarea id="u-weak" rows={2} value={weaknesses} onChange={e => setWeaknesses(e.target.value)} /></div>
      </div>
      <div className="flex gap-2"><Button onClick={save}>Save</Button><Button variant="outline" onClick={onDone}>Cancel</Button></div>
    </div>
  );
}

function UnitsTab({ view, canEdit, run }: { view: PlanView; canEdit: boolean; run: Run }) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const t = view.template;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t.kind === "regional_fep" ? "Land management units" : "Land units"}</CardTitle>
        <CardDescription>Group paddocks that are farmed alike. Each unit lists the waterways and features the map shows in its paddocks.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {view.units.map(u => editing === u.id ? <UnitForm key={u.id} view={view} unit={u} onDone={() => setEditing(null)} run={run} /> : (
          <div key={u.id} className="rounded-lg border p-3 space-y-1 text-sm" data-testid={`unit-${u.name}`}>
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-semibold mr-auto">{u.name}{u.areaHa != null ? ` · ${u.areaHa} ha` : ""}</p>
              {canEdit && <Button size="sm" variant="outline" onClick={() => setEditing(u.id)}>Edit</Button>}
              {canEdit && <Button size="sm" variant="ghost" className="text-red-700" onClick={() => window.confirm(`Remove ${u.name}?`) && run(() => api(`/api/farm-plans/units/${u.id}`, { method: "DELETE" }), "Removed")}><Trash2 className="h-4 w-4" /></Button>}
            </div>
            <p>{u.landUse ?? "Land use not set"}{[u.irrigated && "irrigated", u.winterGrazing && "winter grazing", u.effluent && "effluent"].filter(Boolean).map(x => ` · ${x}`).join("")}</p>
            <p className="text-muted-foreground">Paddocks: {u.paddocks.map(p => p.name).join(", ") || "none"}</p>
            <p>On the map here: {u.features.length ? u.features.map(f => `${f.name} (${f.label.toLowerCase()}${f.stockExcluded ? `, ${STOCK_EXCLUDED.find(s => s.key === f.stockExcluded)?.label.toLowerCase()}` : ""})`).join("; ") : "no freshwater features"}</p>
            {Object.keys(u.risks).length > 0 && <p>Risks: {t.riskColumns.filter(c => u.risks[c.key]).map(c => `${c.label} ${u.risks[c.key]}`).join(" · ")}</p>}
          </div>
        ))}
        {editing === "new" ? <UnitForm view={view} onDone={() => setEditing(null)} run={run} />
          : canEdit && <Button variant="outline" onClick={() => setEditing("new")}><Plus className="h-4 w-4 mr-1" />Add a land unit</Button>}
      </CardContent>
    </Card>
  );
}

function AreasTab({ view, canEdit, run }: { view: PlanView; canEdit: boolean; run: Run }) {
  const t = view.template;
  const optional = t.areas.filter(a => a.optional);
  return (
    <div className="space-y-4">
      {optional.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">Areas that apply to your farm's zone</CardTitle></CardHeader>
          <CardContent className="space-y-1">
            {optional.map(a => (
              <label key={a.key} className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" disabled={!canEdit} checked={view.plan.areas.includes(a.key)}
                  onChange={e => run(() => api(`/api/farm-plans/${view.plan.id}`, { method: "PATCH", json: { areas: e.target.checked ? [...view.plan.areas, a.key] : view.plan.areas.filter(k => k !== a.key) } }))} />
                <span>{a.title}{a.note ? <span className="text-muted-foreground"> – {a.note}</span> : null}</span>
              </label>
            ))}
          </CardContent>
        </Card>
      )}
      {t.areas.filter(a => view.includedAreas.includes(a.key)).map(a => (
        <Card key={a.key}>
          <CardHeader>
            <CardTitle className="text-base">{a.title}</CardTitle>
            {a.objectives.map(o => <CardDescription key={o}>Objective: {o}</CardDescription>)}
          </CardHeader>
          <CardContent className="space-y-4">
            {a.targets.map(target => <TargetBlock key={target.code} view={view} areaKey={a.key} target={target} canEdit={canEdit} run={run} />)}
            {a.evidence.length > 0 && (
              <details className="text-sm"><summary className="cursor-pointer font-medium">Evidence to have ready for the auditor</summary>
                <ul className="list-disc pl-5 mt-1">{a.evidence.map(e => <li key={e}>{e}</li>)}</ul></details>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function TargetBlock({ view, areaKey, target, canEdit, run }: {
  view: PlanView; areaKey: string; target: FarmPlanTemplate["areas"][number]["targets"][number]; canEdit: boolean; run: Run;
}) {
  const saved = view.plan.answers[`${areaKey}:${target.code}`];
  const [notes, setNotes] = useState(saved?.notes ?? "");
  const ticked = saved?.practices ?? [];
  const save = (practices: string[], n = notes) =>
    run(() => api(`/api/farm-plans/${view.plan.id}/answers`, { method: "PUT", json: { areaKey, targetCode: target.code, practices, notes: n } }));
  const groups = useMemo(() => {
    const m = new Map<string, typeof target.practices>();
    target.practices.forEach(p => m.set(p.group ?? "", [...(m.get(p.group ?? "") ?? []), p]));
    return Array.from(m);
  }, [target]);
  return (
    <div className="space-y-2 border-t pt-3 first:border-0 first:pt-0">
      <p className="text-sm"><span className="font-semibold">Target {target.code}:</span> {target.text}</p>
      {groups.map(([g, ps]) => (
        <div key={g} className="space-y-1">
          {g && <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{g}</p>}
          {ps.map(p => (
            <label key={p.text} className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" disabled={!canEdit} checked={ticked.includes(p.text)}
                onChange={e => save(e.target.checked ? [...ticked, p.text] : ticked.filter(x => x !== p.text))} />
              <span>{p.text}</span>
            </label>
          ))}
        </div>
      ))}
      <div className="flex gap-2 items-start">
        <Textarea aria-label={`Notes for target ${target.code}`} rows={1} disabled={!canEdit} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Notes" />
        {canEdit && notes !== (saved?.notes ?? "") && <Button size="sm" onClick={() => save(ticked)}>Save</Button>}
      </div>
    </div>
  );
}

function ActionsTab({ view, canEdit, run }: { view: PlanView; canEdit: boolean; run: Run }) {
  const t = view.template;
  const [text, setText] = useState("");
  const [areaKey, setAreaKey] = useState("");
  const [targetCode, setTargetCode] = useState("");
  const [category, setCategory] = useState("");
  const [unitId, setUnitId] = useState("");
  const [featureId, setFeatureId] = useState("");
  const [due, setDue] = useState("");
  const [existing, setExisting] = useState(false);
  const area = t.areas.find(a => a.key === areaKey);
  const add = async () => {
    const ok = await run(() => api(`/api/farm-plans/${view.plan.id}/actions`, { method: "POST", json: {
      text, areaKey: areaKey || null, targetCode: targetCode || null, category: category || null, existing,
      unitIds: unitId ? [unitId] : [], mapFeatureId: featureId || null, dueDate: due || null,
    } }), due && !existing ? "Action added, and a job made for it" : "Action added");
    if (ok) { setText(""); setDue(""); setFeatureId(""); setExisting(false); }
  };
  return (
    <div className="space-y-4">
      {canEdit && (
        <Card>
          <CardHeader><CardTitle className="text-base">Add an action</CardTitle>{t.actionGuidance && <CardDescription>{t.actionGuidance}</CardDescription>}</CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1"><Label htmlFor="a-text">Action</Label><Input id="a-text" value={text} onChange={e => setText(e.target.value)} placeholder="e.g. Fence the stream through the back flats" /></div>
            <div className="grid sm:grid-cols-3 gap-3">
              {t.areas.length > 0 && (
                <div className="space-y-1"><Label htmlFor="a-area">Management area</Label>
                  <select id="a-area" className={select} value={areaKey} onChange={e => { setAreaKey(e.target.value); setTargetCode(""); }}>
                    <option value="">None</option>{t.areas.filter(a => view.includedAreas.includes(a.key)).map(a => <option key={a.key} value={a.key}>{a.title}</option>)}
                  </select></div>
              )}
              {area && (
                <div className="space-y-1"><Label htmlFor="a-target">Target</Label>
                  <select id="a-target" className={select} value={targetCode} onChange={e => setTargetCode(e.target.value)}>
                    <option value="">None</option>{area.targets.map(x => <option key={x.code} value={x.code}>{x.code}</option>)}
                  </select></div>
              )}
              {t.actionCategories.length > 0 && (
                <div className="space-y-1"><Label htmlFor="a-cat">Category</Label>
                  <select id="a-cat" className={select} value={category} onChange={e => setCategory(e.target.value)}>
                    <option value="">Not set</option>{t.actionCategories.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
                  </select></div>
              )}
              <div className="space-y-1"><Label htmlFor="a-unit">Land unit</Label>
                <select id="a-unit" className={select} value={unitId} onChange={e => setUnitId(e.target.value)}>
                  <option value="">Whole farm</option>{view.units.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select></div>
              <div className="space-y-1"><Label htmlFor="a-feature">On the map</Label>
                <select id="a-feature" className={select} value={featureId} onChange={e => setFeatureId(e.target.value)}>
                  <option value="">Not linked</option>{view.features.map(f => <option key={f.id} value={f.id}>{f.name} ({f.label.toLowerCase()})</option>)}
                </select></div>
              <div className="space-y-1"><Label htmlFor="a-due">Due</Label><Input id="a-due" type="date" value={due} disabled={existing} onChange={e => setDue(e.target.value)} /></div>
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={existing} onChange={e => setExisting(e.target.checked)} />Already in place (an existing practice, not a new action)</label>
            <Button disabled={!text.trim()} onClick={add}><Plus className="h-4 w-4 mr-1" />Add{due && !existing ? " and make a job" : ""}</Button>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader><CardTitle className="text-base">Action plan</CardTitle><CardDescription>An action with a job follows the job: it's done when the job is marked done on the jobs board.</CardDescription></CardHeader>
        <CardContent>
          {view.actions.length === 0 ? <p className="text-sm text-muted-foreground">No actions yet.</p> : (
            <ul className="space-y-2" data-testid="plan-actions">
              {view.actions.map(a => (
                <li key={a.id} className="rounded-lg border p-3 text-sm space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${STATE[a.state].className}`}>{STATE[a.state].label}</span>
                    {a.overdue && <span className="rounded-full border border-red-300 bg-red-50 px-2 py-0.5 text-xs font-medium text-red-800">Overdue</span>}
                    {a.existing && <Badge variant="outline">Existing</Badge>}
                    <span className="font-medium mr-auto">{a.text}</span>
                    {a.dueDate && <span className="tabular-nums">due {a.dueDate}</span>}
                  </div>
                  <p className="text-muted-foreground">{[a.areaTitle && `${a.areaTitle}${a.targetCode ? ` ${a.targetCode}` : ""}`, t.actionCategories.find(c => c.key === a.category)?.label, a.unitNames.join(", "), a.featureName].filter(Boolean).join(" · ")}</p>
                  <div className="flex flex-wrap gap-2">
                    {a.job ? <Button size="sm" variant="outline" asChild><Link href={`/app/jobs?job=${a.job.id}`}><Wrench className="h-4 w-4 mr-1" />Job: {a.job.status.replace("_", " ")}</Link></Button>
                      : canEdit && a.dueDate && a.state !== "done" && a.state !== "cancelled" && <Button size="sm" variant="outline" onClick={() => run(() => api(`/api/farm-plans/actions/${a.id}/job`, { method: "POST" }), "Job made")}><Wrench className="h-4 w-4 mr-1" />Make a job</Button>}
                    {canEdit && !a.job && a.state !== "done" && <Button size="sm" variant="outline" onClick={() => run(() => api(`/api/farm-plans/actions/${a.id}`, { method: "PATCH", json: { state: "done" } }), "Marked done")}>Mark done</Button>}
                    {canEdit && a.state !== "cancelled" && a.state !== "done" && <Button size="sm" variant="ghost" onClick={() => run(() => api(`/api/farm-plans/actions/${a.id}`, { method: "PATCH", json: { state: "cancelled" } }), "Cancelled")}>Cancel</Button>}
                    {canEdit && <Button size="sm" variant="ghost" className="text-red-700" onClick={() => window.confirm("Delete this action? Its job stays on the board.") && run(() => api(`/api/farm-plans/actions/${a.id}`, { method: "DELETE" }), "Deleted")}><Trash2 className="h-4 w-4" /></Button>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function EvidenceTab({ view }: { view: PlanView }) {
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">From Pulse records</CardTitle><CardDescription>{view.period.from} to {view.period.to}, from the farm map and records.</CardDescription></CardHeader>
      <CardContent className="space-y-3">
        {view.evidence.map(b => (
          <div key={b.key} className="text-sm"><p className="font-semibold">{b.title}</p><ul className="list-disc pl-5">{b.lines.map(l => <li key={l}>{l}</li>)}</ul></div>
        ))}
      </CardContent>
    </Card>
  );
}

function ExportTab({ view }: { view: PlanView }) {
  const t = view.template;
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Export</CardTitle><CardDescription>Laid out in the {t.region} template ({t.version}), with its sources.</CardDescription></CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <Button asChild><a href={`/api/farm-plans/${view.plan.id}/export/pdf`}><FileText className="h-4 w-4 mr-1" />PDF</a></Button>
          <Button variant="outline" asChild><a href={`/api/farm-plans/${view.plan.id}/export/zip`}><Download className="h-4 w-4 mr-1" />CSV files (ZIP)</a></Button>
        </div>
        <ul className="list-disc pl-5 text-sm">
          {t.sources.map(s => <li key={s.url}><a className="underline inline-flex items-center gap-1" href={s.url} target="_blank" rel="noreferrer">{s.title}<ExternalLink className="h-3 w-3" /></a> – {s.publisher}</li>)}
        </ul>
        {t.audit && <p className="text-sm">{t.audit.summary}</p>}
      </CardContent>
    </Card>
  );
}
