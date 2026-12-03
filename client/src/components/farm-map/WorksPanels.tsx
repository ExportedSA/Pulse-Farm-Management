// Fence and capital works planner on the farm map (build guide M3): draw a planned fence, race or
// water line, see its length and its cost at the rate per metre the farmer enters (Pulse never
// supplies a rate), preview the two paddocks a fence would split one into, make it a job, and when
// the job is done the line goes onto the map and the paddock is really split.
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, ClipboardPlus, Pencil, Scissors, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  FARM_MAP_KEY, FENCE_TYPES, WORKS_KEY, WORKS_KINDS, worksApi,
  type CapitalWorks, type MapState, type WorksKind, type WorksPreview,
} from "@/lib/farm-map";
import type { Overlay } from "./FarmMapCanvas";

export interface WorksDraft {
  kind: WorksKind;
  geometry: GeoJSON.LineString;
  name: string;
  rate: string;
  fenceType: string;
  splitsPastureId: string;
  newPaddockName: string;
  notes: string;
}

export const newWorksDraft = (kind: WorksKind, geometry: GeoJSON.LineString): WorksDraft =>
  ({ kind, geometry, name: "", rate: "", fenceType: FENCE_TYPES[0], splitsPastureId: "", newPaddockName: "", notes: "" });

const kindOf = (k: WorksKind) => WORKS_KINDS.find(x => x.key === k)!;
const money = (n: number) => `$${n.toLocaleString("en-NZ", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const metres = (m: number) => `${m.toLocaleString("en-NZ", { maximumFractionDigits: 1 })} m`;
const ha = (n: number) => `${n >= 10 ? n.toFixed(1) : n.toFixed(2)} ha`;
const rateOf = (s: string) => (s.trim() === "" ? null : Number(s));
const today = () => new Date().toLocaleDateString("en-CA");

/**
 * Planned works not yet built, drawn as dashed lines you can tap
 */
export function worksOverlays(works: CapitalWorks[]): Overlay[] {
  return works.filter(w => w.status === "planned" || w.status === "scheduled").map(w => ({
    key: `works-${w.id}`,
    geometry: w.geometry,
    rank: 1,
    sel: { type: "works" as const, id: w.id },
    label: `${w.name ?? kindOf(w.kind).label} (planned, ${metres(w.lengthM)})`,
    pickLabel: `Planned ${kindOf(w.kind).label.toLowerCase()}${w.name ? `: ${w.name}` : ""}`,
    style: { color: kindOf(w.kind).colour, weight: 4, dashArray: "10 6", opacity: 0.95 },
  }));
}

/**
 * The line being planned and, for a split, the paddock it keeps and the one it makes
 */
export function worksPreviewOverlays(line: GeoJSON.LineString | null, preview: WorksPreview | null, newName?: string): Overlay[] {
  const out: Overlay[] = [];
  if (preview?.split) {
    out.push({ key: "works-kept", geometry: preview.split.kept.geometry, rank: 8, label: `${preview.split.pastureName}: ${ha(preview.split.kept.areaHa)}`,
      style: { color: "#2f9e44", weight: 2, fillColor: "#2f9e44", fillOpacity: 0.3 } });
    out.push({ key: "works-new", geometry: preview.split.created.geometry, rank: 8, label: `${newName?.trim() || "New paddock"}: ${ha(preview.split.created.areaHa)}`,
      style: { color: "#22b8cf", weight: 2, fillColor: "#22b8cf", fillOpacity: 0.3 } });
  }
  if (line) out.push({ key: "works-line", geometry: line, rank: 9, style: { color: "#ffffff", weight: 4, dashArray: "8 6" } });
  return out;
}

function CostLine({ lengthM, ratePerM, cost }: { lengthM: number; ratePerM: number | null; cost: number | null }) {
  return (
    <dl className="grid grid-cols-2 gap-x-2 gap-y-1 text-sm">
      <dt className="text-muted-foreground">Length</dt><dd className="font-semibold tabular-nums">{metres(lengthM)}</dd>
      <dt className="text-muted-foreground">Cost</dt>
      <dd className="font-semibold tabular-nums">{cost != null && ratePerM != null ? `${money(cost)}` : "Enter a rate"}</dd>
      {cost != null && ratePerM != null && <dd className="col-span-2 text-xs text-muted-foreground tabular-nums">{metres(lengthM)} × {money(ratePerM)}/m</dd>}
    </dl>
  );
}

function SplitAreas({ preview, newName }: { preview: WorksPreview; newName: string }) {
  if (preview.splitError) return <p className="text-sm text-red-700" role="alert">{preview.splitError}</p>;
  if (!preview.split) return null;
  return (
    <div className="rounded-md border p-2 text-sm space-y-1">
      <p className="font-medium">After the fence</p>
      <p className="flex items-center gap-2"><span className="inline-block h-3 w-3 rounded-sm bg-[#2f9e44]" />{preview.split.pastureName} keeps <strong className="tabular-nums">{ha(preview.split.kept.areaHa)}</strong></p>
      <p className="flex items-center gap-2"><span className="inline-block h-3 w-3 rounded-sm bg-[#22b8cf]" />{newName.trim() || "The new paddock"} gets <strong className="tabular-nums">{ha(preview.split.created.areaHa)}</strong></p>
      <p className="text-xs text-muted-foreground">The paddock is split on the map when the job is marked done. Its old outline is kept in its history.</p>
    </div>
  );
}

/**
 * Setting up a planned line just drawn: what it is, the rate, and the paddock it splits
 */
export function WorksPlanForm({ draft, setDraft, onPreview, onRedraw, onSaved, onCancel }: {
  draft: WorksDraft; setDraft: (fn: (d: WorksDraft) => WorksDraft) => void;
  onPreview: (p: WorksPreview | null) => void; onRedraw: () => void; onSaved: (w: CapitalWorks) => void; onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [preview, setPreview] = useState<WorksPreview | null>(null);
  const [saving, setSaving] = useState(false);
  const rate = rateOf(draft.rate);
  const badRate = rate != null && !(rate >= 0);
  const set = (patch: Partial<WorksDraft>) => setDraft(d => ({ ...d, ...patch }));

  // Measured (and the split worked out) by the server, on the ground, as the plan changes
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      worksApi.preview({ kind: draft.kind, geometry: draft.geometry, ratePerM: badRate ? null : rate, splitsPastureId: draft.kind === "fence" && draft.splitsPastureId ? draft.splitsPastureId : null })
        .then(p => { if (live) { setPreview(p); onPreview(p); } })
        .catch(e => { if (live) toast.error(e.message); });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [draft.kind, draft.geometry, draft.rate, draft.splitsPastureId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onPreview(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  const splitting = draft.kind === "fence" && !!draft.splitsPastureId;
  const canSave = !badRate && (!splitting || (!!draft.newPaddockName.trim() && !!preview?.split));
  const save = async () => {
    setSaving(true);
    try {
      const w = await worksApi.create({
        kind: draft.kind, name: draft.name.trim() || null, geometry: draft.geometry, ratePerM: rate,
        fenceType: draft.kind === "fence" ? draft.fenceType : null,
        splitsPastureId: splitting ? draft.splitsPastureId : null, newPaddockName: splitting ? draft.newPaddockName.trim() : null,
        notes: draft.notes.trim() || null,
      });
      await queryClient.invalidateQueries({ queryKey: WORKS_KEY });
      toast.success("Planned works saved");
      onSaved(w);
    } catch (e: any) {
      toast.error(e.message ?? "Couldn't save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Plan works</h2>
        <Button size="sm" variant="ghost" onClick={onCancel} aria-label="Discard"><X className="h-4 w-4" /></Button>
      </div>
      <div className="flex gap-1" role="radiogroup" aria-label="What it is">
        {WORKS_KINDS.map(k => (
          <Button key={k.key} size="sm" role="radio" aria-checked={draft.kind === k.key} variant={draft.kind === k.key ? "default" : "outline"}
            onClick={() => set({ kind: k.key })}>{k.label}</Button>
        ))}
      </div>
      <div className="space-y-1">
        <Label htmlFor="works-name">Name (optional)</Label>
        <Input id="works-name" value={draft.name} onChange={e => set({ name: e.target.value })} placeholder={draft.kind === "fence" ? "e.g. Subdivide the back flat" : ""} />
      </div>
      {draft.kind === "fence" && (
        <div className="space-y-1">
          <Label htmlFor="works-fence-type">Fence type</Label>
          <select id="works-fence-type" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={draft.fenceType} onChange={e => set({ fenceType: e.target.value })}>
            {FENCE_TYPES.map(t => <option key={t}>{t}</option>)}
          </select>
        </div>
      )}
      <div className="space-y-1">
        <Label htmlFor="works-rate">Your rate per metre ($/m)</Label>
        <Input id="works-rate" type="number" inputMode="decimal" min={0} step="0.01" value={draft.rate} onChange={e => set({ rate: e.target.value })} placeholder="From your quote or contractor" />
        {badRate && <p className="text-xs text-red-700">Enter a rate of 0 or more</p>}
        <p className="text-xs text-muted-foreground">Pulse doesn't supply rates. The cost is the length times your rate.</p>
      </div>
      {preview ? <CostLine lengthM={preview.lengthM} ratePerM={badRate ? null : rate} cost={badRate ? null : preview.cost} /> : <p className="text-sm text-muted-foreground">Measuring…</p>}

      {draft.kind === "fence" && (
        <div className="space-y-2">
          <div className="space-y-1">
            <Label htmlFor="works-split">Splits a paddock</Label>
            <select id="works-split" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={draft.splitsPastureId}
              onChange={e => set({ splitsPastureId: e.target.value })}>
              <option value="">No</option>
              {(preview?.crosses ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            {preview && preview.crosses.length === 0 && <p className="text-xs text-muted-foreground">The line doesn't cross a mapped paddock from edge to edge.</p>}
          </div>
          {splitting && (
            <>
              <div className="space-y-1">
                <Label htmlFor="works-new-name">Name for the new paddock</Label>
                <Input id="works-new-name" value={draft.newPaddockName} onChange={e => set({ newPaddockName: e.target.value })} />
              </div>
              {preview && <SplitAreas preview={preview} newName={draft.newPaddockName} />}
            </>
          )}
        </div>
      )}
      <div className="space-y-1">
        <Label htmlFor="works-notes">Notes (optional)</Label>
        <Textarea id="works-notes" rows={2} value={draft.notes} onChange={e => set({ notes: e.target.value })} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button className="bg-pulse-forest hover:bg-pulse-forest-dark" disabled={!canSave || saving} onClick={save}>Save plan</Button>
        <Button variant="outline" onClick={onRedraw}><Pencil className="h-4 w-4 mr-1" />Draw again</Button>
      </div>
    </div>
  );
}

/**
 * A saved plan: its cost, the split it makes, its job, and finishing it
 */
export function WorksPanel({ id, canEdit, canFinish, onPreview, onClose }: {
  id: string; canEdit: boolean; canFinish: boolean; onPreview: (p: WorksPreview | null) => void; onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { data: w, error } = useQuery({ queryKey: [...WORKS_KEY, id], queryFn: () => worksApi.get(id) });
  const [rate, setRate] = useState<string | null>(null);
  const [due, setDue] = useState(today());
  const [busy, setBusy] = useState(false);

  // Show the two paddocks while the split is still to come
  useEffect(() => {
    if (!w || w.status === "done" || !w.splitsPastureId) { onPreview(null); return; }
    let live = true;
    worksApi.preview({ kind: w.kind, geometry: w.geometry, splitsPastureId: w.splitsPastureId }).then(p => { if (live) onPreview(p); }).catch(() => {});
    return () => { live = false; };
  }, [w?.id, w?.status, w?.splitsPastureId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onPreview(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <p className="text-sm text-red-700">{(error as Error).message}</p>;
  if (!w) return <p className="text-sm text-muted-foreground">Loading…</p>;

  const act = async (work: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await work();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: WORKS_KEY }),
        queryClient.invalidateQueries({ queryKey: FARM_MAP_KEY }),
        queryClient.invalidateQueries({ queryKey: ["/api/jobs"] }),
      ]);
      toast.success(success);
      return true;
    } catch (e: any) {
      toast.error(e.message ?? "Couldn't save");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const newRate = rate == null ? undefined : rateOf(rate);
  const label = kindOf(w.kind).label;

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs uppercase tracking-wide text-muted-foreground">Planned {label.toLowerCase()} · {w.status === "planned" ? "not on the Jobs board yet" : w.status === "scheduled" ? "job made" : w.status}</p>
          <h2 className="font-semibold">{w.name ?? label}</h2>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></Button>
      </div>
      {w.fenceType && <p className="text-sm">{w.fenceType}</p>}
      <CostLine lengthM={w.lengthM} ratePerM={w.ratePerM} cost={w.cost} />
      {canEdit && w.status !== "done" && (
        <div className="flex items-end gap-2">
          <div className="space-y-1 flex-1">
            <Label htmlFor="works-edit-rate">Your rate per metre ($/m)</Label>
            <Input id="works-edit-rate" type="number" inputMode="decimal" min={0} step="0.01" value={rate ?? (w.ratePerM ?? "")} onChange={e => setRate(e.target.value)} />
          </div>
          <Button size="sm" variant="outline" disabled={busy || rate == null || (newRate != null && !(newRate >= 0))}
            onClick={async () => { if (await act(() => worksApi.update(w.id, { ratePerM: newRate ?? null }), "Rate saved")) setRate(null); }}>Save rate</Button>
        </div>
      )}
      {w.splitsPastureId && (
        <div className="rounded-md border p-2 text-sm space-y-1">
          {w.result?.split ? (
            <>
              <p className="font-medium">Paddock split</p>
              <p>{w.splitsPastureName}: <strong className="tabular-nums">{ha(w.result.split.kept.areaHa)}</strong></p>
              <p>{w.result.split.created.name}: <strong className="tabular-nums">{ha(w.result.split.created.areaHa)}</strong></p>
            </>
          ) : (
            <p>Splits <strong>{w.splitsPastureName}</strong>; the new paddock will be <strong>{w.newPaddockName}</strong>.</p>
          )}
          {w.result?.splitError && (
            <div className="space-y-1" role="alert">
              <p className="text-red-700">The paddock couldn't be split when the job was done: {w.result.splitError}</p>
              {canEdit && <Button size="sm" variant="outline" disabled={busy} onClick={() => act(() => worksApi.retrySplit(w.id), "Paddock split")}><Scissors className="h-4 w-4 mr-1" />Try the split again</Button>}
            </div>
          )}
        </div>
      )}
      {w.result?.mapError && <p className="text-sm text-red-700">The line couldn't be added to the map: {w.result.mapError}</p>}
      {w.notes && <p className="text-sm whitespace-pre-wrap">{w.notes}</p>}

      {w.status === "planned" && canEdit && (
        <div className="space-y-2 border-t pt-3">
          <div className="space-y-1">
            <Label htmlFor="works-due">Job date</Label>
            <Input id="works-due" type="date" value={due} onChange={e => setDue(e.target.value)} />
          </div>
          <Button className="bg-pulse-forest hover:bg-pulse-forest-dark" disabled={busy} onClick={() => act(() => worksApi.makeJob(w.id, due), "Job made. It's on the Jobs board.")}>
            <ClipboardPlus className="h-4 w-4 mr-1" />Make job
          </Button>
        </div>
      )}
      {w.jobId && (
        <div className="space-y-2 border-t pt-3 text-sm">
          <p>Job: <Link className="underline" href={`/app/jobs?job=${w.jobId}`}>{w.jobTitle}</Link>{w.jobStatus ? ` · ${w.jobStatus.replace("_", " ")}` : ""}</p>
          {w.status === "scheduled" && canFinish && (
            <Button className="bg-pulse-forest hover:bg-pulse-forest-dark" disabled={busy} onClick={() => {
              if (!window.confirm(w.splitsPastureId
                ? `Mark the job done? ${w.splitsPastureName} will be split and "${w.newPaddockName}" added. The old outline is kept in its history.`
                : "Mark the job done? The line will be added to the map.")) return;
              void act(() => worksApi.completeJob(w.jobId!), w.splitsPastureId ? "Done. The paddock has been split." : "Done. It's on the map.");
            }}><CheckCircle2 className="h-4 w-4 mr-1" />Mark done</Button>
          )}
        </div>
      )}
      {canEdit && w.status !== "done" && (
        <Button size="sm" variant="ghost" className="text-red-700" disabled={busy} onClick={async () => {
          if (!window.confirm(w.jobId ? "Cancel this plan? Its job stays on the Jobs board for you to close." : "Cancel this plan?")) return;
          if (await act(() => worksApi.cancel(w.id), "Plan cancelled")) onClose();
        }}>Cancel plan</Button>
      )}
    </div>
  );
}

/**
 * The farm's planned works, for the panel shown when nothing is selected
 */
export function WorksList({ works, onOpen }: { works: CapitalWorks[]; onOpen: (id: string) => void }) {
  const open = works.filter(w => w.status === "planned" || w.status === "scheduled");
  if (open.length === 0) return null;
  const total = open.reduce((s, w) => s + (w.cost ?? 0), 0);
  const unpriced = open.filter(w => w.cost == null).length;
  return (
    <section className="space-y-1">
      <h3 className="font-medium">Planned works</h3>
      <ul className="space-y-1">
        {open.map(w => (
          <li key={w.id}>
            <button className="w-full text-left rounded px-1 py-0.5 hover:bg-muted flex justify-between gap-2" onClick={() => onOpen(w.id)}>
              <span>{w.name ?? kindOf(w.kind).label}</span>
              <span className="tabular-nums text-muted-foreground">{metres(w.lengthM)}{w.cost != null ? ` · ${money(w.cost)}` : ""}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground tabular-nums">Total at your rates: {money(total)}{unpriced ? ` (${unpriced} without a rate)` : ""}</p>
    </section>
  );
}
