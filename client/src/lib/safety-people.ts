// Training, competencies and meetings (build guide S1): the API and shared types.
import { toast } from "sonner";
import type { TrainingState } from "@shared/safety";

export async function safetyApi<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(url, {
    credentials: "include", ...rest,
    ...(json !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) } : {}),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
  return body as T;
}

export const COMPETENCIES_KEY = ["/api/safety/competencies"] as const;
export const TRAINING_KEY = ["/api/safety/training"] as const;
export const MEETINGS_KEY = ["/api/safety/meetings"] as const;

export interface Competency {
  id: string; name: string; description: string | null; jobCategories: string[]; archivedAt: string | null;
  current: number; expiring: number; expired: number;
}

export interface TrainingFile { id: string; url: string; fileName: string; mimeType: string; kind: string }
export interface TrainingRecord {
  id: string; userId: string; personName: string; course: string; provider: string | null;
  completedOn: string | null; expiresOn: string | null; competencyId: string | null; competencyName: string | null;
  certificateNumber: string | null; notes: string | null; state: Exclude<TrainingState, "none">; files: TrainingFile[];
}

export interface MeetingJob { id: string; title: string; status: string; dueDate: string | null; assignedToNames: string[] }
export interface Meeting {
  id: string; heldOn: string; topics: string; notes: string | null; otherAttendees: string | null; createdByName: string | null;
  attendees: { id: string; name: string }[]; hazards: { id: string; title: string }[]; actions: MeetingJob[];
  attendeeIds: string[]; hazardIds: string[];
}

export interface CompetencyGap { userId: string; personName: string; competencyName: string; state: "none" | "expired"; message: string }

export const TRAINING_STATE_LABEL: Record<TrainingState, string> = {
  current: "Current", expiring: "Expiring soon", expired: "Expired", none: "None",
};
export const TRAINING_STATE_CLASS: Record<TrainingState, string> = {
  current: "bg-green-100 text-green-800", expiring: "bg-amber-100 text-amber-800",
  expired: "bg-red-100 text-red-800", none: "bg-muted text-muted-foreground",
};

/** After saving a job: tell the person assigning who on it lacks a competency it needs */
export function showCompetencyWarnings(job: { competencyWarnings?: string[] } | null | undefined) {
  for (const message of job?.competencyWarnings ?? []) toast.warning(message, { duration: 10000 });
}
