import { describe, expect, it } from "vitest";
import { submenuSide } from "./audioDevicePosition";

describe("submenuSide", () => {
  it("should open beside the popup on the right when the screen has room", () => {
    expect(submenuSide({ left: 300, right: 560 }, 1440)).toBe("right");
  });

  it("should open on the left when the right side has no room", () => {
    expect(submenuSide({ left: 1100, right: 1360 }, 1440)).toBe("left");
  });

  it("should open inside the popup on a phone where neither side has room", () => {
    // 412 px wide phone, popup clamped against the right edge (layout read off the 2026-12-08 phone screenshot).
    expect(submenuSide({ left: 107, right: 404 }, 412)).toBe("inline");
  });
});
