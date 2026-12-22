// "Keep for offline" on the farm map (build guide R1): stores the farm's LINZ aerial photos on this
// phone. The map's records (paddocks, hazards, assets) are kept by the service worker on each
// visit online, so with the photos kept the whole map opens in flight mode.
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CloudOff, Download, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import { BASEMAPS } from "@/lib/farm-map";
import { forgetOfflineMap, keepForOffline, offlinePlan, offlineRecord, type Bounds } from "@/lib/offline-map";

/** True while the phone has a connection */
export function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true), down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  return online;
}

/** With no signal, show the kept LINZ photos whatever imagery was picked (Google and Esri aren't kept) */
export function offlineBasemap(chosen: string, online: boolean): string {
  if (online) return chosen;
  return BASEMAPS.find(b => b.key === "linz")?.available ? "linz" : chosen;
}

export function OfflineMapButton({ farmId, bounds, online }: { farmId: string; bounds: Bounds | null; online: boolean }) {
  const linzReady = !!BASEMAPS.find(b => b.key === "linz")?.available;
  const [record, setRecord] = useState(() => offlineRecord(farmId));
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => setRecord(offlineRecord(farmId)), [farmId]);
  const plan = bounds ? offlinePlan(bounds) : null;

  const keep = async () => {
    if (!bounds) return;
    stop.current = new AbortController();
    setProgress({ done: 0, total: plan?.tiles.length ?? 0 });
    try {
      const r = await keepForOffline(farmId, bounds, (done, total) => setProgress({ done, total }), stop.current.signal);
      setRecord(offlineRecord(farmId));
      toast.success(r.failed ? `Kept ${r.kept.toLocaleString()} map photos; ${r.failed} didn't load. Try again to fill the gaps.` : `Kept ${r.kept.toLocaleString()} map photos for offline use`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setProgress(null);
      stop.current = null;
    }
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant={online ? "ghost" : "secondary"} title="Offline map" aria-label="Offline map">
          {online ? <Download className="h-4 w-4" /> : <CloudOff className="h-4 w-4" />}
          <span className="ml-1 hidden sm:inline">{online ? "Offline" : "No signal"}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 space-y-2 text-sm z-[1000]">
        <p className="font-medium">Map with no signal</p>
        <p className="text-muted-foreground">Paddocks, hazards and assets are kept on this device each time you open the map online.</p>
        {!linzReady ? (
          <p className="text-muted-foreground">Map photos can't be kept yet: LINZ aerial needs a LINZ Basemaps key. Google's terms don't allow keeping its photos, so offline the map shows shapes on a plain background.</p>
        ) : !bounds ? (
          <p className="text-muted-foreground">Draw the farm's paddocks or boundary first, so Pulse knows which photos to keep.</p>
        ) : !plan ? (
          <p className="text-muted-foreground">The mapped area is too big to keep photos for. Check for a shape drawn far from the farm.</p>
        ) : (
          <>
            <p className="text-muted-foreground">
              Keep LINZ aerial photos of the farm on this device: {plan.tiles.length.toLocaleString()} pictures, about {Math.max(1, Math.round(plan.tiles.length * 20 / 1024))} MB, up to zoom {plan.maxZoom}. Best on Wi-Fi.
            </p>
            {record && (
              <p className="text-muted-foreground">Kept {record.tiles.toLocaleString()} photos on {new Date(record.savedAt).toLocaleDateString()}.</p>
            )}
            {progress ? (
              <div className="space-y-1">
                <Progress value={progress.total ? (progress.done / progress.total) * 100 : 0} />
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>{progress.done.toLocaleString()} of {progress.total.toLocaleString()}</span>
                  <Button size="sm" variant="ghost" onClick={() => stop.current?.abort()}>Stop</Button>
                </div>
              </div>
            ) : (
              <div className="flex gap-2">
                <Button size="sm" onClick={keep} disabled={!online}><Download className="h-4 w-4 mr-1" />{record ? "Update photos" : "Keep for offline"}</Button>
                {record && (
                  <Button size="sm" variant="ghost" onClick={async () => { await forgetOfflineMap(farmId); setRecord(null); toast.success("Kept map photos removed from this device"); }}>
                    <Trash2 className="h-4 w-4 mr-1" />Remove
                  </Button>
                )}
              </div>
            )}
            <p className="text-xs text-muted-foreground">Aerial photos © Toitū Te Whenua LINZ, CC BY 4.0.</p>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
