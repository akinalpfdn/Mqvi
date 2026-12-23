import i18n from "../../i18n";
import type { UploadOptions } from "../../api/client";
import type { APIResponse, DMMessage, Message } from "../../types";
import { useAuthStore } from "../authStore";
import { useE2EEStore } from "../e2eeStore";
import { useConfirmStore } from "../confirmStore";
import { useToastStore } from "../toastStore";
import {
  getPrepared, setPrepared, useOutboxStore,
  type AttemptContext, type PendingMessage, type PreparedSend, type SendOutcome,
} from "../outboxStore";
import { channelPages, dmPages } from "./messagePages";
import { encryptionFailureOutcome, sendFailureOutcome } from "./messageUtils";

export type SendMode = "plaintext" | "e2ee";

type Delivery<T> = {
  mode: () => SendMode | { refusal: string };
  prepare: (mode: SendMode) => Promise<PreparedSend>;
  send: (prepared: PreparedSend, upload: UploadOptions) => Promise<APIResponse<T>>;
  persist?: (message: T, sealed: NonNullable<PreparedSend["encrypted"]>) => Promise<void>;
  confirm: (message: T) => void;
};

/**
 * Asked only on the user's own retry: a message written as encrypted never leaves as plaintext
 * without their word. True when the retry may go on.
 */
export async function agreeToSendMode(nonce: string, mode: SendMode | { refusal: string }): Promise<boolean> {
  const entry = useOutboxStore.getState().find(nonce);
  if (!entry) return false;
  if (mode !== "plaintext" || entry.sendMode === "plaintext") return true;
  const agreed = await useConfirmStore.getState().open({
    message: i18n.t("chat:sendUnencryptedConfirm"),
    confirmLabel: i18n.t("chat:sendUnencrypted"),
  });
  // While the question was open it may have been discarded, confirmed, or left to another account.
  const now = useOutboxStore.getState().find(nonce);
  if (!agreed || now?.status !== "failed" || now.ownerId !== useAuthStore.getState().user?.id) return false;
  useOutboxStore.getState().sendAsPlaintext(nonce);
  return true;
}

/** The queue owns the original policy. Neither a retry nor an async preparation can change it. */
export async function deliverMessage<T extends DMMessage | Message>(
  entry: PendingMessage,
  { signal, upload }: AttemptContext,
  delivery: Delivery<T>,
): Promise<SendOutcome> {
  const { nonce, conversationId, ownerId } = entry;
  const ownsAttempt = () => !signal.aborted && !!ownerId && useAuthStore.getState().user?.id === ownerId;
  const current = () => ownsAttempt() && useOutboxStore.getState().find(nonce) === entry;
  const expected = entry.sendMode ?? "e2ee";
  let prepared = getPrepared(nonce);

  function allowed() {
    if (!current() || !useAuthStore.getState().isSessionConfirmed) return false;
    const mode = delivery.mode();
    if (typeof mode === "object") {
      useToastStore.getState().addToast("error", i18n.t(mode.refusal));
      return false;
    }
    if (mode !== expected || (prepared && Boolean(prepared.encrypted) !== (mode === "e2ee")) ||
        (prepared?.encrypted && prepared.encrypted.deviceId !== useE2EEStore.getState().localDeviceId)) {
      useToastStore.getState().addToast("error", i18n.t("chat:sendPolicyChanged"));
      return false;
    }
    return true;
  }

  if (!useAuthStore.getState().isSessionConfirmed) return "transient";
  if (!allowed()) return "blocked";
  if (!prepared) {
    try {
      prepared = await delivery.prepare(expected);
    } catch (err) {
      return current() ? encryptionFailureOutcome(err, entry.kind) : "transient";
    }
    if (!allowed()) return "blocked";
    setPrepared(nonce, prepared);
  }

  // Observe edits/deletes only for the lifetime of this request. An echo may
  // already have removed the pending bubble before HTTP supplies its files.
  const pages = entry.kind === "dm" ? dmPages : channelPages;
  const read = pages.begin(conversationId, "send");
  signal.addEventListener("abort", read.close, { once: true });
  try {
    const result = await delivery.send(prepared, { ...upload, canRetry: allowed });
    if (!ownsAttempt()) return "transient";
    if (!result.success) return current() ? sendFailureOutcome(result) : "sent";
    const message = result.data;
    if (message && read.unchanged(message.id)) {
      const sealed = prepared.encrypted;
      if (sealed && delivery.persist && current()) {
        try {
          await delivery.persist(message, sealed);
        } catch {
          // IndexedDB is optional. The server already accepted the message.
        }
      }
      if (ownsAttempt() && read.unchanged(message.id)) {
        const stored = sealed ? { ...message, content: entry.content, e2ee_file_keys: sealed.fileMetas } : message;
        delivery.confirm({ ...stored, client_nonce: nonce });
      }
    }
    if (current()) useOutboxStore.getState().remove(nonce);
    return "sent";
  } finally {
    signal.removeEventListener("abort", read.close);
    read.close();
  }
}
