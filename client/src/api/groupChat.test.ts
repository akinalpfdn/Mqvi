import { afterEach, expect, it, vi } from "vitest";
import { apiClient, uploadRequest } from "./client";
import { downloadGroupFile, sendGroupMessage } from "./groupChat";
import { messageContextToRequest } from "./report";

vi.mock("./client", () => ({
  apiClient: vi.fn(), uploadRequest: vi.fn(), ensureFreshFileToken: vi.fn(), getFileToken: () => "file-only",
}));
vi.mock("../utils/constants", () => ({ SERVER_URL: "https://chat.test" }));
afterEach(() => vi.unstubAllGlobals());

const group = { id: "g", membership_id: "m" };
it("keeps the same membership, reply and nonce on both transports", () => {
  const file = new File(["hello"], "chat.txt");
  sendGroupMessage(group, "nonce-001", "text", "parent");
  sendGroupMessage(group, "nonce-001", "text", "parent", [file]);
  const fields = { client_nonce: "nonce-001", content: "text", membership_id: "m", reply_to: "parent" };
  expect(apiClient).toHaveBeenCalledWith("/group-dms/g/messages", expect.objectContaining({ body: fields }));
  const [path, form] = vi.mocked(uploadRequest).mock.calls[0];
  expect(path).toBe("/group-dms/g/messages");
  for (const [key, value] of Object.entries(fields)) expect(form.get(key)).toBe(value);
  expect(form.get("files")).toBe(file);
  expect(messageContextToRequest({ kind: "group", id: "msg", membershipId: "m", encrypted: false, excerpt: "client" }))
    .toEqual({ group_dm_message_id: "msg", group_membership_id: "m" });
});

it("uses file credentials only for group files on the selected server", async () => {
  const signal = new AbortController().signal;
  const fetchFile = vi.fn().mockResolvedValue({ ok: true, blob: async () => "file" });
  vi.stubGlobal("fetch", fetchFile);
  for (const path of ["//other.test/path", "/api/files/dm/file", "/api/users/me"]) {
    await expect(downloadGroupFile(path, signal)).rejects.toThrow();
  }
  expect(fetchFile).not.toHaveBeenCalled();
  const path = "/api/files/group-dm/12345678-abcd-1234-abcd-123456789012/0123456789abcdef_file.txt";
  expect(await downloadGroupFile(path, signal)).toBe("file");
  expect(fetchFile).toHaveBeenCalledWith("https://chat.test" + path, expect.objectContaining({
    headers: { Authorization: "Bearer file-only" }, signal, redirect: "error", cache: "no-store",
  }));
});
