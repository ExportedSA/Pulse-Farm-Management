// Starting and finishing jobs without signal. Both go through the app's one offline queue
// (lib/outbox.ts): sent now, or kept on the device (finishing with its photos) and sent once back
// online, each once. The last job list is kept too, so the jobs can still be seen in a paddock with
// no coverage.
import { adoptIntoOutbox, send, sendForm, type OldQueuedSave, type OutboxItem } from "./outbox";

export type JobAction =
  | { kind: "start"; jobId: string; title?: string }
  | { kind: "complete"; jobId: string; title?: string; note?: string; latitude?: number | null; longitude?: number | null };

const CACHE_KEY = "pulse-jobs-cache";

const named = (a: JobAction, doing: string) => (a.title ? `${doing} job: ${a.title}` : `${doing} a job`);

/**
 * Send now when there's signal; otherwise keep it on the device. A refusal from the server
 * (e.g. an unticked checklist item) is shown to the person rather than queued.
 */
export async function sendJobAction(action: JobAction, files: File[] = []): Promise<{ queued: false; job: any } | { queued: true }> {
  try {
    if (action.kind === "start") {
      return { queued: false, job: await send("PATCH", `/api/jobs/${action.jobId}`, { status: "in-progress" }, { label: named(action, "Start") }) };
    }
    const fields: Record<string, string> = {};
    if (action.note) fields.note = action.note;
    if (action.latitude != null) fields.latitude = String(action.latitude);
    if (action.longitude != null) fields.longitude = String(action.longitude);
    const job = await sendForm("POST", `/api/jobs/${action.jobId}/complete`, fields,
      files.map((file, i) => ({ field: "photos", file, name: file.name || `photo-${i + 1}.jpg` })), { label: named(action, "Finish") });
    return { queued: false, job };
  } catch (e: any) {
    if (e?.queued) return { queued: true };
    throw e;
  }
}

const START = /^\/api\/jobs\/([^/]+)$/;
const COMPLETE = /^\/api\/jobs\/([^/]+)\/complete$/;

/** Job starts and finishes still waiting to send, by job: how the job list shows them meanwhile */
export function waitingJobStatus(items: OutboxItem[]): Map<string, "in-progress" | "completed"> {
  const status = new Map<string, "in-progress" | "completed">();
  for (const i of items) {
    if (i.state !== "pending") continue;
    const done = i.method === "POST" && COMPLETE.exec(i.url);
    const started = i.method === "PATCH" && START.exec(i.url);
    if (done) status.set(done[1], "completed");
    else if (started && (i.body as any)?.status === "in-progress" && status.get(started[1]) !== "completed") status.set(started[1], "in-progress");
  }
  return status;
}

/** Whether a save is a job start or finish (to reload the job list once they've sent) */
export const isJobAction = (i: Pick<OutboxItem, "method" | "url">) =>
  (i.method === "POST" && COMPLETE.test(i.url)) || (i.method === "PATCH" && START.test(i.url));

// ===== The queue jobs had before (IndexedDB "pulse-jobs"), moved into the app's one queue =====

interface OldJobAction { id: string; action: JobAction; files: { name: string; type: string; blob: Blob }[]; createdAt: string }

function oldStore<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("pulse-jobs", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("outbox", { keyPath: "id" });
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction("outbox", mode);
      const r = run(tx.objectStore("outbox"));
      tx.oncomplete = () => { resolve(r.result); db.close(); };
      tx.onerror = () => { reject(tx.error); db.close(); };
    };
  });
}

/** Moves job starts and finishes saved by the earlier version of the app into the one queue */
export async function adoptOldJobActions() {
  const old = (await oldStore<OldJobAction[]>("readonly", s => s.getAll() as IDBRequest<OldJobAction[]>)) ?? [];
  if (!old.length) return;
  const saves: OldQueuedSave[] = old.map(o => {
    const a = o.action;
    if (a.kind === "start") {
      return { id: o.id, method: "PATCH", url: `/api/jobs/${a.jobId}`, body: { status: "in-progress" }, label: named(a, "Start"), createdAt: o.createdAt };
    }
    const fields: Record<string, string> = {};
    if (a.note) fields.note = a.note;
    if (a.latitude != null) fields.latitude = String(a.latitude);
    if (a.longitude != null) fields.longitude = String(a.longitude);
    return {
      id: o.id, method: "POST", url: `/api/jobs/${a.jobId}/complete`, body: fields, label: named(a, "Finish"), createdAt: o.createdAt,
      files: o.files.map((f, i) => ({ field: "photos", name: f.name || `photo-${i + 1}.jpg`, type: f.type, blob: f.blob })),
    };
  });
  for (const s of await adoptIntoOutbox(saves)) await oldStore("readwrite", st => st.delete(s.id));
}

// ===== The last job list seen on this phone =====

export function cacheJobs(jobs: unknown[]) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ savedAt: new Date().toISOString(), jobs }));
  } catch {
    // Storage full or private mode: the list just won't be there offline
  }
}

export function cachedJobs<T>(): { savedAt: string; jobs: T[] } | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
