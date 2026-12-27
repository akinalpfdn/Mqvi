import { describe, it, expect } from "vitest";
import { isRoomKey } from "./roomKey";

describe("isRoomKey", () => {
  it("should accept a channel's key, and null for a call's room, which has none", () => {
    expect(isRoomKey("pass")).toBe(true);
    expect(isRoomKey(null)).toBe(true);
  });

  it("should refuse a key that is missing or empty, so the share never goes out in the clear", () => {
    for (const value of [undefined, "", false, 0, {}]) expect(isRoomKey(value)).toBe(false);
  });
});
