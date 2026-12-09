/**
 * The status bar out of the way while a stream fills the screen (cinema mode), like a TV.
 * No-op outside the mobile apps.
 */

import { StatusBar } from "@capacitor/status-bar";
import { isCapacitor } from "./constants";

export async function hideStatusBar(): Promise<void> {
  if (!isCapacitor()) return;
  try {
    await StatusBar.hide();
  } catch {
    /* the stream still fills the screen, under the bar */
  }
}

export async function showStatusBar(): Promise<void> {
  if (!isCapacitor()) return;
  try {
    await StatusBar.show();
  } catch {
    /* never hidden */
  }
}
