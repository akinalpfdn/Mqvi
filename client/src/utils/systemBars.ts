/**
 * Native system chrome follows the selected palette. Cinema mode only changes visibility.
 */

import { SystemBars, SystemBarsStyle } from "@capacitor/core";
import { Keyboard, KeyboardStyle } from "@capacitor/keyboard";
import { StatusBar, Style } from "@capacitor/status-bar";
import type { ThemeScheme } from "../styles/themes";
import { getCapacitorPlatform, isCapacitor } from "./constants";

export function applyMobileScheme(scheme: ThemeScheme): void {
  if (!isCapacitor()) return;
  const light = scheme === "light";
  // Android re-applies both plugins' cached styles on configuration changes.
  // Keep them consistent even when the system changes mode after first launch.
  void StatusBar.setStyle({ style: light ? Style.Light : Style.Dark }).catch(() => {});
  if (getCapacitorPlatform() === "android") {
    void SystemBars.setStyle({ style: light ? SystemBarsStyle.Light : SystemBarsStyle.Dark }).catch(() => {});
  } else {
    void Keyboard.setStyle({ style: light ? KeyboardStyle.Light : KeyboardStyle.Dark }).catch(() => {});
  }
}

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
