// NAIT (build guide C1): what the farm owes NAIT, each with its due date from OSPRI's rules.
// Pulse can't send to NAIT itself until OSPRI grants API access, so for now: make NAIT's tag file,
// upload it in NAIT, then mark the actions sent with NAIT's reference. Overdue actions alert the
// owners and the person responsible (server/domain/nait.ts).
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AlertTriangle, CheckCircle2, Clock, Download, ExternalLink, FileText, Loader2, Search, Send, Undo2 } from "lucide-react";
import type { Animal } from "@shared/schema";
import type { NaitRules, NaitSource } from "@shared/nait-rules";
import { NAIT_SOURCES } from "@shared/nait-rules";
import { ScanToAdd } from "@/components/animals/ScanToAdd";
import { useFarm } from "@/lib/farm-context";

interface QueueItem {
  id: string; animalId: string | null; animal: string; rfid: string | null; action: string; actionLabel: string;
  event: string | null; status: string; eventDate: string | null; dueOn: string | null; overdue: boolean; daysLeft: number | null;
  basis: string | null; otherParty: string | null; otherPartyNait: string | null; asdNumber: string | null;
  responsibleUserId: string | null; responsible: string | null;
  exportBatchId: string | null; exportedAt: string | null; sentAt: string | null; sentBy: string | null; confirmation: string | null;
  note: string | null;
}
interface RulesView { rules: NaitRules; readOn: string; sources: Record<string, NaitSource>; ruleSources: Record<string, string> }
interface QueueView extends RulesView {
  today: string; farmNaitNumber: string | null;
  counts: { open: number; overdue: number; dueSoon: number; exported: number; sent: number };
  items: QueueItem[];
  people: { id: string; name: string }[];
}
interface ExportGroup {
  key: string; action: string; title: string; form: { label: string; value: string | null }[];
  rfids: string[]; noRfid: { id: string; animal: string }[]; itemIds: string[]; fileName: string;
}
interface ExportResult { batchId: string; groups: ExportGroup[]; deaths?: { id: string; animal: string; eventDate: string | null }[] }

const OPEN = ["pending", "exported", "failed"];
const STATUS_LABEL: Record<string, string> = {
  pending: "To do", exported: "File made, waiting for NAIT", failed: "Failed", sent: "Done in NAIT",
  by_processor: "Recorded by the processor", cancelled: "Cancelled",
};
const EVENT_LABEL: Record<string, string> = {
  register: "Born", sale: "Sold", works: "Sent to works", transfer_out: "Transferred out", death: "Died",
  rations: "Killed for rations", purchase: "Bought", transfer_in: "Arrived",
};
const BASIS_LABEL: Record<string, string> = {
  tagged: "7 days after tagging", birth: "tag by 180 days, then 7 days to register", "moving off": "before it moves off",
  "no date of birth": "no date of birth recorded",
};
const RULE_FIELDS: { key: keyof NaitRules; label: string; unit: string }[] = [
  { key: "tagWithinDaysOfBirth", label: "Tag within", unit: "days of birth" },
  { key: "registerWithinDaysOfTagging", label: "Register within", unit: "days of tagging" },
  { key: "movementDaysAfter", label: "Record a movement within", unit: "days after it happens" },
  { key: "deathWithinDays", label: "Declare a death within", unit: "days (blank: no deadline)" },
];

async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(url, {
    credentials: "include", ...rest,
    ...(json !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) } : {}),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
  return body as T;
}

const nzDate = (day: string | null) => day
  ? new Date(`${day}T00:00:00`).toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric" })
  : "—";

function Due({ item }: { item: QueueItem }) {
  if (!item.dueOn) return <span className="text-muted-foreground">No deadline</span>;
  if (!OPEN.includes(item.status)) return <span>{nzDate(item.dueOn)}</span>;
  if (item.overdue) return <Badge variant="destructive">{nzDate(item.dueOn)} · {-item.daysLeft!} day{item.daysLeft === -1 ? "" : "s"} late</Badge>;
  if (item.daysLeft === 0) return <Badge className="bg-amber-500 hover:bg-amber-500">Today</Badge>;
  return <span>{nzDate(item.dueOn)} <span className="text-muted-foreground">({item.daysLeft} day{item.daysLeft === 1 ? "" : "s"})</span></span>;
}

