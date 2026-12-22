// Pulse's assistant (build guide X3): a voice note (the phone's own dictation) or chat message becomes
// draft records that a person checks and confirms before anything is saved; questions are answered from
// the farm's own records, with links to them. Off until the privacy wording is in and the owner opts in.
import { Fragment, useEffect, useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, MessageSquare, Mic, Sparkles } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFarm } from "@/lib/farm-context";
import { safetyApi as api } from "@/lib/safety-people";
import { QUARTERS, QUARTER_NAMES, type AskResult, type AssistantStatus, type DraftResult, type RecordDraft, type SaveResult } from "@shared/assistant";

const KEY = ["/api/assistant"] as const;
const KIND_LABEL: Record<RecordDraft["kind"], string> = { treatment: "Treatment", heat: "Heat", mating: "Mating", unclear: "Not a record Pulse can make" };

// Markdown links in an answer become links in the app; everything else stays text
function AnswerText({ text }: { text: string }) {
  const parts = text.split(/(\[[^\]]+\]\([^)\s]+\))/g);
  return (
    <p className="whitespace-pre-wrap text-sm">
      {parts.map((p, i) => {
        const m = p.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
        return m && m[2].startsWith("/app/")
          ? <Link key={i} href={m[2]} className="text-pulse-forest underline">{m[1]}</Link>
          : <Fragment key={i}>{p}</Fragment>;
      })}
    </p>
  );
}

