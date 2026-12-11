/**
 * livekit-client 2.26.3 unsubscribes a track whose decryption cannot be set up and emits
 * EncryptionError. A watched share in that state leaves the watch list instead of staying up with no
 * picture, and nothing subscribes it again on its own.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { RoomEvent, Track } from "livekit-client";
import type { Participant, Room } from "livekit-client";
import { useDropUndecryptableShares } from "./useDropUndecryptableShares";
import { useVoiceStore } from "../stores/voiceStore";

type Handler = (error: Error, participant?: Participant) => void;

/** The slice of a Room the hook touches. */
function fakeRoom() {
  const handlers = new Set<Handler>();
  const room = {
    localParticipant: { identity: "me" },
    on: (event: string, handler: Handler) => {
      if (event === RoomEvent.EncryptionError) handlers.add(handler);
      return room;
    },
    off: (event: string, handler: Handler) => {
      if (event === RoomEvent.EncryptionError) handlers.delete(handler);
      return room;
    },
    emitEncryptionError: (participant?: Participant) => handlers.forEach((h) => h(new Error("decrypt"), participant)),
    handlerCount: () => handlers.size,
  };
  return room;
}

function participant(identity: string, share: { isSubscribed: boolean; setSubscribed: () => void } | undefined) {
  return {
    identity,
    getTrackPublication: (source: Track.Source) => (source === Track.Source.ScreenShare ? share : undefined),
  } as unknown as Participant;
}

type WsSend = (op: string, data?: unknown) => void;
let wsSend: ReturnType<typeof vi.fn<WsSend>>;

beforeEach(() => {
  wsSend = vi.fn<WsSend>();
  useVoiceStore.setState({ watchingScreenShares: { bob: true }, _wsSend: wsSend });
});

describe("a watched share that cannot be decrypted", () => {
  it("should leave the watch list and tell the server, without subscribing again", () => {
    const room = fakeRoom();
    const setSubscribed = vi.fn();
    renderHook(() => useDropUndecryptableShares(room as unknown as Room));

    // The SDK has already unsubscribed it.
    room.emitEncryptionError(participant("bob", { isSubscribed: false, setSubscribed }));

    expect(useVoiceStore.getState().watchingScreenShares).toEqual({});
    expect(wsSend).toHaveBeenCalledWith("screen_share_watch", { streamer_user_id: "bob", watching: false });
    expect(setSubscribed).not.toHaveBeenCalled();
  });

  it("should keep watching when the error left the share subscribed (a key or the mic)", () => {
    const room = fakeRoom();
    renderHook(() => useDropUndecryptableShares(room as unknown as Room));

    room.emitEncryptionError(participant("bob", { isSubscribed: true, setSubscribed: vi.fn() }));
    room.emitEncryptionError(undefined);

    expect(useVoiceStore.getState().watchingScreenShares).toEqual({ bob: true });
  });

  it("should map a phone share's own participant to its user", () => {
    useVoiceStore.setState({ watchingScreenShares: { bob: true } });
    const room = fakeRoom();
    renderHook(() => useDropUndecryptableShares(room as unknown as Room));

    room.emitEncryptionError(participant("bob_ss", { isSubscribed: false, setSubscribed: vi.fn() }));

    expect(useVoiceStore.getState().watchingScreenShares).toEqual({});
  });

  it("should stop listening when the room goes", () => {
    const room = fakeRoom();
    const { unmount } = renderHook(() => useDropUndecryptableShares(room as unknown as Room));

    unmount();

    expect(room.handlerCount()).toBe(0);
  });
});
