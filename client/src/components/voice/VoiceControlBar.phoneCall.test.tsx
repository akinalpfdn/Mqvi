/** On a phone the share button sits behind ⋯ and the deafen button picks the output; a tablet's row has room for it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("../../utils/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/constants")>()),
  isCapacitor: () => true,
}));
vi.mock("../../utils/nativePlugins", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/nativePlugins")>()),
  usesNativeVoice: () => true,
}));
vi.mock("../soundboard/SoundboardPanel", () => ({ default: () => null }));

import VoiceControlBar from "./VoiceControlBar";
import VoiceActionsProvider from "./VoiceActionsProvider";
import { DirectCallContext } from "./directCall";
import { useNativeAudioRouteStore } from "../../stores/nativeAudioRouteStore";
import { useVoiceStore } from "../../stores/voiceStore";
import type { P2PCall } from "../../types";

const toggleScreenShare = vi.fn();

function renderCallBar(isPhone: boolean, call: P2PCall | null = { id: "call-1", status: "active" } as P2PCall) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: isPhone && query.includes("max-width: 768px"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  render(
    <VoiceActionsProvider value={{ toggleMute: () => {}, toggleDeafen: () => {}, toggleScreenShare, leaveVoice: () => {} }}>
      <DirectCallContext.Provider value={call}>
        <VoiceControlBar floats={false} />
      </DirectCallContext.Provider>
    </VoiceActionsProvider>
  );
  return within(screen.getByRole("toolbar", { name: "Voice controls" }));
}

beforeEach(() => {
  toggleScreenShare.mockReset();
  useVoiceStore.setState({ voiceTarget: { kind: "call", callId: "call-1" }, currentVoiceChannelId: null, isStreaming: false });
});

afterEach(() => {
  act(() => useVoiceStore.setState({ voiceTarget: null, isStreaming: false }));
  vi.unstubAllGlobals();
});

describe("sharing the screen from the phone app's call bar", () => {
  it("should start and stop from the more menu on a phone, and show there that it runs", () => {
    const row = renderCallBar(true);
    expect(row.queryByRole("button", { name: "Share Screen" })).toBeNull();
    const more = row.getByRole("button", { name: "More options" });
    const idle = more.className;

    fireEvent.click(more);
    fireEvent.click(screen.getByRole("button", { name: "Share Screen" }));
    expect(toggleScreenShare).toHaveBeenCalledTimes(1);
    expect(more).toHaveAttribute("aria-expanded", "false");

    act(() => useVoiceStore.setState({ isStreaming: true }));
    expect(more.className).not.toBe(idle);
    fireEvent.click(more);
    fireEvent.click(screen.getByRole("button", { name: "Stop Sharing" }));
    expect(toggleScreenShare).toHaveBeenCalledTimes(2);
  });

  it("should pick the output from the deafen button, not from one of its own", () => {
    const row = renderCallBar(true, null);
    act(() => useNativeAudioRouteStore.setState({ route: {
      generation: 1, revision: 1, status: "active", currentId: "s", pendingId: null, preferred: { kind: "speaker", id: "s" },
      devices: [{ id: "automatic", kind: "automatic", selectable: true }, { id: "s", kind: "speaker", selectable: true }],
    } }));
    expect(row.getAllByRole("button", { name: /Deafen|Audio device/ })).toHaveLength(1);
    expect(row.getByRole("button", { name: "Deafen. Audio device: Speaker" })).toBeInTheDocument();
    expect(row.queryByRole("button", { name: "Share Screen" })).toBeNull();
    act(() => useNativeAudioRouteStore.setState(useNativeAudioRouteStore.getInitialState()));
  });

  it("should offer the share quality beside it", () => {
    fireEvent.click(renderCallBar(true).getByRole("button", { name: "More options" }));
    fireEvent.click(screen.getByRole("button", { name: "Screen share options" }));
    fireEvent.click(screen.getByRole("button", { name: "1080p 30fps" }));

    expect(useVoiceStore.getState().screenShareQuality).toBe("1080p");
  });

  it("should keep the button in the row on a tablet", () => {
    const row = renderCallBar(false);
    expect(row.getByRole("button", { name: "Deafen" })).toBeInTheDocument();
    expect(row.getByRole("button", { name: "Output options" })).toBeInTheDocument();

    fireEvent.click(row.getByRole("button", { name: "Share Screen" }));
    expect(toggleScreenShare).toHaveBeenCalledTimes(1);
  });
});
