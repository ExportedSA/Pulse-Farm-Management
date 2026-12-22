// Inside the App Store / Google Play app (build guide R2, capacitor.config.ts). On the website these
// all report "not native" and Pulse uses the browser's own Bluetooth and location instead.
import { Capacitor, CapacitorHttp, registerPlugin } from "@capacitor/core";
import type { BackgroundGeolocationPlugin } from "@capacitor-community/background-geolocation";

export const isNativeApp = () => Capacitor.isNativePlatform();
export const nativePlatform = () => Capacitor.getPlatform(); // 'ios' | 'android' | 'web'

const BackgroundGeolocation = registerPlugin<BackgroundGeolocationPlugin>("BackgroundGeolocation");

/**
 * Location that keeps coming with the screen off (S3 lone workers). Android shows a lasting
 * notification while it runs, as it requires; iOS shows its blue location indicator.
 * Returns a function that stops it.
 */
export async function watchBackgroundLocation(
  onFix: (fix: { lat: number; lng: number; accuracyM: number }) => void,
  onError: (message: string) => void,
): Promise<() => void> {
  const id = await BackgroundGeolocation.addWatcher(
    {
      backgroundTitle: "Pulse is sharing your location",
      backgroundMessage: "For lone-worker safety while you're clocked in. Clock out or stop sharing to end it.",
      requestPermissions: true,
      stale: false,
      distanceFilter: 25,
    },
    (position, error) => {
      if (error) {
        onError(error.code === "NOT_AUTHORIZED"
          ? "Location is turned off for Pulse. Allow it \"all the time\" in the phone's settings to share it with the screen off."
          : error.message);
        return;
      }
      if (position) onFix({ lat: position.latitude, lng: position.longitude, accuracyM: Math.round(position.accuracy) });
    },
  );
  return () => { BackgroundGeolocation.removeWatcher({ id }).catch(() => {}); };
}

export const openAppSettings = () => BackgroundGeolocation.openSettings();

/**
 * POST from the app's native side. Android slows the web view's own requests a few minutes after the
 * screen goes off, which would stop a lone worker's location; native requests aren't slowed. They
 * use the app's cookie store, which holds the Pulse sign-in.
 */
export async function nativePost(path: string, body: unknown) {
  const res = await CapacitorHttp.post({
    url: new URL(path, window.location.origin).toString(),
    headers: { "Content-Type": "application/json" },
    data: body,
    webFetchExtra: { credentials: "include" },
  });
  if (res.status >= 400) throw new Error(`Request failed (${res.status})`);
  return res.data;
}
