// L3: crop and regrassing plans per paddock, from plan to sowing to harvest, with their jobs.
import { useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Plus } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CROP_JOB_KINDS, CROP_STATUS_LABELS } from "@shared/land";
import { fmt, landApi, localDay, shortDay, type PaddockOption } from "@/lib/land";

interface Crop {
  id: string; pastureId: string; paddock: string; kind: "crop" | "regrass"; crop: string; cultivar: string | null;
  plannedSowing: string | null; sownOn: string | null; seedRateKgHa: number | null; cultivation: string | null;
  status: keyof typeof CROP_STATUS_LABELS; returnedOn: string | null; notes: string | null; inGround: boolean;
  harvests: { id: string; harvestedOn: string; amount: number; unit: string; kgDmPerBale: number | null; tDm: number | null }[];
  totalTDm: number | null; totalBales: number | null;
  jobs: { id: string; title: string; status: string; dueDate: string | null; category: string | null }[];
}

const select = "h-9 rounded-md border bg-background px-2 text-sm";

export function CropsTab({ canManage, paddocks }: { canManage: boolean; paddocks: PaddockOption[] }) {
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["/api/land/crops"], queryFn: () => landApi<Crop[]>("/api/land/crops") });
  const refresh = () => ["/api/land/crops", "/api/land/wedge", "/api/land/growth", "/api/land/nutrients"].forEach(k => queryClient.invalidateQueries({ queryKey: [k] }));
  const [planning, setPlanning] = useState(false);
  const groups: [string, Crop[]][] = [
    ["In the ground", (data ?? []).filter(c => c.inGround)],
    ["Planned", (data ?? []).filter(c => c.status === "planned")],
    ["Back in the rotation or cancelled", (data ?? []).filter(c => c.status === "finished" || c.status === "cancelled")],
  ];
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
          <div>
            <CardTitle className="text-lg">Crops and regrassing</CardTitle>
            <CardDescription>
              A paddock is out of the grazing rotation and the wedge from sowing until it goes back into the rotation. Jobs made here
              are ordinary jobs in that paddock.
            </CardDescription>
          </div>
          {canManage && !planning && <Button onClick={() => setPlanning(true)}><Plus className="h-4 w-4 mr-1" />Plan a crop</Button>}
        </CardHeader>
        {planning && <CardContent><PlanForm paddocks={paddocks} onClose={saved => { setPlanning(false); if (saved) refresh(); }} /></CardContent>}
      </Card>
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="text-sm text-red-700">{(error as Error).message}</p>}
      {data && data.length === 0 && <p className="text-sm text-muted-foreground">No crops planned yet.</p>}
      {groups.filter(([, list]) => list.length).map(([title, list]) => (
        <div key={title} className="space-y-2">
          <h3 className="text-sm font-semibold text-muted-foreground">{title}</h3>
          {list.map(c => <CropCard key={c.id} crop={c} canManage={canManage} onChanged={refresh} />)}
        </div>
      ))}
    </div>
  );
}

