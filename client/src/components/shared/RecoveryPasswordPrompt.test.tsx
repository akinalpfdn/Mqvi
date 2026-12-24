import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import RecoveryPasswordPrompt from "./RecoveryPasswordPrompt";
import * as e2eeApi from "../../api/e2ee";
import * as deviceManager from "../../crypto/deviceManager";
import * as keyBackup from "../../crypto/keyBackup";
import type { KeyMaterial } from "../../crypto/types";
import { useE2EEStore } from "../../stores/e2eeStore";
import { useToastStore } from "../../stores/toastStore";

const BACKUP = { success: true, data: { encrypted_data: "", nonce: "", salt: "" } } as Awaited<ReturnType<typeof e2eeApi.downloadKeyBackup>>;
const download = vi.spyOn(e2eeApi, "downloadKeyBackup");
const open = vi.spyOn(keyBackup, "openBackup");
const adopt = vi.spyOn(deviceManager, "adoptRestoredKeys");

const toasts = () => useToastStore.getState().toasts.map(({ type, message }) => ({ type, message }));
const text = (key: string) => i18n.t(`e2ee:${key}`);

async function submit() {
  render(<RecoveryPasswordPrompt />);
  fireEvent.click(screen.getByText(text("restoreFromRecovery")));
  fireEvent.change(screen.getByPlaceholderText(text("recoveryPasswordPlaceholder")), { target: { value: "password" } });
  fireEvent.click(screen.getByText(text("restoreButton")));
  await waitFor(() => expect(screen.getByText(text("restoreButton")).hasAttribute("disabled")).toBe(false));
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  useToastStore.setState({ toasts: [] });
  useE2EEStore.setState({ ...useE2EEStore.getInitialState(), initStatus: "ready", localDeviceId: "device", hasRecoveryBackup: true });
  download.mockReset().mockResolvedValue(BACKUP);
  open.mockReset().mockResolvedValue({} as KeyMaterial);
  adopt.mockReset().mockResolvedValue("restored-device");
});
afterEach(cleanup);

describe("a restore that did not work", () => {
  it("should blame the password only when the backup did not open with it", async () => {
    open.mockResolvedValue(null);
    await submit();
    expect(toasts()).toEqual([{ type: "error", message: text("restoreInvalidPassword") }]);
  });

  it("should say so when the server has no backup", async () => {
    download.mockResolvedValue({ success: true, data: null } as typeof BACKUP);
    await submit();
    expect(toasts()).toEqual([{ type: "error", message: text("restoreNoBackup") }]);
  });

  it.each([
    ["the server cannot be reached", () => download.mockResolvedValue({ success: false, error: "offline" } as typeof BACKUP)],
    ["the request breaks", () => download.mockRejectedValue(new Error("offline"))],
    ["the keys cannot be stored", () => adopt.mockRejectedValue(new Error("disk full"))],
  ])("should not blame the password when %s", async (_, fail) => {
    fail();
    await submit();
    expect(toasts()).toEqual([{ type: "error", message: text("restoreFailed") }]);
  });

  it("should stay silent when the user signed out meanwhile", async () => {
    adopt.mockImplementation(async () => {
      useE2EEStore.setState({ localDeviceId: null });
      return "restored-device";
    });
    await submit();
    expect(toasts()).toEqual([]);
  });
});

it("should have the restore messages in every language", () => {
  for (const key of ["restoreFailed", "restoreNoBackup", "restoreInvalidPassword"]) {
    const [en, tr] = ["en", "tr"].map(lng => i18n.getFixedT(lng, "e2ee")(key));
    expect(en).not.toBe(key);
    expect(tr).not.toBe(key);
    expect(tr).not.toBe(en);
  }
});
