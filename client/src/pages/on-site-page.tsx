import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, MapPin, Megaphone, QrCode, Users } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { BASEMAPS } from "@/lib/farm-map";
import { useFarm } from "@/lib/farm-context";
import { safetyApi } from "@/lib/safety-people";

// Who's on the farm right now (build guide S3, S4), for owners and managers: staff clocked in (with
// where they are, if they share it), visitors and contractors checked in, alerts from lone workers
// and SOS, and an emergency message that goes to all of them.

interface Located { lat: number; lng: number; accuracyM: number | null; recordedAt: string }
interface Alert { id: string; kind: "overdue" | "sos"; name: string; raisedAt: string; lat: number | null; lng: number | null; locationAt: string | null; message: string | null; resolvedAt: string | null }
interface OnSite {
  locationSharing: { enabled: boolean; retentionDays: number | null };
  staff: { userId: string; name: string; since: string; sharing: boolean; location: Located | null; loneWorker: { nextDueAt: string; overdue: boolean } | null }[];
  visitors: {
    id: string; name: string; company: string; purpose: string; hostPerson: string | null; signInTime: string; expectedOutAt: string | null; overdue: boolean;
    method: string | null; destinationName: string | null; destinationNote: string | null; hazardsAcknowledged: number; inductionCompleted: boolean;
    contractorId: string | null; isContractor: boolean; contractorName: string | null; contractorStatus: string | null;
  }[];
  alerts: Alert[];
}
interface Broadcast { id: string; message: string; sentAt: string; sentByName: string; recipients: { name: string; kind: string; channels: string[]; seenAt: string | null }[] }

