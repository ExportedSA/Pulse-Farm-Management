import { Siren } from "lucide-react";
import { useFarm } from "@/lib/farm-context";
import { EmergencyPlanPanel } from "@/components/safety/EmergencyPlanPanel";
import { lastPlanFarm } from "@/lib/emergency";
import { MySafetyPanel } from "@/components/safety/MySafetyPanel";

// The farm's emergency plan on its own page, so it's one tap from the menu and opens with no signal
export default function EmergencyPlanPage() {
  const { currentFarm } = useFarm();
  const canManage = currentFarm?.role === "owner" || currentFarm?.role === "manager";
  // With no signal the farm list can't load: show the plan this phone kept last
  const farmId = currentFarm?.id ?? lastPlanFarm();
  return (
    <div className="p-4 md:p-8 max-w-5xl mx-auto space-y-4">
      <div>
        <h1 className="text-3xl font-bold flex items-center gap-2"><Siren className="h-7 w-7 text-red-700" />Emergency plan</h1>
        <p className="text-muted-foreground mt-1">{currentFarm?.name}</p>
      </div>
      {currentFarm && navigator.onLine && <MySafetyPanel />}
      {farmId ? <EmergencyPlanPanel farmId={farmId} canManage={canManage} /> : <p className="text-sm">In an emergency call 111.</p>}
    </div>
  );
}
