// Land and pasture reports (build guide L1-L6): the API and small helpers shared by the tabs.

export async function landApi<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(url, {
    credentials: "include", ...rest,
    ...(json !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) } : {}),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 422) throw new Error(body?.error ?? `Request failed (${res.status})`);
  return body as T;
}

/** NZ dairy season of a day (1 June to 31 May), e.g. "2026/27" */
export function seasonOf(day: string) {
  const [y, m] = day.split("-").map(Number);
  const start = m >= 6 ? y : y - 1;
  return `${start}/${String((start + 1) % 100).padStart(2, "0")}`;
}

export function recentSeasons(today: string, count = 5) {
  const start = Number(seasonOf(today).slice(0, 4));
  return Array.from({ length: count }, (_, i) => `${start - i}/${String((start - i + 1) % 100).padStart(2, "0")}`);
}

export const localDay = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const shortDay = (day: string | null | undefined) => {
  if (!day) return "";
  const [y, m, d] = day.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric" });
};

export const fmt = (v: number | null | undefined, dp = 0) =>
  v == null ? "—" : v.toLocaleString("en-NZ", { minimumFractionDigits: dp, maximumFractionDigits: dp });

export interface Targets { preGrazingTarget: number; residualTarget: number; rotationDays: number }
export interface PaddockOption { id: string; name: string }
