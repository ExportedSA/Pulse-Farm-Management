// A contractor's own pre-qualification form (build guide P1), opened from the farm's emailed link
// with no sign-in: their details, the farm's questions, and the documents it asks for, each with
// its expiry date. What they send waits for the farm's approval.
import { useEffect, useState } from "react";
import { useRoute } from "wouter";
import { CheckCircle, FileText } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

interface Requirement { id: string; kind: "document" | "question"; label: string; hasExpiry: boolean; required: boolean }
interface ContractorForm {
  farmName: string;
  contractor: { companyName: string; contactName: string | null; phone: string | null; address: string | null; taxNumber: string | null;
    status: string; submittedAt: string | null; answers: Record<string, string> };
  requirements: Requirement[];
  documents: { requirementId: string; documentName: string; expiryDate: string | null; verified: boolean }[];
}

export default function ContractorFormPage() {
  const [, params] = useRoute("/contractor-form/:token");
  const token = params?.token ?? "";
  const [data, setData] = useState<ContractorForm | null>(null);
  const [loadError, setLoadError] = useState("");
  const [details, setDetails] = useState({ contactName: "", phone: "", address: "", taxNumber: "" });
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [expiry, setExpiry] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Record<string, File>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/contractor-form/${encodeURIComponent(token)}`)
      .then(async r => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error ?? "This link isn't working. Ask the farm for a new one.");
        return body as ContractorForm;
      })
      .then(d => {
        setData(d);
        setDetails({ contactName: d.contractor.contactName ?? "", phone: d.contractor.phone ?? "", address: d.contractor.address ?? "", taxNumber: d.contractor.taxNumber ?? "" });
        setAnswers(d.contractor.answers ?? {});
      })
      .catch(e => setLoadError(e.message));
  }, [token]);

  async function submit() {
    setBusy(true);
    setError("");
    const form = new FormData();
    Object.entries(details).forEach(([k, v]) => form.append(k, v));
    Object.entries(answers).forEach(([id, v]) => form.append(`answer_${id}`, v));
    Object.entries(expiry).forEach(([id, v]) => form.append(`expiry_${id}`, v));
    Object.entries(files).forEach(([id, f]) => form.append(`file_${id}`, f));
    try {
      const r = await fetch(`/api/contractor-form/${encodeURIComponent(token)}`, { method: "POST", body: form });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error ?? "It didn't send. Try again.");
      setSent(body.status);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return <Shell><Card><CardContent className="pt-6"><p role="alert">{loadError}</p></CardContent></Card></Shell>;
  }
  if (!data) return <Shell><p className="text-muted-foreground">Loading…</p></Shell>;
  if (sent) {
    return (
      <Shell>
        <Card>
          <CardContent className="space-y-2 pt-6 text-center">
            <CheckCircle className="mx-auto h-10 w-10 text-green-600" />
            <p className="text-lg font-semibold">Sent to {data.farmName}</p>
            <p className="text-muted-foreground">
              {sent === "approved"
                ? "Your updated documents are with the farm."
                : "The farm will check your documents and approve you. You can't be given jobs or check in there until they do."}
            </p>
          </CardContent>
        </Card>
      </Shell>
    );
  }

  const questions = data.requirements.filter(r => r.kind === "question");
  const documents = data.requirements.filter(r => r.kind === "document");
  const latest = (id: string) => data.documents.find(d => d.requirementId === id);

  return (
    <Shell>
      <Card>
        <CardHeader>
          <CardTitle>Pre-qualify to work at {data.farmName}</CardTitle>
          <CardDescription>For {data.contractor.companyName}. The farm checks what you send before approving you.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <section className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label htmlFor="cf-contact">Contact name</Label>
              <Input id="cf-contact" value={details.contactName} onChange={e => setDetails(d => ({ ...d, contactName: e.target.value }))} /></div>
            <div className="space-y-1"><Label htmlFor="cf-phone">Phone</Label>
              <Input id="cf-phone" type="tel" value={details.phone} onChange={e => setDetails(d => ({ ...d, phone: e.target.value }))} /></div>
            <div className="space-y-1 sm:col-span-2"><Label htmlFor="cf-address">Address</Label>
              <Input id="cf-address" value={details.address} onChange={e => setDetails(d => ({ ...d, address: e.target.value }))} /></div>
            <div className="space-y-1"><Label htmlFor="cf-tax">IRD / GST number</Label>
              <Input id="cf-tax" value={details.taxNumber} onChange={e => setDetails(d => ({ ...d, taxNumber: e.target.value }))} /></div>
          </section>

          {questions.length > 0 && (
            <section className="space-y-3">
              <h2 className="font-semibold">Questions</h2>
              {questions.map(q => (
                <div key={q.id} className="space-y-1">
                  <Label htmlFor={`q-${q.id}`}>{q.label}{q.required ? "" : " (optional)"}</Label>
                  <Textarea id={`q-${q.id}`} rows={2} value={answers[q.id] ?? ""} onChange={e => setAnswers(a => ({ ...a, [q.id]: e.target.value }))} />
                </div>
              ))}
            </section>
          )}

          {documents.length > 0 && (
            <section className="space-y-3">
              <h2 className="font-semibold">Documents</h2>
              <p className="text-sm text-muted-foreground">PDFs or photos.</p>
              {documents.map(d => {
                const have = latest(d.id);
                return (
                  <div key={d.id} className="space-y-2 rounded-md border p-3">
                    <p className="font-medium">{d.label}{d.required ? "" : " (optional)"}</p>
                    {have && (
                      <p className="flex items-center gap-1 text-sm text-muted-foreground">
                        <FileText className="h-4 w-4" /> Sent: {have.documentName}{have.expiryDate ? `, expires ${have.expiryDate}` : ""}. Upload a new one to replace it.
                      </p>
                    )}
                    <Input type="file" accept="application/pdf,image/*" aria-label={`Upload ${d.label}`}
                      onChange={e => { const f = e.target.files?.[0]; setFiles(x => { const n = { ...x }; if (f) n[d.id] = f; else delete n[d.id]; return n; }); }} />
                    {d.hasExpiry && files[d.id] && (
                      <div className="space-y-1">
                        <Label htmlFor={`e-${d.id}`}>Expiry date</Label>
                        <Input id={`e-${d.id}`} type="date" value={expiry[d.id] ?? ""} onChange={e => setExpiry(x => ({ ...x, [d.id]: e.target.value }))} />
                      </div>
                    )}
                  </div>
                );
              })}
            </section>
          )}

          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <Button className="w-full" disabled={busy} onClick={submit}>{busy ? "Sending…" : "Send to the farm"}</Button>
        </CardContent>
      </Card>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-muted/30 px-4 py-8">
      <div className="mx-auto max-w-xl space-y-4">
        <p className="text-center text-sm font-semibold text-muted-foreground">Pulse</p>
        {children}
      </div>
    </div>
  );
}
