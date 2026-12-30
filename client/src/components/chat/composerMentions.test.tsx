/** Who a message written in the composer mentions, and who a command offers. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { ChatContext, type ChatContextValue } from "../../hooks/useChatContext";
import { ChatCommandActionsProvider } from "../../hooks/useChatCommandActions";
import { useAuthStore } from "../../stores/authStore";
import { useMemberStore } from "../../stores/memberStore";
import { useMobileStore } from "../../stores/mobileStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useRoleStore } from "../../stores/roleStore";
import { useToastStore } from "../../stores/toastStore";
import { useUIStore } from "../../stores/uiStore";
import type { MemberWithRoles, User } from "../../types";
import MessageInput from "./MessageInput";

const member = (id: string, username: string, over = {}) =>
  ({ id, username, display_name: null, roles: [], ...over }) as unknown as MemberWithRoles;
const members = [member("c1", "can"), member("c2", "candan"), member("x1", "leaver", { deleted_at: "2026-12-25T10:00:00Z" })];
const sendMessage = vi.fn<ChatContextValue["sendMessage"]>();

function open(mode: "channel" | "group") {
  const value = {
    mode, channelId: "ch", serverId: mode === "channel" ? "s" : undefined, members, participants: mode === "group" ? members : undefined,
    canSend: true, sendMessage, sendTyping: vi.fn(), setReplyingTo: vi.fn(), replyingTo: null, addFilesRef: { current: null }, messages: [],
  } as unknown as ChatContextValue;
  render(<ChatContext.Provider value={value}>
    <ChatCommandActionsProvider value={{ sendPresenceUpdate: vi.fn(), toggleMute: vi.fn(), toggleDeafen: vi.fn() }}>
      <MessageInput openSearch={vi.fn()} />
    </ChatCommandActionsProvider>
  </ChatContext.Provider>);
  return screen.getByRole<HTMLTextAreaElement>("textbox");
}
function type(field: HTMLTextAreaElement, value: string, inputType = "insertText") {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
  field.setSelectionRange(value.length, value.length);
  fireEvent.input(field, { inputType });
}
const pick = (name: string) => fireEvent.mouseDown(screen.getByText(name, { selector: ".mention-item-username" }));
const submit = (field: HTMLTextAreaElement) => act(async () => { fireEvent.keyDown(field, { key: "Enter" }); });
const sent = () => sendMessage.mock.calls.map(([content]) => content);

beforeEach(() => {
  sendMessage.mockReset().mockResolvedValue(true);
  // A desktop pointer: Enter sends.
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  useAuthStore.setState({ user: { id: "me", username: "me" } as User });
  useUIStore.setState({ singleConversation: false });
  useMobileStore.setState({ drafts: {} });
  useMemberStore.setState({ membersByServer: { s: members } });
  useRoleStore.setState({ rolesByServer: { s: [] } });
  useToastStore.setState({ toasts: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(["channel", "group"] as const)("should mention only who was picked, not a longer name or an address (%s)", async (mode) => {
  const field = open(mode);
  type(field, "@can");
  pick("@can");
  type(field, "@can @candan x@can.com");
  await submit(field);
  expect(sent()).toEqual(["<@c1> @candan x@can.com"]);
});

it.each(["channel", "group"] as const)("should keep the mention when a change to it is undone (%s)", async (mode) => {
  const field = open(mode);
  type(field, "@can");
  pick("@can");
  type(field, "@ca");
  type(field, "");
  type(field, "@can ", "historyUndo");
  type(field, "@can hi");
  await submit(field);
  expect(sent()).toEqual(["<@c1> hi"]);
});

it("should start the next message without the last one's mentions", async () => {
  const field = open("group");
  type(field, "@can");
  pick("@can");
  await submit(field);
  type(field, "@can ");
  await submit(field);
  expect(sent()).toEqual(["<@c1>", "@can"]);
});

it("should keep the mentions of what was typed while the message was being sent", async () => {
  let done!: (ok: boolean) => void;
  sendMessage.mockReturnValueOnce(new Promise((resolve) => { done = resolve; }));
  const field = open("channel");
  type(field, "first");
  await submit(field);
  type(field, "@candan");
  pick("@candan");
  await act(async () => { done(true); });
  expect(field.value).toBe("@candan ");
  await submit(field);
  expect(sent()).toEqual(["first", "<@c2>"]);
});

it("should keep everyone mentioned when a message that failed comes back before what was written since", async () => {
  let done!: (ok: boolean) => void;
  sendMessage.mockReturnValueOnce(new Promise((resolve) => { done = resolve; }));
  const field = open("channel");
  type(field, "@can");
  pick("@can");
  await submit(field);
  type(field, "@candan");
  pick("@candan");
  await act(async () => { done(false); });
  expect(field.value).toBe("@can \n@candan ");
  await submit(field);
  expect(sent().at(-1)).toBe("<@c1> \n<@c2>");
});

it("should not offer a deleted account to a command", () => {
  const field = open("group");
  type(field, "/dm @");
  expect(screen.getByText("@can")).toBeInTheDocument();
  expect(screen.queryByText("@leaver")).toBeNull();
});

it("should not find a deleted account by its old name", async () => {
  const call = vi.fn(() => true);
  useP2PCallStore.setState({ initiateCall: call });
  const field = open("group");
  type(field, "/call @leaver");
  fireEvent.keyDown(field, { key: "Escape" });
  await submit(field);
  expect(call).not.toHaveBeenCalled();
  expect(useToastStore.getState().toasts[0]?.message).toContain("leaver");
});

/** One row per way a picked "@can" can go on; candan is someone else. */
describe.each(["channel", "group"] as const)("after picking can in a %s", (mode) => {
  const PICK_CANDAN = "pick candan";
  it.each([
    ["corrected to the longer name", ["@can", "@ca", "@can", "@cand", PICK_CANDAN], "<@c2>"],
    ["continued into the longer name", ["@can", "@cand", PICK_CANDAN], "<@c2>"],
    ["corrected by hand without picking", ["@can", "@ca", "@can", "@cand", "@canda", "@candan"], "@candan"],
    ["continued by hand without picking", ["@can", "@cand", "@canda", "@candan"], "@candan"],
    ["continued by hand past the longer name", ["@can", "@cand", "@canda", "@candan", "@candana"], "@candana"],
    ["continued by a paste", ["@can", "@candan geldi"], "@candan geldi"],
    ["written again by hand", ["@can", "@ca", "@can", "@can hi"], "@can hi"],
    ["given a suffix after an apostrophe", ["@can", "@can'", "@can'a"], "<@c1>'a"],
    ["given a suffix that names nobody", ["@can", "@canı", "@canın"], "<@c1>ın"],
    ["left without its space", ["@can"], "<@c1>"],
    ["broken and undone", ["@can", "@ca", "undo:@can", "undo:@can "], "<@c1>"],
    ["continued into the longer name and undone", ["@can", "@cand", "@canda", "@candan", "undo:@can", "@can hi"], "<@c1> hi"],
    ["continued into the longer name, undone and redone", ["@can", "@candan", "undo:@can", "redo:@candan"], "@candan"],
  ])("should send who the text names when it is %s", async (_how, steps, expected) => {
    const field = open(mode);
    type(field, "@can");
    pick("@can");
    for (const step of steps) {
      if (step === PICK_CANDAN) pick("@candan");
      else if (step.startsWith("undo:")) type(field, step.slice(5), "historyUndo");
      else if (step.startsWith("redo:")) type(field, step.slice(5), "historyRedo");
      else type(field, step);
    }
    fireEvent.keyDown(field, { key: "Escape" });
    await submit(field);
    expect(sent()).toEqual([expected]);
  });
});
