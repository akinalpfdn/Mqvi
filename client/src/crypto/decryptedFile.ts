import { decryptFile, type EncryptedFileMeta } from "./fileEncryption";

type Progress = (loaded: number, total: number | null) => void;
type Entry = {
  users: Set<{ progress?: Progress }>;
  controller: AbortController;
  url: Promise<string>;
  resolved?: string;
};

// Metadata identity scopes sharing to consumers of the same decrypted message.
// No lookup by a public URL or attachment ID alone can retrieve plaintext.
const active = new WeakMap<EncryptedFileMeta, Map<string, Entry>>();

export function acquireDecryptedFile(source: string, meta: EncryptedFileMeta, progress?: Progress) {
  const files = active.get(meta) ?? new Map<string, Entry>();
  active.set(meta, files);
  let entry = files.get(source);
  if (!entry) {
    const controller = new AbortController();
    const users: Entry["users"] = new Set();
    const url = decryptFile(source, meta, {
      signal: controller.signal,
      onProgress: (loaded, total) => users.forEach((user) => user.progress?.(loaded, total)),
    }).then((file) => {
      if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");
      return URL.createObjectURL(file);
    });
    const created: Entry = { controller, users, url };
    files.set(source, created);
    entry = created;
    void url.then((value) => {
      if (!users.size) URL.revokeObjectURL(value);
      else created.resolved = value;
    }, () => {
      if (files.get(source) === created) files.delete(source);
    });
  }
  const user = { progress };
  const current = entry;
  current.users.add(user);
  return {
    url: current.url,
    release() {
      if (!current.users.delete(user) || current.users.size) return;
      if (files.get(source) === current) files.delete(source);
      current.controller.abort();
      if (current.resolved) URL.revokeObjectURL(current.resolved);
    },
  };
}
