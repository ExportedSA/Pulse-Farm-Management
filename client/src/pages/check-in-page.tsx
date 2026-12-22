import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useParams } from "wouter";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { AlertTriangle, CheckCircle2, Loader2, LogOut, MapPin, Siren } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BASEMAPS } from "@/lib/farm-map";
import { riskColour, riskText } from "@/lib/safety";
import type { Plan } from "@/lib/emergency";
import { EmergencyPlanView } from "@/components/safety/EmergencyPlanView";
import { BIOSECURITY_DECLARATION, BIOSECURITY_ITEMS } from "@shared/check-in";

// Visitor and contractor check-in (build guide S4), on the visitor's own phone with no Pulse
// account: by the QR code at the gate (/visitor-signin/<code>) or by location inside the farm
// boundary (/check-in). Then a page that stays on their phone while they're on site
// (/visitor-checked-in/<id>): emergency messages from the farm, the sign-out reminder, sign out.

interface Hazard { id: string; title: string; riskLevel: number | null; controls: string | null; location: string | null; radiusM: number | null; geometry: GeoJSON.Geometry | null }
interface Site {
  farmName: string; locationName: string; nearMetres: number;
  paddocks: { id: string; name: string; geometry: GeoJSON.Geometry | null }[];
  boundary: GeoJSON.Geometry[];
  hazards: Hazard[];
  induction: { id: string; title: string; docType: string; notes: string | null; files: { id: string; fileName: string; url: string }[] }[];
  plan: Plan;
}

const KEPT = "pulse-check-in";
const kept = (): { id: string; farmName: string } | null => { try { return JSON.parse(localStorage.getItem(KEPT) ?? "null"); } catch { return null; } };

async function call<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? `Something went wrong (${res.status})`);
  return data as T;
}

