// The farm's emergency plan (build guide S2). Each load is kept on this phone, so the plan still
// opens with no signal (flight mode, out the back of the farm).
import type { EmergencyContact, MedicalHelp } from "@shared/safety";

export interface PlanPoint { id: string; name: string; type: string; label: string; mark: string; colour: string; lat: number; lng: number }
export interface Plan {
  farmName: string | null;
  site: { address: string | null; rapidNumber: string | null; farmPhone: string | null };
  contacts: EmergencyContact[];
  procedures: Record<string, string>;
  medical: MedicalHelp;
  notes: string | null;
  updatedAt: string | null;
  updatedByName: string | null;
  saved: boolean;
  points: PlanPoint[];
}

const keyFor = (farmId: string) => `pulse-emergency-plan:${farmId}`;
const LAST_KEY = "pulse-emergency-plan:last";

/** The farm whose plan this phone kept last (for when the farm list can't load: no signal) */
export function lastPlanFarm(): string | null {
  try { return localStorage.getItem(LAST_KEY); } catch { return null; }
}

export function keptPlan(farmId: string): { plan: Plan; savedAt: string } | null {
  try {
    const raw = localStorage.getItem(keyFor(farmId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function keepPlan(farmId: string, plan: Plan) {
  try {
    localStorage.setItem(keyFor(farmId), JSON.stringify({ plan, savedAt: new Date().toISOString() }));
    localStorage.setItem(LAST_KEY, farmId);
  } catch {
    // A full phone: the plan still shows, it just isn't kept
  }
}

/** The plan from the server, or the copy kept on this phone when there's no signal */
export async function loadPlan(farmId: string): Promise<{ plan: Plan; offlineSince: string | null }> {
  try {
    const res = await fetch(`/api/safety/emergency-plan?farm=${encodeURIComponent(farmId)}`, { credentials: "include" });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body?.offline) throw new Error(body?.error ?? `Request failed (${res.status})`);
    keepPlan(farmId, body);
    return { plan: body as Plan, offlineSince: null };
  } catch (error) {
    const kept = keptPlan(farmId);
    if (kept) return { plan: kept.plan, offlineSince: kept.savedAt };
    throw error;
  }
}

/** A link that opens the spot in the phone's maps app */
export const mapsLink = (lat: number, lng: number) => `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
export const telLink = (phone: string) => `tel:${phone.replace(/[^\d+]/g, "")}`;
