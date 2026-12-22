// Land and pasture (build guide L1-L6): reports worked out from the farm's records, with no
// assumed growth rates, intakes or targets.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Label } from "@/components/ui/label";
import { useFarm } from "@/lib/farm-context";
import { landApi, localDay, recentSeasons, seasonOf, type PaddockOption } from "@/lib/land";
import { GrowthTab } from "@/components/land/GrowthTab";
import { GrazingDaysTab, NutrientsTab } from "@/components/land/ReportTabs";
import { CropsTab } from "@/components/land/CropsTab";
import { SoilTab } from "@/components/land/SoilTab";
import { FeedBudgetTab } from "@/components/land/FeedBudgetTab";

export default function LandPage() {
  const { currentFarm } = useFarm();
  const canManage = currentFarm?.role === "owner" || currentFarm?.role === "manager";
  const today = localDay();
  const [season, setSeason] = useState(seasonOf(today));
  const [tab, setTab] = useState("growth");
  const paddocks = useQuery({
    queryKey: ["/api/pastures"],
    queryFn: () => landApi<{ id: string; name: string; deletedAt?: string | null }[]>("/api/pastures"),
  });
  const options: PaddockOption[] = (paddocks.data ?? []).filter(p => !p.deletedAt).map(p => ({ id: p.id, name: p.name }));
  const seasonal = tab === "growth" || tab === "grazing" || tab === "nutrients";

  return (
    <div className="p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Land and pasture</h1>
          <p className="text-sm text-muted-foreground">
            Worked out from your walks, mob moves, crops, fertiliser, effluent and feed records. Targets and intakes are the ones you enter.
          </p>
        </div>
        {seasonal && (
          <div className="space-y-1">
            <Label htmlFor="land-season">Season (1 June to 31 May)</Label>
            <select id="land-season" className="h-9 rounded-md border bg-background px-2 text-sm" value={season} onChange={e => setSeason(e.target.value)}>
              {recentSeasons(today).map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
        )}
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="growth">Growth and wedge</TabsTrigger>
          <TabsTrigger value="grazing">Grazing days</TabsTrigger>
          <TabsTrigger value="crops">Crops</TabsTrigger>
          <TabsTrigger value="nutrients">Nutrients</TabsTrigger>
          <TabsTrigger value="soil">Soil tests</TabsTrigger>
          <TabsTrigger value="budget">Feed budget</TabsTrigger>
        </TabsList>
        <TabsContent value="growth" className="mt-4"><GrowthTab season={season} canManage={canManage} /></TabsContent>
        <TabsContent value="grazing" className="mt-4"><GrazingDaysTab season={season} /></TabsContent>
        <TabsContent value="crops" className="mt-4"><CropsTab canManage={canManage} paddocks={options} /></TabsContent>
        <TabsContent value="nutrients" className="mt-4"><NutrientsTab season={season} /></TabsContent>
        <TabsContent value="soil" className="mt-4"><SoilTab canManage={canManage} paddocks={options} /></TabsContent>
        <TabsContent value="budget" className="mt-4"><FeedBudgetTab canManage={canManage} /></TabsContent>
      </Tabs>
    </div>
  );
}
