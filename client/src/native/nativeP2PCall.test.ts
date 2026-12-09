import { beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ value: "web" }));
vi.mock("../utils/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/constants")>()),
  getCapacitorPlatform: () => platform.value,
}));

import { claimsNativeMediaSocket, usesNativeCallMedia } from "./nativeP2PCall";

describe("native call media", () => {
  beforeEach(() => {
    platform.value = "web";
  });

  it("should run call media natively on both mobile apps", () => {
    for (const p of ["ios", "android"]) {
      platform.value = p;
      expect(usesNativeCallMedia()).toBe(true);
    }
    platform.value = "web";
    expect(usesNativeCallMedia()).toBe(false);
  });

  it("should claim native media on the socket only on iOS, where a VoIP token backs it", () => {
    // Android proves its media with keep-alives; a claim would hold a dead app's call for hours.
    const claims = ["ios", "android", "web"].map((p) => {
      platform.value = p;
      return claimsNativeMediaSocket();
    });
    expect(claims).toEqual([true, false, false]);
  });
});
