import { beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ value: "web" }));
vi.mock("../utils/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/constants")>()),
  getCapacitorPlatform: () => platform.value,
}));

const adoptableCall = vi.hoisted(() => vi.fn());
vi.mock("../utils/nativePlugins", () => ({ NativeVoice: { adoptableCall } }));

import { claimsNativeMediaSocket, findAdoptableNativeCall } from "./callRoom";
import { SERVER_URL } from "../utils/constants";
import { INSTANCE_ID } from "../utils/deviceId";

describe("native call media", () => {
  beforeEach(() => {
    platform.value = "web";
    adoptableCall.mockReset();
  });

  it.each(["ios", "android"])("checks the current server and page on %s before adoption", async (name) => {
    platform.value = name;
    const candidate = { callId: "call", instanceId: "old-page" };
    adoptableCall.mockResolvedValueOnce(candidate).mockResolvedValueOnce({});
    await expect(findAdoptableNativeCall()).resolves.toEqual(candidate);
    expect(adoptableCall).toHaveBeenCalledWith({ server: SERVER_URL, instanceId: INSTANCE_ID });
    await expect(findAdoptableNativeCall()).resolves.toBeNull();
  });

  it("skips the native bridge on the web", async () => {
    await expect(findAdoptableNativeCall()).resolves.toBeNull();
    expect(adoptableCall).not.toHaveBeenCalled();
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
