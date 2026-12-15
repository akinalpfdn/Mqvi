import type { DesktopUpdate } from "../client/src/types/desktopUpdate";

type Updater = {
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } } | null>;
  downloadUpdate(): Promise<string[]>;
  quitAndInstall(silent: boolean, restart: boolean): void;
};

/** One check/download at a time. Only the launch check can require a restart. */
export function createDesktopUpdates(updater: Updater, publish: (snapshot: DesktopUpdate) => void) {
  let state: DesktopUpdate = { status: "idle" };
  let busy = false;
  let startup = true;

  function set(next: DesktopUpdate) {
    state = next;
    publish(next);
  }

  async function download(version: string, required: boolean) {
    set({ status: "downloading", required, version, progress: 0 });
    try {
      await updater.downloadUpdate();
      set({ status: "ready", required, version, progress: 100 });
    } catch {
      // A failed periodic download is retried on the next poll.
      set(required ? { status: "downloadFailed", required, version, progress: 0 } : { status: "idle" });
    }
  }

  async function check() {
    if (busy || state.status !== "idle") return;
    busy = true;
    const required = startup;
    startup = false;
    try {
      // No confirmed update (including offline startup) must never block the app.
      const result = await updater.checkForUpdates().catch(() => null);
      if (result?.isUpdateAvailable) await download(result.updateInfo.version, required);
    } finally {
      busy = false;
    }
  }

  async function retry() {
    if (busy || state.status !== "downloadFailed") return;
    busy = true;
    try {
      await download(state.version, true);
    } finally {
      busy = false;
    }
  }

  function progress(percent: number) {
    if (state.status !== "downloading" || !Number.isFinite(percent)) return;
    const value = Math.min(100, Math.round(percent));
    if (value > state.progress) set({ ...state, progress: value });
  }

  // The native installer may report an error after downloadUpdate has resolved.
  function error() {
    if (state.status === "installing" || state.status === "ready") {
      set(state.required ? { ...state, status: "installFailed" } : { status: "idle" });
    }
  }

  function install() {
    if (state.status !== "ready") return;
    set({ ...state, status: "installing" });
    try {
      updater.quitAndInstall(true, true);
    } catch {
      error();
    }
  }

  return { snapshot: () => state, check, retry, install, progress, error };
}
