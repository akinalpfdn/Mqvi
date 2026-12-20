import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useVoiceActivityReporter } from "./useVoiceActivityReporter";
import { useVoiceStore } from "../stores/voiceStore";
import { useAuthStore } from "../stores/authStore";
import { sendVoiceJoin } from "../stores/shared/voiceJoin";
import type { User } from "../types";

const TICK = 30_000;

type ElectronWindow = { electronAPI?: { getSystemIdleTime: () => Promise<number> } };

function setSystemIdle(seconds: number) {
  (window as unknown as ElectronWindow).electronAPI = { getSystemIdleTime: async () => seconds };
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Start in an existing voice session. */
async function mountInVoice() {
  const sendWS = vi.fn();
  renderHook(() => useVoiceActivityReporter({ sendWS }));
  await advance(0);
  return sendWS;
}

beforeEach(() => {
  vi.useFakeTimers();
  // Fixture: only the id is read.
  useAuthStore.setState({ user: { id: "me" } as User });
  useVoiceStore.setState({
    currentVoiceChannelId: "voice-1",
    voiceJoinId: "join-1",
    isMuted: false,
    isServerMuted: false,
    activeSpeakers: {},
    isStreaming: false,
    watchingScreenShares: {},
  });
});

afterEach(() => {
  delete (window as unknown as ElectronWindow).electronAPI;
  vi.useRealTimers();
});

describe("useVoiceActivityReporter", () => {
  it.each([false, true])("carries actual speech across a lost socket (send returned %s)", async (sent) => {
    const send = vi.fn(() => sent);
    renderHook(() => useVoiceActivityReporter({ sendWS: send }));
    act(() => useVoiceStore.getState().setActiveSpeakers(["me"]));
    act(() => useVoiceStore.getState().setActiveSpeakers([]));
    await advance(10_000);
    sendVoiceJoin(send, "voice-1", "reassert");
    expect(send).toHaveBeenLastCalledWith("voice_join", expect.objectContaining({ activity_age_ms: 10_000 }));
    await advance(35_000);
    sendVoiceJoin(send, "voice-1", "join");
    expect(send).toHaveBeenLastCalledWith("voice_join", expect.objectContaining({ activity_age_ms: 45_000 }));
    await advance(15_000);
    sendVoiceJoin(send, "voice-1", "reassert");
    expect(send).toHaveBeenLastCalledWith("voice_join", expect.not.objectContaining({ activity_age_ms: expect.anything() }));
  });

  it("never transfers activity to another channel or join", async () => {
    const send = await mountInVoice();
    act(() => useVoiceStore.getState().setActiveSpeakers(["me"]));
    sendVoiceJoin(send, "voice-2", "reassert");
    act(() => useVoiceStore.setState({ voiceJoinId: "join-2" }));
    sendVoiceJoin(send, "voice-1", "join");
    expect(send).not.toHaveBeenCalledWith("voice_join", expect.objectContaining({ activity_age_ms: expect.anything() }));
  });

  it("does not treat mounting or re-registering the same call as user input", async () => {
    const sendWS = vi.fn();
    const { rerender } = renderHook(({ send }) => useVoiceActivityReporter({ sendWS: send }), {
      initialProps: { send: sendWS },
    });
    await advance(TICK * 2);
    const next = vi.fn();
    rerender({ send: next });
    await advance(TICK);
    expect(sendWS).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it("keeps reporting continuous local speech over a full timeout", async () => {
    const sendWS = await mountInVoice();
    act(() => useVoiceStore.getState().setActiveSpeakers(["me"]));
    await advance(65 * 60_000);
    expect(sendWS.mock.calls.length).toBeGreaterThanOrEqual(130);
  });

  it("counts a muted desktop player's system input even with no window events", async () => {
    useVoiceStore.setState({ isMuted: true });
    setSystemIdle(3);
    const sendWS = await mountInVoice();
    await advance(65 * 60_000);
    expect(sendWS).toHaveBeenCalledTimes(130);
  });

  it("does not count a stale speaking indicator after mute", async () => {
    const sendWS = await mountInVoice();
    act(() => useVoiceStore.setState({ isMuted: true, activeSpeakers: { me: true } }));
    await advance(TICK * 3);
    expect(sendWS).not.toHaveBeenCalled();
  });

  it("ignores an idle reading from the previous call in the same channel", async () => {
    let finish!: (seconds: number) => void;
    const idle = new Promise<number>((resolve) => { finish = resolve; });
    (window as unknown as ElectronWindow).electronAPI = { getSystemIdleTime: () => idle };
    const sendWS = await mountInVoice();
    await advance(TICK);
    act(() => useVoiceStore.setState({ voiceJoinId: "join-2" }));
    finish(0);
    await advance(0);
    expect(sendWS).not.toHaveBeenCalled();
  });

  it("keeps a muted listener active while watching a share", async () => {
    const sendWS = await mountInVoice();
    act(() => useVoiceStore.setState({ isMuted: true, watchingScreenShares: { friend: true } }));
    await advance(TICK * 3);
    expect(sendWS).toHaveBeenCalledTimes(3);
  });

  it("should not report activity when only another participant is speaking", async () => {
    const sendWS = await mountInVoice();

    act(() => useVoiceStore.setState({ activeSpeakers: { someoneElse: true } }));
    await advance(TICK * 3);

    expect(sendWS).not.toHaveBeenCalled();
  });

  it("should report activity when the local user speaks between two ticks", async () => {
    const sendWS = await mountInVoice();
    await advance(TICK);

    act(() => useVoiceStore.setState({ activeSpeakers: { me: true } }));
    act(() => useVoiceStore.setState({ activeSpeakers: {} }));
    await advance(TICK);

    expect(sendWS).toHaveBeenCalledWith("voice_activity");
  });

  it("should report activity on desktop when there was input in another app since the last tick", async () => {
    setSystemIdle(5);
    const sendWS = await mountInVoice();

    await advance(TICK);

    expect(sendWS).toHaveBeenCalledWith("voice_activity");
  });

  it("should not report activity on desktop when the computer has been untouched for a whole tick", async () => {
    setSystemIdle(TICK / 1000);
    const sendWS = await mountInVoice();

    await advance(TICK * 3);

    expect(sendWS).not.toHaveBeenCalled();
  });

  it("should keep reporting activity while the user is streaming", async () => {
    const sendWS = await mountInVoice();

    act(() => useVoiceStore.setState({ isStreaming: true }));
    await advance(TICK);

    expect(sendWS).toHaveBeenCalledWith("voice_activity");
  });

  it("should not report activity when the user is not in voice", async () => {
    setSystemIdle(0);
    useVoiceStore.setState({ currentVoiceChannelId: null, activeSpeakers: { me: true } });
    const sendWS = vi.fn();
    renderHook(() => useVoiceActivityReporter({ sendWS }));

    await advance(TICK * 2);

    expect(sendWS).not.toHaveBeenCalled();
  });
});
