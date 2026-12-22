import { useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardList, Plus, Save, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { HAZARDS_KEY, safety } from "@/lib/safety";
import { MEETINGS_KEY, safetyApi, type Meeting } from "@/lib/safety-people";
import { localDay, shortDay } from "@/lib/land";
import { usePeople, type Person } from "./TrainingTab";

const selectClass = "h-9 w-full rounded-md border bg-background px-2 text-sm";
interface ActionRow { title: string; assignedTo: string; dueDate: string }
const blankAction = (): ActionRow => ({ title: "", assignedTo: "", dueDate: "" });
const JOB_STATUS: Record<string, string> = { open: "To do", in_progress: "Under way", completed: "Done", cancelled: "Cancelled", blocked: "Blocked" };

// Safety meetings (build guide S1): who came, what was talked about, the hazards discussed, and
// actions, each made into a job on the board.
export function MeetingsTab({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const { data: meetings = [] } = useQuery({ queryKey: MEETINGS_KEY, queryFn: () => safetyApi<Meeting[]>("/api/safety/meetings") });
  const { data: people = [] } = usePeople();
  const [adding, setAdding] = useState(false);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: MEETINGS_KEY });
    qc.invalidateQueries({ queryKey: ["/api/jobs"] });
  };
  const remove = async (m: Meeting) => {
    if (!confirm(`Delete the meeting on ${shortDay(m.heldOn)}? Jobs made from its actions stay on the board.`)) return;
    try {
      await safetyApi(`/api/safety/meetings/${m.id}`, { method: "DELETE" });
      refresh();
    } catch (e: any) { toast.error(e.message); }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">Safety meetings</h2>
          <p className="text-sm text-muted-foreground">Each action becomes a job on the job board.</p>
        </div>
        {canManage && !adding && <Button size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4 mr-1" />Record a meeting</Button>}
      </div>
      {adding && <MeetingForm people={people} onDone={saved => { setAdding(false); if (saved) refresh(); }} />}
      {meetings.length === 0 && !adding ? (
        <Card className="p-6 text-center text-sm text-muted-foreground"><ClipboardList className="h-8 w-8 mx-auto mb-2 opacity-40" />No meetings recorded yet.</Card>
      ) : meetings.map(m => (
        <Card key={m.id} className="p-4 space-y-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-semibold">{shortDay(m.heldOn)}</p>
              <p className="text-sm text-muted-foreground">
                {[...m.attendees.map(a => a.name), ...(m.otherAttendees ? [m.otherAttendees] : [])].join(", ") || "No attendees recorded"}
              </p>
            </div>
            {canManage && <Button size="icon" variant="ghost" aria-label={`Delete the meeting on ${shortDay(m.heldOn)}`} onClick={() => remove(m)}><Trash2 className="h-4 w-4" /></Button>}
          </div>
          <p className="text-sm whitespace-pre-wrap">{m.topics}</p>
          {m.hazards.length > 0 && (
            <div className="flex flex-wrap gap-1 items-center text-sm"><span className="text-muted-foreground">Hazards discussed:</span>
              {m.hazards.map(h => <Badge key={h.id} variant="outline">{h.title}</Badge>)}
            </div>
          )}
          {m.notes && <p className="text-sm text-muted-foreground whitespace-pre-wrap">{m.notes}</p>}
          <div>
            <p className="text-sm font-medium">Actions</p>
            {m.actions.length === 0 ? <p className="text-sm text-muted-foreground">None</p> : (
              <ul className="text-sm space-y-0.5">
                {m.actions.map(a => (
                  <li key={a.id} className="flex flex-wrap gap-2 items-center">
                    <Link href={`/app/jobs?job=${a.id}`} className="text-primary underline">{a.title}</Link>
                    <Badge variant="outline">{JOB_STATUS[a.status] ?? a.status}</Badge>
                    {a.assignedToNames.length > 0 && <span className="text-muted-foreground">{a.assignedToNames.join(", ")}</span>}
                    {a.dueDate && <span className="text-muted-foreground">by {shortDay(a.dueDate)}</span>}
                  </li>
                ))}
              </ul>
            )}
            {canManage && <AddAction meetingId={m.id} people={people} onAdded={refresh} />}
          </div>
        </Card>
      ))}
    </div>
  );
}

