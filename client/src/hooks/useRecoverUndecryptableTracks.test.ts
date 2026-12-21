/**
 * livekit-client 2.26 takes a track's subscription back when it cannot set up its decryption, mic
 * included. A wanted track is retried immediately. Only a wanted microphone
 * gets delayed retries, bounded per publication and cancelled on teardown.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { RoomEvent, Track } from "livekit-client";
import type { Participant, Room } from "livekit-client";
import "../i18n";
import { useRecoverUndecryptableTracks, RETRY_WINDOW_MS, GENERIC_TOAST_GAP_MS } from "./useRecoverUndecryptableTracks";
import { useVoiceStore } from "../stores/voiceStore";
import { useToastStore } from "../stores/toastStore";

type Handler = (error: Error, participant?: Participant) => void;

/** The slice of a Room the hook touches. */
function fakeRoom() {
  const handlers = new Set<Handler>();
  const room = {
    remoteParticipants: new Map<string, Participant>(),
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

const addToast = useToastStore.getState().addToast;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-11T10:00:00Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  wsSend = vi.fn<WsSend>();
  useVoiceStore.setState({
    watchingScreenShares: { bob: true },
    isDeafened: false,
    isServerDeafened: false,
    masterVolume: 100,
    userVolumes: {},
    _wsSend: wsSend,
  });
  useToastStore.setState({ toasts: [], addToast });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const toasts = () => useToastStore.getState().toasts.map((t) => t.message);

function setUp() {
  const room = fakeRoom();
  const hook = renderHook(() => useRecoverUndecryptableTracks(room as unknown as Room));
  return { room, ...hook };
}

describe("a track whose decryption could not be set up", () => {
  it("should subscribe a wanted mic once more, without a toast", () => {
    const { room } = setUp();
    const mic = publication(Track.Source.Microphone, "TR_mic");

    room.emit(participant("bob", "Bob", [mic]));

    expect(mic.setSubscribed).toHaveBeenCalledExactlyOnceWith(true);
    expect(toasts()).toEqual([]);
  });

  it("should name the person once without duplicating immediate retries", () => {
    const { room } = setUp();
    const mic = publication(Track.Source.Microphone, "TR_mic");
    const bob = participant("bob", "Bob", [mic]);

    room.emit(bob);
    mic.isDesired = false; // the retry failed the same way
    room.emit(bob);
    // More errors from Bob (frame errors of a watched share, say) while a retry is pending.
    room.emit(bob);
    room.emit(bob);

    expect(mic.setSubscribed).toHaveBeenCalledTimes(1);
    expect(toasts()).toEqual(["Bob's audio could not be decrypted"]);
  });

  it("should retry a mic again when it fails long after the last retry", () => {
    const { room } = setUp();
    const mic = publication(Track.Source.Microphone, "TR_mic");
    const bob = participant("bob", "Bob", [mic]);
    room.emit(bob);
    mic.isDesired = false;
    room.emit(bob); // given up

    vi.advanceTimersByTime(RETRY_WINDOW_MS + 1);
    room.emit(bob);

    expect(mic.setSubscribed).toHaveBeenCalledTimes(2);
  });

  it("should show the generic toast for an error that touches no track, at most once per gap", () => {
    // Counted where they are added: a toast leaves the list by itself after its duration.
    const added = vi.spyOn(useToastStore.getState(), "addToast");
    const { room } = setUp();
    const mic = publication(Track.Source.Microphone, "TR_mic", true); // a frame error: still wanted
    const bob = participant("bob", "Bob", [mic]);

    room.emit(bob);
    room.emit(bob);
    room.emit(undefined);
    expect(added).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(GENERIC_TOAST_GAP_MS + 1);
    room.emit(bob);

    expect(added).toHaveBeenCalledTimes(2);
    expect(added).toHaveBeenLastCalledWith("error", "Voice encryption error", 8000);
  });

  it("should not add the generic toast to a failure it acts on", () => {
    const { room } = setUp();
    const mic = publication(Track.Source.Microphone, "TR_mic");
    const bob = participant("bob", "Bob", [mic]);

    room.emit(bob); // retried
    mic.isDesired = false;
    room.emit(bob); // given up

    expect(toasts()).toEqual(["Bob's audio could not be decrypted"]);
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
    // Nothing to recover: the error reaches the user as the generic toast, once.
    expect(toasts()).toEqual(["Voice encryption error"]);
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

it.each(["wanted", "deafened", "left", "unmounted"])("rechecks mic recovery after repeated errors when %s", (state) => {
  const { room, unmount } = setUp();
  const mic = publication(Track.Source.Microphone, "mic");
  const bob = participant("bob", "Bob", [mic]);
  room.remoteParticipants.set("bob", bob);
  room.emit(bob);
  mic.isDesired = false;
  room.emit(bob);
  if (state === "deafened") useVoiceStore.setState({ isDeafened: true });
  if (state === "left") room.remoteParticipants.clear();
  if (state === "unmounted") unmount();
  vi.advanceTimersByTime(10000);
  expect(mic.setSubscribed).toHaveBeenCalledTimes(state === "wanted" ? 2 : 1);
});

it("stops at two delayed microphone retries even if each setup fails again", () => {
  const { room } = setUp();
  const mic = publication(Track.Source.Microphone, "mic");
  const bob = participant("bob", "Bob", [mic]);
  room.remoteParticipants.set("bob", bob);
  room.emit(bob);
  const notify = vi.spyOn(useToastStore.getState(), "addToast");
  for (const ms of [5000, 20000, 30000]) {
    mic.isDesired = false;
    room.emit(bob);
    vi.advanceTimersByTime(ms);
  }
  expect(mic.setSubscribed).toHaveBeenCalledTimes(3);
  expect(notify).toHaveBeenCalledTimes(1);
});
