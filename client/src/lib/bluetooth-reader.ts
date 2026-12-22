// Stick readers over Bluetooth (build guide A1), for Chrome on Android and on computers, and in the
// App Store and Google Play app (R2) through the Bluetooth LE plugin, which is how iPhones get it:
// Safari has no Web Bluetooth. On an iPhone's website, a reader set up as a keyboard still works.
//
// A reader that pairs as a keyboard needs none of this: it types into the box that has focus. This
// is for readers that send tags over a Bluetooth Low Energy characteristic. Which service and
// characteristic depends on the reader: its maker's documentation gives them. Pulse starts with
// the Nordic UART service, which many Bluetooth serial readers use, and lets the user change it.
//
// One connection for the whole app: it stays up while moving between pages, and whichever scan box
// is on screen gets the tags.

import { BleClient, numberToUUID } from "@capacitor-community/bluetooth-le";
import { isNativeApp } from "@/lib/native";

export interface ReaderConfig { service: string; characteristic: string }
export type ReaderStatus = { state: "unsupported" | "idle" | "connecting" | "connected"; name?: string; error?: string };

// Nordic UART service: notifications come on its TX characteristic
export const NORDIC_UART: ReaderConfig = {
  service: "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
  characteristic: "6e400003-b5a3-f393-e0a9-e50e24dcca9e",
};

const STORE = "pulse.bluetoothReader";
const bt = (): any => (typeof navigator !== "undefined" ? (navigator as any).bluetooth : undefined);
export const bluetoothSupported = () => isNativeApp() || !!bt();

export function savedConfig(): ReaderConfig {
  try {
    const c = JSON.parse(localStorage.getItem(STORE) ?? "null");
    if (c?.service && c?.characteristic) return { service: String(c.service), characteristic: String(c.characteristic) };
  } catch { /* fall through */ }
  return NORDIC_UART;
}

// A full 128-bit UUID, or a 16-bit one written as 4 hex digits (0xFFE0 or FFE0)
export function parseUuid(v: string): string | number | null {
  const s = v.trim().toLowerCase();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s)) return s;
  const short = s.replace(/^0x/, "");
  if (/^[0-9a-f]{4}$/.test(short)) return parseInt(short, 16);
  return null;
}

let status: ReaderStatus = { state: bluetoothSupported() ? "idle" : "unsupported" };
let device: any = null;
let nativeDevice: string | null = null;
const fullUuid = (u: string | number) => (typeof u === "number" ? numberToUUID(u) : u);
let buffer = "";
const tagListeners = new Set<(tag: string) => void>();
const statusListeners = new Set<(s: ReaderStatus) => void>();
const setStatus = (s: ReaderStatus) => { status = s; statusListeners.forEach(l => l(s)); };

export const readerStatus = () => status;
export function onReaderStatus(l: (s: ReaderStatus) => void) { statusListeners.add(l); return () => { statusListeners.delete(l); }; }
/** The latest listener gets the tags (the scan box on screen) */
export function onReaderTag(l: (tag: string) => void) { tagListeners.add(l); return () => { tagListeners.delete(l); }; }

// Readers end a tag with a carriage return or new line; some send a tag in more than one packet
function received(text: string) {
  buffer += text;
  const parts = buffer.split(/[\r\n]+/);
  buffer = parts.pop() ?? "";
  for (const p of parts) {
    const tag = p.replace(/[^\x20-\x7e]/g, "").trim();
    if (!tag) continue;
    const listeners = Array.from(tagListeners);
    listeners[listeners.length - 1]?.(tag);
  }
}

export async function connectReader(config: ReaderConfig) {
  if (isNativeApp()) return connectNative(config);
  const api = bt();
  if (!api) { setStatus({ state: "unsupported" }); return; }
  const service = parseUuid(config.service);
  const characteristic = parseUuid(config.characteristic);
  if (service == null || characteristic == null) throw new Error("Enter the service and characteristic as UUIDs, e.g. 6e400001-… or FFE0");
  localStorage.setItem(STORE, JSON.stringify(config));
  setStatus({ state: "connecting" });
  try {
    // The browser shows its own list of nearby devices for the user to choose from
    const chosen = await api.requestDevice({ acceptAllDevices: true, optionalServices: [service] });
    const server = await chosen.gatt.connect();
    const ch = await (await server.getPrimaryService(service)).getCharacteristic(characteristic);
    await ch.startNotifications();
    const decoder = new TextDecoder();
    buffer = "";
    ch.addEventListener("characteristicvaluechanged", (e: any) => received(decoder.decode(e.target.value)));
    chosen.addEventListener("gattserverdisconnected", () => { if (device === chosen) { device = null; setStatus({ state: "idle", error: "The reader disconnected" }); } });
    device = chosen;
    setStatus({ state: "connected", name: chosen.name || "Reader" });
  } catch (e: any) {
    device = null;
    // Closing the browser's chooser isn't an error worth showing
    setStatus({ state: "idle", error: e?.name === "NotFoundError" ? undefined : (e?.message ?? "Couldn't connect to the reader") });
  }
}

// In the app: the phone's own Bluetooth, through the plugin. It shows its own list of nearby
// devices, like the browser does.
async function connectNative(config: ReaderConfig) {
  const service = parseUuid(config.service);
  const characteristic = parseUuid(config.characteristic);
  if (service == null || characteristic == null) throw new Error("Enter the service and characteristic as UUIDs, e.g. 6e400001-… or FFE0");
  localStorage.setItem(STORE, JSON.stringify(config));
  setStatus({ state: "connecting" });
  try {
    // Tag readers aren't used to work out where the phone is
    await BleClient.initialize({ androidNeverForLocation: true });
    const chosen = await BleClient.requestDevice({ optionalServices: [fullUuid(service)] });
    await BleClient.connect(chosen.deviceId, id => {
      if (nativeDevice === id) { nativeDevice = null; setStatus({ state: "idle", error: "The reader disconnected" }); }
    });
    const decoder = new TextDecoder();
    buffer = "";
    await BleClient.startNotifications(chosen.deviceId, fullUuid(service), fullUuid(characteristic), value => received(decoder.decode(value)));
    nativeDevice = chosen.deviceId;
    setStatus({ state: "connected", name: chosen.name || "Reader" });
  } catch (e: any) {
    nativeDevice = null;
    // Closing the chooser isn't an error worth showing
    const cancelled = /cancel/i.test(String(e?.message ?? ""));
    setStatus({ state: "idle", error: cancelled ? undefined : (e?.message ?? "Couldn't connect to the reader") });
  }
}

export function disconnectReader() {
  if (nativeDevice) {
    const id = nativeDevice;
    nativeDevice = null;
    BleClient.disconnect(id).catch(() => {});
  }
  const d = device;
  device = null;
  try { d?.gatt?.disconnect(); } catch { /* already gone */ }
  setStatus({ state: "idle" });
}
