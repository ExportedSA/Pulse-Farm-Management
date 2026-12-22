import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Pencil, Plus, Printer, Save, Trash2, WifiOff, X } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { EMERGENCY_KINDS, type EmergencyContact, type MedicalHelp } from "@shared/safety";
import { keepPlan, loadPlan, type Plan } from "@/lib/emergency";
import { safetyApi } from "@/lib/safety-people";
import { EmergencyPlanView } from "./EmergencyPlanView";

// The farm's emergency plan (build guide S2): everyone on the farm can open it, also with no
// signal (the last copy is kept on the phone); owners and managers write it.
export function EmergencyPlanPanel({ farmId, canManage }: { farmId: string; canManage: boolean }) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [offlineSince, setOfflineSince] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    setPlan(null);
    setError(null);
    loadPlan(farmId)
      .then(r => { setPlan(r.plan); setOfflineSince(r.offlineSince); })
      .catch(e => setError(e.message));
  }, [farmId]);

  if (error) return <Card className="p-4 text-sm">The emergency plan couldn't load and there's no copy on this phone yet ({error}). In an emergency call 111.</Card>;
  if (!plan) return <Card className="p-4 text-sm text-muted-foreground">Loading the emergency plan…</Card>;

  return (
    <div className="space-y-3">
      {offlineSince && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900 flex items-center gap-2">
          <WifiOff className="h-4 w-4" />No signal: this is the copy kept on this phone on {new Date(offlineSince).toLocaleString("en-NZ", { dateStyle: "medium", timeStyle: "short" })}.
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {plan.updatedAt ? `Last changed ${new Date(plan.updatedAt).toLocaleDateString("en-NZ", { dateStyle: "medium" })}${plan.updatedByName ? ` by ${plan.updatedByName}` : ""}.` : "Not written yet."}
          {" "}Kept on this phone for when there's no signal.
        </p>
        <div className="flex gap-2">
          <Button asChild size="sm" variant="outline"><Link href="/app/farm-map/hazards/print"><Printer className="h-4 w-4 mr-1" />Print with the hazard map</Link></Button>
          {canManage && !editing && !offlineSince && <Button size="sm" onClick={() => setEditing(true)}><Pencil className="h-4 w-4 mr-1" />Edit the plan</Button>}
        </div>
      </div>
      {editing ? (
        <PlanForm plan={plan} onCancel={() => setEditing(false)} onSaved={p => { setPlan(p); keepPlan(farmId, p); setEditing(false); }} />
      ) : (
        <Card className="p-4"><EmergencyPlanView plan={plan} /></Card>
      )}
    </div>
  );
}

function PlanForm({ plan, onCancel, onSaved }: { plan: Plan; onCancel: () => void; onSaved: (p: Plan) => void }) {
  const [contacts, setContacts] = useState<EmergencyContact[]>(plan.contacts.length ? plan.contacts : [{ name: "", role: "", phone: "" }]);
  const [procedures, setProcedures] = useState<Record<string, string>>(plan.procedures);
  const [medical, setMedical] = useState<MedicalHelp>(plan.medical);
  const [notes, setNotes] = useState(plan.notes ?? "");
  const [saving, setSaving] = useState(false);
  const setContact = (i: number, patch: Partial<EmergencyContact>) => setContacts(contacts.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const setMed = (k: keyof MedicalHelp, v: string) => setMedical(m => ({ ...m, [k]: v }));

  const save = async () => {
    setSaving(true);
    try {
      const saved = await safetyApi<Plan>("/api/safety/emergency-plan", {
        method: "PUT",
        json: { contacts: contacts.filter(c => c.name?.trim() || c.phone?.trim()), procedures, medical, notes: notes.trim() || null },
      });
      toast.success("Emergency plan saved");
      onSaved(saved);
    } catch (e: any) { toast.error(e.message); } finally { setSaving(false); }
  };

  return (
    <Card className="p-4 space-y-5">
      <section className="space-y-2">
        <h3 className="font-semibold">Emergency contacts</h3>
        {contacts.map((c, i) => (
          <div key={i} className="grid sm:grid-cols-[1fr_1fr_12rem_auto] gap-2">
            <Input aria-label={`Contact ${i + 1} name`} placeholder="Name" value={c.name ?? ""} onChange={e => setContact(i, { name: e.target.value })} />
            <Input aria-label={`Contact ${i + 1} role`} placeholder="Role (e.g. Farm manager, Vet)" value={c.role ?? ""} onChange={e => setContact(i, { role: e.target.value })} />
            <Input aria-label={`Contact ${i + 1} phone`} type="tel" placeholder="Phone" value={c.phone ?? ""} onChange={e => setContact(i, { phone: e.target.value })} />
            <Button size="icon" variant="ghost" aria-label={`Remove contact ${i + 1}`} onClick={() => setContacts(contacts.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
          </div>
        ))}
        <Button size="sm" variant="ghost" className="px-2" onClick={() => setContacts([...contacts, { name: "", role: "", phone: "" }])}><Plus className="h-4 w-4 mr-1" />Add a contact</Button>
      </section>

      <section className="space-y-2">
        <h3 className="font-semibold">Nearest medical help</h3>
        <div className="grid sm:grid-cols-2 gap-2">
          <div className="space-y-1"><Label htmlFor="med-name">Name</Label><Input id="med-name" value={medical.name ?? ""} onChange={e => setMed("name", e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="med-phone">Phone</Label><Input id="med-phone" type="tel" value={medical.phone ?? ""} onChange={e => setMed("phone", e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="med-address">Address</Label><Input id="med-address" value={medical.address ?? ""} onChange={e => setMed("address", e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="med-hours">Hours</Label><Input id="med-hours" value={medical.hours ?? ""} onChange={e => setMed("hours", e.target.value)} /></div>
          <div className="space-y-1 sm:col-span-2"><Label htmlFor="med-directions">How to get there</Label><Textarea id="med-directions" rows={2} value={medical.directions ?? ""} onChange={e => setMed("directions", e.target.value)} /></div>
        </div>
      </section>

      <section className="space-y-2">
        <h3 className="font-semibold">What to do</h3>
        {EMERGENCY_KINDS.map(k => (
          <div key={k.key} className="space-y-1">
            <Label htmlFor={`proc-${k.key}`}>{k.label}</Label>
            <Textarea id={`proc-${k.key}`} rows={3} value={procedures[k.key] ?? ""} onChange={e => setProcedures({ ...procedures, [k.key]: e.target.value })} />
          </div>
        ))}
      </section>

      <section className="space-y-1">
        <Label htmlFor="plan-notes">Other notes</Label>
        <Textarea id="plan-notes" rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
      </section>

      <p className="text-xs text-muted-foreground">
        The address for 111, the RAPID number and the farm phone come from Settings › Farm profile. Assembly points, first aid kits and
        the rest are points on the <Link href="/app/farm-map" className="underline">farm map</Link>.
      </p>
      <div className="flex gap-2 justify-end">
        <Button size="sm" variant="outline" onClick={onCancel}><X className="h-4 w-4 mr-1" />Cancel</Button>
        <Button size="sm" onClick={save} disabled={saving}><Save className="h-4 w-4 mr-1" />{saving ? "Saving…" : "Save the plan"}</Button>
      </div>
    </Card>
  );
}
