/**
 * Members' server mute and deafen per server, as the server keeps them: the store mirrors its list,
 * follows voice_moderation_update, and reports a refused change instead of showing it as done.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const api = vi.hoisted(() => ({
  listVoiceModeration: vi.fn(),
  setVoiceModeration: vi.fn(),
}));
vi.mock("../api/voiceModeration", () => api);
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));

const addToast = vi.fn();
vi.mock("./toastStore", () => ({
  useToastStore: { getState: () => ({ addToast }) },
}));

const { useVoiceModerationStore, storedVoiceModeration, NO_VOICE_MODERATION } = await import("./voiceModerationStore");

beforeEach(() => {
  useVoiceModerationStore.setState({ byServer: {} });
  api.listVoiceModeration.mockReset();
  api.setVoiceModeration.mockReset();
  addToast.mockReset();
});

describe("voice moderation store", () => {
  it("should know nothing about a server whose list has not arrived", () => {
    expect(storedVoiceModeration("s1", "u1")).toBeNull();
  });

  it("should give neither for a member without a row once the list arrived", async () => {
    api.listVoiceModeration.mockResolvedValue({ success: true, data: { u2: { server_muted: true, server_deafened: false } } });

    await useVoiceModerationStore.getState().fetchServer("s1");

    expect(storedVoiceModeration("s1", "u1")).toEqual(NO_VOICE_MODERATION);
    expect(storedVoiceModeration("s1", "u2")).toEqual({ server_muted: true, server_deafened: false });
  });

  it("should follow an update from the server", () => {
    useVoiceModerationStore.getState().handleUpdate({ server_id: "s1", user_id: "u1", server_muted: false, server_deafened: true });

    expect(useVoiceModerationStore.getState().byServer.s1.u1).toEqual({ server_muted: false, server_deafened: true });
  });

  it("should drop a member whose flags were both lifted", () => {
    useVoiceModerationStore.setState({ byServer: { s1: { u1: { server_muted: true, server_deafened: false } } } });

    useVoiceModerationStore.getState().handleUpdate({ server_id: "s1", user_id: "u1", server_muted: false, server_deafened: false });

    expect(useVoiceModerationStore.getState().byServer.s1).toEqual({});
  });

  it("should store what the server stored after a change", async () => {
    api.setVoiceModeration.mockResolvedValue({ success: true, data: { server_muted: true, server_deafened: false } });

    const ok = await useVoiceModerationStore.getState().setModeration("s1", "u1", { server_muted: true });

    expect(ok).toBe(true);
    expect(api.setVoiceModeration).toHaveBeenCalledWith("s1", "u1", { server_muted: true });
    expect(storedVoiceModeration("s1", "u1")).toEqual({ server_muted: true, server_deafened: false });
  });

  it("should report a refused change and keep the flags as they were", async () => {
    api.setVoiceModeration.mockResolvedValue({ success: false, error: "insufficient role hierarchy" });

    const ok = await useVoiceModerationStore.getState().setModeration("s1", "u1", { server_muted: true });

    expect(ok).toBe(false);
    expect(addToast).toHaveBeenCalledWith("error", "common:voiceModerationFailed");
    expect(useVoiceModerationStore.getState().byServer.s1).toBeUndefined();
  });
});
