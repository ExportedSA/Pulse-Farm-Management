// Choosing the animals for an event: a whole group, cow numbers typed in, or tags scanned one by
// one. Numbers and tags are matched to the farm's animals by the server; anything it can't match is
// listed, not guessed.
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { animalEvents, type PickedAnimal } from "@/lib/animal-events";
import { TagScanInput, type TagScanHandle } from "./TagScanInput";
import { BluetoothReaderButton } from "./BluetoothReader";
import { RegisterTagLink } from "./UnknownTag";

export function AnimalPicker({ value, onChange, unknownAction }: {
  value: PickedAnimal[];
  // A state setter: scans arrive faster than the page redraws, so each adds to the latest list
  onChange: React.Dispatch<React.SetStateAction<PickedAnimal[]>>;
  // What to offer for a tag that isn't in the register (by default, registering it)
  unknownAction?: (tag: string) => React.ReactNode;
}) {
  const offer = unknownAction ?? ((tag: string) => <RegisterTagLink tag={tag} />);
  const { data: groups = [] } = useQuery<{ id: string; name: string; isMob?: boolean }[]>({ queryKey: ["/api/groups"] });
  const [numbers, setNumbers] = useState("");
  const [notFound, setNotFound] = useState<string[]>([]);
  const [ambiguous, setAmbiguous] = useState<{ typed: string; animals: string[] }[]>([]);
  const [busy, setBusy] = useState(false);
  const scan = useRef<TagScanHandle>(null);

  const add = async (b: { groupId?: string; numbers?: string[] }) => {
    setBusy(true);
    try {
      const r = await animalEvents.resolve(b);
      onChange(prev => {
        const have = new Set(prev.map(a => a.id));
        const fresh = r.animals.filter(a => !have.has(a.id));
        return fresh.length ? [...prev, ...fresh] : prev;
      });
      if (r.animals.length && r.animals.every(a => value.some(v => v.id === a.id))) toast("Already in the list");
      setNotFound(prev => Array.from(new Set([...prev.filter(n => !r.animals.some(a => [a.visualId, a.eid, a.lifetimeId].includes(n))), ...r.notFound])));
      setAmbiguous(r.ambiguous);
      return r;
    } catch (e: any) {
      toast.error(e.message ?? "Couldn't find the animals");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="pick-scan">Scan tags</Label>
            <BluetoothReaderButton onTag={tag => add({ numbers: [tag] })} />
          </div>
          <TagScanInput ref={scan} id="pick-scan" onScan={tag => add({ numbers: [tag] })} />
          <p className="text-xs text-muted-foreground">A reader that types into this box works on any phone or computer.</p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="pick-group">Add a group</Label>
          <select id="pick-group" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value="" disabled={busy}
            onChange={e => e.target.value && add({ groupId: e.target.value })}>
            <option value="">Choose a group or mob…</option>
            {groups.map(g => <option key={g.id} value={g.id}>{g.name}{g.isMob ? " (mob)" : ""}</option>)}
          </select>
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="pick-numbers">Or type cow numbers or tags</Label>
        <div className="flex gap-2">
          <Textarea id="pick-numbers" rows={2} value={numbers} onChange={e => setNumbers(e.target.value)} placeholder="e.g. 101 102 115, separated by spaces, commas or new lines" />
          <Button type="button" variant="outline" disabled={busy || !numbers.trim()} onClick={async () => {
            const list = numbers.split(/[\s,;]+/).map(n => n.trim()).filter(Boolean);
            const r = await add({ numbers: list });
            if (r) setNumbers([...r.notFound, ...r.ambiguous.map(a => a.typed)].join(" "));
          }}>Add</Button>
        </div>
      </div>

      {notFound.length > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm dark:bg-amber-950/30" role="status">
          <p className="font-medium">Not in the register ({notFound.length})</p>
          <ul className="mt-1 space-y-1">
            {notFound.map(n => (
              <li key={n} className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono">{n}</span>
                <span className="flex gap-1">
                  {offer(n)}
                  <Button size="sm" variant="ghost" className="h-7" onClick={() => setNotFound(prev => prev.filter(x => x !== n))}>Dismiss</Button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {ambiguous.length > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm dark:bg-amber-950/30">
          {ambiguous.map(a => <p key={a.typed}><span className="font-mono">{a.typed}</span> matches more than one animal ({a.animals.join(", ")}): scan its tag instead.</p>)}
        </div>
      )}

      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium">{value.length} animal{value.length === 1 ? "" : "s"} chosen</p>
          {value.length > 0 && <Button size="sm" variant="ghost" onClick={() => onChange([])}>Clear</Button>}
        </div>
        {value.length > 0 && (
          <ul className="flex flex-wrap gap-1">
            {value.map(a => (
              <li key={a.id} className="flex items-center gap-1 rounded-full border px-2 py-0.5 text-sm">
                <span className="font-mono">{a.label}</span>
                {a.status !== "active" && <span className="text-xs text-muted-foreground">({a.status})</span>}
                <button aria-label={`Remove ${a.label}`} onClick={() => onChange(prev => prev.filter(x => x.id !== a.id))}><X className="h-3 w-3" /></button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
