// Animals arriving and leaving (build guide A2): one save per event, through the app's one offline
// queue (lib/outbox.ts), so a sale entered at the yards without signal is sent later, once.
import { send as queueSend, sendForm } from "@/lib/outbox";

export type DepartureKind = "sale" | "works" | "death" | "transfer_out";
export type ArrivalKind = "purchase" | "transfer_in";
export type EventKind = DepartureKind | ArrivalKind;

export const EVENT_KINDS: { key: EventKind; label: string; direction: "out" | "in"; party: string | null; naitParty: string | null }[] = [
  { key: "sale", label: "Sold", direction: "out", party: "Buyer", naitParty: "Buyer's NAIT number" },
  { key: "works", label: "Sent to works", direction: "out", party: "Processor", naitParty: "Processor's NAIT number" },
  { key: "death", label: "Died", direction: "out", party: null, naitParty: null },
  { key: "transfer_out", label: "Transferred out (grazing or another farm)", direction: "out", party: "Where they went", naitParty: "Their NAIT number" },
  { key: "purchase", label: "Bought", direction: "in", party: "Seller", naitParty: "Seller's NAIT number" },
  { key: "transfer_in", label: "Arrived from another property", direction: "in", party: "Where they came from", naitParty: "Its NAIT number" },
];

// The causes Pulse's mortality records already use
export const DEATH_CAUSES: { key: string; label: string }[] = [
  { key: "disease", label: "Disease" },
  { key: "injury", label: "Injury or accident" },
  { key: "calving", label: "Calving" },
  { key: "metabolic", label: "Metabolic" },
  { key: "culled", label: "Put down" },
  { key: "unknown", label: "Unknown" },
  { key: "other", label: "Other" },
];

export interface PickedAnimal {
  id: string; label: string; visualId: string | null; eid: string | null; lifetimeId: string | null; status: string;
  stockClass?: string; // its class today, as the stock tally counts it
}
export interface Resolved { animals: PickedAnimal[]; notFound: string[]; ambiguous: { typed: string; animals: string[] }[] }
export interface ArrivingAnimal { key: string; eid: string; lifetimeId: string; visualId: string; sex: "" | "female" | "male"; dateOfBirth: string; stockClass: string }
export interface EventResult {
  event: EventKind; date: string; movementId: string | null;
  recorded: number; alreadyRecorded: number; naitQueued: number; animals: { id: string; animal: string }[];
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", ...init });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body?.error ?? `Request failed (${res.status})`), { status: res.status, details: body?.details });
  return body as T;
}

export const animalEvents = {
  resolve: (b: { groupId?: string | null; numbers?: string[]; includeGone?: boolean }) =>
    api<Resolved>("/api/animal-events/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }),
  // Kept on the device without signal (throws QueuedError then)
  departure: (b: Record<string, unknown>, label: string) => queueSend<EventResult>("POST", "/api/animal-events/departures", b, { label }),
  arrival: (b: Record<string, unknown>, label: string) => queueSend<EventResult>("POST", "/api/animal-events/arrivals", b, { label }),
  // The ASD photo goes on the stock movement the save made
  asdPhoto: (movementId: string, files: File[]) =>
    sendForm("PATCH", `/api/stock-recon/movements/${movementId}`, { data: "{}" }, files.map(file => ({ field: "files", file })), { label: "ASD photo" }),
};
