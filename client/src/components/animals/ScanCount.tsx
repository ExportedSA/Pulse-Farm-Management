// Counting by scanning (build guide A1): each tag read is matched to the register and counted once.
// Tags that aren't in the register are listed apart, not counted, with an offer to register them.
// A stocktake counts one class, so animals of another class are shown but left out of the count.
import { useEffect, useRef, useState } from "react";
import { animalEvents, type PickedAnimal } from "@/lib/animal-events";
import { TagScanInput, type TagScanHandle } from "./TagScanInput";
import { RegisterTagLink } from "./UnknownTag";
import { BluetoothReaderButton } from "./BluetoothReader";

export interface ScanTally { counted: PickedAnimal[]; inClass: number; unknown: string[] }

export function ScanCount({ stockClass, onChange }: {
  stockClass: string;
  onChange: (tally: ScanTally) => void;
}) {
  const [counted, setCounted] = useState<PickedAnimal[]>([]);
  const [unknown, setUnknown] = useState<string[]>([]);
  const [last, setLast] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const scan = useRef<TagScanHandle>(null);
  // Tags already read, so a cow read twice at the race isn't looked up or counted again
  const seen = useRef(new Set<string>());

  const inClass = counted.filter(a => a.stockClass === stockClass).length;
  useEffect(() => { onChange({ counted, inClass, unknown }); }, [counted, inClass, unknown]); // eslint-disable-line react-hooks/exhaustive-deps

  const take = async (raw: string) => {
    const tag = raw.replace(/\s+/g, "").toUpperCase();
    if (seen.current.has(tag)) { setLast({ tone: "warn", text: `${raw} already counted` }); return; }
    seen.current.add(tag);
    try {
      const r = await animalEvents.resolve({ numbers: [raw] });
      const a = r.animals[0];
      if (a) {
        // Its other tag may have been read already (a visual tag typed, then the EID scanned)
        setCounted(prev => prev.some(p => p.id === a.id) ? prev : [...prev, a]);
        setLast(a.stockClass === stockClass
          ? { tone: "ok", text: `${a.label} counted` }
          : { tone: "warn", text: `${a.label} is ${a.stockClass}: not in this count` });
      } else if (r.ambiguous.length) {
        seen.current.delete(tag);
        setLast({ tone: "warn", text: `${raw} matches more than one animal (${r.ambiguous[0].animals.join(", ")})` });
      } else {
        setUnknown(prev => prev.includes(raw) ? prev : [...prev, raw]);
        setLast({ tone: "warn", text: `${raw} isn't in the register` });
      }
    } catch (e: any) {
      seen.current.delete(tag);
      setLast({ tone: "warn", text: e.message ?? "Couldn't look the tag up" });
    }
  };

  const others = Object.entries(counted.filter(a => a.stockClass !== stockClass)
    .reduce<Record<string, number>>((m, a) => ({ ...m, [a.stockClass ?? "Unclassified"]: (m[a.stockClass ?? "Unclassified"] ?? 0) + 1 }), {}));

  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">Count by scanning</p>
        <BluetoothReaderButton onTag={take} />
      </div>
      <TagScanInput ref={scan} autoFocus onScan={take} aria-label="Scan tags to count" />
      <p className="text-xs text-muted-foreground">A reader that types into this box works on any phone or computer. Each animal is counted once.</p>
      {last && <p role="status" className={last.tone === "ok" ? "text-sm text-emerald-700 dark:text-emerald-400" : "text-sm text-amber-700 dark:text-amber-400"}>{last.text}</p>}
      <p className="text-sm" data-testid="scan-count">
        <span className="text-2xl font-semibold tabular-nums">{inClass}</span> {stockClass} counted
        {counted.length !== inClass && <span className="text-muted-foreground"> ({counted.length} scanned in all)</span>}
      </p>
      {others.length > 0 && (
        <p className="text-xs text-muted-foreground">Also scanned, not in this count: {others.map(([c, n]) => `${n} ${c}`).join(", ")}</p>
      )}
      {unknown.length > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm dark:bg-amber-950/30" data-testid="scan-unknown">
          <p className="font-medium">Not in the register ({unknown.length}): not counted</p>
          <ul className="mt-1 space-y-1">
            {unknown.map(t => (
              <li key={t} className="flex items-center justify-between gap-2">
                <span className="font-mono">{t}</span>
                <RegisterTagLink tag={t} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
