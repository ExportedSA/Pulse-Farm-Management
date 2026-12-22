// Contractor pre-qualification (build guide P1): what the farm asks each kind of contractor for,
// and, for one contractor, the emailed form, what they sent, whether they can work, and approval.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle, Copy, FileText, Mail, Trash2, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { safetyApi as api } from "@/lib/safety-people";

export interface Requirement {
  id: string;
  serviceType: string | null;
  kind: "document" | "question";
  label: string;
  documentType: string | null;
  hasExpiry: boolean;
  required: boolean;
}

interface RequirementsResponse { requirements: Requirement[]; documentTypes: { value: string; label: string }[] }

const REQ_KEY = ["/api/contractors/meta/requirements"] as const;

export function useRequirements() {
  return useQuery<RequirementsResponse>({ queryKey: REQ_KEY, queryFn: () => api("/api/contractors/meta/requirements") });
}

// Starting points the farm can add with one tap; the farm names and edits its own
const QUICK = [
  { kind: "document" as const, label: "Insurance certificate", documentType: "insurance", hasExpiry: true },
  { kind: "document" as const, label: "Health and safety policy", documentType: "hs_policy", hasExpiry: false },
  { kind: "document" as const, label: "Certificate or licence", documentType: "certificate", hasExpiry: true },
];

