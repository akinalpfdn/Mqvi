/**
 * livekit-client 2.26 takes a track's subscription back when it cannot set up its decryption, mic
 * included. A track our rules still want is subscribed once more; failing again it is given up — a share
 * leaves the watch list, a mic or share audio gets a toast naming the person — and never loops.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { RoomEvent, Track } from "livekit-client";
import type { Participant, Room } from "livekit-client";
import "../i18n";
import { useRecoverUndecryptableTracks } from "./useRecoverUndecryptableTracks";
import { useVoiceStore } from "../stores/voiceStore";
import { useToastStore } from "../stores/toastStore";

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
    emit: (participant?: Participant) => handlers.forEach((h) => h(new Error("decrypt"), participant)),
    handlerCount: () => handlers.size,
  };
  return room;
}

/** A publication as the SDK reports it after its failed-setup path (not desired) or otherwise. */
function publication(source: Track.Source, trackSid: string, isDesired = false) {
  const pub = { source, trackSid, isDesired, setSubscribed: vi.fn((on: boolean) => { pub.isDesired = on; }) };
  return pub;
}

function participant(identity: string, name: string, pubs: ReturnType<typeof publication>[]) {
  return { identity, name, trackPublications: new Map(pubs.map((p) => [p.trackSid, p])) } as unknown as Participant;
}

type WsSend = (op: string, data?: unknown) => void;
let wsSend: ReturnType<typeof vi.fn<WsSend>>;

beforeEach(() => {
  wsSend = vi.fn<WsSend>();
  useVoiceStore.setState({
    watchingScreenShares: { bob: true },
    isDeafened: false,
    isServerDeafened: false,
    masterVolume: 100,
    userVolumes: {},
    _wsSend: wsSend,
  });
  useToastStore.setState({ toasts: [] });
});

function setUp() {
  const room = fakeRoom();
  const hook = renderHook(() => useRecoverUndecryptableTracks(room as unknown as Room));
  return { room, ...hook };
}

describe("a track whose decryption could not be set up", () => {
  it("should subscribe a wanted mic once more", () => {
    const { room } = setUp();
    const mic = publication(Track.Source.Microphone, "TR_mic");

    room.emit(participant("bob", "Bob", [mic]));

    expect(mic.setSubscribed).toHaveBeenCalledExactlyOnceWith(true);
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("should name the person, and not subscribe again, when the mic fails a second time", () => {
    const { room } = setUp();
    const mic = publication(Track.Source.Microphone, "TR_mic");
    const bob = participant("bob", "Bob", [mic]);

    room.emit(bob);
    mic.isDesired = false; // the retry failed the same way
    room.emit(bob);

    expect(mic.setSubscribed).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual(["Bob's audio could not be decrypted"]);
  });

  it("should retry a watched share, then leave the watch list when it fails again", () => {
    const { room } = setUp();
    const share = publication(Track.Source.ScreenShare, "TR_ss");
    const bob = participant("bob_ss", "Bob (Screen)", [share]);

    room.emit(bob);
    expect(share.setSubscribed).toHaveBeenCalledExactlyOnceWith(true);
    expect(useVoiceStore.getState().watchingScreenShares).toEqual({ bob: true });

    share.isDesired = false;
    room.emit(bob);

    expect(useVoiceStore.getState().watchingScreenShares).toEqual({});
    expect(wsSend).toHaveBeenCalledWith("screen_share_watch", { streamer_user_id: "bob", watching: false });
  });

  it("should retry the share's audio while the share is watched", () => {
    const { room } = setUp();
    const audio = publication(Track.Source.ScreenShareAudio, "TR_ssa");

    room.emit(participant("bob_ss", "Bob (Screen)", [audio]));

    expect(audio.setSubscribed).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("should leave alone what our rules do not want: a muted mic, an unwatched share", () => {
    useVoiceStore.setState({ userVolumes: { carol: 0 }, watchingScreenShares: {} });
    const { room } = setUp();
    const mic = publication(Track.Source.Microphone, "TR_mic");
    const share = publication(Track.Source.ScreenShare, "TR_ss");

    room.emit(participant("carol", "Carol", [mic]));
    room.emit(participant("bob_ss", "Bob (Screen)", [share]));

    expect(mic.setSubscribed).not.toHaveBeenCalled();
    expect(share.setSubscribed).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("should ignore errors that left the track wanted: a frame error, a track still arriving", () => {
    const { room } = setUp();
    const mic = publication(Track.Source.Microphone, "TR_mic", true);
    const share = publication(Track.Source.ScreenShare, "TR_ss", true);

    room.emit(participant("bob", "Bob", [mic, share]));
    room.emit(undefined);

    expect(mic.setSubscribed).not.toHaveBeenCalled();
    expect(share.setSubscribed).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().watchingScreenShares).toEqual({ bob: true });
  });

  it("should stop listening when the room goes", () => {
    const { room, unmount } = setUp();

    unmount();

    expect(room.handlerCount()).toBe(0);
  });
});
