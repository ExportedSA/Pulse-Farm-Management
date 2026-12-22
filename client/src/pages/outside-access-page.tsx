// The owner's outside access (build guide P2): invite a vet, accountant, auditor, consultant or
// family member with an end date; see what each person has opened; change the end date or end it
// now; and the vet's treatment plan authorisations.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Eye, UserPlus } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFarm } from "@/lib/farm-context";
import { safetyApi as api } from "@/lib/safety-people";
import { GUEST_KINDS, GUEST_KIND_INFO, type GuestKind } from "@shared/guest-access";
import { AuthorisationsList } from "@/components/guest/VetAuthorisations";

interface Guest {
  id: string; userId: string; name: string; email: string; kind: GuestKind; endsOn: string; revokedAt: string | null;
  active: boolean; views: number; lastViewedAt: string | null;
}
interface Invite { id: string; email: string; kind: GuestKind; endsOn: string; inviteExpiresAt: string }
interface View { at: string; recordType: string; recordId: string | null; path: string }

const KEY = ["/api/guest-access"] as const;
const inDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const when = (iso: string) => new Date(iso).toLocaleString("en-NZ", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

export default function OutsideAccessPage() {
  const { currentFarm } = useFarm();
  const qc = useQueryClient();
  const isOwner = currentFarm?.role === "owner";
  const { data, isLoading } = useQuery<{ guests: Guest[]; invites: Invite[] }>({ queryKey: KEY, queryFn: () => api("/api/guest-access"), enabled: isOwner });
  const [form, setForm] = useState({ email: "", kind: "accountant" as GuestKind, endsOn: inDays(30) });
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [newEnd, setNewEnd] = useState<Record<string, string>>({});

  if (!isOwner) {
    return <div className="p-6"><p>Only the farm's owner can manage outside access.</p></div>;
  }

  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await fn();
      toast.success(done);
      await qc.invalidateQueries({ queryKey: KEY });
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-bold">Outside access</h1>
        <p className="text-muted-foreground">
          Give your vet, accountant, auditor, consultant or family a sign-in that shows only their part of the farm's records,
          until the date you set. Everything they open is in the activity log, and you can end it at any time.
        </p>
      </div>

      <Card>
        <CardHeader><CardTitle>Invite someone</CardTitle></CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-4">
          <div className="space-y-1 md:col-span-2">
            <Label htmlFor="guest-email">Email</Label>
            <Input id="guest-email" type="email" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} />
          </div>
          <div className="space-y-1">
            <Label>Who they are</Label>
            <Select value={form.kind} onValueChange={v => setForm(f => ({ ...f, kind: v as GuestKind }))}>
              <SelectTrigger aria-label="Who they are"><SelectValue /></SelectTrigger>
              <SelectContent>{GUEST_KINDS.map(k => <SelectItem key={k} value={k}>{GUEST_KIND_INFO[k].label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="guest-end">Access ends on</Label>
            <Input id="guest-end" type="date" min={inDays(1)} value={form.endsOn} onChange={e => setForm(f => ({ ...f, endsOn: e.target.value }))} />
          </div>
          <p className="text-sm text-muted-foreground md:col-span-3">
            They see: {GUEST_KIND_INFO[form.kind].area} It stops working at the start of the end date.
          </p>
          <Button disabled={busy || !form.email.trim()} onClick={() => run(async () => {
            const r = await api<{ emailSent: boolean; emailError?: string }>("/api/guest-access", { method: "POST", json: form });
            if (!r.emailSent) toast.error(`The invite was made but the email didn't go: ${r.emailError ?? "unknown error"}`);
            setForm(f => ({ ...f, email: "" }));
          }, `Invite sent to ${form.email}`)}><UserPlus className="mr-2 h-4 w-4" />Send invite</Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>People with access</CardTitle>
          <CardDescription>What each person has opened is also in Setup, Activity log.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {isLoading && <p className="text-muted-foreground">Loading…</p>}
          {data && data.guests.length === 0 && data.invites.length === 0 && <p className="text-muted-foreground">Nobody yet.</p>}
          {data?.invites.map(i => (
            <div key={i.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
              <div><span className="font-medium">{i.email}</span> · {GUEST_KIND_INFO[i.kind]?.label} · ends {i.endsOn}</div>
              <Badge variant="outline">Invite not used yet</Badge>
            </div>
          ))}
          {data?.guests.map(g => (
            <div key={g.id} className="space-y-2 rounded-md border p-3 text-sm" data-testid={`guest-${g.id}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-medium">{g.name}</span> <span className="text-muted-foreground">({g.email})</span>
                  <div className="text-muted-foreground">
                    {GUEST_KIND_INFO[g.kind]?.label}: {GUEST_KIND_INFO[g.kind]?.area} · {g.revokedAt ? `ended by you ${when(g.revokedAt)}` : g.active ? `until ${g.endsOn}` : `ended ${g.endsOn}`}
                  </div>
                  <div className="text-muted-foreground">
                    {g.views} {g.views === 1 ? "view" : "views"}{g.lastViewedAt ? `, last ${when(g.lastViewedAt)}` : ""}
                  </div>
                </div>
                <Badge variant={g.active ? "secondary" : "outline"}>{g.active ? "Active" : "Ended"}</Badge>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <Button size="sm" variant="outline" onClick={() => setOpen(open === g.id ? null : g.id)}><Eye className="mr-1 h-4 w-4" />What they opened</Button>
                <Input type="date" className="w-40" aria-label={`New end date for ${g.name}`} min={inDays(1)} value={newEnd[g.id] ?? ""}
                  onChange={e => setNewEnd(x => ({ ...x, [g.id]: e.target.value }))} />
                <Button size="sm" variant="outline" disabled={busy || !newEnd[g.id]}
                  onClick={() => run(() => api(`/api/guest-access/${g.id}`, { method: "PUT", json: { endsOn: newEnd[g.id] } }), "End date changed")}>
                  {g.active ? "Change end date" : "Give access again"}
                </Button>
                {g.active && (
                  <Button size="sm" variant="destructive" disabled={busy}
                    onClick={() => run(() => api(`/api/guest-access/${g.id}/revoke`, { method: "POST" }), `${g.name}'s access ended`)}>End access now</Button>
                )}
              </div>
              {open === g.id && <Views id={g.id} />}
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Treatment plans your vet has authorised</CardTitle>
          <CardDescription>Your vet authorises them from their own sign-in. You can withdraw one.</CardDescription>
        </CardHeader>
        <CardContent><AuthorisationsList canRevoke /></CardContent>
      </Card>
    </div>
  );
}

function Views({ id }: { id: string }) {
  const { data, isLoading } = useQuery<View[]>({ queryKey: ["/api/guest-access", id, "views"], queryFn: () => api(`/api/guest-access/${id}/views`) });
  if (isLoading) return <p className="text-muted-foreground">Loading…</p>;
  if (!data?.length) return <p className="text-muted-foreground">Nothing opened yet.</p>;
  return (
    <ul className="max-h-64 overflow-y-auto rounded-md bg-muted/40 p-2 text-xs">
      {data.map((v, i) => <li key={i}>{when(v.at)} · {v.recordType}{v.recordId ? ` (${v.recordId.slice(0, 8)})` : ""}</li>)}
    </ul>
  );
}