function DraftCard({ draft, onChange, conditions, products }: {
  draft: RecordDraft; onChange: (d: RecordDraft) => void;
  conditions: { id: string; code: string | null; name: string }[]; products: { id: string; name: string }[];
}) {
  const set = (patch: Partial<RecordDraft>) => onChange({ ...draft, ...patch });
  return (
    <div className="space-y-3 rounded border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{KIND_LABEL[draft.kind]}</Badge>
        {draft.animals.map(a => (
          <Badge key={a.cowNumber} variant={a.animalId ? "secondary" : "destructive"}>Cow {a.cowNumber}{a.animalId ? "" : " (not found)"}</Badge>
        ))}
      </div>
      {draft.kind !== "unclear" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1">
            <Label className="text-xs">Date</Label>
            <Input type="date" value={draft.date} onChange={e => set({ date: e.target.value })} />
          </div>
          <div className="grid gap-1">
            <Label className="text-xs">Time</Label>
            <Input type="time" value={draft.time ?? ""} onChange={e => set({ time: e.target.value || null })} />
          </div>
          {draft.kind === "treatment" && (
            <>
              <div className="grid gap-1">
                <Label className="text-xs">Condition</Label>
                <Select value={draft.condition?.id ?? ""} onValueChange={v => { const c = conditions.find(x => x.id === v); set({ condition: c ? { id: c.id, code: c.code, name: c.name } : null }); }}>
                  <SelectTrigger><SelectValue placeholder="Choose the condition" /></SelectTrigger>
                  <SelectContent>{conditions.map(c => <SelectItem key={c.id} value={c.id}>{c.code ? `${c.code} ` : ""}{c.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid gap-1">
                <Label className="text-xs">Medicine</Label>
                <Select value={draft.product?.id ?? ""} onValueChange={v => { const p = products.find(x => x.id === v); set({ product: p ? { id: p.id, name: p.name } : null }); }}>
                  <SelectTrigger><SelectValue placeholder="Choose the medicine" /></SelectTrigger>
                  <SelectContent>{products.map(p => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid gap-1 sm:col-span-2">
                <Label className="text-xs">Quarters</Label>
                <div className="flex flex-wrap gap-3">
                  {QUARTERS.map(q => (
                    <label key={q} className="flex items-center gap-1 text-sm">
                      <Checkbox checked={draft.quarters.includes(q)}
                        onCheckedChange={v => set({ quarters: v ? [...draft.quarters, q] : draft.quarters.filter(x => x !== q) })} />
                      {QUARTER_NAMES[q]}
                    </label>
                  ))}
                </div>
              </div>
              <div className="grid gap-1">
                <Label className="text-xs">Dose</Label>
                <div className="flex gap-2">
                  <Input type="number" min={0} value={draft.doseAmount ?? ""} onChange={e => set({ doseAmount: e.target.value === "" ? null : Number(e.target.value) })} className="w-24" />
                  <Input value={draft.doseUnit ?? ""} placeholder="unit" onChange={e => set({ doseUnit: e.target.value || null })} />
                </div>
              </div>
            </>
          )}
          {draft.kind === "mating" && (
            <div className="grid gap-1">
              <Label className="text-xs">Bull or straw</Label>
              <Input value={draft.bull ?? ""} onChange={e => set({ bull: e.target.value || null })} />
            </div>
          )}
          <div className="grid gap-1 sm:col-span-2">
            <Label className="text-xs">Notes</Label>
            <Input value={draft.notes ?? ""} onChange={e => set({ notes: e.target.value || null })} />
          </div>
        </div>
      )}
      {draft.checks.length > 0 && (
        <ul className="space-y-0.5 text-sm text-amber-800">
          {draft.checks.map((c, i) => <li key={i} className="flex gap-1"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{c}</li>)}
        </ul>
      )}
    </div>
  );
}

export default function AssistantPage() {
  const { currentFarm } = useFarm();
  const isOwner = currentFarm?.role === "owner";
  const qc = useQueryClient();
  const { data: status, isLoading, error } = useQuery({ queryKey: KEY, queryFn: () => api<AssistantStatus>("/api/assistant") });
  const conditions = useQuery<{ id: string; code: string | null; name: string }[]>({ queryKey: ["/api/conditions"], queryFn: () => api("/api/conditions"), enabled: !!status?.enabled }).data ?? [];
  const products = useQuery<{ id: string; name: string }[]>({ queryKey: ["/api/products"], queryFn: () => api("/api/products"), enabled: !!status?.enabled }).data ?? [];
  const [note, setNote] = useState("");
  const [result, setResult] = useState<DraftResult | null>(null);
  const [checked, setChecked] = useState(false);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<AskResult | null>(null);
  const [busy, setBusy] = useState<"" | "draft" | "save" | "ask" | "settings">("");
  // Everyone sees the privacy notice open until they've read it once (per notice version, on this device)
  const noticeKey = status?.notice ? `pulse.ai-notice-seen.${status.notice.version}` : "";
  const [seenNotice, setSeenNotice] = useState(false);
  useEffect(() => { if (noticeKey) setSeenNotice(localStorage.getItem(noticeKey) === "1"); }, [noticeKey]);
  const markNoticeSeen = () => { if (noticeKey) { localStorage.setItem(noticeKey, "1"); setSeenNotice(true); } };

  async function run<T>(which: typeof busy, work: () => Promise<T>, then: (r: T) => void) {
    setBusy(which);
    try { then(await work()); } catch (e: any) { toast.error(e.message); } finally { setBusy(""); }
  }

  if (isLoading) return <div className="p-6 text-muted-foreground">Loading…</div>;
  if (error || !status) return <div className="p-6 text-red-700">{(error as Error)?.message ?? "Could not load the assistant"}</div>;
  const savable = result?.drafts.filter(d => d.kind !== "unclear") ?? [];

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-semibold"><Sparkles className="h-6 w-6" />Ask Pulse</h1>
        <p className="max-w-3xl text-muted-foreground">
          Turn a quick note into records, and ask questions about the farm. Pulse uses Claude, from Anthropic, for this. Nothing is saved until you check it.
        </p>
      </div>

      {!status.enabled && (
        <Card>
          <CardContent className="space-y-3 pt-6 text-sm">
            <p>{status.reason}</p>
            {isOwner && status.available && status.notice && (
              <>
                <div className="max-h-64 overflow-auto whitespace-pre-wrap rounded border bg-muted/40 p-3">{status.notice.text}</div>
                <Button size="sm" disabled={busy === "settings"} className="bg-pulse-forest"
                  onClick={() => run("settings", () => api("/api/assistant/settings", { method: "PUT", json: { enabled: true, noticeVersion: status.notice!.version } }),
                    () => { toast.success("The assistant is on"); qc.invalidateQueries({ queryKey: KEY }); })}>
                  I've read this. Turn the assistant on
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {status.enabled && status.notice && (
        <Card>
          <CardContent className="space-y-2 pt-6 text-sm">
            <details open={!seenNotice} onToggle={e => { if (!(e.currentTarget as HTMLDetailsElement).open) markNoticeSeen(); }}>
              <summary className="cursor-pointer font-medium">How Ask Pulse handles your information</summary>
              <div className="mt-2 whitespace-pre-wrap rounded border bg-muted/40 p-3">{status.notice.text}</div>
            </details>
            {isOwner && (
              <Button size="sm" variant="outline" disabled={busy === "settings"}
                onClick={() => run("settings", () => api("/api/assistant/settings", { method: "PUT", json: { enabled: false } }),
                  () => { toast.success("The assistant is off. Nothing more is sent to Anthropic."); qc.invalidateQueries({ queryKey: KEY }); })}>
                Turn the assistant off
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {status.enabled && (
        <div className="grid gap-6 xl:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base"><Mic className="h-4 w-4" />Record from a note</CardTitle>
              <CardDescription>Type it, or tap the microphone on your phone's keyboard and say it. For example: "2 tubes in 432, right front".</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <Textarea aria-label="Note" rows={3} value={note} onChange={e => setNote(e.target.value)} placeholder="What happened?" />
              <Button size="sm" disabled={!note.trim() || busy === "draft"}
                onClick={() => run("draft", () => api<DraftResult>("/api/assistant/draft", { method: "POST", json: { text: note } }), r => { setResult(r); setChecked(false); })}>
                {busy === "draft" ? "Reading the note…" : "Make drafts"}
              </Button>
              {result && (
                <div className="space-y-3">
                  {result.drafts.length === 0 && <p className="text-sm text-muted-foreground">Pulse couldn't find a record to make in that note.</p>}
                  {result.drafts.map((d, i) => (
                    <DraftCard key={i} draft={d} conditions={conditions} products={products}
                      onChange={nd => { setResult({ ...result, drafts: result.drafts.map((x, j) => (j === i ? nd : x)) }); setChecked(false); }} />
                  ))}
                  {savable.length > 0 && (
                    <div className="space-y-2 rounded bg-muted/40 p-3">
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox checked={checked} onCheckedChange={v => setChecked(v === true)} />
                        I've checked these drafts against what happened
                      </label>
                      <div className="flex gap-2">
                        <Button size="sm" className="bg-pulse-forest" disabled={!checked || busy === "save"}
                          onClick={() => run("save", () => api<SaveResult>("/api/assistant/save", { method: "POST", json: { confirmed: true, text: result.text, drafts: savable } }),
                            r => { toast.success(`Saved ${r.saved.length} record${r.saved.length === 1 ? "" : "s"}`); setResult(null); setNote(""); })}>
                          Save
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setResult(null)}>Discard</Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base"><MessageSquare className="h-4 w-4" />Ask about the farm</CardTitle>
              <CardDescription>Answered from your records, with links to them. For example: "Which cows are on milk withholding?"</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex gap-2">
                <Input aria-label="Question" value={question} onChange={e => setQuestion(e.target.value)} placeholder="Ask a question"
                  onKeyDown={e => { if (e.key === "Enter" && question.trim()) (e.currentTarget.nextElementSibling as HTMLButtonElement | null)?.click(); }} />
                <Button size="sm" disabled={!question.trim() || busy === "ask"}
                  onClick={() => run("ask", () => api<AskResult>("/api/assistant/ask", { method: "POST", json: { question } }), setAnswer)}>
                  {busy === "ask" ? "Looking…" : "Ask"}
                </Button>
              </div>
              {answer && (
                <div className="space-y-2 rounded border p-3">
                  <AnswerText text={answer.answer} />
                  {answer.links.length > 0 && (
                    <div className="flex flex-wrap gap-2 border-t pt-2 text-xs">
                      <span className="text-muted-foreground">From:</span>
                      {answer.links.slice(0, 12).map(l => <Link key={l.href} href={l.href} className="text-pulse-forest underline">{l.label}</Link>)}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
