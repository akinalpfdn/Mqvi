/** A block that did not happen must never look as if it had. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ blockUser: vi.fn(), unblockUser: vi.fn(), listBlocked: vi.fn() }));
vi.mock("../api/block", () => api);
vi.mock("../i18n", () => ({ default: { t: (key: string) => key } }));

import type { User } from "../types";
import { useAuthStore } from "./authStore";
import { useBlockStore } from "./blockStore";
import { useToastStore } from "./toastStore";

const toasts = () => useToastStore.getState().toasts.map((t) => [t.type, t.message]);

beforeEach(() => {
  useAuthStore.setState({ user: { id: "me" } as User });
  useBlockStore.setState({ ...useBlockStore.getInitialState(), blockedUserIds: ["old"] });
  useToastStore.setState({ toasts: [] });
});

describe("blocking", () => {
  it.each([0, 404, 500])("should say so when it failed (%s)", async (httpStatus) => {
    api.blockUser.mockResolvedValue({ success: false, httpStatus });
    expect(await useBlockStore.getState().blockUser("u")).toBe(false);
    expect(useBlockStore.getState().blockedUserIds).toEqual(["old"]);
    expect(toasts()).toEqual([["error", "dm:blockFailed"]]);
  });

  it("should count as done when another device blocked them already", async () => {
    api.blockUser.mockResolvedValue({ success: false, httpStatus: 409 });
    expect(await useBlockStore.getState().blockUser("u")).toBe(true);
    expect(useBlockStore.getState().blockedUserIds).toEqual(["old", "u"]);
    expect(toasts()).toEqual([["success", "dm:userBlocked"]]);
  });

  it("should say so when lifting one failed", async () => {
    api.unblockUser.mockResolvedValue({ success: false, httpStatus: 0 });
    expect(await useBlockStore.getState().unblockUser("old")).toBe(false);
    expect(useBlockStore.getState().blockedUserIds).toEqual(["old"]);
    expect(toasts()).toEqual([["error", "dm:unblockFailed"]]);
  });
});
