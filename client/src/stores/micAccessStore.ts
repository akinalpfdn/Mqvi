/**
 * Whether the phone app may use the microphone. A call goes on without: the user hears and is not heard, and the call
 * screen says so and asks again. Channels and the web ask in their own way (devicePermissions.ts).
 */

import { create } from "zustand";
import { P2PCall } from "../native/callNotifications";
import { getCapacitorPlatform } from "../utils/constants";
import { useP2PCallStore } from "./p2pCallStore";

export type MicStatus = "granted" | "prompt" | "denied";

/** A question can wait behind another one, and its call be over by then. */
function isCallHere(callId: string): boolean {
  const { incomingCall, activeCall } = useP2PCallStore.getState();
  return incomingCall?.id === callId || activeCall?.id === callId;
}

type MicAccessState = {
  /** Null until it was read. `denied`: only the phone's settings help. */
  status: MicStatus | null;
  refresh: () => Promise<void>;
  /** Once for each call, wherever it is answered; a video call asks for the camera with it. Resolves when the user decided. */
  askForCall: (callId: string, withCamera: boolean) => Promise<void>;
  /** The user's own press on the call screen. */
  allow: () => Promise<void>;
};

/** The phone app asks through the native side; a browser asks when the microphone is opened. */
export const asksForMicItself = () => ["ios", "android"].includes(getCapacitorPlatform());

export const useMicAccessStore = create<MicAccessState>((set, get) => {
  async function read(options?: Parameters<typeof P2PCall.microphoneAccess>[0]) {
    const access = await P2PCall.microphoneAccess(options);
    set({ status: access.status });
    return access;
  }
  const quietly = async (work: () => Promise<unknown>) => {
    if (!asksForMicItself()) return;
    try {
      await work();
    } catch (err) {
      // The call does not wait for this.
      console.error("[micAccess] could not read or ask for the microphone:", err);
    }
  };
  // Android shows one question at a time, and drops a second one unanswered.
  let last = Promise.resolve();
  const inTurn = (work: () => Promise<unknown>) => (last = last.then(() => quietly(work)));
  return {
    status: null,
    refresh: () => quietly(() => read()),
    askForCall: (callId, withCamera) => {
      if (get().status === "granted") return Promise.resolve();
      return inTurn(async () => {
        const { status, asked_for: askedFor } = await read();
        if (status === "prompt" && askedFor !== callId && isCallHere(callId)) await read({ request: true, call_id: callId, camera: withCamera });
      });
    },
    allow: () => inTurn(async () => {
      const { status } = await read();
      if (status === "denied") await P2PCall.openMicrophoneSettings();
      else if (status === "prompt") await read({ request: true });
    }),
  };
});
