// A scan box for any form that picks animals (build guide A1): treatments, weighing, drafting, NAIT
// registration. Each tag read is matched to the register and handed to the form; a tag that isn't in
// the register is offered for registering instead.
import { useLocation } from "wouter";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { animalEvents, type PickedAnimal } from "@/lib/animal-events";
import { TagScanInput } from "./TagScanInput";
import { BluetoothReaderButton } from "./BluetoothReader";
import { registerTagHref } from "./UnknownTag";

export function ScanToAdd({ onAnimal, label = "Scan tags", id, includeGone, className }: {
  onAnimal: (animal: PickedAnimal) => void;
  label?: string;
  id?: string;
  // Find animals that have left too (e.g. looking one up), not only those on the farm
  includeGone?: boolean;
  className?: string;
}) {
  const [, navigate] = useLocation();
  const take = async (tag: string) => {
    try {
      const r = await animalEvents.resolve({ numbers: [tag], includeGone });
      if (r.animals.length === 1) { onAnimal(r.animals[0]); return; }
      if (r.ambiguous.length) { toast.warning(`${tag} matches more than one animal: ${r.ambiguous[0].animals.join(", ")}`); return; }
      toast.warning(`${tag} isn't in the register`, {
        action: { label: "Register it", onClick: () => navigate(registerTagHref(tag)) },
        duration: 8000,
      });
    } catch (e: any) {
      toast.error(e.message ?? "Couldn't look the tag up");
    }
  };
  const inputId = id ?? "scan-to-add";
  return (
    <div className={className}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <Label htmlFor={inputId}>{label}</Label>
        <BluetoothReaderButton onTag={take} />
      </div>
      <TagScanInput id={inputId} onScan={take} />
    </div>
  );
}
