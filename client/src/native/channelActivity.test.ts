import { expect, it, vi } from "vitest";
import { bindChannelActivity, channelActivityKey } from "./channelActivity";

vi.mock("../utils/constants", () => ({ isCapacitor: () => true }));

it("keeps a native speech key across reconnects only for the same join", () => {
  bindChannelActivity("one");
  const first = channelActivityKey();
  expect(first).toMatch(/^[0-9a-f]{64}$/);
  bindChannelActivity("one");
  expect(channelActivityKey("one")).toBe(first);
  bindChannelActivity("two");
  expect(channelActivityKey()).not.toBe(first);
  expect(channelActivityKey("one")).toBeUndefined();
  bindChannelActivity(null);
  expect(channelActivityKey()).toBeUndefined();
});
