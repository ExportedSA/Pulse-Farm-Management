import { MapPin, Phone } from "lucide-react";
import { EMERGENCY_KINDS } from "@shared/safety";
import { mapsLink, telLink, type Plan } from "@/lib/emergency";

// The emergency plan as staff, visitors and the printed hazard map show it. Phone numbers ring
// when tapped; each point opens in the phone's maps app.
export function EmergencyPlanView({ plan, printing = false }: { plan: Plan; printing?: boolean }) {
  const steps = EMERGENCY_KINDS.filter(k => plan.procedures[k.key]);
  const assembly = plan.points.filter(p => p.type === "assembly_point");
  const others = plan.points.filter(p => p.type !== "assembly_point");
  const m = plan.medical;
  const Tel = ({ phone }: { phone: string }) => printing
    ? <span className="font-semibold">{phone}</span>
    : <a href={telLink(phone)} className="font-semibold text-primary underline inline-flex items-center gap-1"><Phone className="h-3.5 w-3.5" />{phone}</a>;
  const Point = ({ p }: { p: Plan["points"][number] }) => (
    <li className="flex flex-wrap items-center gap-2">
      <span className="inline-flex h-5 min-w-5 px-1 items-center justify-center rounded text-[10px] font-bold text-white" style={{ background: p.colour }}>{p.mark}</span>
      <span>{p.name}{p.name !== p.label ? ` (${p.label})` : ""}</span>
      {printing
        ? <span className="text-xs">{p.lat.toFixed(5)}, {p.lng.toFixed(5)}</span>
        : <a href={mapsLink(p.lat, p.lng)} target="_blank" rel="noreferrer" className="text-xs text-primary underline inline-flex items-center gap-0.5"><MapPin className="h-3 w-3" />Open in maps</a>}
    </li>
  );

  return (
    <div className="space-y-4 text-sm">
      <section className="rounded border-2 border-red-700 p-3 break-inside-avoid">
        <p className="font-bold text-red-800 text-base">In an emergency call 111{printing ? "" : " "}{!printing && <a href="tel:111" className="underline">(tap to call)</a>}</p>
        <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-1 mt-1">
          <div><dt className="inline font-semibold">Address to give 111: </dt><dd className="inline">{plan.site.address || "not recorded"}</dd></div>
          <div><dt className="inline font-semibold">RAPID number: </dt><dd className="inline">{plan.site.rapidNumber || "not recorded"}</dd></div>
          {plan.site.farmPhone && <div><dt className="inline font-semibold">Farm phone: </dt><dd className="inline"><Tel phone={plan.site.farmPhone} /></dd></div>}
        </dl>
      </section>

      <section className="break-inside-avoid">
        <h3 className="font-semibold text-base mb-1">Emergency contacts</h3>
        {plan.contacts.length === 0 ? <p className="text-muted-foreground">None recorded.</p> : (
          <ul className="grid sm:grid-cols-2 gap-1">
            {plan.contacts.map((c, i) => (
              <li key={i}><span className="font-medium">{c.name}</span>{c.role ? ` · ${c.role}` : ""} · <Tel phone={c.phone} /></li>
            ))}
          </ul>
        )}
      </section>

      <section className="break-inside-avoid">
        <h3 className="font-semibold text-base mb-1">Nearest medical help</h3>
        {!(m.name || m.phone || m.address) ? <p className="text-muted-foreground">Not recorded.</p> : (
          <div className="space-y-0.5">
            {m.name && <p className="font-medium">{m.name}</p>}
            {m.address && <p>{m.address}</p>}
            {m.phone && <p><Tel phone={m.phone} /></p>}
            {m.hours && <p>Hours: {m.hours}</p>}
            {m.directions && <p className="whitespace-pre-wrap">{m.directions}</p>}
          </div>
        )}
      </section>

      <section className="break-inside-avoid">
        <h3 className="font-semibold text-base mb-1">Assembly points</h3>
        {assembly.length === 0 ? <p className="text-muted-foreground">None on the farm map yet.</p> : <ul className="space-y-1">{assembly.map(p => <Point key={p.id} p={p} />)}</ul>}
      </section>

      <section>
        <h3 className="font-semibold text-base mb-1">What to do</h3>
        {steps.length === 0 ? <p className="text-muted-foreground">Not written yet.</p> : (
          <div className="grid md:grid-cols-2 gap-3">
            {steps.map(k => (
              <div key={k.key} className="rounded border p-2 break-inside-avoid">
                <p className="font-semibold">{k.label}</p>
                <p className="whitespace-pre-wrap">{plan.procedures[k.key]}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      {others.length > 0 && (
        <section className="break-inside-avoid">
          <h3 className="font-semibold text-base mb-1">First aid, extinguishers and other points</h3>
          <ul className="grid sm:grid-cols-2 gap-1">{others.map(p => <Point key={p.id} p={p} />)}</ul>
        </section>
      )}

      {plan.notes && <section className="break-inside-avoid"><h3 className="font-semibold text-base mb-1">Notes</h3><p className="whitespace-pre-wrap">{plan.notes}</p></section>}
    </div>
  );
}
