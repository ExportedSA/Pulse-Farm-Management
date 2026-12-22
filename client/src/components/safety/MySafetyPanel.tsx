import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { MapPin, Siren, Timer } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { safetyApi } from "@/lib/safety-people";
import { isNativeApp, nativePost, watchBackgroundLocation } from "@/lib/native";

// The person's own safety controls (build guide S3): SOS, the lone-worker timer, and sharing their
// location while clocked in. Location sharing waits for the notice for staff and the owner's
// retention period; nobody shares until they've read the notice and chosen to.

export const LOCATION_KEY = ["/api/safety/location"] as const;
export const TIMER_KEY = ["/api/safety/lone-worker"] as const;

export interface LocationStatus {
  notice: { version: string; text: string } | null; noticeReady: boolean; farmEnabled: boolean; retentionDays: number | null;
  sharing: boolean; needsNewNotice: boolean; optedInAt: string | null; clockedIn: boolean; isOwner: boolean; canSee: boolean;
}
interface TimerStatus { timer: { intervalMinutes: number; nextDueAt: string; lastOkAt: string | null } | null; overdue: boolean; clockedIn: boolean }

const where = () => new Promise<{ lat: number; lng: number; accuracyM: number } | null>(resolve => {
  if (!navigator.geolocation) return resolve(null);
  navigator.geolocation.getCurrentPosition(
    p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracyM: Math.round(p.coords.accuracy) }),
    () => resolve(null), { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
});

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-NZ", { hour: "numeric", minute: "2-digit" });

export function MySafetyPanel() {
  return (
    <div className="grid gap-3 md:grid-cols-3">
      <SosCard />
      <LoneWorkerCard />
      <LocationCard />
    </div>
  );
}

