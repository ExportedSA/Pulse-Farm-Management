// The shed loop (build guide X1): bail alerts for cows on milk withholding, and which cows were read at
// a bail at each milking. Alerts are an aid, not a guarantee: a cow whose tag isn't read raises none.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Check, PlayCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiRequest, queryClient } from "@/lib/queryClient";

type BailAlert = { id: string; eid: string | null; bail: number | null; at: string; message: string; seenAt: string | null; seenBy: string | null };
type Milkings = {
  day: string; taggedHerd: number;
  milkings: { milking: "AM" | "PM"; cows: { eid: string; cowNumber: string; at: string; bail: number | null; alert: boolean }[]; notRead: string[] }[];
};

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-NZ", { hour: "numeric", minute: "2-digit" });
function reason(e: unknown, fallback: string) {
  const text = e instanceof Error ? e.message : "";
  try {
    const body = JSON.parse(text.replace(/^\d{3}:\s*/, ""));
    if (typeof body?.error === "string") return body.error;
  } catch { /* not JSON */ }
  return fallback;
}

export function MilkingsPanel() {
  const { data: farm } = useQuery<{ role?: string }>({ queryKey: ["/api/farms/current"] });
  const canRun = farm?.role === "owner" || farm?.role === "manager";
  const [day, setDay] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const alerts = useQuery<BailAlert[]>({ queryKey: ["/api/hardware/alerts"], refetchInterval: 15_000 });
  const milkings = useQuery<Milkings>({
    queryKey: ["/api/hardware/milkings", day],
    queryFn: async () => (await apiRequest(`/api/hardware/milkings${day ? `?day=${day}` : ""}`, "GET")).json(),
  });
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/hardware/alerts"] });
    queryClient.invalidateQueries({ queryKey: ["/api/hardware/milkings"] });
    queryClient.invalidateQueries({ queryKey: ["/api/hardware/events"] });
  };

  async function seen(id: string) {
    try { await apiRequest(`/api/hardware/alerts/${id}/seen`, "POST"); refresh(); } catch (e) { toast.error(reason(e, "Could not mark it seen")); }
  }
  async function simulate() {
    setBusy(true);
    try {
      const r = await (await apiRequest("/api/hardware/simulate-milking", "POST", { bails: 2 })).json();
      toast.success(`Simulated milking: ${r.milked} cows, ${r.alerts.length} bail alert${r.alerts.length === 1 ? "" : "s"}, ${r.drafted.length} drafted by Pulse`);
      refresh();
    } catch (e) {
      toast.error(reason(e, "Could not run the simulated milking"));
    } finally { setBusy(false); }
  }

  const open = (alerts.data ?? []).filter(a => !a.seenAt);
  return (
    <div className="space-y-6">
      {open.length > 0 && (
        <Alert className="border-red-500/60 bg-red-500/10">
          <AlertTriangle className="h-4 w-4 text-red-700" />
          <AlertDescription>
            <div className="font-semibold text-red-800">Cow on milk withholding at the bails</div>
            <ul className="mt-2 space-y-2">
              {open.map(a => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span>{time(a.at)}: {a.message}</span>
                  <Button size="sm" variant="outline" onClick={() => seen(a.id)}><Check className="mr-1 h-3 w-3" />Seen</Button>
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-4 space-y-0">
          <div>
            <CardTitle>Milkings</CardTitle>
            <CardDescription>
              Cows read at a bail, by milking. A bail alert is an aid, not a guarantee: a cow whose tag isn't read raises none.
            </CardDescription>
          </div>
          <div className="flex items-end gap-2">
            <div className="grid gap-1">
              <Label htmlFor="milking-day" className="text-xs">Day</Label>
              <Input id="milking-day" type="date" value={day || milkings.data?.day || ""} onChange={e => setDay(e.target.value)} className="w-40" />
            </div>
            {canRun && (
              <Button variant="outline" size="sm" disabled={busy} onClick={simulate} title="Only on a simulated gateway">
                <PlayCircle className="mr-1 h-4 w-4" />Run a simulated milking
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          {milkings.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
          {milkings.isError && <p className="text-sm text-red-700">{reason(milkings.error, "Could not load the milkings")}</p>}
          {milkings.data && milkings.data.milkings.length === 0 && (
            <p className="text-sm text-muted-foreground">No cows were read at the bails on this day.</p>
          )}
          {milkings.data?.milkings.map(m => (
            <section key={m.milking} className="space-y-2">
              <h3 className="font-semibold">
                {m.milking} milking: {m.cows.length} of {milkings.data!.taggedHerd} tagged cows read
              </h3>
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Cow</TableHead><TableHead>Bail</TableHead><TableHead>Time</TableHead><TableHead /></TableRow>
                </TableHeader>
                <TableBody>
                  {m.cows.map(c => (
                    <TableRow key={c.eid}>
                      <TableCell>{c.cowNumber}</TableCell>
                      <TableCell>{c.bail ?? ""}</TableCell>
                      <TableCell>{time(c.at)}</TableCell>
                      <TableCell>{c.alert && <Badge variant="destructive">Withholding alert</Badge>}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {m.notRead.length > 0 && (
                <p className="text-sm text-muted-foreground">Not read: {m.notRead.join(", ")}</p>
              )}
            </section>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