const ON_SITE_KEY = ["/api/safety/on-site"] as const;
const BROADCASTS_KEY = ["/api/safety/broadcasts"] as const;
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-NZ", { hour: "numeric", minute: "2-digit" }) : "");
const when = (iso: string) => new Date(iso).toLocaleString("en-NZ", { weekday: "short", hour: "numeric", minute: "2-digit" });
const mapsLink = (lat: number, lng: number) => `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;

export default function OnSitePage() {
  const { currentFarm } = useFarm();
  const canSee = currentFarm?.role === "owner" || currentFarm?.role === "manager";
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ON_SITE_KEY, queryFn: () => safetyApi<OnSite>("/api/safety/on-site"), refetchInterval: 30_000, enabled: canSee });
  const { data: sent } = useQuery({ queryKey: BROADCASTS_KEY, queryFn: () => safetyApi<Broadcast[]>("/api/safety/broadcasts"), enabled: canSee });
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);

  if (!canSee) return <div className="p-8">Only the farm's owners and managers can see who's on site.</div>;

  const everyone = (data?.staff.length ?? 0) + (data?.visitors.length ?? 0);
  const send = async () => {
    if (!window.confirm(`Send this to everyone on site (${everyone})?\n\n${message}`)) return;
    setSending(true);
    try {
      const r = await safetyApi<{ staff: number; visitors: number }>("/api/safety/broadcast", { method: "POST", json: { message } });
      toast.success(`Sent to ${r.staff} staff and ${r.visitors} visitor${r.visitors === 1 ? "" : "s"}`);
      setMessage("");
      qc.invalidateQueries({ queryKey: BROADCASTS_KEY });
    } catch (e: any) { toast.error(e.message); } finally { setSending(false); }
  };
  const resolve = async (id: string) => {
    try { await safetyApi(`/api/safety/alerts/${id}/resolve`, { method: "POST" }); qc.invalidateQueries({ queryKey: ON_SITE_KEY }); } catch (e: any) { toast.error(e.message); }
  };
  const signOut = async (id: string, name: string) => {
    if (!window.confirm(`Sign ${name} out?`)) return;
    try { await safetyApi(`/api/safety/visitors/${id}/sign-out`, { method: "POST" }); qc.invalidateQueries({ queryKey: ON_SITE_KEY }); } catch (e: any) { toast.error(e.message); }
  };

  return (
    <div className="p-4 md:p-8 max-w-6xl mx-auto space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-2"><Users className="h-7 w-7" />On site now</h1>
          <p className="text-muted-foreground mt-1">Staff clocked in and visitors checked in at {currentFarm?.name}. Updates every 30 seconds.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" asChild><Link href="/app/operations/qrcodes"><QrCode className="h-4 w-4 mr-1" />Gate QR codes</Link></Button>
          <Button variant="outline" size="sm" asChild><Link href="/app/emergency">Emergency plan</Link></Button>
        </div>
      </div>
      {error && <p className="text-sm text-red-700">{(error as Error).message}</p>}

      {data?.alerts.map(a => (
        <div key={a.id} role="alert" className="rounded-lg border-2 border-red-600 bg-red-50 p-3 flex flex-wrap items-center gap-3">
          <AlertTriangle className="h-6 w-6 text-red-700" />
          <div className="flex-1 min-w-[14rem]">
            <p className="font-bold text-red-900">{a.kind === "sos" ? `SOS from ${a.name}` : `${a.name} missed a check-in`} · {time(a.raisedAt)}</p>
            {a.message && <p className="text-sm">{a.message}</p>}
            <p className="text-sm">{a.lat != null && a.lng != null
              ? <>Last location{a.locationAt ? ` at ${time(a.locationAt)}` : ""}: <a className="underline" href={mapsLink(a.lat, a.lng)} target="_blank" rel="noreferrer">open in maps</a></>
              : "No location shared."}</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => resolve(a.id)}><CheckCircle2 className="h-4 w-4 mr-1" />Dealt with</Button>
        </div>
      ))}

      <Card className="p-4 space-y-2">
        <h2 className="font-semibold flex items-center gap-2"><Megaphone className="h-5 w-5 text-red-700" />Emergency message to everyone on site</h2>
        <p className="text-sm text-muted-foreground">Goes to staff clocked in (in Pulse, by push and by text if they have a mobile on file) and visitors checked in (on their check-in page, and by text if they gave a mobile).</p>
        <Textarea aria-label="Emergency message" maxLength={480} rows={2} placeholder="e.g. Fire in the hay barn. Everyone to the front gate assembly point now." value={message} onChange={e => setMessage(e.target.value)} />
        <Button className="bg-red-700 hover:bg-red-800 text-white" disabled={!message.trim() || sending || everyone === 0} onClick={send}>
          {sending ? "Sending…" : `Send to everyone on site (${everyone})`}
        </Button>
      </Card>

      {data && <PeopleMap data={data} />}

      <div className="grid gap-4 md:grid-cols-2">
        <Card className="p-4 space-y-2">
          <h2 className="font-semibold">Staff clocked in ({data?.staff.length ?? 0})</h2>
          {data && !data.locationSharing.enabled && <p className="text-xs text-muted-foreground">Location sharing is off for this farm.</p>}
          {data?.staff.length === 0 && <p className="text-sm text-muted-foreground">Nobody is clocked in.</p>}
          <ul className="divide-y">
            {data?.staff.map(s => (
              <li key={s.userId} className="py-2 text-sm flex flex-wrap items-center gap-2">
                <span className="font-medium">{s.name}</span>
                <span className="text-muted-foreground">since {time(s.since)}</span>
                {s.loneWorker && <Badge variant={s.loneWorker.overdue ? "destructive" : "secondary"}>{s.loneWorker.overdue ? "Missed check-in" : `Alone · check-in by ${time(s.loneWorker.nextDueAt)}`}</Badge>}
                {s.location
                  ? <a className="text-primary underline flex items-center gap-1" href={mapsLink(s.location.lat, s.location.lng)} target="_blank" rel="noreferrer"><MapPin className="h-3 w-3" />{time(s.location.recordedAt)}</a>
                  : s.sharing ? <span className="text-xs text-muted-foreground">sharing, no location yet</span> : null}
              </li>
            ))}
          </ul>
        </Card>
        <Card className="p-4 space-y-2">
          <h2 className="font-semibold">Visitors and contractors ({data?.visitors.length ?? 0})</h2>
          {data?.visitors.length === 0 && <p className="text-sm text-muted-foreground">No one is checked in. Visitors check in with the QR code at the gate, or at {window.location.origin}/check-in inside the farm boundary.</p>}
          <ul className="divide-y">
            {data?.visitors.map(v => (
              <li key={v.id} className="py-2 text-sm space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{v.name}</span>
                  {v.company && <span className="text-muted-foreground">{v.company}</span>}
                  {v.contractorId
                    ? <Badge variant={v.contractorStatus === "approved" ? "secondary" : "destructive"}>{v.contractorStatus === "approved" ? "Pre-qualified contractor" : `Contractor: ${v.contractorStatus ?? "not pre-qualified"}`}</Badge>
                    : v.isContractor ? <Badge variant="destructive">Contractor, not on your contractor list</Badge> : null}
                  {v.overdue && <Badge variant="destructive">Past their leaving time</Badge>}
                </div>
                <div className="text-muted-foreground">
                  {v.purpose} · in at {time(v.signInTime)}{v.expectedOutAt ? `, out by ${time(v.expectedOutAt)}` : ""}
                  {(v.destinationName || v.destinationNote) && ` · going to ${[v.destinationName, v.destinationNote].filter(Boolean).join(", ")}`}
                  {` · ${v.hazardsAcknowledged} hazard${v.hazardsAcknowledged === 1 ? "" : "s"} acknowledged`}{v.inductionCompleted ? " · inducted" : ""}
                </div>
                <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => signOut(v.id, v.name)}>Sign out</Button>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Card className="p-4 space-y-2">
        <h2 className="font-semibold">Emergency messages sent</h2>
        {!sent?.length && <p className="text-sm text-muted-foreground">None yet.</p>}
        <ul className="divide-y">
          {sent?.map(b => (
            <li key={b.id} className="py-2 text-sm">
              <p><span className="text-muted-foreground">{when(b.sentAt)} · {b.sentByName}:</span> {b.message}</p>
              <p className="text-xs text-muted-foreground">To {b.recipients.length ? b.recipients.map(r => `${r.name} (${r.channels.join(", ")}${r.seenAt ? ", seen" : ""})`).join("; ") : "nobody on site"}</p>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

// Where staff are (when they share it) and where alerts came from
function PeopleMap({ data }: { data: OnSite }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const pins = [
    ...data.staff.filter(s => s.location).map(s => ({ lat: s.location!.lat, lng: s.location!.lng, label: `${s.name} · ${time(s.location!.recordedAt)}`, colour: s.loneWorker?.overdue ? "#c92a2a" : "#1971c2", accuracy: s.location!.accuracyM })),
    ...data.alerts.filter(a => a.lat != null && a.lng != null).map(a => ({ lat: a.lat!, lng: a.lng!, label: `${a.kind === "sos" ? "SOS" : "Missed check-in"}: ${a.name}`, colour: "#c92a2a", accuracy: null })),
  ];
  const key = JSON.stringify(pins);
  useEffect(() => {
    if (!ref.current || pins.length === 0) return;
    // A view first: circles can't work out their bounds on a map without one
    const map = L.map(ref.current).setView([pins[0].lat, pins[0].lng], 15);
    const esri = BASEMAPS[0];
    L.tileLayer(esri.url!, { attribution: esri.attribution, maxNativeZoom: esri.maxNativeZoom, maxZoom: 20 }).addTo(map);
    const group = L.featureGroup().addTo(map);
    pins.forEach(p => {
      if (p.accuracy) L.circle([p.lat, p.lng], { radius: p.accuracy, color: p.colour, weight: 1, fillOpacity: 0.1 }).addTo(group);
      L.circleMarker([p.lat, p.lng], { radius: 9, color: "#fff", weight: 2, fillColor: p.colour, fillOpacity: 1 }).bindTooltip(p.label, { permanent: true, direction: "top" }).addTo(group);
    });
    map.fitBounds(group.getBounds().pad(0.3), { maxZoom: 17 });
    return () => { map.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (pins.length === 0) return null;
  return <div ref={ref} className="h-80 w-full rounded border" aria-label="Map of where staff are" />;
}
