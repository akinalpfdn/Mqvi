// Capacitor runs this after copying the web build into a native project (package.json,
// capacitor:copy:after). The native apps capture the camera themselves, so the web runtime of the
// camera backgrounds would only add 9 MB to them.
import { rmSync } from "node:fs";
import { join } from "node:path";

const webAssets = { ios: "ios/App/App/public", android: "android/app/src/main/assets/public" };
const folder = webAssets[process.env.CAPACITOR_PLATFORM_NAME];
if (folder) rmSync(join(import.meta.dirname, "..", folder, "camera-effects"), { recursive: true, force: true });
