// Mob moves on the farm map (build guide A4): each mob is a badge in the paddock it's in. Drag it
// onto another paddock, or pick one, to move it. Each move records when the mob went in and came
// out, with its head count and class, so the paddock's grazing record and the mob's history build
// up from moves alone. Works without signal: the move waits on the device with the time it was made.
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import * as turf from "@turf/turf";
import { ArrowRight, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { MapState } from "@/lib/farm-map";
import { MOBS_KEY, fmtDays, fmtWhen, mobApi, type MobOnMap } from "@/lib/mob-moves";
import { saveMessage } from "@/lib/outbox";
import type { Overlay } from "./FarmMapCanvas";

const MOB_COLOUR = "#7048e8";
// Spacing between badges of mobs sharing a paddock, in metres
const SPREAD_M = 18;

/** A point inside the paddock for its mobs' badges */
const anchorOf = (geometry: GeoJSON.MultiPolygon) => turf.pointOnFeature(geometry as any).geometry.coordinates as [number, number];

/** Each mob as a badge in its paddock (draggable onto another paddock by the farm's staff) */
export function mobOverlays(state: MapState, mobs: MobOnMap[], canMove: boolean, proposed?: { mobId: string; toPastureId: string } | null): Overlay[] {
  const out: Overlay[] = [];
  const perPaddock = new Map<string, number>();
  for (const m of mobs) {
    const pastureId = proposed?.mobId === m.id ? proposed.toPastureId : m.pastureId;
    const p = pastureId ? state.paddocks.find(x => x.id === pastureId) : undefined;
    if (!p?.geometry) continue;
    const n = perPaddock.get(p.id) ?? 0;
    perPaddock.set(p.id, n + 1);
    const [lng, lat] = anchorOf(p.geometry);
    const at = n ? turf.destination([lng, lat], (SPREAD_M * n) / 1000, 90).geometry.coordinates : [lng, lat];
    out.push({
      key: `mob-${m.id}`, rank: 0, geometry: { type: "Point", coordinates: at },
      marker: { text: String(m.head), colour: m.colour || MOB_COLOUR },
      label: `${m.name}${proposed?.mobId === m.id ? " (moving here?)" : ""}`,
      pickLabel: `Mob: ${m.name} (${m.head} head)`,
      sel: { type: "mob", id: m.id }, draggable: canMove,
      style: { color: m.colour || MOB_COLOUR },
    });
  }
  return out;
}

/** The paddock under a point dropped on the map */
export function paddockAt(state: MapState, lngLat: [number, number]) {
  const pt = turf.point(lngLat);
  return state.paddocks.find(p => p.geometry && turf.booleanPointInPolygon(pt, p.geometry as any));
}

const localNow = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

/** A mob: where it is, moving it, and every paddock it has been in */
export function MobPanel({ mob, state, canMove, proposedTo, onProposed, onClose }: {
  mob: MobOnMap; state: MapState; canMove: boolean; proposedTo?: string | null;
  onProposed: (toPastureId: string | null) => void; onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [to, setTo] = useState(proposedTo ?? "");
  const [when, setWhen] = useState(localNow());
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (proposedTo) setTo(proposedTo); }, [proposedTo]);
  const { data: history } = useQuery({ queryKey: [...MOBS_KEY, mob.id, "history"], queryFn: () => mobApi.history(mob.id) });
  const paddocks = [...state.paddocks].sort((a, b) => (a.paddockNumber ?? 1e9) - (b.paddockNumber ?? 1e9) || a.name.localeCompare(b.name));
  const toName = state.paddocks.find(p => p.id === to)?.name ?? "";
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: MOBS_KEY }),
    queryClient.invalidateQueries({ queryKey: ["/api/farm-map/dashboard"] }),
  ]);

  const move = async () => {
    if (!to) return;
    const at = new Date(when);
    if (Number.isNaN(at.getTime())) return toast.error("Choose when it moved");
    setBusy(true);
    try {
      const r = await mobApi.move(mob, to, toName, at);
      toast.success(`${r.mob.name} moved to ${r.to.name}${r.animalsMoved ? ` (${r.animalsMoved} tagged animal${r.animalsMoved === 1 ? "" : "s"} with it)` : ""}`);
      setTo(""); setWhen(localNow()); onProposed(null);
      await refresh();
    } catch (e: any) {
      if (saveMessage(e, toast)) { setTo(""); onProposed(null); }
    } finally {
      setBusy(false);
    }
  };

  const undo = async (stayId: string) => {
    if (!window.confirm(`Undo ${mob.name}'s last move? It goes back to the paddock it came from.`)) return;
    try {
      await mobApi.undo(stayId);
      toast.success("Move undone");
      await refresh();
    } catch (e: any) {
      toast.error(e.message ?? "Couldn't undo");
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs uppercase tracking-wide text-muted-foreground">Mob</p>
          <h2 className="font-semibold">{mob.name}</h2>
        </div>
        <button onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></button>
      </div>
      <dl className="grid grid-cols-2 gap-1 text-sm">
        <dt className="text-muted-foreground">Head</dt>
        <dd>{mob.head}{mob.tagged ? ` (${mob.tagged} tagged)` : ""}</dd>
        <dt className="text-muted-foreground">Class</dt><dd>{mob.stockClass ?? "Not set"}</dd>
        <dt className="text-muted-foreground">In</dt>
        <dd>{mob.pastureName ? `${mob.pastureName}${mob.inSince ? ` since ${fmtWhen(mob.inSince)}` : ""}` : "No paddock yet"}</dd>
      </dl>

      {canMove && (
        <div className="space-y-2 rounded-md border p-2">
          <p className="text-sm font-medium">{proposedTo ? `Move to ${toName}?` : "Move to"}</p>
          {!proposedTo && <p className="text-xs text-muted-foreground">Drag the mob's badge onto a paddock, or pick one.</p>}
          <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={to} onChange={e => { setTo(e.target.value); onProposed(e.target.value || null); }} aria-label="Paddock to move to">
            <option value="">Choose a paddock…</option>
            {paddocks.filter(p => p.id !== mob.pastureId).map(p => <option key={p.id} value={p.id}>{p.paddockNumber != null ? `${p.paddockNumber} ` : ""}{p.name}</option>)}
          </select>
          <div className="space-y-1">
            <Label htmlFor="mob-when">When</Label>
            <Input id="mob-when" type="datetime-local" value={when} max={localNow()} onChange={e => setWhen(e.target.value)} />
          </div>
          <div className="flex gap-2">
            <Button size="sm" className="bg-pulse-forest hover:bg-pulse-forest-dark" disabled={!to || busy} onClick={move}><ArrowRight className="h-4 w-4 mr-1" />Move</Button>
            {to && <Button size="sm" variant="outline" onClick={() => { setTo(""); onProposed(null); }}>Cancel</Button>}
          </div>
        </div>
      )}

      <div className="space-y-1">
        <p className="text-sm font-semibold">History</p>
        {!history ? <p className="text-sm text-muted-foreground">Loading…</p>
          : history.stays.length === 0 ? <p className="text-sm text-muted-foreground">No moves recorded yet.</p>
          : (
            <ul className="space-y-1 text-sm">
              {history.stays.map(s => (
                <li key={s.id} className="rounded border p-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{s.paddock}</span>
                    {s.last && canMove && <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => undo(s.id)} title="Undo this move"><Undo2 className="h-3.5 w-3.5 mr-1" />Undo</Button>}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {fmtWhen(s.in)} to {s.out ? fmtWhen(s.out) : "now"} · {fmtDays(s.days)}{s.head != null ? ` · ${s.head} head` : ""}{s.stockClass ? ` · ${s.stockClass}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          )}
      </div>
    </div>
  );
}

/** A paddock's grazing record: each mob's stay, with days and animal grazing days */
export function PaddockGrazing({ pastureId }: { pastureId: string }) {
  const { data } = useQuery({ queryKey: [...MOBS_KEY, "paddock", pastureId], queryFn: () => mobApi.paddock(pastureId) });
  if (!data) return null;
  return (
    <div className="space-y-1 border-t pt-3">
      <p className="text-sm font-semibold">Grazing record</p>
      {data.grazingNow.length > 0 && (
        <p className="text-sm">Being grazed now: {data.grazingNow.map(g => `${g.mob}${g.head != null ? ` (${g.head})` : ""} since ${fmtWhen(g.since)}`).join(", ")}</p>
      )}
      {data.stays.length === 0 ? <p className="text-sm text-muted-foreground">No mob moves into this paddock recorded yet.</p> : (
        <table className="w-full text-xs">
          <thead><tr className="text-left text-muted-foreground"><th className="font-normal">Mob</th><th className="font-normal">In</th><th className="font-normal">Out</th><th className="font-normal text-right">Days</th><th className="font-normal text-right" title="Head × days">Animal days</th></tr></thead>
          <tbody>
            {data.stays.map(s => (
              <tr key={s.id} className="border-t">
                <td className="py-1">{s.mob}{s.head != null ? ` (${s.head})` : ""}</td>
                <td>{fmtWhen(s.in)}</td>
                <td>{s.out ? fmtWhen(s.out) : "now"}</td>
                <td className="text-right tabular-nums">{s.days}</td>
                <td className="text-right tabular-nums">{s.animalDays ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** The farm's mobs, for the panel shown when nothing is selected */
export function MobsList({ mobs, onOpen }: { mobs: MobOnMap[]; onOpen: (id: string) => void }) {
  if (!mobs.length) return null;
  return (
    <div className="space-y-1">
      <p className="font-medium">Mobs</p>
      <ul className="space-y-1">
        {mobs.map(m => (
          <li key={m.id}>
            <button className="w-full rounded px-1 py-0.5 text-left hover:bg-muted" onClick={() => onOpen(m.id)}>
              {m.name} · {m.head} head · <span className="text-muted-foreground">{m.pastureName ?? "no paddock yet"}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
