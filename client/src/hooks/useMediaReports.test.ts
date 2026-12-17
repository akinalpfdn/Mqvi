import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useMediaReports } from "./useMediaReports";

const mocks = vi.hoisted(() => ({
  platform: "ios",
  read: vi.fn(),
  report: vi.fn(),
  remove: vi.fn(),
  listeners: {} as Record<string, (data: { event?: string }) => void>,
}));
function listen(name: string, handler: (data: { event?: string }) => void) {
  mocks.listeners[name] = handler;
  return Promise.resolve({ remove: mocks.remove });
}
vi.mock("../utils/constants", () => ({ SERVER_URL: "server", getCapacitorPlatform: () => mocks.platform }));
vi.mock("../stores/authStore", () => ({ useAuthStore: () => "owner" }));
vi.mock("../api/client", () => ({ getAccessToken: () => "a." + btoa('{"user_id":"owner"}') + ".c" }));
vi.mock("../errorReporting", () => ({ reportMedia: mocks.report }));
vi.mock("../utils/nativePlugins", () => ({ NativeVoice: { addListener: listen } }));
vi.mock("@capacitor/app", () => ({ App: { addListener: listen } }));
vi.mock("../native/callNotifications", () => ({
  P2PCall: { takeMediaReports: mocks.read, addListener: listen },
}));
afterEach(() => { vi.clearAllMocks(); });

it("takes cold iOS reports for this owner only, ignoring unsupported native fields", async () => {
  const item = { event: "callkit.incoming.refused", code: 3, occurred_at: 123 };
  mocks.read.mockResolvedValue({ reports: [item, { event: "apns.voip.accepted" }] });
  const { unmount } = renderHook(useMediaReports);
  await waitFor(() => expect(mocks.report).toHaveBeenCalledExactlyOnceWith(item.event, item));
  expect(mocks.read).toHaveBeenCalledWith({ account: "owner", server: "server" });
  unmount();
  mocks.listeners.mediaReportsReady({});
  expect(mocks.read).toHaveBeenCalledOnce();
});

it("forwards Android failures only while mounted", () => {
  mocks.platform = "android";
  const { unmount } = renderHook(useMediaReports);
  mocks.listeners.nativeMediaReport({ event: "pip.start.denied" });
  unmount();
  mocks.listeners.nativeMediaReport({ event: "mic.switch.failed" });
  expect(mocks.report).toHaveBeenCalledExactlyOnceWith("pip.start.denied");
});
