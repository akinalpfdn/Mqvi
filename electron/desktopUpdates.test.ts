import { expect, it, vi } from "vitest";
import { createDesktopUpdates } from "./desktopUpdates";

const release = { isUpdateAvailable: true, updateInfo: { version: "4.0.0" } };

function setup() {
  const updater = {
    checkForUpdates: vi.fn(async () => release),
    downloadUpdate: vi.fn(async () => ["installer"]),
    quitAndInstall: vi.fn(),
  };
  const publish = vi.fn();
  return { updater, publish, updates: createDesktopUpdates(updater, publish) };
}

it("stays silent while checking and replays the current mandatory progress to late renderers", async () => {
  const { updater, publish, updates } = setup();
  const check = Promise.withResolvers<typeof release>();
  const download = Promise.withResolvers<string[]>();
  updater.checkForUpdates.mockReturnValueOnce(check.promise);
  updater.downloadUpdate.mockReturnValueOnce(download.promise);
  const pending = updates.check();
  await updates.check();
  expect(publish).not.toHaveBeenCalled();
  expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
  check.resolve(release);
  await vi.waitFor(() => expect(updater.downloadUpdate).toHaveBeenCalledOnce());
  updates.progress(42.7);
  updates.progress(18);
  updates.progress(NaN);
  expect(updates.snapshot()).toEqual({ status: "downloading", version: "4.0.0", required: true, progress: 43 });
  updates.install();
  await updates.check();
  expect(updater.quitAndInstall).not.toHaveBeenCalled();
  download.resolve(["installer"]);
  await pending;
  updates.progress(96);
  expect(updates.snapshot()).toMatchObject({ status: "ready", required: true, progress: 100 });
  updates.install();
  updates.install();
  expect(updater.quitAndInstall).toHaveBeenCalledExactlyOnceWith(true, true);
  updates.error();
  expect(updates.snapshot().status).toBe("installFailed");
});

it.each(["offline", "current"])("never locks an %s launch and keeps later releases optional", async (reason) => {
  const { updater, publish, updates } = setup();
  if (reason === "offline") updater.checkForUpdates.mockRejectedValueOnce(new Error("offline"));
  else updater.checkForUpdates.mockResolvedValueOnce({ ...release, isUpdateAvailable: false });
  await updates.check();
  expect(publish).not.toHaveBeenCalled();
  expect(updater.downloadUpdate).not.toHaveBeenCalled();
  updater.downloadUpdate.mockRejectedValueOnce(new Error("interrupted"));
  await updates.check();
  expect(updates.snapshot().status).toBe("idle");
  await updates.check();
  expect(updates.snapshot()).toMatchObject({ status: "ready", required: false });
  await updates.check();
  expect(updater.downloadUpdate).toHaveBeenCalledTimes(2);
  expect(updater.quitAndInstall).not.toHaveBeenCalled();
});

it("keeps a failed mandatory download locked and retries only once without polling again", async () => {
  const { updater, updates } = setup();
  updater.downloadUpdate.mockRejectedValueOnce(new Error("interrupted"));
  await updates.check();
  await updates.check();
  expect(updates.snapshot()).toMatchObject({ status: "downloadFailed", required: true });
  await Promise.all([updates.retry(), updates.retry()]);
  expect(updater.checkForUpdates).toHaveBeenCalledOnce();
  expect(updater.downloadUpdate).toHaveBeenCalledTimes(2);
  expect(updates.snapshot()).toMatchObject({ status: "ready", required: true });
  updater.quitAndInstall.mockImplementationOnce(() => { throw new Error("installer unavailable"); });
  updates.install();
  expect(updates.snapshot().status).toBe("installFailed");
});
