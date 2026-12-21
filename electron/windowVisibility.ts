import type { BrowserWindow } from "electron";

// With backgroundThrottling disabled for voice, document.hidden cannot
// distinguish a visible window from a minimized or tray-only session.
export function observeWindowVisibility(win: BrowserWindow) {
  const contents = win.webContents;
  function publish() {
    if (win.isDestroyed() || contents.isDestroyed()) return;
    contents.send("window-visibility", win.isVisible() && !win.isMinimized());
  }

  // Scope the snapshot request to this window, on the same ordered IPC
  // channel as later transitions. Reloads and late subscribers need it too.
  contents.ipc.on("request-window-visibility", publish);
  win.on("show", publish);
  win.on("hide", publish);
  win.on("minimize", publish);
  win.on("restore", publish);
}
