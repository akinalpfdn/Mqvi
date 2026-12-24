import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));

import { useRegisterVoiceLeave } from "./useRegisterVoiceLeave";
import { leaveVoiceForCall } from "../stores/shared/voiceControl";
import { useVoiceStore } from "../stores/voiceStore";

const endVoice = vi.fn();

beforeEach(() => {
  endVoice.mockReset();
  useVoiceStore.setState({ currentVoiceChannelId: "vc", _onLeaveCallback: null });
});

describe("useRegisterVoiceLeave", () => {
  it("should end channel voice as dm_call when a DM call starts", () => {
    renderHook(() => useRegisterVoiceLeave(endVoice));

    leaveVoiceForCall();

    expect(endVoice).toHaveBeenCalledExactlyOnceWith("dm_call");
  });

  it("should end nothing when a DM call starts outside channel voice", () => {
    useVoiceStore.setState({ currentVoiceChannelId: null });
    renderHook(() => useRegisterVoiceLeave(endVoice));

    leaveVoiceForCall();

    expect(endVoice).not.toHaveBeenCalled();
  });

  it("should pass on the reason a store gives, until it unmounts", () => {
    const { unmount } = renderHook(() => useRegisterVoiceLeave(endVoice));

    useVoiceStore.getState()._onLeaveCallback?.("tab_closed");
    unmount();
    leaveVoiceForCall();

    expect(endVoice).toHaveBeenCalledExactlyOnceWith("tab_closed");
    expect(useVoiceStore.getState()._onLeaveCallback).toBeNull();
  });
});
