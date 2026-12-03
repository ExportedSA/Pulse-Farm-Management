// Farm assets and machines on the farm map (build guide M1): tap one to see its photos,
// maintenance history, jobs and chat channel, and make a job that is pinned where it is.
import { useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Camera, ClipboardPlus, MapPin, MessageSquare, Tractor, Wrench, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ASSET_TYPES, EQUIPMENT_MARK, assetType } from "@shared/map-assets";
import { FARM_MAP_KEY, farmMap, type LinkedJob, type MapLayer, type MapState } from "@/lib/farm-map";
import type { Overlay } from "./FarmMapCanvas";

const assetKey = (id: string) => ["/api/farm-map/assets", id];
const machineKey = (id: string) => ["/api/farm-map/equipment", id];
const today = () => new Date().toLocaleDateString("en-CA");
const shortDate = (iso: string | null) => (iso ? new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric" }) : "");

/**
 * Machines put on the map, drawn on the Farm assets layer as badges
 */
export function equipmentOverlays(state: MapState, layers: MapLayer[]): Overlay[] {
  const layer = layers.find(l => l.key === "assets");
  return (state.equipment ?? []).map(e => ({
    key: `equipment-${e.id}`,
    geometry: { type: "Point", coordinates: [e.lng, e.lat] } as GeoJSON.Point,
    style: { color: EQUIPMENT_MARK.colour },
    marker: { text: EQUIPMENT_MARK.mark, colour: EQUIPMENT_MARK.colour },
    label: e.name, labelWithToggle: true, pickLabel: `${e.name} · ${e.type}`,
    sel: { type: "equipment" as const, id: e.id },
    layerId: layer?.id, rank: 0,
  }));
}

/**
 * The asset types to add, in a menu: each starts drawing with the shape that suits it
 */
export function AssetMenu({ active, disabled, onPick }: { active: boolean; disabled: boolean; onPick: (type: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <Button size="sm" variant={active ? "default" : "ghost"} disabled={disabled} onClick={() => setOpen(o => !o)} title="Add a trough, gate, bore, water line…"><MapPin className="h-4 w-4 mr-1" />Asset</Button>
      {open && (
        <div className="absolute top-full left-0 mt-1 w-48 rounded-md border bg-popover shadow-lg z-[700]">
          {ASSET_TYPES.map(t => (
            <button key={t.key} className="w-full text-left text-sm px-3 py-2 hover:bg-muted flex items-center gap-2" onClick={() => { setOpen(false); onPick(t.key); }}>
              <span className="inline-flex h-5 min-w-5 px-1 items-center justify-center rounded-full text-[10px] font-bold text-white" style={{ background: t.colour }}>{t.mark}</span>{t.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function JobList({ jobs, empty }: { jobs: LinkedJob[]; empty: string }) {
  if (jobs.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="space-y-1">
      {jobs.map(j => (
        <li key={j.id} className="text-sm">
          <Link href={`/app/jobs?job=${j.id}`} className="font-medium underline-offset-2 hover:underline">{j.title}</Link>
          <span className="text-muted-foreground">
            {j.completedAt ? ` · done ${shortDate(j.completedAt)}${j.completedByName ? ` by ${j.completedByName}` : ""}` : ` · ${j.status.replace("-", " ")}${j.startDate ? `, ${shortDate(j.startDate)}` : ""}`}
          </span>
          {j.completionNote && <p className="text-xs text-muted-foreground">{j.completionNote}</p>}
        </li>
      ))}
    </ul>
  );
}

/**
 * A job on the Jobs board, made here: the server pins it where the asset or machine is
 */
function NewJobHere({ target, name, onDone }: { target: { mapFeatureId: string } | { equipmentId: string }; name: string; onDone: () => void }) {
  const [title, setTitle] = useState("");
  const [startDate, setStartDate] = useState(today());
  const [priority, setPriority] = useState("medium");
  const [saving, setSaving] = useState(false);
  return (
    <form className="space-y-2 rounded-md border p-2" onSubmit={async e => {
      e.preventDefault();
      if (!title.trim()) return toast.error("What's the job?");
      setSaving(true);
      try {
        await farmMap.jobAt({ title: title.trim(), startDate, priority, ...target });
        toast.success(`Job pinned at ${name}`);
        onDone();
      } catch (err: any) {
        toast.error(err.message);
      } finally {
        setSaving(false);
      }
    }}>
      <div className="space-y-1"><Label htmlFor="aj-title">Job</Label><Input id="aj-title" autoFocus value={title} onChange={e => setTitle(e.target.value)} placeholder={`e.g. Fix ${name.toLowerCase()}`} /></div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1"><Label htmlFor="aj-date">Date</Label><Input id="aj-date" type="date" value={startDate} onChange={e => setStartDate(e.target.value)} /></div>
        <div className="space-y-1"><Label htmlFor="aj-priority">Priority</Label>
          <select id="aj-priority" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={priority} onChange={e => setPriority(e.target.value)}>
            <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="urgent">Urgent</option>
          </select></div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm" className="bg-pulse-forest hover:bg-pulse-forest-dark" disabled={saving}>{saving ? "Saving…" : "Add job"}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

function ChatButton({ open }: { open: () => Promise<{ channelId: string }> }) {
  const [, navigate] = useLocation();
  const [busy, setBusy] = useState(false);
  return (
    <Button size="sm" variant="outline" disabled={busy} onClick={async () => {
      setBusy(true);
      try {
        const { channelId } = await open();
        navigate(`/app/chat?channel=${channelId}`);
      } catch (err: any) {
        toast.error(err.message);
        setBusy(false);
      }
    }}><MessageSquare className="h-4 w-4 mr-1" />Chat</Button>
  );
}

/**
 * Tapping a trough, gate, bore, ...: photos, maintenance history (jobs done there), open jobs and chat
 */
export function AssetPanel({ id, canPhoto, canJob, children }: { id: string; canPhoto: boolean; canJob: boolean; children?: React.ReactNode }) {
  const queryClient = useQueryClient();
  const { data: asset, error, refetch } = useQuery({ queryKey: assetKey(id), queryFn: () => farmMap.asset(id) });
  const [adding, setAdding] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  if (error) return <p className="text-sm text-red-700">{(error as Error).message}</p>;
  if (!asset) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const t = assetType(asset.assetType);
  const name = asset.name || asset.label;
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <span className="inline-flex h-7 min-w-7 px-1 items-center justify-center rounded-full text-xs font-bold text-white" style={{ background: t?.colour ?? "#495057" }}>{t?.mark ?? "•"}</span>
        <div>
          <p className="text-xs uppercase tracking-wide text-muted-foreground">{asset.label}</p>
          <h2 className="font-semibold leading-tight">{name}</h2>
        </div>
      </div>
      {asset.notes && <p className="text-sm whitespace-pre-line">{asset.notes}</p>}

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">Photos</h3>
          {canPhoto && (
            <>
              <Button size="sm" variant="ghost" onClick={() => fileRef.current?.click()}><Camera className="h-4 w-4 mr-1" />Add</Button>
              <input ref={fileRef} type="file" accept="image/*" capture="environment" multiple className="hidden" onChange={async e => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (files.length === 0) return;
                try {
                  await farmMap.addAssetPhotos(id, files);
                  toast.success(files.length === 1 ? "Photo added" : `${files.length} photos added`);
                  refetch();
                } catch (err: any) {
                  toast.error(err.message);
                }
              }} />
            </>
          )}
        </div>
        {asset.photos.length === 0 ? <p className="text-sm text-muted-foreground">No photos yet.</p> : (
          <div className="grid grid-cols-3 gap-1">
            {asset.photos.filter(p => p.kind === "photo").map(p => (
              <a key={p.id} href={p.url} target="_blank" rel="noreferrer"><img src={p.url} alt={p.fileName ?? "Photo"} className="h-20 w-full rounded object-cover" loading="lazy" /></a>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">Jobs</h3>
          {canJob && !adding && <Button size="sm" variant="ghost" onClick={() => setAdding(true)}><ClipboardPlus className="h-4 w-4 mr-1" />New job here</Button>}
        </div>
        {adding && <NewJobHere target={{ mapFeatureId: id }} name={name} onDone={() => { setAdding(false); refetch(); }} />}
        <JobList jobs={asset.jobs} empty="No open jobs." />
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold flex items-center gap-1"><Wrench className="h-4 w-4" />Maintenance history</h3>
        <JobList jobs={asset.maintenance} empty="Nothing done here yet. Jobs finished here are listed." />
      </section>

      <ChatButton open={async () => {
        const r = await farmMap.assetChat(id);
        queryClient.invalidateQueries({ queryKey: assetKey(id) });
        return r;
      }} />
      {children}
    </div>
  );
}

/**
 * Tapping a machine: where it is, its service history and plans, its jobs and chat
 */
export function EquipmentPanel({ id, canMove, canJob, onMove, onClose }: { id: string; canMove: boolean; canJob: boolean; onMove: () => void; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { data: e, error, refetch } = useQuery({ queryKey: machineKey(id), queryFn: () => farmMap.machine(id) });
  const [adding, setAdding] = useState(false);
  if (error) return <p className="text-sm text-red-700">{(error as Error).message}</p>;
  if (!e) return <p className="text-sm text-muted-foreground">Loading…</p>;
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <span className="inline-flex h-7 min-w-7 px-1 items-center justify-center rounded-full text-xs font-bold text-white" style={{ background: EQUIPMENT_MARK.colour }}>{EQUIPMENT_MARK.mark}</span>
        <div>
          <p className="text-xs uppercase tracking-wide text-muted-foreground">{e.type}{e.status !== "operational" ? ` · ${e.status.replace(/_/g, " ")}` : ""}</p>
          <h2 className="font-semibold leading-tight">{e.name}</h2>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">{e.locatedAt ? `Put here ${shortDate(e.locatedAt)}.` : "Not on the map."}{e.nextServiceDue ? ` Next service due ${shortDate(e.nextServiceDue)}.` : ""}</p>
      {canMove && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={onMove}><MapPin className="h-4 w-4 mr-1" />Move on map</Button>
          {e.lat != null && <Button size="sm" variant="ghost" onClick={async () => {
            try {
              await farmMap.placeMachine(id, null);
              await queryClient.invalidateQueries({ queryKey: FARM_MAP_KEY });
              toast.success(`${e.name} taken off the map`);
              onClose();
            } catch (err: any) { toast.error(err.message); }
          }}><X className="h-4 w-4 mr-1" />Take off map</Button>}
        </div>
      )}

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">Jobs</h3>
          {canJob && !adding && <Button size="sm" variant="ghost" onClick={() => setAdding(true)}><ClipboardPlus className="h-4 w-4 mr-1" />New job here</Button>}
        </div>
        {adding && <NewJobHere target={{ equipmentId: id }} name={e.name} onDone={() => { setAdding(false); refetch(); }} />}
        <JobList jobs={e.jobs} empty="No open jobs." />
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold flex items-center gap-1"><Wrench className="h-4 w-4" />Maintenance history</h3>
        {e.plans.length > 0 && (
          <ul className="space-y-1 text-sm">
            {e.plans.map(p => <li key={p.id}>{p.maintenanceType} <span className="text-muted-foreground">· {p.frequency}, next {shortDate(p.nextDue)}</span></li>)}
          </ul>
        )}
        {e.service.length === 0 && e.doneJobs.length === 0 ? <p className="text-sm text-muted-foreground">No services logged yet.</p> : (
          <ul className="space-y-1 text-sm">
            {e.service.map(s => (
              <li key={s.id}><span className="font-medium">{s.serviceType}</span> <span className="text-muted-foreground">· {shortDate(s.serviceDate)}{s.performedBy ? ` by ${s.performedBy}` : ""}</span>
                {s.description && <p className="text-xs text-muted-foreground">{s.description}</p>}</li>
            ))}
          </ul>
        )}
        {e.doneJobs.length > 0 && <JobList jobs={e.doneJobs} empty="" />}
      </section>

      <div className="flex flex-wrap gap-2">
        <ChatButton open={async () => {
          const r = await farmMap.machineChat(id);
          queryClient.invalidateQueries({ queryKey: machineKey(id) });
          return r;
        }} />
        <Button asChild size="sm" variant="ghost"><Link href={`/app/equipment/${id}`}><Tractor className="h-4 w-4 mr-1" />Equipment page</Link></Button>
      </div>
    </div>
  );
}

/**
 * Choose a machine to put on the map (then tap where it is)
 */
export function MachinePicker({ onPick, onCancel }: { onPick: (id: string, name: string) => void; onCancel: () => void }) {
  const { data: machines, error } = useQuery({ queryKey: ["/api/farm-map/equipment"], queryFn: farmMap.machines });
  return (
    <div className="space-y-3">
      <h2 className="font-semibold">Put a machine on the map</h2>
      {error ? <p className="text-sm text-red-700">{(error as Error).message}</p>
        : !machines ? <p className="text-sm text-muted-foreground">Loading…</p>
        : machines.length === 0 ? <p className="text-sm text-muted-foreground">No machines yet. Add them on the <Link href="/app/equipment" className="underline">Equipment</Link> page.</p>
        : (
          <ul className="space-y-1">
            {machines.map(m => (
              <li key={m.id} className="flex items-center justify-between gap-2 text-sm">
                <span>{m.name} <span className="text-muted-foreground">· {m.type}</span></span>
                <Button size="sm" variant="outline" onClick={() => onPick(m.id, m.name)}>{m.lat != null ? "Move" : "Place"}</Button>
              </li>
            ))}
          </ul>
        )}
      <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
    </div>
  );
}