function ActionFields({ row, people, onChange, index }: { row: ActionRow; people: Person[]; onChange: (r: ActionRow) => void; index: number }) {
  return (
    <div className="grid sm:grid-cols-[1fr_12rem_10rem] gap-2">
      <Input aria-label={`Action ${index + 1}`} placeholder="What needs doing" value={row.title} onChange={e => onChange({ ...row, title: e.target.value })} />
      <select aria-label={`Who does action ${index + 1}`} className={selectClass} value={row.assignedTo} onChange={e => onChange({ ...row, assignedTo: e.target.value })}>
        <option value="">Me</option>
        {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <Input aria-label={`Action ${index + 1} due`} type="date" value={row.dueDate} onChange={e => onChange({ ...row, dueDate: e.target.value })} />
    </div>
  );
}

const toAction = (r: ActionRow) => ({ title: r.title.trim(), assignedTo: r.assignedTo ? [r.assignedTo] : [], dueDate: r.dueDate || null });

function AddAction({ meetingId, people, onAdded }: { meetingId: string; people: Person[]; onAdded: () => void }) {
  const [row, setRow] = useState<ActionRow | null>(null);
  if (!row) return <Button size="sm" variant="ghost" className="mt-1 px-2" onClick={() => setRow(blankAction())}><Plus className="h-4 w-4 mr-1" />Add an action</Button>;
  const save = async () => {
    if (!row.title.trim()) return toast.error("Say what needs doing");
    try {
      await safetyApi(`/api/safety/meetings/${meetingId}/actions`, { method: "POST", json: toAction(row) });
      toast.success("Added to the job board");
      setRow(null);
      onAdded();
    } catch (e: any) { toast.error(e.message); }
  };
  return (
    <div className="mt-2 space-y-2">
      <ActionFields row={row} people={people} onChange={setRow} index={0} />
      <div className="flex gap-2 justify-end">
        <Button size="sm" variant="outline" onClick={() => setRow(null)}>Cancel</Button>
        <Button size="sm" onClick={save}>Add as a job</Button>
      </div>
    </div>
  );
}

function MeetingForm({ people, onDone }: { people: Person[]; onDone: (saved: boolean) => void }) {
  const { data: hazards = [] } = useQuery({ queryKey: [...HAZARDS_KEY, "all"], queryFn: () => safety.hazards(true) });
  const [heldOn, setHeldOn] = useState(localDay());
  const [attendees, setAttendees] = useState<string[]>([]);
  const [others, setOthers] = useState("");
  const [topics, setTopics] = useState("");
  const [notes, setNotes] = useState("");
  const [hazardIds, setHazardIds] = useState<string[]>([]);
  const [actions, setActions] = useState<ActionRow[]>([blankAction()]);
  const [saving, setSaving] = useState(false);
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter(x => x !== id));

  const save = async () => {
    if (!topics.trim()) return toast.error("Say what was talked about");
    setSaving(true);
    try {
      const made = await safetyApi<{ jobs: unknown[] }>("/api/safety/meetings", {
        method: "POST",
        json: {
          heldOn, topics: topics.trim(), notes: notes.trim() || null, attendeeIds: attendees, otherAttendees: others.trim() || null,
          hazardIds, actions: actions.filter(a => a.title.trim()).map(toAction),
        },
      });
      toast.success(made.jobs.length ? `Meeting saved. ${made.jobs.length} action${made.jobs.length === 1 ? " is" : "s are"} on the job board.` : "Meeting saved");
      onDone(true);
    } catch (e: any) { toast.error(e.message); } finally { setSaving(false); }
  };

  return (
    <Card className="p-4 space-y-3">
      <div className="grid sm:grid-cols-[10rem_1fr] gap-3">
        <div className="space-y-1">
          <Label htmlFor="meeting-date">Date</Label>
          <Input id="meeting-date" type="date" value={heldOn} onChange={e => setHeldOn(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="meeting-others">Others there (not on Pulse)</Label>
          <Input id="meeting-others" value={others} onChange={e => setOthers(e.target.value)} placeholder="Names, separated by commas" />
        </div>
      </div>
      <fieldset>
        <legend className="text-sm font-medium mb-1">Attendees</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {people.map(p => (
            <label key={p.id} className="text-sm flex items-center gap-1.5">
              <input type="checkbox" checked={attendees.includes(p.id)} onChange={e => setAttendees(toggle(attendees, p.id, e.target.checked))} />{p.name}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="space-y-1">
        <Label htmlFor="meeting-topics">Topics</Label>
        <Textarea id="meeting-topics" rows={3} value={topics} onChange={e => setTopics(e.target.value)} />
      </div>
      {hazards.length > 0 && (
        <fieldset>
          <legend className="text-sm font-medium mb-1">Hazards discussed</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1 max-h-40 overflow-y-auto">
            {hazards.map(h => (
              <label key={h.id} className="text-sm flex items-center gap-1.5">
                <input type="checkbox" checked={hazardIds.includes(h.id)} onChange={e => setHazardIds(toggle(hazardIds, h.id, e.target.checked))} />{h.title}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="space-y-1">
        <Label htmlFor="meeting-notes">Notes (optional)</Label>
        <Textarea id="meeting-notes" rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">Actions (each becomes a job)</p>
        {actions.map((a, i) => (
          <ActionFields key={i} index={i} row={a} people={people} onChange={r => setActions(actions.map((x, j) => (j === i ? r : x)))} />
        ))}
        <Button size="sm" variant="ghost" className="px-2" onClick={() => setActions([...actions, blankAction()])}><Plus className="h-4 w-4 mr-1" />Another action</Button>
      </div>
      <div className="flex gap-2 justify-end">
        <Button size="sm" variant="outline" onClick={() => onDone(false)}><X className="h-4 w-4 mr-1" />Cancel</Button>
        <Button size="sm" onClick={save} disabled={saving}><Save className="h-4 w-4 mr-1" />{saving ? "Saving…" : "Save meeting"}</Button>
      </div>
    </Card>
  );
}
