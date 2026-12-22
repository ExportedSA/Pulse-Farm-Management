// Animals in and out (build guide A2): one form for each event (a sale, purchase, death, transfer
// or trip to the works). One save updates the register, writes the stock movement for the season
// tally and queues a NAIT action per animal with the other party's NAIT number. Saving the same
// event again changes nothing.
import { useState } from "react";
import { Link } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowDownToLine, ArrowUpFromLine, CheckCircle2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useFarm } from "@/lib/farm-context";
import { STOCK_CLASSES } from "@shared/stock";
import { AnimalPicker } from "@/components/animals/AnimalPicker";
import { TagScanInput } from "@/components/animals/TagScanInput";
import { DEATH_CAUSES, EVENT_KINDS, animalEvents, type ArrivingAnimal, type EventKind, type EventResult, type PickedAnimal } from "@/lib/animal-events";

const today = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
};
const blankRow = (eid = ""): ArrivingAnimal => ({ key: crypto.randomUUID(), eid, lifetimeId: "", visualId: "", sex: "", dateOfBirth: "", stockClass: "" });

export default function AnimalEventsPage() {
  const { currentFarm } = useFarm();
  const queryClient = useQueryClient();
  const role = currentFarm?.role;
  const isManager = role === "owner" || role === "manager";
  const [kind, setKind] = useState<EventKind>("sale");
  const def = EVENT_KINDS.find(k => k.key === kind)!;
  const [date, setDate] = useState(today());
  const [party, setParty] = useState("");
  const [nait, setNait] = useState("");
  const [asd, setAsd] = useState("");
  const [cause, setCause] = useState("");
  const [causeDetails, setCauseDetails] = useState("");
  const [notes, setNotes] = useState("");
  const [picked, setPicked] = useState<PickedAnimal[]>([]);
  const [arriving, setArriving] = useState<ArrivingAnimal[]>([]);
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [done, setDone] = useState<(EventResult & { label: string; party: string }) | null>(null);

  const canRecord = kind === "death" ? isManager || role === "worker" : isManager;
  const head = def.direction === "out" ? picked.length : arriving.length;
  const setRow = (key: string, patch: Partial<ArrivingAnimal>) => setArriving(rows => rows.map(r => (r.key === key ? { ...r, ...patch } : r)));

  const reset = () => {
    setPicked([]); setArriving([]); setPhotos([]); setAsd(""); setNotes(""); setCause(""); setCauseDetails(""); setProblems([]);
  };

  const save = async () => {
    setProblems([]);
    const base = {
      kind, date, otherParty: party || null, otherPartyNait: nait || null, asdNumber: asd || null, notes: notes || null,
    };
    const label = `${def.label}: ${head} animal${head === 1 ? "" : "s"}${party ? ` (${party})` : ""}`;
    setBusy(true);
    try {
      const result = def.direction === "out"
        ? await animalEvents.departure({ ...base, animalIds: picked.map(a => a.id), cause: kind === "death" ? cause || null : null, causeDetails: causeDetails || null }, label)
        : await animalEvents.arrival({
          ...base,
          animals: arriving.map(r => ({
            eid: r.eid || null, lifetimeId: r.lifetimeId || null, visualId: r.visualId || null,
            sex: r.sex || null, dateOfBirth: r.dateOfBirth || null, stockClass: r.stockClass || null,
          })),
        }, label);
      if (photos.length && result.movementId) {
        try { await animalEvents.asdPhoto(result.movementId, photos); } catch (e: any) { if (!e?.queued) toast.error(`Saved, but the ASD photo didn't upload: ${e.message}`); }
      }
      setDone({ ...result, label: def.label, party });
      reset();
      queryClient.invalidateQueries({ queryKey: ["/api/stock-recon"] });
      queryClient.invalidateQueries({ queryKey: ["/api/animals"] });
    } catch (e: any) {
      if (e?.queued) {
        toast.success(e.message);
        reset();
      } else {
        toast.error(e.message ?? "Couldn't save");
        const details = Array.isArray(e?.details) ? e.details : [];
        setProblems(details.map((d: any) => d.row ? `Row ${d.row}: ${d.problem}${d.animal ? ` (${d.animal})` : ""}` : d.animal ? `${d.animal}: ${d.how ? `${d.how} on ${d.left}` : d.problem}` : d.message ?? JSON.stringify(d)));
      }
    } finally {
      setBusy(false);
    }
  };

  const missing = !canRecord ? "Only owners and managers can record this"
    : head === 0 ? (def.direction === "out" ? "Choose the animals" : "Add the animals")
    : def.naitParty && !nait.trim() ? `Add the ${def.naitParty.charAt(0).toLowerCase()}${def.naitParty.slice(1)}`
    : kind === "death" && !cause ? "Choose the cause"
    : null;

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6">
      <div className="rounded-lg border bg-card p-4">
        <h1 className="text-2xl font-semibold">Animals in and out</h1>
        <p className="text-sm text-muted-foreground">
          One save updates the register, the stock tally for the season and the NAIT queue. Saving the same event again doesn't count anything twice.
        </p>
      </div>

      {done && (
        <div className="rounded-lg border border-green-300 bg-green-50 p-3 text-sm dark:bg-green-950/30" role="status">
          <p className="flex items-center gap-2 font-medium"><CheckCircle2 className="h-4 w-4 text-green-700" />
            {done.label}: {done.recorded} animal{done.recorded === 1 ? "" : "s"} recorded{done.party ? ` (${done.party})` : ""}{done.alreadyRecorded ? `, ${done.alreadyRecorded} already recorded before` : ""}.
          </p>
          <ul className="mt-1 list-disc pl-6">
            <li>Register updated{done.recorded ? "" : " (no change)"}.</li>
            <li>Stock movement {done.movementId ? "recorded" : "already recorded"} for the season tally. <Link className="underline" href="/app/stock-reconciliation">Stock reconciliation</Link></li>
            <li>{done.naitQueued} NAIT action{done.naitQueued === 1 ? "" : "s"} queued, waiting to send. Pulse can't send to NAIT itself yet. <Link className="underline" href="/app/nait">NAIT</Link></li>
          </ul>
          <Button size="sm" variant="ghost" className="mt-1" onClick={() => setDone(null)}>Record another</Button>
        </div>
      )}

      <section className="space-y-4 rounded-lg border bg-card p-4">
      <div className="space-y-2">
        <p className="text-sm font-medium">What happened?</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {(["out", "in"] as const).map(dir => (
            <div key={dir} className="space-y-1">
              <p className="flex items-center gap-1 text-xs uppercase tracking-wide text-muted-foreground">
                {dir === "out" ? <><ArrowUpFromLine className="h-3 w-3" />Leaving</> : <><ArrowDownToLine className="h-3 w-3" />Arriving</>}
              </p>
              {EVENT_KINDS.filter(k => k.direction === dir).map(k => (
                <button key={k.key} type="button" onClick={() => { setKind(k.key); setProblems([]); }}
                  className={cn("block w-full rounded-md border px-3 py-2 text-left text-sm", kind === k.key ? "border-pulse-forest bg-pulse-forest/10 font-medium" : "hover:bg-muted")}
                  aria-pressed={kind === k.key}>{k.label}</button>
              ))}
            </div>
          ))}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="ev-date">Date</Label>
          <Input id="ev-date" type="date" value={date} max={today()} onChange={e => setDate(e.target.value)} />
        </div>
        {def.party && (
          <div className="space-y-1">
            <Label htmlFor="ev-party">{def.party}</Label>
            <Input id="ev-party" value={party} onChange={e => setParty(e.target.value)} />
          </div>
        )}
        {def.naitParty && (
          <div className="space-y-1">
            <Label htmlFor="ev-nait">{def.naitParty}</Label>
            <Input id="ev-nait" value={nait} onChange={e => setNait(e.target.value)} inputMode="numeric" />
            <p className="text-xs text-muted-foreground">The NAIT movement needs it.</p>
          </div>
        )}
        {kind !== "death" && (
          <div className="space-y-1">
            <Label htmlFor="ev-asd">ASD number</Label>
            <Input id="ev-asd" value={asd} onChange={e => setAsd(e.target.value)} />
          </div>
        )}
        {kind === "death" && (
          <>
            <div className="space-y-1">
              <Label htmlFor="ev-cause">Cause</Label>
              <select id="ev-cause" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={cause} onChange={e => setCause(e.target.value)}>
                <option value="">Choose…</option>
                {DEATH_CAUSES.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="ev-cause-details">What happened (optional)</Label>
              <Input id="ev-cause-details" value={causeDetails} onChange={e => setCauseDetails(e.target.value)} />
            </div>
          </>
        )}
      </div>

      <div className="rounded-md border p-3">
        {def.direction === "out" ? (
          <AnimalPicker value={picked} onChange={setPicked} />
        ) : (
          <div className="space-y-2">
            <div className="space-y-1">
              <Label htmlFor="arrive-scan">Scan each animal's tag</Label>
              <TagScanInput id="arrive-scan" onScan={tag => setArriving(rows => (rows.some(r => r.eid === tag) ? rows : [...rows, blankRow(tag)]))} />
            </div>
            {arriving.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-xs text-muted-foreground">
                    <th className="p-1 font-normal">EID</th><th className="p-1 font-normal">NAIT tag</th><th className="p-1 font-normal">Cow number</th>
                    <th className="p-1 font-normal">Sex</th><th className="p-1 font-normal">Born</th><th className="p-1 font-normal">Class</th><th />
                  </tr></thead>
                  <tbody>
                    {arriving.map((r, i) => (
                      <tr key={r.key} className="border-t">
                        <td className="p-1"><Input aria-label={`EID, row ${i + 1}`} className="h-8 font-mono" value={r.eid} onChange={e => setRow(r.key, { eid: e.target.value })} /></td>
                        <td className="p-1"><Input aria-label={`NAIT tag, row ${i + 1}`} className="h-8 font-mono" value={r.lifetimeId} onChange={e => setRow(r.key, { lifetimeId: e.target.value })} /></td>
                        <td className="p-1"><Input aria-label={`Cow number, row ${i + 1}`} className="h-8 w-20" value={r.visualId} onChange={e => setRow(r.key, { visualId: e.target.value })} /></td>
                        <td className="p-1">
                          <select aria-label={`Sex, row ${i + 1}`} className="h-8 rounded-md border bg-background px-1" value={r.sex} onChange={e => setRow(r.key, { sex: e.target.value as ArrivingAnimal["sex"] })}>
                            <option value="" /><option value="female">F</option><option value="male">M</option>
                          </select>
                        </td>
                        <td className="p-1"><Input aria-label={`Date of birth, row ${i + 1}`} type="date" className="h-8" value={r.dateOfBirth} onChange={e => setRow(r.key, { dateOfBirth: e.target.value })} /></td>
                        <td className="p-1">
                          <select aria-label={`Class, row ${i + 1}`} className="h-8 max-w-[11rem] rounded-md border bg-background px-1" value={r.stockClass} onChange={e => setRow(r.key, { stockClass: e.target.value })}>
                            <option value="">From sex and age</option>
                            {STOCK_CLASSES.map(c => <option key={c} value={c}>{c}</option>)}
                          </select>
                        </td>
                        <td className="p-1"><Button size="sm" variant="ghost" aria-label={`Remove row ${i + 1}`} onClick={() => setArriving(rows => rows.filter(x => x.key !== r.key))}><Trash2 className="h-4 w-4" /></Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <Button size="sm" variant="outline" onClick={() => setArriving(rows => [...rows, blankRow()])}><Plus className="h-4 w-4 mr-1" />Add an animal by hand</Button>
            <p className="text-xs text-muted-foreground">Each animal needs a tag or cow number. Its class comes from its sex and date of birth, or set it.</p>
          </div>
        )}
      </div>

      {kind !== "death" && (
        <div className="space-y-1">
          <Label htmlFor="ev-photo">ASD photo (optional)</Label>
          <Input id="ev-photo" type="file" accept="image/*,application/pdf" capture="environment" multiple onChange={e => setPhotos(Array.from(e.target.files ?? []))} />
        </div>
      )}
      <div className="space-y-1">
        <Label htmlFor="ev-notes">Notes (optional)</Label>
        <Textarea id="ev-notes" rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
      </div>

      {problems.length > 0 && (
        <ul className="list-disc rounded-md border border-red-300 bg-red-50 p-2 pl-6 text-sm text-red-800 dark:bg-red-950/30 dark:text-red-200">
          {problems.map(p => <li key={p}>{p}</li>)}
        </ul>
      )}

      <div className="flex items-center gap-3">
        <Button className="bg-pulse-forest hover:bg-pulse-forest-dark" disabled={!!missing || busy} onClick={save}>
          Save: {def.label.toLowerCase()}, {head} animal{head === 1 ? "" : "s"}
        </Button>
        {missing && <span className="text-sm text-muted-foreground">{missing}</span>}
      </div>
      </section>
    </div>
  );
}
