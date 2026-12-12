/**
 * A voice channel's tab closes when the call leaves the channel. A move followed by the native engine
 * goes from channel to channel with no leave in between, and left the old channel's tab open.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));

import { useVoiceTabCleanup } from "./useVoiceTabCleanup";
import { useVoiceStore } from "../stores/voiceStore";
import { useUIStore } from "../stores/uiStore";

function openVoiceTabs(): string[] {
  return Object.values(useUIStore.getState().panels).flatMap((panel) =>
    panel.tabs.filter((tab) => tab.type === "voice").map((tab) => tab.channelId)
  );
}

beforeEach(() => {
  useVoiceStore.setState({ currentVoiceChannelId: "vc-old" });
  for (const channelId of openVoiceTabs()) useUIStore.getState().closeVoiceTabs(channelId);
  useUIStore.getState().openTab("vc-old", "voice", "Old");
});

describe("a voice channel's tabs", () => {
  it("should close when the call moves to another channel without leaving", () => {
    renderHook(() => useVoiceTabCleanup());

    act(() => {
      useUIStore.getState().openTab("vc-new", "voice", "New");
      useVoiceStore.setState({ currentVoiceChannelId: "vc-new" });
    });

    expect(openVoiceTabs()).toEqual(["vc-new"]);
  });

  it("should close when the call leaves", () => {
    renderHook(() => useVoiceTabCleanup());

    act(() => useVoiceStore.setState({ currentVoiceChannelId: null }));

    expect(openVoiceTabs()).toEqual([]);
  });

  it("should stay while the call stays in the channel", () => {
    renderHook(() => useVoiceTabCleanup());

    act(() => useVoiceStore.setState({ isMuted: true }));

    expect(openVoiceTabs()).toEqual(["vc-old"]);
  });
});
