/** What a message with mentions shows, copies and offers to edit. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import type { ChatMessage } from "../../hooks/useChatContext";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useMemberStore } from "../../stores/memberStore";
import { useRoleStore } from "../../stores/roleStore";
import type { MemberWithRoles, Role, User } from "../../types";
import MentionAutocomplete from "./MentionAutocomplete";
import Message, { type MessageActions } from "./Message";
import { useMessageDirectory } from "./useMessageDirectory";

const copied = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../utils/constants", async (original) => ({ ...await original<object>(), copyToClipboard: copied }));
vi.mock("../../hooks/useUserBadges", () => ({ useUserBadges: () => [] }));

const member = (id: string, username: string, display_name: string | null, over = {}) =>
  ({ id, username, display_name, roles: [], ...over }) as unknown as MemberWithRoles;
const members = [
  member("d1", "deniz99", "Deniz"), member("d2", "deniz00", "Deniz"), member("c1", "can", null), member("l1", "candan", null),
  member("x1", "leaver", "Leaver", { deleted_at: "2026-12-25T10:00:00Z" }),
];
const editMessage = vi.fn(async () => true);
const actions = { mode: "channel", serverId: "s", members, editMessage, canSend: true, isMessagePinned: () => false } as unknown as MessageActions;

function Row({ content }: { content: string }) {
  const directory = useMessageDirectory(members, "s");
  const message = {
    id: "m", user_id: "me", author: { id: "me", username: "me" }, content, created_at: "2026-12-25T10:00:00Z",
    edited_at: null, attachments: [], reactions: [], encryption_version: 0, reply_to_id: null, referenced_message: null,
  } as unknown as ChatMessage;
  return <Message actions={actions} directory={directory} message={message} isCompact={false} isMobile={false} isTouch={false}
    actionsOpen={false} selectActions={vi.fn()} />;
}
const show = (content: string) => render(<Row content={content} />);
const body = () => document.querySelector(".msg-text")!;
function choose(label: string) {
  fireEvent.contextMenu(body());
  fireEvent.click(screen.getByText(label));
}
function edit(content: string) {
  show(content);
  choose("Edit Message");
  return document.querySelector<HTMLTextAreaElement>(".msg-edit-textarea")!;
}
/** Types as a browser does: the new text with the cursor behind what was typed. */
function type(field: HTMLTextAreaElement, value: string, cursor = value.length, inputType = "insertText") {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
  field.setSelectionRange(cursor, cursor);
  fireEvent.input(field, { inputType });
}
const undo = (field: HTMLTextAreaElement, value: string, cursor?: number) => type(field, value, cursor, "historyUndo");
const cancel = (field: HTMLTextAreaElement) => act(async () => { fireEvent.keyDown(field, { key: "Escape" }); });
const submit = (field: HTMLTextAreaElement) => act(async () => { fireEvent.keyDown(field, { key: "Enter" }); });

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: "me", username: "me" } as User });
  useBlockStore.setState({ hasLoaded: true, blockedUserIds: [] });
  useMemberStore.setState({ membersByServer: { s: members } });
  useRoleStore.setState({ rolesByServer: { s: [{ id: "r1", name: "Crew", color: "#fff" } as Role] } });
});
afterEach(cleanup);

it("should not name a deleted account in the message body", () => {
  show("<@x1> and @leaver were here");
  expect(body()).toHaveTextContent("@Deleted user and @Deleted user were here");
});

it("should copy the names a reader sees", async () => {
  show("<@d1>, <@&r1> and <@nobody>");
  choose("Copy Message");
  expect(copied).toHaveBeenCalledWith("@Deniz, @Crew and @unknown-user");
});

it("should offer the names for editing, not the ids", () => {
  expect(edit("<@d1> and <@&r1>").value).toBe("@Deniz and @Crew");
});

it("should keep every mention when the text around them is edited", async () => {
  // Two people of one name, someone unknown, one inside a word: none can be told from the text alone.
  const field = edit("<@d1> <@d2> <@nobody> <@c1>dan @candan");
  expect(field.value).toBe("@Deniz @Deniz @unknown-user @candan @candan");
  type(field, field.value + "!");
  await submit(field);
  expect(editMessage).toHaveBeenCalledWith("m", "<@d1> <@d2> <@nobody> <@c1>dan @candan!");
});

