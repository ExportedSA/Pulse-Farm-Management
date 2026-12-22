// The weekly farm report (build guide X5): each week's report built from the records, with the
// owner's note; the owner can send it on to a consultant or the bank.
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Mail, RefreshCw, Send } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFarm } from "@/lib/farm-context";
import { safetyApi as api } from "@/lib/safety-people";
import { reportSections, weekTitle, type WeeklyReportRow } from "@shared/weekly-report";
import { GUEST_KIND_INFO, type GuestKind } from "@shared/guest-access";

interface View { reports: WeeklyReportRow[]; emailOwners: boolean; lastWeek: string; thisWeek: string }
interface Guest { id: string; name: string; email: string; kind: GuestKind; active: boolean }

const KEY = ["/api/weekly-reports"] as const;
const when = (iso: string) => new Date(iso).toLocaleString("en-NZ", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const weekLabel = (monday: string) => `Week of ${new Date(`${monday}T00:00:00`).toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric" })}`;

export default function WeeklyReportPage() {
  const { currentFarm } = useFarm();
  const isOwner = currentFarm?.role === "owner";
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: KEY, queryFn: () => api<View>("/api/weekly-reports") });
  const guests = useQuery({
    queryKey: ["/api/guest-access"], enabled: isOwner,
    queryFn: () => api<{ guests: Guest[] }>("/api/guest-access"),
  });
  const wanted = new URLSearchParams(window.location.search).get("week");
  const [week, setWeek] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);

  const row = useMemo(() => data?.reports.find(r => r.weekStartsOn === week) ?? data?.reports[0] ?? null, [data, week]);
  useEffect(() => {
    if (data && week == null) setWeek(data.reports.find(r => r.weekStartsOn === wanted)?.weekStartsOn ?? data.reports[0]?.weekStartsOn ?? null);
  }, [data, week, wanted]);
  useEffect(() => { setNote(row?.note ?? ""); }, [row?.id, row?.note]);

  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  async function act(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    try { await work(); toast.success(done); refresh(); } catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  }
  const build = (monday: string) => act(async () => {
    await api("/api/weekly-reports", { method: "POST", json: { week: monday } });
    setWeek(monday);
  }, "Report built from the records");

  if (isLoading) return <div className="p-6 text-muted-foreground">Loading…</div>;
  if (error || !data) return <div className="p-6 text-red-700">{(error as Error)?.message ?? "Could not load the weekly reports"}</div>;
  const outside = (guests.data?.guests ?? []).filter(g => g.active && (g.kind === "consultant" || g.kind === "accountant"));

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Weekly farm report</h1>
          <p className="text-muted-foreground">
            Built every Monday from last week's records{data.emailOwners ? " and emailed to the owners" : ""}. Add a note and send it on.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data.reports.length > 0 && (
            <Select value={row?.weekStartsOn ?? ""} onValueChange={setWeek}>
              <SelectTrigger className="w-56" aria-label="Week"><SelectValue placeholder="Pick a week" /></SelectTrigger>
              <SelectContent>
                {data.reports.map(r => <SelectItem key={r.id} value={r.weekStartsOn}>{weekLabel(r.weekStartsOn)}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <Button variant="outline" size="sm" disabled={busy} onClick={() => build(data.lastWeek)}>
            <RefreshCw className="mr-1 h-4 w-4" />{data.reports.some(r => r.weekStartsOn === data.lastWeek) ? "Rebuild last week" : "Build last week"}
          </Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => build(data.thisWeek)}>This week so far</Button>
        </div>
      </div>

      {!row ? (
        <Card><CardContent className="py-8 text-muted-foreground">No report yet. The first one is built next Monday, or build last week's now.</CardContent></Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          <Card>
            <CardHeader>
              <CardTitle>{weekTitle(row.report)}</CardTitle>
              <CardDescription>
                Built {when(row.builtAt)} from the records{row.emailedAt ? `; emailed to the owners ${when(row.emailedAt)}` : ""}.
                Rebuilding picks up records added since.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              {row.note && (
                <div className="rounded border-l-4 border-pulse-forest bg-muted/40 px-3 py-2 text-sm">
                  <div className="font-medium">Note</div>
                  <div className="whitespace-pre-wrap">{row.note}</div>
                </div>
              )}
              {reportSections(row.report).map(s => (
                <section key={s.heading}>
                  <h3 className="mb-1 font-semibold">{s.heading}</h3>
                  <ul className="list-disc space-y-0.5 pl-5 text-sm">
                    {s.lines.map((l, i) => <li key={i}>{l}</li>)}
                  </ul>
                </section>
              ))}
            </CardContent>
          </Card>

          <div className="space-y-6">
            {isOwner && (
              <Card>
                <CardHeader><CardTitle className="text-base">Your note</CardTitle></CardHeader>
                <CardContent className="space-y-2">
                  <Textarea aria-label="Note on this week's report" rows={4} value={note} onChange={e => setNote(e.target.value)}
                    placeholder="e.g. Dry week; started feeding silage on Thursday." />
                  <Button size="sm" variant="outline" disabled={busy || note === (row.note ?? "")}
                    onClick={() => act(() => api(`/api/weekly-reports/${row.id}/note`, { method: "PUT", json: { note } }), "Note saved")}>
                    Save note
                  </Button>
                </CardContent>
              </Card>
            )}
            {isOwner && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Send it on</CardTitle>
                  <CardDescription>To your consultant, the bank or anyone else, with your note.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {outside.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {outside.map(g => (
                        <Button key={g.id} size="sm" variant="outline" onClick={() => setTo(g.email)}>
                          {g.name} ({GUEST_KIND_INFO[g.kind].label.toLowerCase()})
                        </Button>
                      ))}
                    </div>
                  )}
                  <div className="space-y-1">
                    <Label htmlFor="send-to">Email</Label>
                    <Input id="send-to" type="email" value={to} onChange={e => setTo(e.target.value)} placeholder="name@example.com" />
                  </div>
                  <Button size="sm" className="bg-pulse-forest" disabled={busy || !to.trim()}
                    onClick={() => act(async () => {
                      if (note !== (row.note ?? "")) await api(`/api/weekly-reports/${row.id}/note`, { method: "PUT", json: { note } });
                      await api(`/api/weekly-reports/${row.id}/send`, { method: "POST", json: { to } });
                      setTo("");
                    }, `Sent to ${to.trim()}`)}>
                    <Send className="mr-1 h-4 w-4" />Send
                  </Button>
                  {row.sends.length > 0 && (
                    <ul className="space-y-0.5 text-xs text-muted-foreground">
                      {row.sends.map((s, i) => <li key={i}>Sent to {s.to} {when(s.sentAt)}{s.sentBy ? ` by ${s.sentBy}` : ""}</li>)}
                    </ul>
                  )}
                </CardContent>
              </Card>
            )}
            {isOwner && (
              <Card>
                <CardContent className="flex items-center justify-between gap-3 pt-6">
                  <Label htmlFor="email-owners" className="flex items-center gap-2"><Mail className="h-4 w-4" />Email it to the owners every Monday</Label>
                  <Switch id="email-owners" checked={data.emailOwners} disabled={busy}
                    onCheckedChange={v => act(() => api("/api/weekly-reports/settings", { method: "PUT", json: { emailOwners: v } }), v ? "The owners will get it by email" : "No more emails")} />
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