function SosCard() {
  const [armed, setArmed] = useState(false);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const send = async () => {
    setSending(true);
    try {
      // Sent because they pressed it: their location goes with it if the phone can tell
      const location = await where();
      const r = await safetyApi<{ notified: number }>("/api/safety/sos", { method: "POST", json: { location, message: message || null } });
      toast.success(`SOS sent to ${r.notified} ${r.notified === 1 ? "person" : "people"}${location ? " with your location" : " (your location couldn't be found)"}. If you can, call 111.`);
      setArmed(false);
      setMessage("");
    } catch (e: any) { toast.error(`${e.message}. Call 111.`); } finally { setSending(false); }
  };
  return (
    <Card className="p-4 space-y-2 border-red-300">
      <h2 className="font-semibold flex items-center gap-2"><Siren className="h-5 w-5 text-red-700" />SOS</h2>
      <p className="text-sm text-muted-foreground">Tells the farm's owners and managers, with where you are. In an emergency, call 111 as well.</p>
      {!armed ? (
        <Button className="w-full h-12 bg-red-700 hover:bg-red-800 text-white" onClick={() => setArmed(true)}>SOS</Button>
      ) : (
        <div className="space-y-2">
          <Input aria-label="What's happened (optional)" placeholder="What's happened (optional)" value={message} onChange={e => setMessage(e.target.value)} />
          <div className="flex gap-2">
            <Button className="flex-1 h-12 bg-red-700 hover:bg-red-800 text-white" onClick={send} disabled={sending}>{sending ? "Sending…" : "Send SOS"}</Button>
            <Button variant="outline" className="h-12" onClick={() => setArmed(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function LoneWorkerCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: TIMER_KEY, queryFn: () => safetyApi<TimerStatus>("/api/safety/lone-worker"), refetchInterval: 60_000 });
  const [minutes, setMinutes] = useState("60");
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick(x => x + 1), 30_000); return () => clearInterval(t); }, []);
  const act = async (path: string, json?: unknown) => {
    try { qc.setQueryData(TIMER_KEY, await safetyApi<TimerStatus>(`/api/safety/lone-worker/${path}`, { method: "POST", json: json ?? {} })); } catch (e: any) { toast.error(e.message); }
  };
  const timer = data?.timer;
  const due = timer ? new Date(timer.nextDueAt) : null;
  const late = !!due && due <= new Date();
  return (
    <Card className={`p-4 space-y-2 ${late ? "border-red-500 bg-red-50" : ""}`}>
      <h2 className="font-semibold flex items-center gap-2"><Timer className="h-5 w-5" />Working alone</h2>
      {!timer ? (
        <>
          <p className="text-sm text-muted-foreground">Check in every so often. Miss one and your managers are told, with your last location if you share it.</p>
          <div className="flex gap-2 items-end">
            <div className="space-y-1">
              <Label htmlFor="lw-every">Check in every</Label>
              <select id="lw-every" className="h-9 rounded-md border bg-background px-2 text-sm" value={minutes} onChange={e => setMinutes(e.target.value)}>
                {[15, 30, 60, 90, 120, 180, 240].map(m => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m === 60 ? "" : "s"}`}</option>)}
              </select>
            </div>
            <Button onClick={() => act("start", { intervalMinutes: Number(minutes) })} disabled={data && !data.clockedIn}>Start</Button>
          </div>
          {data && !data.clockedIn && <p className="text-xs text-muted-foreground">Clock in first: the timer runs while you're clocked in.</p>}
        </>
      ) : (
        <>
          <p className={`text-sm ${late ? "text-red-800 font-semibold" : ""}`}>
            {late ? `Your check-in was due at ${time(timer.nextDueAt)}. Your managers have been told.` : `Next check-in by ${time(timer.nextDueAt)}.`}
          </p>
          <div className="flex gap-2">
            <Button className="flex-1 h-12" onClick={() => act("ok")}>I'm OK</Button>
            <Button variant="outline" className="h-12" onClick={() => act("stop")}>Stop</Button>
          </div>
        </>
      )}
    </Card>
  );
}

function LocationCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: LOCATION_KEY, queryFn: () => safetyApi<LocationStatus>("/api/safety/location") });
  const [reading, setReading] = useState(false);
  const [days, setDays] = useState("");
  useEffect(() => { if (data?.retentionDays) setDays(String(data.retentionDays)); }, [data?.retentionDays]);
  if (!data) return <Card className="p-4 text-sm text-muted-foreground">Loading…</Card>;
  const save = (p: Promise<LocationStatus | unknown>) => p.then(() => qc.invalidateQueries({ queryKey: LOCATION_KEY })).catch((e: any) => toast.error(e.message));

  return (
    <Card className="p-4 space-y-2">
      <h2 className="font-semibold flex items-center gap-2"><MapPin className="h-5 w-5" />Sharing my location</h2>
      {!data.noticeReady ? (
        <p className="text-sm text-muted-foreground">Not available yet: it's waiting on the notice that tells staff what's collected and why.</p>
      ) : !data.farmEnabled ? (
        <p className="text-sm text-muted-foreground">Off for this farm. {data.isOwner ? "Set it up below." : "The farm owner can turn it on."}</p>
      ) : data.sharing ? (
        <>
          <p className="text-sm">On. Your location is sent while you're clocked in and Pulse is open{data.clockedIn ? "" : " (you're not clocked in, so nothing is sent now)"}. Owners and managers can see it; it's kept for {data.retentionDays} days.</p>
          <Button variant="outline" size="sm" onClick={() => save(safetyApi("/api/safety/location/consent", { method: "DELETE" }))}>Stop sharing</Button>
        </>
      ) : reading && data.notice ? (
        <>
          <div className="rounded border bg-muted/40 p-2 text-sm whitespace-pre-wrap max-h-60 overflow-auto">{data.notice.text}</div>
          <p className="text-xs text-muted-foreground">Kept for {data.retentionDays} days. You can stop at any time.</p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => save(safetyApi("/api/safety/location/consent", { method: "POST", json: { noticeVersion: data.notice!.version } }).then(() => setReading(false)))}>Share my location</Button>
            <Button size="sm" variant="outline" onClick={() => setReading(false)}>Not now</Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{data.needsNewNotice ? "The notice has changed. Read it to keep sharing." : "Off. Read the notice to choose whether to share."}</p>
          <Button size="sm" variant="outline" onClick={() => setReading(true)}>Read the notice</Button>
        </>
      )}
      {data.isOwner && data.noticeReady && (
        <div className="border-t pt-2 space-y-1">
          <Label htmlFor="loc-days" className="text-xs">Owner: how many days locations are kept</Label>
          <div className="flex gap-2">
            <Input id="loc-days" type="number" min={1} max={3650} className="w-24 h-8" value={days} onChange={e => setDays(e.target.value)} />
            <Button size="sm" variant="outline" disabled={!days} onClick={() => save(safetyApi("/api/safety/location/settings", { method: "PUT", json: { enabled: true, retentionDays: Number(days) } }))}>
              {data.farmEnabled ? "Save" : "Turn on"}
            </Button>
            {data.farmEnabled && <Button size="sm" variant="ghost" onClick={() => save(safetyApi("/api/safety/location/settings", { method: "PUT", json: { enabled: false, retentionDays: data.retentionDays } }))}>Turn off</Button>}
          </div>
        </div>
      )}
    </Card>
  );
}

/** Sends the person's location every few minutes while they share it and are clocked in. Mounted once in the app. */
export function LocationSharer() {
  const { data } = useQuery({
    queryKey: LOCATION_KEY, queryFn: () => safetyApi<LocationStatus>("/api/safety/location"),
    refetchInterval: 5 * 60_000, retry: false,
  });
  const on = !!data?.sharing && !!data?.clockedIn;
  useEffect(() => {
    if (!on) return;
    // In the app (R2): keeps sending with the screen off, from the native side
    if (isNativeApp()) {
      let last = 0;
      let stop: (() => void) | null = null;
      let cancelled = false;
      watchBackgroundLocation(fix => {
        if (Date.now() - last < 2 * 60_000) return;
        last = Date.now();
        nativePost("/api/safety/location", fix).catch(() => {});
      }, message => toast.error(message)).then(s => { if (cancelled) s(); else stop = s; }).catch(() => {});
      return () => { cancelled = true; stop?.(); };
    }
    if (!navigator.geolocation) return;
    let last = 0;
    const id = navigator.geolocation.watchPosition(p => {
      if (Date.now() - last < 2 * 60_000) return;
      last = Date.now();
      safetyApi("/api/safety/location", { method: "POST", json: { lat: p.coords.latitude, lng: p.coords.longitude, accuracyM: Math.round(p.coords.accuracy) } }).catch(() => {});
    }, () => {}, { enableHighAccuracy: true, maximumAge: 60_000 });
    return () => navigator.geolocation.clearWatch(id);
  }, [on]);
  return null;
}