it("should drop only the mention that was deleted or changed", async () => {
  const field = edit("<@d1> <@d2> <@c1>");
  type(field, "@Deniz @can", 0);
  type(field, "@Deniz @cxn", 10);
  await submit(field);
  expect(editMessage).toHaveBeenCalledWith("m", "<@d2> @cxn");
});

it("should not save a message that was opened and left as it was", async () => {
  await submit(edit("<@d1> hi"));
  expect(editMessage).not.toHaveBeenCalled();
  expect(body()).toHaveTextContent("@Deniz hi");
});

it("should offer the names again after a cancelled edit", async () => {
  const field = edit("<@d1> hi");
  type(field, "gone");
  await cancel(field);
  choose("Edit Message");
  expect(document.querySelector<HTMLTextAreaElement>(".msg-edit-textarea")!.value).toBe("@Deniz hi");
});

it("should keep the held mentions when a new one is picked in between", async () => {
  const field = edit("<@d1>  <@d2>");
  type(field, "@Deniz @ca @Deniz", 10);
  fireEvent.mouseDown(screen.getByText("@can").closest("button")!);
  await submit(field);
  expect(editMessage).toHaveBeenCalledWith("m", "<@d1> <@c1>  <@d2>");
});

it("should not offer names for a mention that already stands", async () => {
  const field = edit("<@d2> x");
  type(field, "@Deniz");
  expect(document.querySelector(".mention-popup")).toBeNull();
  await submit(field);
  expect(editMessage).toHaveBeenCalledWith("m", "<@d2>");
});

it("should not offer a deleted account for a mention", () => {
  render(<MentionAutocomplete query="" participants={members} onSelect={vi.fn()} onClose={vi.fn()} />);
  expect(screen.queryByText("@leaver")).toBeNull();
  expect(screen.getByText("@can")).toBeInTheDocument();
});

it("should keep the mention when a change to its name is undone", async () => {
  const field = edit("<@d1> hi");
  type(field, "@Deni hi", 5);
  type(field, "@Den hi", 4);
  undo(field, "@Deniz hi", 6);
  type(field, "@Deniz hi!");
  await submit(field);
  expect(editMessage).toHaveBeenCalledWith("m", "<@d1> hi!");
});

it("should keep every mention when clearing the text is undone", async () => {
  const field = edit("<@d1> <@d2> hi");
  type(field, "");
  // The browser may leave the cursor at the end of what it brought back.
  undo(field, "@Deniz @Deniz hi");
  type(field, "@Deniz @Deniz hi!");
  await submit(field);
  expect(editMessage).toHaveBeenCalledWith("m", "<@d1> <@d2> hi!");
});

it("should keep the person who is left when the same text once named another", async () => {
  const field = edit("<@d1> <@d2>");
  type(field, "@Deniz");
  undo(field, "@Deniz @Deniz");
  type(field, "@Deniz", 0);
  await submit(field);
  expect(editMessage).toHaveBeenCalledWith("m", "<@d2>");
});

it("should offer the longer name when an edited mention is continued, and mention who is picked", async () => {
  const field = edit("<@c1> hi");
  type(field, "@cand hi", 5);
  fireEvent.mouseDown(screen.getByText("@candan", { selector: ".mention-item-username" }));
  await submit(field);
  expect(editMessage).toHaveBeenCalledWith("m", "<@l1>  hi");
});

it("should not mention the shorter name when an edited one was written on to the longer", async () => {
  const field = edit("<@c1> hi");
  type(field, "@candan hi", 7);
  fireEvent.keyDown(field, { key: "Escape" });
  cleanup();
  const again = edit("<@c1> hi");
  type(again, "@candan hi there");
  await submit(again);
  expect(editMessage).toHaveBeenCalledWith("m", "@candan hi there");
});

it("should not change a stored mention when only the text elsewhere is edited", async () => {
  const field = edit("<@c1>dan hi");
  type(field, "@candan hi!");
  await submit(field);
  expect(editMessage).toHaveBeenCalledWith("m", "<@c1>dan hi!");
});
