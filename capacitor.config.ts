// App Store and Google Play builds (build guide R2): the same web app inside a native shell, so
// iPhones get Bluetooth tag readers (A1) and phones keep sending a lone worker's location with the
// screen off (S3).
//
// The shell opens the live Pulse site (CAP_SERVER_URL) rather than a copy of the web app, so a deploy
// reaches phones without a store update, and sign-in cookies work as on the website. The native
// plugins (Bluetooth LE, background location) are available to that site inside the app only.
//
//   CAP_SERVER_URL  the Pulse site the app opens, e.g. https://<your Railway domain>. For an Android
//                   emulator against a dev server on this PC: http://10.0.2.2:4000
//   CAP_APP_ID      the store bundle ID. It can't be changed once an app is published, so set the
//                   business's own (reverse-domain) ID before the first TestFlight or Play upload.
import type { CapacitorConfig } from '@capacitor/cli';

const serverUrl = process.env.CAP_SERVER_URL || 'http://10.0.2.2:4000';

const config: CapacitorConfig = {
  appId: process.env.CAP_APP_ID || 'nz.pulse.farm',
  appName: 'Pulse',
  webDir: 'dist/public',
  server: {
    url: serverUrl,
    // Plain http only for a dev server on this PC; the live site is https
    cleartext: serverUrl.startsWith('http://'),
    androidScheme: 'https',
  },
  android: {
    // Background location (S3) stops after about 5 minutes in the background without this
    // (@capacitor-community/background-geolocation README)
    useLegacyBridge: true,
  },
  plugins: {
    BluetoothLe: {
      displayStrings: {
        scanning: 'Looking for tag readers…',
        cancel: 'Cancel',
        availableDevices: 'Tag readers nearby',
        noDeviceFound: 'No tag reader found',
      },
    },
  },
};

export default config;