export function RequirementsCard({ serviceTypes }: { serviceTypes: { value: string; label: string }[] }) {
  const qc = useQueryClient();
  const { data } = useRequirements();
  const [form, setForm] = useState({ kind: "document" as "document" | "question", label: "", serviceType: "all", documentType: "insurance", hasExpiry: true, required: true });
  const [busy, setBusy] = useState(false);
  const requirements = data?.requirements ?? [];
  const serviceLabel = (v: string | null) => (v ? serviceTypes.find(s => s.value === v)?.label ?? v : "Every contractor");
  const docLabel = (v: string | null) => data?.documentTypes.find(d => d.value === v)?.label ?? v ?? "";

  async function add(body: Partial<Requirement> & { kind: "document" | "question"; label: string }) {
    setBusy(true);
    try {
      await api("/api/contractors/meta/requirements", { method: "POST", json: body });
      await qc.invalidateQueries({ queryKey: REQ_KEY });
      setForm(f => ({ ...f, label: "" }));
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    try {
      await api(`/api/contractors/meta/requirements/${id}`, { method: "DELETE" });
      await qc.invalidateQueries({ queryKey: REQ_KEY });
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  const st = form.serviceType === "all" ? null : form.serviceType;
  return (
    <Card>
      <CardHeader>
        <CardTitle>What you ask contractors for</CardTitle>
        <CardDescription>
          Each contractor fills in their own form from an emailed link. Only an approved contractor whose documents are all
          current can be given jobs or check in.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {requirements.length === 0 && <p className="text-sm text-muted-foreground">Nothing yet. Add the documents and questions you need.</p>}
        <ul className="divide-y rounded-md border">
          {requirements.map(r => (
            <li key={r.id} className="flex items-center justify-between gap-2 p-2 text-sm" data-testid={`requirement-${r.id}`}>
              <div>
                <span className="font-medium">{r.label}</span>{" "}
                <span className="text-muted-foreground">
                  {r.kind === "document" ? `${docLabel(r.documentType)}${r.hasExpiry ? ", with expiry date" : ""}` : "Question"}
                  {" · "}{serviceLabel(r.serviceType)}{r.required ? "" : " · optional"}
                </span>
              </div>
              <Button size="icon" variant="ghost" aria-label={`Remove ${r.label}`} onClick={() => remove(r.id)}><Trash2 className="h-4 w-4" /></Button>
            </li>
          ))}
        </ul>

        <div className="grid gap-3 rounded-md border p-3 md:grid-cols-2">
          <div className="space-y-1">
            <Label>For</Label>
            <Select value={form.serviceType} onValueChange={v => setForm(f => ({ ...f, serviceType: v }))}>
              <SelectTrigger aria-label="Which contractors"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Every contractor</SelectItem>
                {serviceTypes.map(s => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>Kind</Label>
            <Select value={form.kind} onValueChange={v => setForm(f => ({ ...f, kind: v as any }))}>
              <SelectTrigger aria-label="Kind"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="document">Document to upload</SelectItem>
                <SelectItem value="question">Question to answer</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1 md:col-span-2">
            <Label htmlFor="req-label">{form.kind === "document" ? "Document" : "Question"}</Label>
            <Input id="req-label" value={form.label} onChange={e => setForm(f => ({ ...f, label: e.target.value }))}
              placeholder={form.kind === "document" ? "e.g. Public liability insurance" : "e.g. Who supervises your staff on site?"} />
          </div>
          {form.kind === "document" && (
            <>
              <div className="space-y-1">
                <Label>Type</Label>
                <Select value={form.documentType} onValueChange={v => setForm(f => ({ ...f, documentType: v }))}>
                  <SelectTrigger aria-label="Document type"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(data?.documentTypes ?? []).map(d => <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <label className="flex items-center gap-2 self-end text-sm">
                <Checkbox checked={form.hasExpiry} onCheckedChange={v => setForm(f => ({ ...f, hasExpiry: !!v }))} />
                The contractor gives its expiry date
              </label>
            </>
          )}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={form.required} onCheckedChange={v => setForm(f => ({ ...f, required: !!v }))} />
            Required
          </label>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button disabled={busy || !form.label.trim()} onClick={() => add({
              kind: form.kind, label: form.label, serviceType: st, documentType: form.kind === "document" ? form.documentType : null,
              hasExpiry: form.kind === "document" && form.hasExpiry, required: form.required,
            })}>Add</Button>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="text-sm text-muted-foreground">Quick add for {serviceLabel(st).toLowerCase()}:</span>
          {QUICK.filter(q => !requirements.some(r => r.label === q.label && r.serviceType === st)).map(q => (
            <Button key={q.label} size="sm" variant="outline" disabled={busy} onClick={() => add({ ...q, serviceType: st, required: true })}>{q.label}</Button>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

interface Doc { id: string; documentName: string; documentType: string; documentUrl?: string | null; expiryDate?: string | null; isVerified?: boolean; fromContractor?: boolean; requirementId?: string | null; createdAt: string }

const STATUS_WORDS: Record<string, string> = {
  pending: "Not pre-qualified yet", submitted: "Sent: waiting for your approval", approved: "Approved", rejected: "Rejected", expired: "Expired",
};

/** One contractor: the emailed form, what they sent, whether they can work, and approval */
export function PrequalPanel({ contractorId, onChanged }: { contractorId: string; onChanged?: () => void }) {
  const qc = useQueryClient();
  const { data: reqs } = useRequirements();
  const detailKey = ["/api/contractors", contractorId];
  const { data: c } = useQuery<any>({ queryKey: detailKey, queryFn: () => api(`/api/contractors/${contractorId}`) });
  const { data: elig } = useQuery<{ eligible: boolean; reasons: string[] }>({
    queryKey: ["/api/contractors", contractorId, "eligibility"], queryFn: () => api(`/api/contractors/${contractorId}/eligibility`),
  });
  const [link, setLink] = useState<{ url: string; emailSent: boolean; emailError?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["/api/contractors", contractorId] });
    await qc.invalidateQueries({ queryKey: ["contractors"] });
    onChanged?.();
  };

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await fn();
      toast.success(done);
      await refresh();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (!c) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const applies = (reqs?.requirements ?? []).filter(r => !r.serviceType || r.serviceType === c.serviceType);
  const docs: Doc[] = c.documents ?? [];
  const answers: Record<string, string> = c.prequalAnswers ?? {};
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-4" data-testid="prequal-panel">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={c.preQualificationStatus === "approved" ? "secondary" : "outline"}>{STATUS_WORDS[c.preQualificationStatus ?? "pending"] ?? c.preQualificationStatus}</Badge>
        {elig && (elig.eligible
          ? <Badge className="bg-green-100 text-green-800">Can be given jobs and check in</Badge>
          : <Badge variant="destructive">Can't be given jobs or check in</Badge>)}
      </div>
      {elig && !elig.eligible && (
        <ul className="list-disc pl-5 text-sm text-red-700" data-testid="eligibility-reasons">
          {elig.reasons.map(r => <li key={r}>{r}</li>)}
        </ul>
      )}

      <div className="rounded-md border p-3 space-y-2">
        <p className="text-sm">
          Email {c.contactName || c.companyName} a link to fill in their own pre-qualification
          {c.prequalLinkSentAt ? ` (last sent ${new Date(c.prequalLinkSentAt).toLocaleDateString("en-NZ")})` : ""}.
        </p>
        <Button size="sm" disabled={busy || !c.email} onClick={async () => {
          setBusy(true);
          try {
            const r = await api<{ url: string; emailSent: boolean; emailError?: string }>(`/api/contractors/${contractorId}/form-link`, { method: "POST" });
            setLink(r);
            if (r.emailSent) toast.success(`Form emailed to ${c.email}`); else toast.error(`The email didn't go: ${r.emailError ?? "unknown error"}. Send them the link yourself.`);
            await refresh();
          } catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
        }}><Mail className="mr-2 h-4 w-4" />{c.prequalLinkSentAt ? "Send a new link" : "Email the form"}</Button>
        {!c.email && <p className="text-xs text-muted-foreground">Add their email address first.</p>}
        {link && (
          <div className="flex items-center gap-2">
            <Input readOnly value={link.url} aria-label="Form link" className="text-xs" />
            <Button size="icon" variant="outline" aria-label="Copy the link" onClick={() => navigator.clipboard?.writeText(link.url).then(() => toast.success("Link copied"))}><Copy className="h-4 w-4" /></Button>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <h4 className="font-semibold">What they sent</h4>
        {applies.length === 0 && <p className="text-sm text-muted-foreground">You don't ask this kind of contractor for anything yet.</p>}
        {applies.map(r => {
          if (r.kind === "question") {
            return (
              <div key={r.id} className="rounded-md border p-2 text-sm">
                <p className="font-medium">{r.label}</p>
                <p className={answers[r.id] ? "" : "text-muted-foreground"}>{answers[r.id] || (r.required ? "Not answered" : "Not answered (optional)")}</p>
              </div>
            );
          }
          const doc = docs.filter(d => d.requirementId === r.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
          const expiry = doc?.expiryDate?.slice(0, 10);
          return (
            <div key={r.id} className="flex items-center justify-between gap-2 rounded-md border p-2 text-sm">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-muted-foreground" />
                <div>
                  <p className="font-medium">{r.label}</p>
                  <p className="text-muted-foreground">
                    {doc ? <>
                      {doc.documentUrl ? <a className="underline" href={doc.documentUrl} target="_blank" rel="noreferrer">{doc.documentName}</a> : doc.documentName}
                      {expiry && <span className={expiry < today ? " font-medium text-red-700" : ""}> · {expiry < today ? "expired" : "expires"} {expiry}</span>}
                    </> : r.required ? "Not sent" : "Not sent (optional)"}
                  </p>
                </div>
              </div>
              {doc && <Badge variant="outline">{doc.isVerified ? "Checked" : "To check"}</Badge>}
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap gap-2 border-t pt-3">
        {c.preQualificationStatus !== "approved" && (
          <Button className="bg-green-600 hover:bg-green-700" disabled={busy}
            onClick={() => act(() => api(`/api/contractors/${contractorId}/approve`, { method: "PUT" }), "Contractor approved")}>
            <CheckCircle className="mr-2 h-4 w-4" />Approve
          </Button>
        )}
        {c.preQualificationStatus !== "rejected" && (
          <Button variant="destructive" disabled={busy}
            onClick={() => act(() => api(`/api/contractors/${contractorId}/reject`, { method: "PUT" }), "Contractor rejected")}>
            <XCircle className="mr-2 h-4 w-4" />Reject
          </Button>
        )}
      </div>
    </div>
  );
}
