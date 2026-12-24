/** Losing a server ends the call held in it, and the server is told that is what ended it. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ announceVoiceLeave: vi.fn() }));
vi.mock("./shared/voiceLeaveOutbox", () => ({ announceVoiceLeave: h.announceVoiceLeave, forgetVoiceLeave: vi.fn() }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));

import { useServerStore } from "./serverStore";
import { useVoiceStore } from "./voiceStore";

const leaveVoiceChannel = vi.fn();

beforeEach(() => {
  h.announceVoiceLeave.mockReset();
  leaveVoiceChannel.mockReset();
  useServerStore.setState({ servers: [], activeServerId: null, activeServer: null });
  useVoiceStore.setState({ currentVoiceChannelId: "vc", currentVoiceServerId: "srv", leaveVoiceChannel });
});

describe("losing a server while in voice", () => {
  it("should report server_removed when the call is in that server", () => {
    useServerStore.getState().handleServerDelete("srv");

    expect(h.announceVoiceLeave).toHaveBeenCalledExactlyOnceWith("vc", "server_removed");
    expect(leaveVoiceChannel).toHaveBeenCalledOnce();
  });

  it("should keep a call held in another server", () => {
    useServerStore.getState().handleServerDelete("other");

    expect(h.announceVoiceLeave).not.toHaveBeenCalled();
    expect(leaveVoiceChannel).not.toHaveBeenCalled();
  });
});
