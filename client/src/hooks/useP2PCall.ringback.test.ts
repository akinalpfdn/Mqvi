import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useAuthStore } from "../stores/authStore";
import { useP2PCallStore } from "../stores/p2pCallStore";
import { useP2PCall } from "./useP2PCall";
import type { P2PCall } from "../types";

const { start, stop } = vi.hoisted(() => {
  const stop = vi.fn();
  return { stop, start: vi.fn(() => stop) };
});
vi.mock("../utils/sounds", async (original) => ({
  ...await original<typeof import("../utils/sounds")>(), startRingback: start,
}));

it("rings only for the outgoing call, once per id, and stops on answer, replacement or teardown", () => {
  const update = (id: string, caller: string, status = "ringing") =>
    act(() => useP2PCallStore.setState({ activeCall: { id, caller_id: caller, status } as P2PCall }));
  useAuthStore.setState({ user: { id: "me" } as never });
  const join = vi.spyOn(useP2PCallStore.getState(), "joinCallRoom").mockResolvedValue(undefined);
  const { unmount } = renderHook(() => useP2PCall());
  update("1", "peer");
  expect(start).not.toHaveBeenCalled();
  update("2", "me");
  update("2", "me");
  expect(start).toHaveBeenCalledOnce();
  update("2", "me", "active");
  expect(stop).toHaveBeenCalledOnce();
  update("3", "me");
  update("4", "me");
  expect(stop).toHaveBeenCalledTimes(2);
  unmount();
  expect(stop).toHaveBeenCalledTimes(3);
  useP2PCallStore.setState({ activeCall: null });
  join.mockRestore();
});
