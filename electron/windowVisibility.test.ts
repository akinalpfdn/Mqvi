import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { expect, it, vi } from "vitest";
import { observeWindowVisibility } from "./windowVisibility";

it("replays tray state through preload and removes only the departing listener", async () => {
  const ipc = new EventEmitter();
  const renderer = Object.assign(new EventEmitter(), {
    send: (channel: string) => ipc.emit(channel),
  });
  const exposeInMainWorld = vi.fn();
  vi.doMock("electron", () => ({ ipcRenderer: renderer, contextBridge: { exposeInMainWorld } }));
  try {
    await import("./preload");
    const [, api] = exposeInMainWorld.mock.calls[0];
    let visible = false;
    let minimized = false;
    const win = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      isVisible: () => visible,
      isMinimized: () => minimized,
      webContents: {
        ipc, isDestroyed: () => false,
        send: (channel: string, value: boolean) => renderer.emit(channel, {}, value),
      },
    });
    observeWindowVisibility(win as unknown as BrowserWindow);
    const first = vi.fn();
    const stop = api.onWindowVisibility(first);
    visible = true;
    win.emit("show");
    minimized = true;
    win.emit("minimize");
    expect(first.mock.calls).toEqual([[false], [true], [false]]);
    const second = vi.fn();
    const unsubscribe = api.onWindowVisibility(second);
    stop();
    minimized = false;
    win.emit("restore");
    visible = false;
    win.emit("hide");
    expect(second.mock.calls).toEqual([[false], [true], [false]]);
    unsubscribe();
    expect(renderer.listenerCount("window-visibility")).toBe(0);
    vi.spyOn(renderer, "send").mockImplementation(() => { throw new Error("IPC unavailable"); });
    expect(() => api.onWindowVisibility(first)).toThrow("IPC unavailable");
    expect(renderer.listenerCount("window-visibility")).toBe(0);
  } finally {
    vi.doUnmock("electron");
    vi.restoreAllMocks();
  }
});
