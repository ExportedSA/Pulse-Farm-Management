// Audit pack (build guide C5): build it from the farm's records for any period and whoever it's for, download it as PDF or
// CSVs, and share it with an auditor through a link that expires. The auditor opens it read-only
// without signing in, and every open or download shows here (server/routes/audit-packs.ts).
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Copy, Download, Eye, FileText, Link2, Loader2, PackageCheck, PowerOff } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useFarm } from "@/lib/farm-context";

interface LinkRow {
  id: string; label: string; expiresAt: string; revokedAt: string | null; createdAt: string; createdBy: string | null;
  views: number; lastViewedAt: string | null; state: "open" | "expired" | "turned off";
}
interface PackRow {
  id: string; from: string; to: string; buildMs: number; builtAt: string; builtBy: string | null; preparedFor: string | null;
  sections: { key: string; title: string; rows: number }[]; links: LinkRow[];
}
interface View { viewedAt: string; what: string; ip: string | null; userAgent: string | null }

async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(url, {
    credentials: "include", ...rest,
    ...(json !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) } : {}),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
  return body as T;
}

const day = (d: string) => {
  const [y, m, dd] = d.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, dd).toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric" });
};
const when = (iso: string) => new Date(iso).toLocaleString("en-NZ", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const WHAT: Record<string, string> = { page: "Opened the pack", pdf: "Downloaded the PDF", zip: "Downloaded the CSVs" };
const DAY_CHOICES = [7, 14, 30, 60, 90];
// Quick choices for who a pack is for; anyone else can be typed
const AUDIENCES = ["Processor", "Regional council", "Bank", "Auditor"];
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function AuditPackPanel() {
  const { currentFarm } = useFarm();
  const canManage = currentFarm?.role === "owner" || currentFarm?.role === "manager";
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["/api/audit-packs"],
    queryFn: () => api<{ packs: PackRow[]; maxLinkDays: number; maxPackDays: number }>("/api/audit-packs"),
    enabled: canManage,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/audit-packs"] });

  const revoke = useMutation({
    mutationFn: (linkId: string) => api(`/api/audit-packs/links/${linkId}/revoke`, { method: "POST" }),
    onSuccess: () => { toast.success("Link turned off. It won’t open any more."); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const [building, setBuilding] = useState(false);
  const [sharing, setSharing] = useState<PackRow | null>(null);
  const [viewsOf, setViewsOf] = useState<LinkRow | null>(null);

  if (!canManage) return null;
  const latest = data?.packs[0];

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="text-lg">Audit pack</CardTitle>
          <CardDescription>
            Treatments and withholding, sprays and fertiliser with dockets and GPS, the nitrogen check, training, incidents,
            and the NAIT and stock reconciliations, for any period (the last 12 months unless you choose) and whoever it’s for:
            a processor, the council, the bank or an auditor. Share it through a link that expires.
          </CardDescription>
        </div>
        <Button onClick={() => setBuilding(true)}>
          <PackageCheck className="h-4 w-4 mr-1" />{latest ? "Build a new pack" : "Build a pack"}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {error && <p className="text-sm text-red-700">{(error as Error).message}</p>}
        {data && data.packs.length === 0 && <p className="text-sm text-muted-foreground">No pack built yet.</p>}
        {data?.packs.map((p, i) => (
          <div key={p.id} className="rounded-md border p-3 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="font-medium">
                  {day(p.from)} to {day(p.to)}{p.preparedFor && <span className="font-normal text-muted-foreground"> · for {p.preparedFor}</span>}
                  {i === 0 && <Badge variant="secondary" className="ml-2">Latest</Badge>}</div>
                <div className="text-xs text-muted-foreground">
                  Built {when(p.builtAt)}{p.builtBy ? ` by ${p.builtBy}` : ""} in {(p.buildMs / 1000).toFixed(1)} s ·{" "}
                  {p.sections.reduce((n, s) => n + s.rows, 0)} rows in {p.sections.length} sections
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" asChild><a href={`/api/audit-packs/${p.id}/pdf`}><FileText className="h-4 w-4 mr-1" />PDF</a></Button>
                <Button size="sm" variant="outline" asChild><a href={`/api/audit-packs/${p.id}/zip`}><Download className="h-4 w-4 mr-1" />CSVs</a></Button>
                <Button size="sm" onClick={() => setSharing(p)}><Link2 className="h-4 w-4 mr-1" />Share a link</Button>
              </div>
            </div>
            {i === 0 && (
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {p.sections.map(s => <span key={s.key}>{s.title}: {s.rows}</span>)}
              </div>
            )}
            {p.links.length > 0 && (
              <ul className="divide-y rounded-md border text-sm">
                {p.links.map(l => (
                  <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <div>
                      <span className="font-medium">{l.label}</span>{" "}
                      <Badge variant={l.state === "open" ? "default" : "secondary"}>{l.state === "open" ? "Open" : l.state === "expired" ? "Expired" : "Turned off"}</Badge>
                      <div className="text-xs text-muted-foreground">
                        {l.state === "open" ? `Expires ${when(l.expiresAt)}` : l.state === "expired" ? `Expired ${when(l.expiresAt)}` : `Turned off ${when(l.revokedAt!)}`}
                        {" · "}{l.views === 0 ? "Not opened yet" : `Opened ${l.views} time${l.views === 1 ? "" : "s"}, last ${when(l.lastViewedAt!)}`}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setViewsOf(l)} disabled={l.views === 0}><Eye className="h-4 w-4 mr-1" />Views</Button>
                      {l.state === "open" && (
                        <Button size="sm" variant="ghost" onClick={() => revoke.mutate(l.id)} disabled={revoke.isPending}>
                          <PowerOff className="h-4 w-4 mr-1" />Turn off
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </CardContent>
      {building && <BuildDialog maxDays={data?.maxPackDays ?? 1098} onClose={built => { setBuilding(false); if (built) refresh(); }} />}
      {sharing && <ShareDialog pack={sharing} maxDays={data?.maxLinkDays ?? 90} onClose={() => { setSharing(null); refresh(); }} />}
      {viewsOf && <ViewsDialog link={viewsOf} onClose={() => setViewsOf(null)} />}
    </Card>
  );
}

function BuildDialog({ maxDays, onClose }: { maxDays: number; onClose: (built: boolean) => void }) {
  const today = localDay();
  const yearAgo = (() => { const d = new Date(); d.setFullYear(d.getFullYear() - 1); d.setDate(d.getDate() + 1); return localDay(d); })();
  const [mode, setMode] = useState<"last12" | "dates">("last12");
  const [from, setFrom] = useState(yearAgo);
  const [to, setTo] = useState(today);
  const [preparedFor, setPreparedFor] = useState("");
  const datesWrong = mode === "dates" && (!from || !to || from > to || to > today);
  const build = useMutation({
    mutationFn: () => api<{ id: string; buildMs: number }>("/api/audit-packs", {
      method: "POST",
      json: { ...(mode === "dates" ? { from, to } : {}), ...(preparedFor.trim() ? { preparedFor: preparedFor.trim() } : {}) },
    }),
    onSuccess: r => { toast.success(`Audit pack built in ${(r.buildMs / 1000).toFixed(1)} s`); onClose(true); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Dialog open onOpenChange={o => !o && !build.isPending && onClose(false)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Build an audit pack</DialogTitle>
          <DialogDescription>Built from the farm’s records and saved, so a link shows exactly what was built.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Period</legend>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="audit-period" checked={mode === "last12"} onChange={() => setMode("last12")} />
              The last 12 months ({day(yearAgo)} to {day(today)})
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="audit-period" checked={mode === "dates"} onChange={() => setMode("dates")} />
              Choose the dates
            </label>
            {mode === "dates" && (
              <div className="grid grid-cols-2 gap-2 pl-6">
                <div className="space-y-1">
                  <Label htmlFor="audit-from">First day</Label>
                  <Input id="audit-from" type="date" value={from} max={to || today} onChange={e => setFrom(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="audit-to">Last day</Label>
                  <Input id="audit-to" type="date" value={to} min={from} max={today} onChange={e => setTo(e.target.value)} />
                </div>
                <p className="col-span-2 text-xs text-muted-foreground">Up to {Math.floor(maxDays / 366)} years, ending today or earlier.</p>
              </div>
            )}
          </fieldset>
          <div className="space-y-2">
            <Label htmlFor="audit-for">Who it’s for (optional)</Label>
            <div className="flex flex-wrap gap-2">
              {AUDIENCES.map(a => (
                <Button key={a} type="button" size="sm" variant={preparedFor === a ? "default" : "outline"} onClick={() => setPreparedFor(preparedFor === a ? "" : a)}>{a}</Button>
              ))}
            </div>
            <Input id="audit-for" value={preparedFor} maxLength={200} onChange={e => setPreparedFor(e.target.value)} placeholder="Or type a name, e.g. the processor’s supplier team" />
            <p className="text-xs text-muted-foreground">Printed on the pack’s cover. Every pack has the same sections.</p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onClose(false)} disabled={build.isPending}>Cancel</Button>
          <Button onClick={() => build.mutate()} disabled={datesWrong || build.isPending}>
            {build.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}{build.isPending ? "Building…" : "Build the pack"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ShareDialog({ pack, maxDays, onClose }: { pack: PackRow; maxDays: number; onClose: () => void }) {
  const [label, setLabel] = useState(pack.preparedFor ?? "");
  const [days, setDays] = useState(14);
  const [made, setMade] = useState<{ url: string; expiresAt: string } | null>(null);
  const create = useMutation({
    mutationFn: () => api<{ path: string; expiresAt: string }>(`/api/audit-packs/${pack.id}/links`, { method: "POST", json: { label: label.trim(), days } }),
    onSuccess: r => setMade({ url: `${window.location.origin}${r.path}`, expiresAt: r.expiresAt }),
    onError: (e: Error) => toast.error(e.message),
  });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(made!.url);
      toast.success("Link copied");
    } catch {
      toast.error("Couldn’t copy. Select the link and copy it.");
    }
  };
  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share through a link</DialogTitle>
          <DialogDescription>
            The link opens this pack ({day(pack.from)} to {day(pack.to)}) read-only, without signing in. You’ll see each time it’s
            opened, and you can turn it off at any time.
          </DialogDescription>
        </DialogHeader>
        {!made ? (
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="audit-label">Who it’s for</Label>
              <Input id="audit-label" value={label} maxLength={200} onChange={e => setLabel(e.target.value)} placeholder="e.g. the auditor’s or processor’s name and company" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="audit-days">Link expires after</Label>
              <select id="audit-days" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={days} onChange={e => setDays(Number(e.target.value))}>
                {DAY_CHOICES.filter(d => d <= maxDays).map(d => <option key={d} value={d}>{d} days</option>)}
              </select>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <Label htmlFor="audit-url">Send this link to {label.trim()}</Label>
            <div className="flex gap-2">
              <Input id="audit-url" readOnly value={made.url} onFocus={e => e.currentTarget.select()} />
              <Button type="button" variant="outline" onClick={copy}><Copy className="h-4 w-4" /><span className="sr-only">Copy</span></Button>
            </div>
            <p className="text-xs text-muted-foreground">
              It expires {when(made.expiresAt)}. This is the only time the link is shown: Pulse keeps only a fingerprint of it.
              If it’s lost, turn it off and make a new one.
            </p>
          </div>
        )}
        <DialogFooter>
          {!made ? (
            <>
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button onClick={() => create.mutate()} disabled={!label.trim() || create.isPending}>
                {create.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Make the link
              </Button>
            </>
          ) : (
            <Button onClick={onClose}>Done</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ViewsDialog({ link, onClose }: { link: LinkRow; onClose: () => void }) {
  const { data, isLoading } = useQuery({
    queryKey: ["/api/audit-packs/links", link.id, "views"],
    queryFn: () => api<View[]>(`/api/audit-packs/links/${link.id}/views`),
  });
  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Who opened the link for {link.label}</DialogTitle>
          <DialogDescription>Every open and download through the link, newest first.</DialogDescription>
        </DialogHeader>
        {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <ul className="max-h-80 overflow-y-auto divide-y text-sm">
            {(data ?? []).map((v, i) => (
              <li key={i} className="py-2">
                <div>{WHAT[v.what] ?? `Downloaded ${v.what.replace(/^csv /, "").replace(/_/g, " ")} (CSV)`}</div>
                <div className="text-xs text-muted-foreground">{when(v.viewedAt)}{v.ip ? ` · ${v.ip}` : ""}{v.userAgent ? ` · ${v.userAgent.slice(0, 80)}` : ""}</div>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter><Button onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
