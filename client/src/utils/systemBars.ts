/**
 * Native system chrome follows the selected palette. Cinema mode only changes visibility.
 */

import { SystemBars, SystemBarType, SystemBarsStyle } from "@capacitor/core";
import { Keyboard, KeyboardStyle } from "@capacitor/keyboard";
import { StatusBar, Style } from "@capacitor/status-bar";
import type { ThemeScheme } from "../styles/themes";
import { getCapacitorPlatform, isCapacitor } from "./constants";

export function applyMobileScheme(scheme: ThemeScheme): void {
  if (!isCapacitor()) return;
  const light = scheme === "light";
  if (getCapacitorPlatform() === "android") {
    void SystemBars.setStyle({ style: light ? SystemBarsStyle.Light : SystemBarsStyle.Dark }).catch(() => {});
  } else {
    void StatusBar.setStyle({ style: light ? Style.Light : Style.Dark }).catch(() => {});
    void Keyboard.setStyle({ style: light ? KeyboardStyle.Light : KeyboardStyle.Dark }).catch(() => {});
  }
}

export async function hideStatusBar(): Promise<void> {
  if (!isCapacitor()) return;
  try {
    if (getCapacitorPlatform() === "android") await SystemBars.hide({ bar: SystemBarType.StatusBar });
    else await StatusBar.hide();
  } catch {
    /* the stream still fills the screen, under the bar */
  }
}

export async function showStatusBar(): Promise<void> {
  if (!isCapacitor()) return;
  try {
    if (getCapacitorPlatform() === "android") await SystemBars.show({ bar: SystemBarType.StatusBar });
    else await StatusBar.show();
  } catch {
    /* never hidden */
  }
}
