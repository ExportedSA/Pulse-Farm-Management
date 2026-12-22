// A vet's authorisations of treatment plans (build guide P2): the farm's vet authorises a
// medicine's plan from their own sign-in; the owner sees them and can withdraw one.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { safetyApi as api } from "@/lib/safety-people";

interface Authorisation {
  id: string; productId: string; productName: string; plan: string; conditions: string | null; validUntil: string;
  vetName: string; vetRegistration: string | null; authorisedAt: string; revokedAt: string | null; current: boolean;
}

const KEY = ["/api/vet-authorisations"] as const;

export function AuthorisationsList({ canRevoke }: { canRevoke?: boolean }) {
  const qc = useQueryClient();
  const { data = [], isLoading } = useQuery<Authorisation[]>({ queryKey: KEY, queryFn: () => api("/api/vet-authorisations") });
  if (isLoading) return <p className="text-muted-foreground">Loading…</p>;
  if (!data.length) return <p className="text-sm text-muted-foreground">None yet.</p>;
  return (
    <ul className="space-y-2">
      {data.map(a => (
        <li key={a.id} className="space-y-1 rounded-md border p-3 text-sm" data-testid={`authorisation-${a.id}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">{a.productName}</span>
            <Badge variant={a.current ? "secondary" : "outline"}>
              {a.revokedAt ? "Withdrawn" : a.current ? `Valid until ${a.validUntil}` : `Ended ${a.validUntil}`}
            </Badge>
          </div>
          <p className="whitespace-pre-wrap">{a.plan}</p>
          {a.conditions && <p className="text-muted-foreground">For: {a.conditions}</p>}
          <p className="text-muted-foreground">
            Authorised by {a.vetName}{a.vetRegistration ? ` (registration ${a.vetRegistration})` : ""} on {new Date(a.authorisedAt).toLocaleDateString("en-NZ")}
          </p>
          {canRevoke && !a.revokedAt && (
            <Button size="sm" variant="outline" onClick={async () => {
              try {
                await api(`/api/vet-authorisations/${a.id}/revoke`, { method: "POST" });
                toast.success("Authorisation withdrawn");
                await qc.invalidateQueries({ queryKey: KEY });
              } catch (e: any) { toast.error(e.message); }
            }}>Withdraw</Button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function AuthoriseForm() {
  const qc = useQueryClient();
  const { data: products = [] } = useQuery<{ id: string; name: string }[]>({ queryKey: ["/api/products"], queryFn: () => api("/api/products") });
  const inDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  const [form, setForm] = useState({ productId: "", plan: "", conditions: "", validUntil: inDays(365), vetRegistration: "" });
  const [busy, setBusy] = useState(false);
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="space-y-1">
        <Label>Medicine</Label>
        <Select value={form.productId} onValueChange={v => setForm(f => ({ ...f, productId: v }))}>
          <SelectTrigger aria-label="Medicine"><SelectValue placeholder="Choose the medicine" /></SelectTrigger>
          <SelectContent>{products.map(p => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="auth-until">Valid until</Label>
        <Input id="auth-until" type="date" value={form.validUntil} onChange={e => setForm(f => ({ ...f, validUntil: e.target.value }))} />
      </div>
      <div className="space-y-1 md:col-span-2">
        <Label htmlFor="auth-plan">Treatment plan</Label>
        <Textarea id="auth-plan" rows={3} value={form.plan} onChange={e => setForm(f => ({ ...f, plan: e.target.value }))}
          placeholder="Dose, route, how often, how many times" />
      </div>
      <div className="space-y-1">
        <Label htmlFor="auth-for">What it's for (optional)</Label>
        <Input id="auth-for" value={form.conditions} onChange={e => setForm(f => ({ ...f, conditions: e.target.value }))} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="auth-reg">Your registration number (optional)</Label>
        <Input id="auth-reg" value={form.vetRegistration} onChange={e => setForm(f => ({ ...f, vetRegistration: e.target.value }))} />
      </div>
      <Button className="md:col-span-2" disabled={busy || !form.productId || !form.plan.trim()} onClick={async () => {
        setBusy(true);
        try {
          await api("/api/vet-authorisations", { method: "POST", json: form });
          toast.success("Treatment plan authorised");
          setForm(f => ({ ...f, plan: "", conditions: "" }));
          await qc.invalidateQueries({ queryKey: KEY });
        } catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
      }}>Authorise</Button>
    </div>
  );
}