function SourceLink({ source }: { source?: NaitSource }) {
  if (!source) return null;
  return (
    <a href={source.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline">
      {source.title} <ExternalLink className="h-3 w-3" />
    </a>
  );
}

export default function NaitCompliancePage() {
  const queryClient = useQueryClient();
  const { currentFarm } = useFarm();
  const canManage = currentFarm?.role === "owner" || currentFarm?.role === "manager";
  const [tab, setTab] = useState("todo");
  const [selected, setSelected] = useState<string[]>([]);
  const [exported, setExported] = useState<ExportResult | null>(null);
  const [sentOpen, setSentOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [sentOn, setSentOn] = useState("");
  const [responsibleOpen, setResponsibleOpen] = useState(false);
  const [responsibleId, setResponsibleId] = useState<string>("none");
  const [search, setSearch] = useState("");
  const [toRegister, setToRegister] = useState<string[]>([]);
  const [rulesDraft, setRulesDraft] = useState<NaitRules | null>(null);

  const { data: view, isLoading, error } = useQuery<QueueView>({
    queryKey: ["/api/nait/queue"],
    queryFn: () => api<QueueView>("/api/nait/queue"),
  });
  const { data: unregistered = [] } = useQuery<Animal[]>({
    queryKey: ["/api/nait/unregistered"],
    queryFn: () => api<Animal[]>("/api/nait/unregistered"),
    enabled: tab === "register",
  });
  const refresh = () => queryClient.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith("/api/nait") });

  const items = view?.items ?? [];
  const open = items.filter(i => OPEN.includes(i.status));
  const done = items.filter(i => !OPEN.includes(i.status));
  const queuedForRegister = new Set(open.filter(i => i.action === "register").map(i => i.animalId));
  const chosen = open.filter(i => selected.includes(i.id));

  const exportMutation = useMutation({
    mutationFn: (ids: string[]) => api<ExportResult>("/api/nait/exports", { method: "POST", json: { ids } }),
    onSuccess: r => { setExported(r); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const showBatch = useMutation({
    mutationFn: (batchId: string) => api<ExportResult>(`/api/nait/exports/${batchId}`),
    onSuccess: setExported,
    onError: (e: Error) => toast.error(e.message),
  });
  const sentMutation = useMutation({
    mutationFn: () => api<{ sent: number }>("/api/nait/sent", { method: "POST", json: { ids: chosen.map(i => i.id), confirmation, sentOn: sentOn || null } }),
    onSuccess: r => {
      toast.success(`${r.sent} marked done in NAIT`);
      setSentOpen(false); setSelected([]); setConfirmation(""); setSentOn(""); refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const unsendMutation = useMutation({
    mutationFn: (id: string) => api(`/api/nait/queue/${id}/unsend`, { method: "POST" }),
    onSuccess: () => { toast.success("Back in the to-do list"); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const responsibleMutation = useMutation({
    mutationFn: () => api("/api/nait/responsible", { method: "POST", json: { ids: chosen.map(i => i.id), userId: responsibleId === "none" ? null : responsibleId } }),
    onSuccess: () => { toast.success("Saved"); setResponsibleOpen(false); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const registerMutation = useMutation({
    mutationFn: () => api<{ queued: number; alreadyQueued: number }>("/api/nait/register", { method: "POST", json: { animalIds: toRegister } }),
    onSuccess: r => {
      toast.success(`${r.queued} added to the NAIT to-do list${r.alreadyQueued ? ` (${r.alreadyQueued} already there)` : ""}`);
      setToRegister([]); setTab("todo"); refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const rulesMutation = useMutation({
    mutationFn: (rules: NaitRules) => api<RulesView>("/api/nait/rules", { method: "PUT", json: rules }),
    onSuccess: () => { toast.success("Deadlines saved; due dates updated"); setRulesDraft(null); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggle = (id: string) => setSelected(s => s.includes(id) ? s.filter(x => x !== id) : [...s, id]);
  const filteredUnregistered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return unregistered.filter(a => !q || [a.visualId, a.eid, a.lifetimeId].some(v => v?.toLowerCase().includes(q)));
  }, [unregistered, search]);

  if (isLoading) return <div className="flex items-center gap-2 p-6 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading NAIT…</div>;
  if (error || !view) return <div className="p-6 text-destructive">{(error as Error)?.message ?? "Couldn't load NAIT"}</div>;

  const rules = rulesDraft ?? view.rules;

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-semibold">NAIT</h1>
        <p className="text-sm text-muted-foreground">
          Farm NAIT number: {view.farmNaitNumber ?? <span className="text-amber-600">not set (add it in farm settings)</span>}
        </p>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          Pulse lists what this farm owes NAIT from calvings, tagging, sales, purchases and deaths, with each deadline.
          It can't send to NAIT itself yet: make the file here, upload it in NAIT, then mark it done with NAIT's reference.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card><CardContent className="p-4"><div className="flex items-center gap-2 text-sm text-muted-foreground"><AlertTriangle className="h-4 w-4 text-destructive" /> Overdue</div><div className="text-2xl font-semibold">{view.counts.overdue}</div></CardContent></Card>
        <Card><CardContent className="p-4"><div className="flex items-center gap-2 text-sm text-muted-foreground"><Clock className="h-4 w-4 text-amber-500" /> Due within 2 days</div><div className="text-2xl font-semibold">{view.counts.dueSoon}</div></CardContent></Card>
        <Card><CardContent className="p-4"><div className="flex items-center gap-2 text-sm text-muted-foreground"><FileText className="h-4 w-4" /> Waiting for NAIT</div><div className="text-2xl font-semibold">{view.counts.exported}</div></CardContent></Card>
        <Card><CardContent className="p-4"><div className="flex items-center gap-2 text-sm text-muted-foreground"><CheckCircle2 className="h-4 w-4 text-green-600" /> Done in NAIT</div><div className="text-2xl font-semibold">{view.counts.sent}</div></CardContent></Card>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="todo">To do ({view.counts.open})</TabsTrigger>
          <TabsTrigger value="done">Done</TabsTrigger>
          <TabsTrigger value="register">Register animals</TabsTrigger>
          <TabsTrigger value="rules">Deadlines</TabsTrigger>
        </TabsList>

        {/* To do */}
        <TabsContent value="todo" className="space-y-3">
          {canManage && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted-foreground">{chosen.length} chosen</span>
              <Button size="sm" disabled={!chosen.length || exportMutation.isPending} onClick={() => exportMutation.mutate(chosen.map(i => i.id))}>
                <Download className="mr-1 h-4 w-4" /> Make NAIT files
              </Button>
              <Button size="sm" variant="outline" disabled={!chosen.length} onClick={() => setSentOpen(true)}>
                <Send className="mr-1 h-4 w-4" /> Mark done in NAIT
              </Button>
              <Button size="sm" variant="outline" disabled={!chosen.length} onClick={() => { setResponsibleId("none"); setResponsibleOpen(true); }}>
                Who's responsible
              </Button>
              {chosen.length > 0 && <Button size="sm" variant="ghost" onClick={() => setSelected([])}>Clear</Button>}
            </div>
          )}
          <Card>
            <CardContent className="p-0">
              {open.length === 0 ? (
                <div className="p-8 text-center text-muted-foreground">
                  <CheckCircle2 className="mx-auto mb-3 h-10 w-10 text-green-600" />
                  Nothing owed to NAIT{view.rules.trackFrom ? ` since ${nzDate(view.rules.trackFrom)}` : ""}.
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      {canManage && <TableHead className="w-8">
                        <Checkbox checked={chosen.length === open.length} onCheckedChange={c => setSelected(c ? open.map(i => i.id) : [])} aria-label="Choose all" />
                      </TableHead>}
                      <TableHead>Animal</TableHead>
                      <TableHead>NAIT action</TableHead>
                      <TableHead>What happened</TableHead>
                      <TableHead>Due</TableHead>
                      <TableHead>Responsible</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {open.map(i => (
                      <TableRow key={i.id} data-state={selected.includes(i.id) ? "selected" : undefined}>
                        {canManage && <TableCell><Checkbox checked={selected.includes(i.id)} onCheckedChange={() => toggle(i.id)} aria-label={`Choose ${i.animal}`} /></TableCell>}
                        <TableCell>
                          <div className="font-medium">{i.animal}</div>
                          <div className="text-xs text-muted-foreground">{i.rfid ?? <span className="text-amber-600">no RFID number</span>}</div>
                        </TableCell>
                        <TableCell>{i.actionLabel}</TableCell>
                        <TableCell>
                          <div>{EVENT_LABEL[i.event ?? ""] ?? i.event ?? "—"} {nzDate(i.eventDate)}</div>
                          {i.otherParty && <div className="text-xs text-muted-foreground">{i.otherParty}{i.otherPartyNait ? ` · NAIT ${i.otherPartyNait}` : ""}</div>}
                          {i.action !== "register" && i.action !== "death" && !i.otherPartyNait && <div className="text-xs text-amber-600">Other party's NAIT number missing</div>}
                          {i.basis && <div className="text-xs text-muted-foreground">Due {BASIS_LABEL[i.basis] ?? i.basis}</div>}
                        </TableCell>
                        <TableCell><Due item={i} /></TableCell>
                        <TableCell>{i.responsible ?? <span className="text-muted-foreground">Owners</span>}</TableCell>
                        <TableCell>
                          <div>{STATUS_LABEL[i.status] ?? i.status}</div>
                          {i.exportBatchId && i.status === "exported" && <Button variant="ghost" size="sm" className="h-auto p-0 text-xs underline" onClick={() => showBatch.mutate(i.exportBatchId!)}>Open the file</Button>}
                          {i.note && <div className="text-xs text-muted-foreground">{i.note}</div>}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
          <p className="text-xs text-muted-foreground">
            Deaths are declared in NAIT itself; there's no file for them. Animals sent to the works are recorded by the
            processor{view.rules.processorRecordsWorks ? "" : " (turned off in Deadlines)"}.
          </p>
        </TabsContent>

        {/* Done */}
        <TabsContent value="done">
          <Card>
            <CardContent className="p-0">
              {done.length === 0 ? <div className="p-8 text-center text-muted-foreground">Nothing done yet.</div> : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Animal</TableHead><TableHead>NAIT action</TableHead><TableHead>What happened</TableHead>
                      <TableHead>Status</TableHead><TableHead>NAIT reference</TableHead><TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {done.map(i => (
                      <TableRow key={i.id}>
                        <TableCell className="font-medium">{i.animal}</TableCell>
                        <TableCell>{i.actionLabel}</TableCell>
                        <TableCell>{EVENT_LABEL[i.event ?? ""] ?? i.event ?? "—"} {nzDate(i.eventDate)}</TableCell>
                        <TableCell>
                          <div>{STATUS_LABEL[i.status] ?? i.status}</div>
                          {i.note && <div className="text-xs text-muted-foreground">{i.note}</div>}
                        </TableCell>
                        <TableCell>
                          {i.confirmation ?? "—"}
                          {i.sentAt && <div className="text-xs text-muted-foreground">{nzDate(i.sentAt.slice(0, 10))}{i.sentBy ? ` · ${i.sentBy}` : ""}</div>}
                        </TableCell>
                        <TableCell>
                          {canManage && i.status === "sent" && (
                            <Button size="sm" variant="ghost" disabled={unsendMutation.isPending} onClick={() => unsendMutation.mutate(i.id)}>
                              <Undo2 className="mr-1 h-4 w-4" /> Not done
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Register animals by hand */}
        <TabsContent value="register" className="space-y-3">
          <p className="max-w-3xl text-sm text-muted-foreground">
            Calves born on this farm are added to the to-do list by themselves. Use this for animals Pulse doesn't
            have as registered that it won't pick up, such as calves born before Pulse started tracking.
          </p>
          {canManage && (
            <ScanToAdd id="nait-scan" className="max-w-sm" label="Scan tags to choose animals" onAnimal={a => {
              if (!unregistered.some(u => u.id === a.id)) { toast(`${a.label} is already registered`); return; }
              setToRegister(prev => prev.includes(a.id) ? prev : [...prev, a.id]);
              toast.success(`${a.label} chosen`);
            }} />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative max-w-sm flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input placeholder="Find an animal" value={search} onChange={e => setSearch(e.target.value)} className="pl-9" />
            </div>
            {canManage && (
              <Button disabled={!toRegister.length || registerMutation.isPending} onClick={() => registerMutation.mutate()}>
                Add {toRegister.length || ""} to the to-do list
              </Button>
            )}
          </div>
          <Card>
            <CardContent className="p-0">
              {filteredUnregistered.length === 0 ? (
                <div className="p-8 text-center text-muted-foreground">Every animal on the farm is recorded as registered.</div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      {canManage && <TableHead className="w-8" />}
                      <TableHead>Animal</TableHead><TableHead>RFID</TableHead><TableHead>Born</TableHead><TableHead>In the to-do list</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredUnregistered.slice(0, 500).map(a => (
                      <TableRow key={a.id}>
                        {canManage && <TableCell>
                          <Checkbox checked={toRegister.includes(a.id)} aria-label={`Choose ${a.visualId ?? a.eid ?? "animal"}`}
                            onCheckedChange={() => setToRegister(s => s.includes(a.id) ? s.filter(x => x !== a.id) : [...s, a.id])} />
                        </TableCell>}
                        <TableCell className="font-medium">{a.visualId ?? a.lifetimeId ?? a.eid ?? "—"}</TableCell>
                        <TableCell>{a.eid ?? "—"}</TableCell>
                        <TableCell>{nzDate(a.dateOfBirth ?? null)}</TableCell>
                        <TableCell>{queuedForRegister.has(a.id) ? "Yes" : ""}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Deadlines */}
        <TabsContent value="rules">
          <Card>
            <CardHeader>
              <CardTitle>Deadlines</CardTitle>
              <CardDescription>
                From OSPRI's published rules, read on {nzDate(view.readOn)}. Change them only if OSPRI changes its rules. Not legal advice.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              {RULE_FIELDS.map(f => {
                const source = view.sources[view.ruleSources[f.key]];
                const value = rules[f.key] as number | null;
                return (
                  <div key={f.key} className="space-y-1">
                    <Label htmlFor={`rule-${f.key}`}>{f.label}</Label>
                    <div className="flex items-center gap-2">
                      <Input id={`rule-${f.key}`} type="number" min={0} className="w-24" disabled={!canManage}
                        value={value ?? ""}
                        onChange={e => setRulesDraft({ ...rules, [f.key]: e.target.value === "" ? null : Number(e.target.value) })} />
                      <span className="text-sm text-muted-foreground">{f.unit}</span>
                    </div>
                    {source && <p className="text-xs text-muted-foreground">“{source.quote}” <SourceLink source={source} /></p>}
                  </div>
                );
              })}
              <div className="flex items-start gap-3">
                <Switch id="rule-processor" checked={rules.processorRecordsWorks} disabled={!canManage}
                  onCheckedChange={c => setRulesDraft({ ...rules, processorRecordsWorks: c })} />
                <div className="space-y-1">
                  <Label htmlFor="rule-processor">The processor records animals sent to the works</Label>
                  <p className="text-xs text-muted-foreground">“{view.sources.processor?.quote}” <SourceLink source={view.sources.processor} /></p>
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="rule-track">Track from</Label>
                <Input id="rule-track" type="date" className="w-44" disabled={!canManage} value={rules.trackFrom ?? ""}
                  onChange={e => setRulesDraft({ ...rules, trackFrom: e.target.value || null })} />
                <p className="text-xs text-muted-foreground">
                  Births and movements before this day aren't listed, so records from before Pulse don't all show as overdue.
                </p>
              </div>
              <div className="space-y-1 text-xs text-muted-foreground">
                <p>NAIT's tag file: “{NAIT_SOURCES.tagFile.quote}” <SourceLink source={view.sources.tagFile} /></p>
                <p>Movements: “{NAIT_SOURCES.movementForm.quote}” <SourceLink source={view.sources.movementForm} /></p>
              </div>
              {canManage && (
                <div className="flex gap-2">
                  <Button disabled={!rulesDraft || rulesMutation.isPending} onClick={() => rulesDraft && rulesMutation.mutate(rulesDraft)}>Save deadlines</Button>
                  {rulesDraft && <Button variant="ghost" onClick={() => setRulesDraft(null)}>Cancel</Button>}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* The files to upload in NAIT */}
      <Dialog open={!!exported} onOpenChange={o => !o && setExported(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Files for NAIT</DialogTitle>
            <DialogDescription>
              Download each file and upload it in NAIT with the details shown. Then choose the actions here and mark them done with NAIT's reference.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] space-y-4 overflow-y-auto">
            {exported?.groups.map((g, n) => (
              <Card key={g.key}>
                <CardContent className="space-y-2 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-medium">{g.title}</div>
                    {g.rfids.length > 0 && (
                      <Button size="sm" asChild>
                        <a href={`/api/nait/exports/${exported.batchId}?format=csv&group=${n + 1}`} download={g.fileName}>
                          <Download className="mr-1 h-4 w-4" /> {g.fileName} ({g.rfids.length})
                        </a>
                      </Button>
                    )}
                  </div>
                  <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-sm">
                    {g.form.map(f => (
                      <div key={f.label} className="contents">
                        <dt className="text-muted-foreground">{f.label}</dt>
                        <dd>{f.value ?? <span className="text-amber-600">choose in NAIT</span>}</dd>
                      </div>
                    ))}
                  </dl>
                  {g.noRfid.length > 0 && (
                    <p className="text-sm text-amber-600">
                      Not in the file (no 15-digit RFID number): {g.noRfid.map(x => x.animal).join(", ")}. Enter these in NAIT by hand.
                    </p>
                  )}
                </CardContent>
              </Card>
            ))}
            {!!exported?.deaths?.length && (
              <p className="text-sm text-muted-foreground">
                Deaths to declare in NAIT itself: {exported.deaths.map(d => `${d.animal} (${nzDate(d.eventDate)})`).join(", ")}.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setExported(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Done in NAIT */}
      <Dialog open={sentOpen} onOpenChange={setSentOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark {chosen.length} done in NAIT</DialogTitle>
            <DialogDescription>Only once NAIT has accepted them. Enter the reference NAIT gave you.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="nait-confirmation">NAIT's reference</Label>
              <Input id="nait-confirmation" value={confirmation} maxLength={200} onChange={e => setConfirmation(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="nait-sent-on">Done in NAIT on</Label>
              <Input id="nait-sent-on" type="date" className="w-44" value={sentOn} max={view.today} onChange={e => setSentOn(e.target.value)} />
              <p className="text-xs text-muted-foreground">Leave blank for today.</p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSentOpen(false)}>Cancel</Button>
            <Button disabled={!confirmation.trim() || sentMutation.isPending} onClick={() => sentMutation.mutate()}>Mark done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Who's responsible */}
      <Dialog open={responsibleOpen} onOpenChange={setResponsibleOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Who's responsible for {chosen.length}</DialogTitle>
            <DialogDescription>They and the owners are alerted if these pass their deadline.</DialogDescription>
          </DialogHeader>
          <Select value={responsibleId} onValueChange={setResponsibleId}>
            <SelectTrigger aria-label="Person responsible"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Owners only</SelectItem>
              {view.people.map(p => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResponsibleOpen(false)}>Cancel</Button>
            <Button disabled={responsibleMutation.isPending} onClick={() => responsibleMutation.mutate()}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
