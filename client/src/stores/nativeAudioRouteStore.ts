import { App } from "@capacitor/app";
import { create } from "zustand";
import { NativeVoice, usesNativeVoice, type NativeAudioRoute } from "../utils/nativePlugins";

type RouteStore = {
  route: NativeAudioRoute | null;
  error: "read" | "select" | null;
  refresh: () => Promise<void>;
  select: (id: string, generation: number) => void;
};

const initial: RouteStore = {
  route: null, error: null, refresh: async () => {}, select: () => {},
};

export const useNativeAudioRouteStore = create<RouteStore>(() => initial);

function selectable(route: NativeAudioRoute | null, id: string, generation: number): route is NativeAudioRoute {
  return route?.generation === generation && route.status === "active" &&
    route.devices.some((device) => device.id === id && device.selectable);
}

/** Owned by the page's VoiceProvider, including when only the idle settings page is visible. */
export function startNativeAudioRoutes() {
  if (!usesNativeVoice()) return;
  const { getState, setState } = useNativeAudioRouteStore;
  let disposed = false;
  let listener: Promise<{ remove: () => void }> | undefined;
  let reading = 0;
  let switching = false;
  let queued: { id: string; generation: number } | null = null;

  function receive(route: NativeAudioRoute) {
    if (disposed) return;
    const previous = getState().route;
    if (previous && (route.generation < previous.generation ||
      (route.generation === previous.generation && route.revision < previous.revision))) return;
    if (queued && !selectable(route, queued.id, queued.generation)) queued = null;
    setState({ route, error: null });
  }

  async function refresh() {
    if (disposed) return;
    const request = ++reading;
    const before = getState().route;
    try {
      listener ??= NativeVoice.addListener("nativeVoiceAudioRouteChanged", receive);
      await listener;
    } catch {
      listener = undefined;
      if (!disposed) setState({ error: "read" });
      return;
    }
    if (disposed || request !== reading) return;
    try {
      receive(await NativeVoice.getAudioRouteState());
    } catch {
      if (!disposed && request === reading && before === getState().route) setState({ error: "read" });
    }
  }

  // Only the native engine can confirm the preference. Send the last tap with the
  // revision after confirmation, never with the revision at the time of the tap.
  async function select(id: string, generation: number) {
    const route = getState().route;
    if (disposed || !selectable(route, id, generation)) return;
    if (switching) {
      queued = { id, generation };
      return;
    }
    switching = true;
    setState({ error: null });
    try {
      receive(await NativeVoice.selectAudioRoute({ id, generation, revision: route.revision }));
    } catch (error) {
      if (disposed || getState().route?.generation !== generation) return;
      const superseded = typeof error === "object" && error !== null && "code" in error && error.code === "superseded";
      if (superseded) queued = null;
      await refresh();
      const current = getState();
      if (!disposed && !superseded && !queued && !current.error &&
          current.route?.generation === generation && current.route.status === "active") {
        setState({ error: "select" });
      }
    } finally {
      switching = false;
      const last = queued;
      queued = null;
      if (last && !disposed && !getState().error) void select(last.id, last.generation);
    }
  }

  setState({ refresh, select });
  void refresh();
  const resume = App.addListener("resume", () => void refresh())
    .catch(() => console.warn("[AudioRoute] Resume listener unavailable"));
  return () => {
    disposed = true;
    void listener?.then((handle) => handle.remove()).catch(() => {});
    void resume.then((handle) => handle?.remove()).catch(() => {});
    setState(initial);
  };
}