function PlanForm({ paddocks, onClose }: { paddocks: PaddockOption[]; onClose: (saved: boolean) => void }) {
  const [f, setF] = useState({ pastureId: "", kind: "crop", crop: "", cultivar: "", plannedSowing: "", seedRateKgHa: "", cultivation: "", notes: "" });
  const save = useMutation({
    mutationFn: () => landApi("/api/land/crops", { method: "POST", json: {
      pastureId: f.pastureId, kind: f.kind, crop: f.crop, cultivar: f.cultivar || null, plannedSowing: f.plannedSowing || null,
      seedRateKgHa: f.seedRateKgHa ? Number(f.seedRateKgHa) : null, cultivation: f.cultivation || null, notes: f.notes || null,
    } }),
    onSuccess: () => { toast.success("Crop planned"); onClose(true); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div className="space-y-1"><Label htmlFor="c-pdk">Paddock</Label>
        <select id="c-pdk" className={`${select} w-full`} value={f.pastureId} onChange={e => setF({ ...f, pastureId: e.target.value })}>
          <option value="">Pick a paddock</option>{paddocks.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>
      <div className="space-y-1"><Label htmlFor="c-kind">Kind</Label>
        <select id="c-kind" className={`${select} w-full`} value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}>
          <option value="crop">Crop</option><option value="regrass">Regrassing</option>
        </select>
      </div>
      <div className="space-y-1"><Label htmlFor="c-crop">Crop</Label><Input id="c-crop" value={f.crop} maxLength={120} placeholder="e.g. kale, ryegrass and clover" onChange={e => setF({ ...f, crop: e.target.value })} /></div>
      <div className="space-y-1"><Label htmlFor="c-cv">Cultivar</Label><Input id="c-cv" value={f.cultivar} maxLength={120} onChange={e => setF({ ...f, cultivar: e.target.value })} /></div>
      <div className="space-y-1"><Label htmlFor="c-date">Planned sowing</Label><Input id="c-date" type="date" value={f.plannedSowing} onChange={e => setF({ ...f, plannedSowing: e.target.value })} /></div>
      <div className="space-y-1"><Label htmlFor="c-rate">Seed rate (kg/ha)</Label><Input id="c-rate" type="number" min={0} step="0.1" value={f.seedRateKgHa} onChange={e => setF({ ...f, seedRateKgHa: e.target.value })} /></div>
      <div className="space-y-1 sm:col-span-2"><Label htmlFor="c-cult">Cultivation</Label><Input id="c-cult" value={f.cultivation} maxLength={200} placeholder="e.g. sprayed out, direct drilled" onChange={e => setF({ ...f, cultivation: e.target.value })} /></div>
      <div className="space-y-1 sm:col-span-2 lg:col-span-4"><Label htmlFor="c-notes">Notes</Label><Input id="c-notes" value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} /></div>
      <div className="flex gap-2 sm:col-span-2 lg:col-span-4">
        <Button onClick={() => save.mutate()} disabled={!f.pastureId || !f.crop.trim() || save.isPending}>{save.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Save the plan</Button>
        <Button variant="outline" onClick={() => onClose(false)}>Cancel</Button>
      </div>
    </div>
  );
}

type Step = null | "sow" | "harvest" | "finish" | "job";

function CropCard({ crop: c, canManage, onChanged }: { crop: Crop; canManage: boolean; onChanged: () => void }) {
  const [step, setStep] = useState<Step>(null);
  const [date, setDate] = useState(localDay());
  const [harvest, setHarvest] = useState({ amount: "", unit: "bales", kgDmPerBale: "" });
  const [job, setJob] = useState({ kind: "spray", note: "" });
  const act = useMutation({
    mutationFn: async (what: Step | "cancel") => {
      if (what === "sow") return landApi(`/api/land/crops/${c.id}/sow`, { method: "POST", json: { sownOn: date } });
      if (what === "finish") return landApi(`/api/land/crops/${c.id}/finish`, { method: "POST", json: { returnedOn: date } });
      if (what === "cancel") return landApi(`/api/land/crops/${c.id}/cancel`, { method: "POST" });
      if (what === "harvest") return landApi(`/api/land/crops/${c.id}/harvests`, { method: "POST", json: {
        harvestedOn: date, amount: Number(harvest.amount), unit: harvest.unit,
        kgDmPerBale: harvest.unit === "bales" && harvest.kgDmPerBale ? Number(harvest.kgDmPerBale) : null,
      } });
      return landApi(`/api/land/crops/${c.id}/jobs`, { method: "POST", json: { kind: job.kind, dueDate: date, note: job.note || null } });
    },
    onSuccess: () => { toast.success("Saved"); setStep(null); onChanged(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const open = (s: Step) => { setDate(localDay()); setStep(s); };
  return (
    <Card>
      <CardContent className="pt-4 space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="font-medium">
              {c.paddock}: {c.crop}{c.cultivar ? ` (${c.cultivar})` : ""}
              <Badge variant={c.inGround ? "default" : "secondary"} className="ml-2">{CROP_STATUS_LABELS[c.status]}</Badge>
              {c.kind === "regrass" && <Badge variant="outline" className="ml-1">Regrassing</Badge>}
            </div>
            <div className="text-xs text-muted-foreground">
              {[c.sownOn ? `Sown ${shortDay(c.sownOn)}` : c.plannedSowing ? `Sowing planned ${shortDay(c.plannedSowing)}` : null,
                c.seedRateKgHa != null ? `${fmt(c.seedRateKgHa, 1)} kg/ha seed` : null, c.cultivation,
                c.returnedOn ? `Back in the rotation ${shortDay(c.returnedOn)}` : null].filter(Boolean).join(" · ")}
            </div>
            {c.notes && <div className="text-xs">{c.notes}</div>}
          </div>
          {canManage && (
            <div className="flex flex-wrap gap-1">
              {c.status === "planned" && <Button size="sm" onClick={() => open("sow")}>Sown</Button>}
              {c.inGround && <Button size="sm" variant="outline" onClick={() => open("harvest")}>Add harvest</Button>}
              {c.inGround && <Button size="sm" variant="outline" onClick={() => open("finish")}>Back in the rotation</Button>}
              {(c.status === "planned" || c.inGround) && <Button size="sm" variant="outline" onClick={() => open("job")}>Add job</Button>}
              {c.status === "planned" && <Button size="sm" variant="ghost" onClick={() => act.mutate("cancel")}>Cancel plan</Button>}
            </div>
          )}
        </div>

        {c.harvests.length > 0 && (
          <div className="text-sm">
            Harvests: {c.harvests.map(h => `${shortDay(h.harvestedOn)} ${fmt(h.amount, h.unit === "bales" ? 0 : 1)} ${h.unit}${h.unit === "bales" && h.tDm != null ? ` (${fmt(h.tDm, 1)} t DM)` : ""}`).join(" · ")}
            {c.totalTDm != null && <strong> · {fmt(c.totalTDm, 1)} t DM in all</strong>}
          </div>
        )}
        {c.jobs.length > 0 && (
          <ul className="text-sm space-y-0.5">
            {c.jobs.map(j => (
              <li key={j.id}>
                <Link href={`/app/jobs?job=${j.id}`} className="underline underline-offset-2">{j.title}</Link>
                <span className="text-xs text-muted-foreground"> · {j.status.replace("_", " ")}{j.dueDate ? ` · due ${shortDay(j.dueDate)}` : ""}</span>
              </li>
            ))}
          </ul>
        )}

        {step && (
          <div className="flex flex-wrap items-end gap-2 rounded-md border p-2">
            <div className="space-y-1"><Label htmlFor={`d-${c.id}`}>{step === "sow" ? "Sown on" : step === "finish" ? "Back in the rotation on" : step === "job" ? "Due" : "Harvested on"}</Label>
              <Input id={`d-${c.id}`} type="date" className="w-40" value={date} onChange={e => setDate(e.target.value)} /></div>
            {step === "harvest" && (
              <>
                <div className="space-y-1"><Label htmlFor={`a-${c.id}`}>Amount</Label><Input id={`a-${c.id}`} type="number" min={0} className="w-28" value={harvest.amount} onChange={e => setHarvest({ ...harvest, amount: e.target.value })} /></div>
                <div className="space-y-1"><Label htmlFor={`u-${c.id}`}>Unit</Label>
                  <select id={`u-${c.id}`} className={select} value={harvest.unit} onChange={e => setHarvest({ ...harvest, unit: e.target.value })}><option value="bales">bales</option><option value="t DM">t DM</option></select></div>
                {harvest.unit === "bales" && <div className="space-y-1"><Label htmlFor={`k-${c.id}`}>kg DM per bale (if known)</Label><Input id={`k-${c.id}`} type="number" min={0} className="w-32" value={harvest.kgDmPerBale} onChange={e => setHarvest({ ...harvest, kgDmPerBale: e.target.value })} /></div>}
              </>
            )}
            {step === "job" && (
              <>
                <div className="space-y-1"><Label htmlFor={`j-${c.id}`}>Job</Label>
                  <select id={`j-${c.id}`} className={select} value={job.kind} onChange={e => setJob({ ...job, kind: e.target.value })}>
                    {CROP_JOB_KINDS.map(k => <option key={k} value={k}>{k[0].toUpperCase() + k.slice(1)}</option>)}
                  </select></div>
                <div className="space-y-1"><Label htmlFor={`n-${c.id}`}>Note</Label><Input id={`n-${c.id}`} className="w-56" value={job.note} onChange={e => setJob({ ...job, note: e.target.value })} /></div>
              </>
            )}
            <Button size="sm" onClick={() => act.mutate(step)} disabled={act.isPending || (step === "harvest" && !harvest.amount)}>
              {act.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Save
            </Button>
            <Button size="sm" variant="outline" onClick={() => setStep(null)}>Cancel</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
