// Mob moves and grazing history (build guide A4). Moves go through the app's one offline queue
// (lib/outbox.ts) with the time they were made, so a move saved without signal lands in order later.
import { send as queueSend } from "@/lib/outbox";

export interface MobOnMap {
  id: string;
  name: string;
  colour: string | null;
  stockClass: string | null;
  head: number;
  tagged: number;
  pastureId: string | null;
  pastureName: string | null;
  inSince: string | null;
  stayId: string | null;
}

export interface Stay {
  id: string;
  groupId: string;
  mob: string;
  pastureId: string;
  paddock: string;
  fromPastureId: string | null;
  in: string;
  out: string | null;
  days: number;
  head: number | null;
  stockClass: string | null;
  animalDays: number | null;
  notes: string | null;
  last: boolean;
}

export interface MoveResult {
  stay: { id: string };
  mob: { id: string; name: string };
  from: string | null;
  to: { id: string; name: string };
  head: number;
  animalsMoved: number;
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", ...init });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body?.error ?? `Request failed (${res.status})`), { status: res.status });
  return body as T;
}

export const MOBS_KEY = ["/api/mob-moves"];

export const mobApi = {
  list: () => api<MobOnMap[]>("/api/mob-moves"),
  history: (id: string) => api<{ mob: { id: string; name: string; stockClass: string | null; head: number }; stays: Stay[] }>(`/api/mob-moves/${id}/history`),
  paddock: (id: string) => api<{ paddock: { id: string; name: string }; stays: Stay[]; grazingNow: { mob: string; head: number | null; since: string }[]; lastOut: string | null }>(`/api/mob-moves/paddocks/${id}`),
  // Kept on the device without signal (throws QueuedError then), sent later with the time it was made
  move: (mob: MobOnMap, toPastureId: string, toName: string, movedAt: Date, notes?: string) =>
    queueSend<MoveResult>("POST", `/api/mob-moves/${mob.id}/move`, { toPastureId, movedAt: movedAt.toISOString(), notes: notes || null }, { label: `Move ${mob.name} to ${toName}` }),
  undo: (stayId: string) => api<{ undone: string; backIn: string | null }>(`/api/mob-moves/stays/${stayId}`, { method: "DELETE" }),
};

export const fmtWhen = (iso: string) => new Date(iso).toLocaleString("en-NZ", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
export const fmtDays = (d: number) => `${d} day${d === 1 ? "" : "s"}`;
