import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Camera, GraduationCap, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { JOB_CATEGORIES, jobCategoryLabel } from "@shared/safety";
import {
  COMPETENCIES_KEY, TRAINING_KEY, TRAINING_STATE_CLASS, TRAINING_STATE_LABEL, safetyApi, type Competency, type TrainingRecord,
} from "@/lib/safety-people";
import { localDay, shortDay } from "@/lib/land";

const selectClass = "h-9 w-full rounded-md border bg-background px-2 text-sm";
export interface Person { id: string; name: string; role?: string }

/** People on the farm (the job board's list) */
export function usePeople() {
  return useQuery({ queryKey: ["/api/jobs/users"], queryFn: () => safetyApi<Person[]>("/api/jobs/users"), staleTime: 60_000 });
}

// Training (build guide S1): the farm's own competency list, and each person's training records
// with a photo of the certificate. A record tied to a competency gives it until it expires.
export function TrainingTab({ canManage }: { canManage: boolean }) {
  return (
    <div className="space-y-6">
      <Competencies canManage={canManage} />
      <TrainingRecords canManage={canManage} />
    </div>
  );
}

function Competencies({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const { data: list = [] } = useQuery({ queryKey: COMPETENCIES_KEY, queryFn: () => safetyApi<Competency[]>("/api/safety/competencies") });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: COMPETENCIES_KEY });

  const addExamples = async () => {
    try {
      const added = await safetyApi<unknown[]>("/api/safety/competencies/examples", { method: "POST" });
      toast.success(added.length ? `Added ${added.length}. Rename or change them to suit the farm.` : "The farm already has these");
      refresh();
    } catch (e: any) { toast.error(e.message); }
  };
  const archive = async (c: Competency) => {
    if (!confirm(`Take ${c.name} off the list? Training records keep it.`)) return;
    try {
      await safetyApi(`/api/safety/competencies/${c.id}`, { method: "PATCH", json: { archived: true } });
      refresh();
    } catch (e: any) { toast.error(e.message); }
  };

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h2 className="text-lg font-semibold">Competencies</h2>
          <p className="text-sm text-muted-foreground">The farm's own list. A job can need one; giving it to someone without a current one warns.</p>
        </div>
        {canManage && !adding && <Button size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4 mr-1" />Add competency</Button>}
      </div>
      {adding && <CompetencyForm onDone={() => { setAdding(false); refresh(); }} />}
      {list.length === 0 && !adding ? (
        <div className="text-sm text-muted-foreground py-4 text-center space-y-2">
          <p>No competencies yet.</p>
          {canManage && <Button size="sm" variant="outline" onClick={addExamples}>Start with quad bike, chainsaw, agrichemicals and tractor</Button>}
        </div>
      ) : (
        <div className="divide-y">
          {list.map(c => editing === c.id ? (
            <CompetencyForm key={c.id} competency={c} onDone={() => { setEditing(null); refresh(); }} />
          ) : (
            <div key={c.id} className="py-2 flex flex-wrap items-center gap-2">
              <div className="flex-1 min-w-[12rem]">
                <p className="font-medium">{c.name}</p>
                {c.jobCategories.length > 0 && (
                  <p className="text-xs text-muted-foreground">Needed for {c.jobCategories.map(jobCategoryLabel).join(", ").toLowerCase()} jobs</p>
                )}
                {c.description && <p className="text-xs text-muted-foreground">{c.description}</p>}
              </div>
              <Badge className={TRAINING_STATE_CLASS.current}>{c.current} current</Badge>
              {c.expiring > 0 && <Badge className={TRAINING_STATE_CLASS.expiring}>{c.expiring} expiring</Badge>}
              {c.expired > 0 && <Badge className={TRAINING_STATE_CLASS.expired}>{c.expired} expired</Badge>}
              {canManage && (
                <>
                  <Button size="icon" variant="ghost" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c.id)}><Pencil className="h-4 w-4" /></Button>
                  <Button size="icon" variant="ghost" aria-label={`Take ${c.name} off the list`} onClick={() => archive(c)}><Archive className="h-4 w-4" /></Button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function CompetencyForm({ competency, onDone }: { competency?: Competency; onDone: () => void }) {
  const [name, setName] = useState(competency?.name ?? "");
  const [description, setDescription] = useState(competency?.description ?? "");
  const [categories, setCategories] = useState<string[]>(competency?.jobCategories ?? []);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!name.trim()) return toast.error("Give the competency a name");
    setSaving(true);
    try {
      const json = { name: name.trim(), description: description.trim() || null, jobCategories: categories };
      await safetyApi(competency ? `/api/safety/competencies/${competency.id}` : "/api/safety/competencies",
        { method: competency ? "PATCH" : "POST", json });
      onDone();
    } catch (e: any) { toast.error(e.message); } finally { setSaving(false); }
  };
  return (
    <div className="rounded-md border p-3 my-2 space-y-2 bg-muted/30">
      <div className="grid sm:grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor="competency-name">Name</Label>
          <Input id="competency-name" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Quad bike" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="competency-description">Notes (optional)</Label>
          <Input id="competency-description" value={description} onChange={e => setDescription(e.target.value)} />
        </div>
      </div>
      <fieldset>
        <legend className="text-sm font-medium mb-1">Jobs that always need it (optional)</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {JOB_CATEGORIES.map(c => (
            <label key={c.key} className="text-sm flex items-center gap-1.5">
              <input type="checkbox" checked={categories.includes(c.key)}
                onChange={e => setCategories(e.target.checked ? [...categories, c.key] : categories.filter(k => k !== c.key))} />
              {c.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex gap-2 justify-end">
        <Button size="sm" variant="outline" onClick={onDone}><X className="h-4 w-4 mr-1" />Cancel</Button>
        <Button size="sm" onClick={save} disabled={saving}><Save className="h-4 w-4 mr-1" />{saving ? "Saving…" : "Save"}</Button>
      </div>
    </div>
  );
}

function TrainingRecords({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const { data: records = [] } = useQuery({ queryKey: TRAINING_KEY, queryFn: () => safetyApi<TrainingRecord[]>("/api/safety/training") });
  const { data: people = [] } = usePeople();
  const [person, setPerson] = useState("");
  const [adding, setAdding] = useState(false);
  const photoFor = useRef<string | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: TRAINING_KEY });
    qc.invalidateQueries({ queryKey: COMPETENCIES_KEY });
  };
  const shown = person ? records.filter(r => r.userId === person) : records;

  const addPhoto = async (files: FileList | null) => {
    const id = photoFor.current;
    if (!id || !files?.length) return;
    const form = new FormData();
    Array.from(files).forEach(f => form.append("files", f));
    try {
      const res = await fetch(`/api/safety/training/${id}/files`, { method: "POST", credentials: "include", body: form });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? "Couldn't add the certificate");
      toast.success("Certificate added");
      refresh();
    } catch (e: any) { toast.error(e.message); } finally {
      if (photoInput.current) photoInput.current.value = "";
    }
  };
  const remove = async (r: TrainingRecord) => {
    if (!confirm(`Delete ${r.personName}'s ${r.course} record and its certificate?`)) return;
    try {
      await safetyApi(`/api/safety/training/${r.id}`, { method: "DELETE" });
      refresh();
    } catch (e: any) { toast.error(e.message); }
  };

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h2 className="text-lg font-semibold">Training records</h2>
          <p className="text-sm text-muted-foreground">{canManage ? "Course, provider, date, expiry and a photo of the certificate." : "Your training on this farm."}</p>
        </div>
        <div className="flex gap-2">
          {canManage && (
            <select aria-label="Show training for" className={`${selectClass} w-48`} value={person} onChange={e => setPerson(e.target.value)}>
              <option value="">Everyone</option>
              {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
          {canManage && !adding && <Button size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4 mr-1" />Add training</Button>}
        </div>
      </div>
      {adding && <TrainingForm people={people} defaultPerson={person} onDone={() => { setAdding(false); refresh(); }} />}
      <input ref={photoInput} type="file" accept="image/*,application/pdf" capture="environment" className="hidden"
        aria-label="Certificate photo" onChange={e => addPhoto(e.target.files)} />
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground py-4 text-center"><GraduationCap className="h-8 w-8 mx-auto mb-2 opacity-40" />No training recorded yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground border-b">
                <th className="py-2 pr-2">Person</th><th className="pr-2">Course</th><th className="pr-2">Provider</th><th className="pr-2">Done</th>
                <th className="pr-2">Expires</th><th className="pr-2">Competency</th><th className="pr-2">Certificate</th>{canManage && <th />}
              </tr>
            </thead>
            <tbody>
              {shown.map(r => (
                <tr key={r.id} className="border-b last:border-0 align-top">
                  <td className="py-2 pr-2 font-medium">{r.personName}</td>
                  <td className="pr-2">{r.course}{r.certificateNumber && <span className="block text-xs text-muted-foreground">No. {r.certificateNumber}</span>}</td>
                  <td className="pr-2">{r.provider ?? "—"}</td>
                  <td className="pr-2 whitespace-nowrap">{shortDay(r.completedOn)}</td>
                  <td className="pr-2 whitespace-nowrap">
                    {r.expiresOn ? shortDay(r.expiresOn) : "No expiry"}
                    <Badge className={`ml-1 ${TRAINING_STATE_CLASS[r.state]}`}>{TRAINING_STATE_LABEL[r.state]}</Badge>
                  </td>
                  <td className="pr-2">{r.competencyName ?? "—"}</td>
                  <td className="pr-2">
                    {r.files.map(f => (
                      <a key={f.id} href={f.url} target="_blank" rel="noreferrer" className="block text-primary underline truncate max-w-[10rem]">{f.fileName}</a>
                    ))}
                    {canManage && (
                      <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => { photoFor.current = r.id; photoInput.current?.click(); }}>
                        <Camera className="h-4 w-4 mr-1" />{r.files.length ? "Add" : "Photo"}
                      </Button>
                    )}
                  </td>
                  {canManage && (
                    <td><Button size="icon" variant="ghost" aria-label={`Delete ${r.course} for ${r.personName}`} onClick={() => remove(r)}><Trash2 className="h-4 w-4" /></Button></td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function TrainingForm({ people, defaultPerson, onDone }: { people: Person[]; defaultPerson: string; onDone: () => void }) {
  const { data: competencies = [] } = useQuery({ queryKey: COMPETENCIES_KEY, queryFn: () => safetyApi<Competency[]>("/api/safety/competencies") });
  const [form, setForm] = useState({
    userId: defaultPerson, course: "", provider: "", completedOn: localDay(), expiresOn: "", competencyId: "", certificateNumber: "",
  });
  const [photos, setPhotos] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof form, v: string) => setForm(f => ({ ...f, [k]: v }));

  const save = async () => {
    if (!form.userId) return toast.error("Pick the person");
    if (!form.course.trim()) return toast.error("Give the course or training a name");
    setSaving(true);
    try {
      const data = {
        userId: form.userId, course: form.course.trim(), provider: form.provider.trim() || null, completedOn: form.completedOn,
        expiresOn: form.expiresOn || null, competencyId: form.competencyId || null, certificateNumber: form.certificateNumber.trim() || null,
      };
      const body = new FormData();
      body.append("data", JSON.stringify(data));
      photos.forEach(f => body.append("files", f));
      const res = await fetch("/api/safety/training", { method: "POST", credentials: "include", body });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? "Couldn't save the training");
      toast.success("Training saved");
      onDone();
    } catch (e: any) { toast.error(e.message); } finally { setSaving(false); }
  };

  return (
    <div className="rounded-md border p-3 mb-3 space-y-2 bg-muted/30">
      <div className="grid sm:grid-cols-3 gap-2">
        <div className="space-y-1">
          <Label htmlFor="training-person">Person</Label>
          <select id="training-person" className={selectClass} value={form.userId} onChange={e => set("userId", e.target.value)}>
            <option value="">Pick…</option>
            {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="training-course">Course</Label>
          <Input id="training-course" value={form.course} onChange={e => set("course", e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="training-provider">Provider</Label>
          <Input id="training-provider" value={form.provider} onChange={e => set("provider", e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="training-date">Date done</Label>
          <Input id="training-date" type="date" value={form.completedOn} onChange={e => set("completedOn", e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="training-expiry">Expires (blank if it doesn't)</Label>
          <Input id="training-expiry" type="date" min={form.completedOn} value={form.expiresOn} onChange={e => set("expiresOn", e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="training-competency">Gives the competency</Label>
          <select id="training-competency" className={selectClass} value={form.competencyId} onChange={e => set("competencyId", e.target.value)}>
            <option value="">None</option>
            {competencies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="training-number">Certificate number (optional)</Label>
          <Input id="training-number" value={form.certificateNumber} onChange={e => set("certificateNumber", e.target.value)} />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="training-photo">Photo of the certificate</Label>
          <Input id="training-photo" type="file" accept="image/*,application/pdf" capture="environment" multiple
            onChange={e => setPhotos(Array.from(e.target.files ?? []))} />
        </div>
      </div>
      <div className="flex gap-2 justify-end">
        <Button size="sm" variant="outline" onClick={onDone}><X className="h-4 w-4 mr-1" />Cancel</Button>
        <Button size="sm" onClick={save} disabled={saving}><Save className="h-4 w-4 mr-1" />{saving ? "Saving…" : "Save training"}</Button>
      </div>
    </div>
  );
}
