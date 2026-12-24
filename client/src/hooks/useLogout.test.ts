/** Signing out deletes messages that have not been sent: the dialog has to say so. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import i18n from "../i18n";
import { useAuthStore } from "../stores/authStore";
import { useConfirmStore } from "../stores/confirmStore";
import { useOutboxStore, type PendingMessage } from "../stores/outboxStore";
import { useLogout } from "./useLogout";

const logout = vi.fn(async () => {});

beforeEach(async () => {
  await i18n.changeLanguage("en");
  logout.mockClear();
  useAuthStore.setState({ logout });
});
afterEach(() => {
  useConfirmStore.getState().cancel();
  useOutboxStore.setState({ pendingByConversation: {} });
});

function unsent(...conversationIds: string[]) {
  conversationIds.forEach((conversationId, i) => useOutboxStore.getState().add({
    nonce: `n${i}`, kind: "dm", conversationId, content: "hi", files: [], attachments: [], replyToId: null,
    referencedMessage: null, createdAt: "2026-12-23T00:00:00Z", status: "failed", failure: "transient",
  } satisfies PendingMessage));
}

function ask() {
  const { result } = renderHook(() => useLogout());
  void result.current();
  return useConfirmStore.getState().options?.message;
}

it("should not mention messages when everything was sent", () => {
  expect(ask()).toBe(i18n.t("settings:logOutConfirm"));
});

it.each([
  ["en", ["a"], "1 message has not been sent yet and will be deleted."],
  ["en", ["a", "a", "b"], "3 messages have not been sent yet and will be deleted."],
  ["tr", ["a"], "Henüz gönderilmemiş 1 mesajın silinecek."],
  ["tr", ["a", "a", "b"], "Henüz gönderilmemiş 3 mesajın silinecek."],
])("should say in %s how many messages of every conversation would be lost (%j)", async (language, conversations, warning) => {
  await i18n.changeLanguage(language);
  unsent(...conversations);

  expect(ask()).toBe(`${warning} ${i18n.t("settings:logOutConfirm")}`);
});

it("should sign out only after the user agrees", async () => {
  unsent("a");
  ask();
  expect(logout).not.toHaveBeenCalled();

  useConfirmStore.getState().confirm();
  await vi.waitFor(() => expect(logout).toHaveBeenCalledOnce());
});
