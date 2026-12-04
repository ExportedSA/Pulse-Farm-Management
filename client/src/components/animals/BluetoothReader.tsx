// The Bluetooth reader button beside a scan box (build guide A1). Shown only where the browser has
// Web Bluetooth (Chrome on Android and computers); a reader set up as a keyboard needs no button.
import { useEffect, useRef, useState } from "react";
import { Bluetooth, BluetoothConnected } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  NORDIC_UART, connectReader, disconnectReader, onReaderStatus, onReaderTag, readerStatus, savedConfig, type ReaderStatus,
} from "@/lib/bluetooth-reader";

export function useReaderStatus() {
  const [s, setS] = useState<ReaderStatus>(readerStatus);
  useEffect(() => onReaderStatus(setS), []);
  return s;
}

export function BluetoothReaderButton({ onTag }: { onTag: (tag: string) => void }) {
  const status = useReaderStatus();
  const [open, setOpen] = useState(false);
  const [service, setService] = useState(() => savedConfig().service);
  const [characteristic, setCharacteristic] = useState(() => savedConfig().characteristic);
  const [error, setError] = useState<string | null>(null);
  // Tags from the reader go to this scan box while it's on screen
  const latest = useRef(onTag);
  latest.current = onTag;
  useEffect(() => onReaderTag(tag => latest.current(tag)), []);
  useEffect(() => { if (status.error) setError(status.error); }, [status.error]);

  if (status.state === "unsupported") return null;
  const connected = status.state === "connected";
  return (
    <>
      <Button type="button" size="sm" variant={connected ? "secondary" : "outline"} className="h-7"
        onClick={() => { setError(null); setOpen(true); }}>
        {connected ? <BluetoothConnected className="mr-1 h-4 w-4" /> : <Bluetooth className="mr-1 h-4 w-4" />}
        {connected ? status.name : "Bluetooth reader"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Bluetooth reader</DialogTitle>
            <DialogDescription>
              For a stick reader that sends tags over Bluetooth Low Energy. A reader paired as a keyboard doesn't need this:
              it types into the scan box. The reader's manual gives its service and characteristic.
            </DialogDescription>
          </DialogHeader>
          {connected ? (
            <p className="text-sm">Connected to <span className="font-medium">{status.name}</span>. Tags go to the scan box on screen.</p>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="bt-service">Service UUID</Label>
                <Input id="bt-service" className="font-mono text-xs" value={service} onChange={e => setService(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="bt-char">Characteristic that sends the tags</Label>
                <Input id="bt-char" className="font-mono text-xs" value={characteristic} onChange={e => setCharacteristic(e.target.value)} />
              </div>
              <Button type="button" variant="ghost" className="h-auto p-0 text-xs underline-offset-2 hover:bg-transparent hover:underline"
                onClick={() => { setService(NORDIC_UART.service); setCharacteristic(NORDIC_UART.characteristic); }}>
                Use the Nordic UART service (used by many Bluetooth serial readers)
              </Button>
              {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
            </div>
          )}
          <DialogFooter>
            {connected ? (
              <Button variant="outline" onClick={() => { disconnectReader(); setOpen(false); }}>Disconnect</Button>
            ) : (
              <Button disabled={status.state === "connecting"} onClick={async () => {
                setError(null);
                try {
                  await connectReader({ service, characteristic });
                  if (readerStatus().state === "connected") setOpen(false);
                } catch (e: any) { setError(e.message); }
              }}>{status.state === "connecting" ? "Connecting…" : "Choose the reader"}</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