const inHours = (h: number) => {
  const d = new Date(Date.now() + h * 3600_000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(Math.floor(d.getMinutes() / 15) * 15).padStart(2, "0")}`;
};

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-muted/30"><div className="max-w-2xl mx-auto p-4 space-y-4">{children}</div></div>;
}

// ===== Check in =====

export default function CheckInPage() {
  const params = useParams<{ code?: string }>();
  const [, go] = useLocation();
  const [code, setCode] = useState<string | null>(params.code ?? null);
  const [method, setMethod] = useState<"qr" | "location">(params.code ? "qr" : "location");
  const [spot, setSpot] = useState<{ lat: number; lng: number } | null>(null);
  const [farms, setFarms] = useState<{ code: string; farmName: string; locationName: string }[] | null>(null);
  const [site, setSite] = useState<Site | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const already = kept();

  useEffect(() => {
    if (!code) return;
    setSite(null);
    call<Site>(`/api/visitor/checkin/site/${encodeURIComponent(code)}`).then(setSite).catch(e => setError(e.message));
  }, [code]);

  const locate = () => {
    if (!navigator.geolocation) return setError("This phone can't share its location. Use the QR code at the gate.");
    setLocating(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(async pos => {
      const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      setSpot(here);
      try {
        const found = (await call<{ farms: typeof farms }>("/api/visitor/checkin/locate", here)).farms ?? [];
        setFarms(found);
        if (found.length === 1) { setMethod("location"); setCode(found[0].code); }
      } catch (e: any) { setError(e.message); } finally { setLocating(false); }
    }, () => { setLocating(false); setError("Couldn't get your location. Allow location for this page, or use the QR code at the gate."); },
    { enableHighAccuracy: true, timeout: 20000 });
  };

  if (!code) {
    return (
      <Shell>
        <h1 className="text-2xl font-bold">Check in to the farm</h1>
        {already && <Card className="p-3 text-sm">You're checked in at {already.farmName}. <a className="underline text-primary" href={`/visitor-checked-in/${already.id}`}>Open your check-in</a></Card>}
        <Card className="p-4 space-y-3">
          <p className="text-sm">Scan the QR code at the farm gate, or check in with where you are now (you need to be inside the farm boundary).</p>
          <Button onClick={locate} disabled={locating}>{locating ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <MapPin className="h-4 w-4 mr-1" />}Use my location</Button>
          {farms && farms.length === 0 && <p className="text-sm text-amber-800">You don't look to be inside a farm that checks visitors in with Pulse. Use the QR code at the gate.</p>}
          {farms && farms.length > 1 && (
            <div className="space-y-1">
              <p className="text-sm font-medium">Which farm?</p>
              {farms.map(f => <Button key={f.code} variant="outline" className="w-full justify-start" onClick={() => setCode(f.code)}>{f.farmName} · {f.locationName}</Button>)}
            </div>
          )}
          {error && <p className="text-sm text-red-700">{error}</p>}
        </Card>
      </Shell>
    );
  }
  if (error) return <Shell><Card className="p-6 text-center space-y-2"><AlertTriangle className="h-8 w-8 mx-auto text-red-600" /><p>{error}</p></Card></Shell>;
  if (!site) return <Shell><Card className="p-6 text-center text-sm"><Loader2 className="h-6 w-6 mx-auto animate-spin mb-2" />Loading the farm…</Card></Shell>;
  return <CheckInForm code={code} site={site} method={method} spot={spot} onDone={(id) => {
    localStorage.setItem(KEPT, JSON.stringify({ id, farmName: site.farmName }));
    go(`/visitor-checked-in/${id}`);
  }} />;
}

function CheckInForm({ code, site, method, spot, onDone }: {
  code: string; site: Site; method: "qr" | "location"; spot: { lat: number; lng: number } | null; onDone: (id: string) => void;
}) {
  const [f, setF] = useState({
    name: "", company: "", phone: "", email: "", emergencyContact: "", emergencyPhone: "", purpose: "", hostPerson: "", vehicleRegistration: "",
    contractor: false, destinationPastureId: "", destinationNote: "", leaveAt: inHours(2),
  });
  const set = (k: keyof typeof f, v: string | boolean) => setF(x => ({ ...x, [k]: v }));
  const [hazards, setHazards] = useState<Hazard[]>(site.hazards);
  const [acked, setAcked] = useState<string[]>([]);
  const [firstVisit, setFirstVisit] = useState(true);
  const [inducted, setInducted] = useState(false);
  const [planSeen, setPlanSeen] = useState(false);
  const [bio, setBio] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Hazards near the paddock they're going to (all of them when they don't say)
  useEffect(() => {
    call<Hazard[]>(`/api/visitor/checkin/site/${encodeURIComponent(code)}/hazards`, { pastureId: f.destinationPastureId || null })
      .then(h => { setHazards(h); setAcked(a => a.filter(id => h.some(x => x.id === id))); })
      .catch(() => setHazards(site.hazards));
  }, [code, f.destinationPastureId, site.hazards]);

  // Been before (and done the induction)? Asked once they've given a phone or email
  useEffect(() => {
    if (!f.phone.trim() && !f.email.trim()) return setFirstVisit(true);
    const t = setTimeout(() => {
      call<{ firstVisit: boolean }>(`/api/visitor/checkin/site/${encodeURIComponent(code)}/first-visit`, { phone: f.phone || null, email: f.email || null })
        .then(r => setFirstVisit(r.firstVisit)).catch(() => setFirstVisit(true));
    }, 600);
    return () => clearTimeout(t);
  }, [code, f.phone, f.email]);

  const needsInduction = firstVisit && site.induction.length > 0;
  const ready = f.name.trim() && f.purpose.trim() && acked.length === hazards.length && (!needsInduction || inducted) && planSeen && bio
    && (!f.contractor || f.company.trim());

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const [hh, mm] = f.leaveAt.split(":").map(Number);
      const out = new Date();
      out.setHours(hh, mm, 0, 0);
      if (out.getTime() < Date.now()) out.setDate(out.getDate() + 1);
      const r = await call<{ signInId: string; contractor: { matched: boolean; prequalified: boolean } | null }>(`/api/visitor/checkin/site/${encodeURIComponent(code)}`, {
        name: f.name, company: f.company || null, phone: f.phone || null, email: f.email || null,
        emergencyContact: f.emergencyContact || null, emergencyPhone: f.emergencyPhone || null, purpose: f.purpose,
        hostPerson: f.hostPerson || null, vehicleRegistration: f.vehicleRegistration || null, contractor: f.contractor,
        destinationPastureId: f.destinationPastureId || null, destinationNote: f.destinationNote || null,
        hazardIds: acked, inductionCompleted: needsInduction ? inducted : false, planShown: planSeen, biosecurityAcknowledged: bio,
        expectedOutAt: f.leaveAt ? out.toISOString() : null, method, lat: spot?.lat ?? null, lng: spot?.lng ?? null,
      });
      onDone(r.signInId);
    } catch (e: any) { setError(e.message); } finally { setSaving(false); }
  };

  return (
    <Shell>
      <div>
        <h1 className="text-2xl font-bold">Check in · {site.farmName}</h1>
        <p className="text-sm text-muted-foreground">{method === "location" ? "Checking in by your location" : site.locationName}</p>
      </div>

      <Card className="p-4 space-y-3">
        <h2 className="font-semibold text-lg">1. Your details</h2>
        <div className="grid sm:grid-cols-2 gap-2">
          <div className="space-y-1"><Label htmlFor="ci-name">Name *</Label><Input id="ci-name" autoComplete="name" value={f.name} onChange={e => set("name", e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="ci-company">Company{f.contractor ? " *" : ""}</Label><Input id="ci-company" autoComplete="organization" value={f.company} onChange={e => set("company", e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="ci-phone">Mobile (so the farm can text you in an emergency)</Label><Input id="ci-phone" type="tel" autoComplete="tel" value={f.phone} onChange={e => set("phone", e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="ci-email">Email</Label><Input id="ci-email" type="email" autoComplete="email" value={f.email} onChange={e => set("email", e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="ci-purpose">Why you're here *</Label><Input id="ci-purpose" value={f.purpose} onChange={e => set("purpose", e.target.value)} placeholder="e.g. Spraying, delivery, vet visit" /></div>
          <div className="space-y-1"><Label htmlFor="ci-host">Who you're seeing</Label><Input id="ci-host" value={f.hostPerson} onChange={e => set("hostPerson", e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="ci-ec">Emergency contact</Label><Input id="ci-ec" value={f.emergencyContact} onChange={e => set("emergencyContact", e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="ci-ep">Their phone</Label><Input id="ci-ep" type="tel" value={f.emergencyPhone} onChange={e => set("emergencyPhone", e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="ci-rego">Vehicle rego</Label><Input id="ci-rego" value={f.vehicleRegistration} onChange={e => set("vehicleRegistration", e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="ci-leave">When you expect to leave</Label><Input id="ci-leave" type="time" value={f.leaveAt} onChange={e => set("leaveAt", e.target.value)} /></div>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.contractor} onChange={e => set("contractor", e.target.checked)} />I'm a contractor working on the farm</label>
      </Card>

      <Card className="p-4 space-y-3">
        <h2 className="font-semibold text-lg">2. Where you're going, and the hazards near there</h2>
        <div className="grid sm:grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label htmlFor="ci-paddock">Paddock</Label>
            <select id="ci-paddock" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={f.destinationPastureId} onChange={e => set("destinationPastureId", e.target.value)}>
              <option value="">Not a paddock / not sure</option>
              {site.paddocks.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div className="space-y-1"><Label htmlFor="ci-where">Anywhere else (e.g. the shed)</Label><Input id="ci-where" value={f.destinationNote} onChange={e => set("destinationNote", e.target.value)} /></div>
        </div>
        <CheckInMap site={site} hazards={hazards} paddockId={f.destinationPastureId || null} />
        <p className="text-sm text-muted-foreground">
          {f.destinationPastureId ? `Hazards within ${site.nearMetres} m of that paddock, and those anywhere on the farm.` : "All the farm's hazards. Pick a paddock to see those near it."}
          {" "}Tick each one to say you've read it.
        </p>
        {hazards.length === 0 ? <p className="text-sm">No hazards are recorded for there.</p> : (
          <ul className="space-y-2">
            {hazards.map((h, i) => (
              <li key={h.id}>
                <label className="flex items-start gap-2 rounded border p-2 text-sm cursor-pointer">
                  <input type="checkbox" className="mt-1" checked={acked.includes(h.id)} onChange={e => setAcked(e.target.checked ? [...acked, h.id] : acked.filter(x => x !== h.id))} />
                  <span>
                    <span className="inline-flex h-5 min-w-5 px-1 mr-1 items-center justify-center rounded text-[11px] font-bold text-white" style={{ background: riskColour(h.riskLevel) }}>{i + 1}</span>
                    <span className="font-medium">{h.title}</span> <span className="text-muted-foreground">· {riskText(h.riskLevel)}{h.geometry ? "" : " · anywhere on the farm"}</span>
                    {h.controls && <span className="block">What to do: {h.controls}</span>}
                    {h.location && <span className="block text-muted-foreground">{h.location}</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {needsInduction && (
        <Card className="p-4 space-y-3">
          <h2 className="font-semibold text-lg">3. Farm induction (first visit)</h2>
          {site.induction.map(d => (
            <div key={d.id} className="rounded border p-2 text-sm space-y-1">
              <p className="font-medium">{d.title}</p>
              {d.notes && <p className="whitespace-pre-wrap">{d.notes}</p>}
              {d.files.map(file => <a key={file.id} href={file.url} target="_blank" rel="noreferrer" className="block text-primary underline">{file.fileName}</a>)}
            </div>
          ))}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={inducted} onChange={e => setInducted(e.target.checked)} />I've read the farm's induction</label>
        </Card>
      )}

      <Card className="p-4 space-y-3">
        <h2 className="font-semibold text-lg">{needsInduction ? "4" : "3"}. Emergency plan</h2>
        <EmergencyPlanView plan={site.plan} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={planSeen} onChange={e => setPlanSeen(e.target.checked)} />I've looked over the emergency plan and where the assembly points are</label>
      </Card>

      <Card className="p-4 space-y-3">
        <h2 className="font-semibold text-lg">{needsInduction ? "5" : "4"}. Biosecurity</h2>
        <ul className="text-sm space-y-1">{BIOSECURITY_ITEMS.map(b => <li key={b.title}><span className="font-medium">{b.title}:</span> {b.description}</li>)}</ul>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={bio} onChange={e => setBio(e.target.checked)} />{BIOSECURITY_DECLARATION}</label>
      </Card>

      {error && <p className="text-sm text-red-700">{error}</p>}
      <Button className="w-full h-12 text-base" disabled={!ready || saving} onClick={submit}>
        {saving ? "Checking in…" : ready ? "Check in" : "Fill in the steps above to check in"}
      </Button>
    </Shell>
  );
}

// The farm boundary, paddocks (the one they're going to picked out) and the hazards, numbered as listed
function CheckInMap({ site, hazards, paddockId }: { site: Site; hazards: Hazard[]; paddockId: string | null }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const shapes = useMemo(() => ({ site, hazards, paddockId }), [site, hazards, paddockId]);
  useEffect(() => {
    if (!ref.current) return;
    // A view first: circles can't work out their bounds on a map without one
    const map = L.map(ref.current, { zoomControl: true, attributionControl: true }).setView([-40.9, 174.9], 5);
    const esri = BASEMAPS[0];
    L.tileLayer(esri.url!, { attribution: esri.attribution, maxNativeZoom: esri.maxNativeZoom, maxZoom: 20 }).addTo(map);
    const frame = L.featureGroup().addTo(map);
    shapes.site.boundary.forEach(g => L.geoJSON(g as any, { style: { color: "#fcc419", weight: 3, fillOpacity: 0 } }).addTo(frame));
    shapes.site.paddocks.filter(p => p.geometry).forEach(p => {
      const picked = p.id === shapes.paddockId;
      L.geoJSON(p.geometry as any, { style: { color: picked ? "#1971c2" : "#ffffff", weight: picked ? 4 : 1.5, fillOpacity: picked ? 0.2 : 0 } })
        .bindTooltip(p.name, { permanent: picked, direction: "center" }).addTo(frame);
    });
    shapes.hazards.forEach((h, i) => {
      if (!h.geometry) return;
      const colour = riskColour(h.riskLevel);
      const icon = L.divIcon({ className: "", html: `<div class="map-mark hazard" style="background:${colour}"><span>${i + 1}</span></div>`, iconSize: [26, 26], iconAnchor: [13, 13] });
      if (h.geometry.type === "Point") {
        const [lng, lat] = h.geometry.coordinates as number[];
        if (h.radiusM) L.circle([lat, lng], { radius: h.radiusM, color: colour, weight: 2, fillOpacity: 0.25 }).addTo(frame);
        L.marker([lat, lng], { icon }).addTo(frame);
      } else {
        const shape = L.geoJSON(h.geometry as any, { style: { color: colour, weight: 3, fillOpacity: 0.3 } }).addTo(frame);
        L.marker(shape.getBounds().getCenter(), { icon }).addTo(frame);
      }
    });
    const picked = shapes.site.paddocks.find(p => p.id === shapes.paddockId && p.geometry);
    const bounds = picked ? L.geoJSON(picked.geometry as any).getBounds().pad(1.5) : frame.getBounds();
    if (bounds.isValid()) map.fitBounds(bounds.pad(0.05));
    return () => { map.remove(); };
  }, [shapes]);
  return <div ref={ref} className="h-72 w-full rounded border" aria-label="Map of the farm and its hazards" />;
}

// ===== Checked in: kept open on the visitor's phone =====

interface Status {
  name: string; farmName: string; code: string; signInTime: string; signedOut: boolean; signOutTime: string | null;
  expectedOutAt: string | null; signOutDue: boolean; broadcasts: { id: string; message: string; sentAt: string; isNew: boolean }[];
}

export function CheckedInPage() {
  const { id } = useParams<{ id: string }>();
  const [status, setStatus] = useState<Status | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    let stop = false;
    const load = () => call<Status>(`/api/visitor/checkin/status/${id}`).then(s => {
      if (stop) return;
      setStatus(s);
      if (s.broadcasts.some(b => b.isNew)) navigator.vibrate?.([400, 200, 400]);
      if (s.signedOut) localStorage.removeItem(KEPT);
    }).catch(e => !stop && setError(e.message));
    load();
    const t = setInterval(load, 30_000);
    return () => { stop = true; clearInterval(t); };
  }, [id]);

  useEffect(() => {
    if (!status?.code || plan) return;
    call<Site>(`/api/visitor/checkin/site/${encodeURIComponent(status.code)}`).then(s => setPlan(s.plan)).catch(() => {});
  }, [status?.code, plan]);

  const signOut = async () => {
    setLeaving(true);
    try {
      await call(`/api/visitor/checkin/signout/${id}`, {});
      localStorage.removeItem(KEPT);
      setStatus(s => (s ? { ...s, signedOut: true, signOutDue: false, signOutTime: new Date().toISOString() } : s));
    } catch (e: any) { setError(e.message); } finally { setLeaving(false); }
  };

  if (error && !status) return <Shell><Card className="p-6 text-center">{error}</Card></Shell>;
  if (!status) return <Shell><Card className="p-6 text-center text-sm"><Loader2 className="h-6 w-6 mx-auto animate-spin" /></Card></Shell>;
  const time = (iso: string) => new Date(iso).toLocaleTimeString("en-NZ", { hour: "numeric", minute: "2-digit" });

  return (
    <Shell>
      {status.broadcasts.map(b => (
        <div key={b.id} role="alert" className={`rounded-lg border-2 p-3 ${b.isNew ? "border-red-700 bg-red-50" : "border-red-300 bg-white"}`}>
          <p className="font-bold text-red-800 flex items-center gap-2"><Siren className="h-5 w-5" />Emergency message from {status.farmName} · {time(b.sentAt)}</p>
          <p className="mt-1 text-base">{b.message}</p>
        </div>
      ))}
      <Card className="p-4 space-y-2">
        {status.signedOut ? (
          <>
            <h1 className="text-2xl font-bold flex items-center gap-2"><CheckCircle2 className="h-6 w-6 text-green-700" />Signed out</h1>
            <p className="text-sm">You signed out of {status.farmName}{status.signOutTime ? ` at ${time(status.signOutTime)}` : ""}. Thanks for visiting.</p>
          </>
        ) : (
          <>
            <h1 className="text-2xl font-bold flex items-center gap-2"><CheckCircle2 className="h-6 w-6 text-green-700" />Checked in at {status.farmName}</h1>
            <p className="text-sm">Since {time(status.signInTime)}{status.expectedOutAt ? `. You said you'd leave about ${time(status.expectedOutAt)}.` : "."} Keep this page open: messages from the farm show here.</p>
            {status.signOutDue && <p className="rounded bg-amber-100 p-2 text-sm text-amber-900 font-medium">It's past the time you expected to leave. If you've gone, please sign out.</p>}
            <Button className="w-full h-12" variant={status.signOutDue ? "default" : "outline"} onClick={signOut} disabled={leaving}>
              <LogOut className="h-4 w-4 mr-1" />{leaving ? "Signing out…" : "Sign out"}
            </Button>
          </>
        )}
      </Card>
      {plan && !status.signedOut && <Card className="p-4"><h2 className="font-semibold text-lg mb-2">Emergency plan</h2><EmergencyPlanView plan={plan} /></Card>}
    </Shell>
  );
}
