/** The part of the server the message sync depends on: its routes, its events and its change logs. */
import type {
  APIResponse, CategoryWithChannels, ChangePosition, DMChannelWithUser, DMMessage, DMPeerMark, Message, PinnedMessage,
  ServerListItem, User,
} from "../../types";
import { MessageLog } from "../messageLog";
import { must } from "../must";

export const SERVER_ID = "s1";
export const CHANNELS = ["general", "random"];
export const USERS = ["alice", "bob", "carol"];
/** Every pair of users has a DM. */
export const DMS = ["alice+bob", "alice+carol", "bob+carol"];
export const membersOf = (dm: string) => dm.split("+");

const ACCESS_TOKEN_S = 15 * 60;

export type Kind = "channel" | "dm";
export type Answer = { status: number; body: APIResponse };
export type ServerEvent = { op: string; d: unknown };
type Connection = { userId: string; receive: (event: ServerEvent) => void };

/** Creation times are stored in whole seconds. */
const now = () => new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();

const user = (id: string): User => ({
  id, username: id, display_name: null, avatar_url: null, status: "online", custom_status: null, email: null, language: "en",
  dm_privacy: "everyone", is_platform_admin: false, has_seen_download_prompt: true, has_seen_welcome: true, created_at: "2026-01-01T00:00:00Z",
});

const ok = (data?: unknown): Answer => ({ status: 200, body: { success: true, data } });
const refused = (status: number): Answer => ({ status, body: { success: false, error: String(status) } });

/** A message's id names its conversation, and its place among all messages. */
export const conversationOf = (messageId: string) => messageId.slice(0, messageId.lastIndexOf("#"));
const placeOf = (messageId: string) => Number(messageId.slice(messageId.lastIndexOf("#") + 1));

type Tick = "delivered" | "read";
const TICK_OPS = { delivered: "dm_delivered", read: "dm_read_receipt" };

export class ModelServer {
  readonly connections = new Set<Connection>();
  readonly channels = new MessageLog<Message>(() => { throw new Error("rows are added one by one"); });
  readonly dms = new MessageLog<DMMessage>(() => { throw new Error("rows are added one by one"); });
  /** Requests for something this server does not have. */
  readonly unknown = new Set<string>();
  private readonly channelPins = new Map<string, PinnedMessage[]>();
  /** `${userId}|${nonce}` → message id. */
  private readonly nonces = new Map<string, string>();
  /** First text → the messages stored with it. */
  private readonly sent = new Map<string, string[]>();
  private readonly removed = new Set<string>();
  private count = 0;
  /** `${tick}|${dm}|${userId}` → how far that user has received or read the DM. */
  private readonly marks = new Map<string, DMPeerMark>();

  log(kind: Kind): MessageLog<Message> | MessageLog<DMMessage> {
    return kind === "channel" ? this.channels : this.dms;
  }

  /** Whether a message with this first text was ever stored; it may be deleted by now. */
  wasStored(content: string) {
    return this.sent.has(content);
  }

  /** A deleted message takes its nonce with it, so a copy is a second one only next to a live one. */
  copiesOf(content: string) {
    return (this.sent.get(content) ?? []).filter((id) => !this.removed.has(id)).length;
  }

  pinsOf(kind: Kind, id: string): string[] {
    return kind === "channel"
      ? (this.channelPins.get(id) ?? []).map((pin) => pin.message_id) : this.dms.pinned(id).map((m) => m.id);
  }

  private announce(kind: Kind, id: string, op: string, d: object) {
    const readers = kind === "channel" ? USERS : membersOf(id);
    for (const connection of this.connections) if (readers.includes(connection.userId)) connection.receive({ op, d });
  }

  // ─── What users do ───

  send(kind: Kind, id: string, userId: string, content: string, nonce?: string): Message | DMMessage {
    const base = {
      id: `${id}#${++this.count}`, user_id: userId, content, edited_at: null, created_at: now(), reply_to_id: null,
      referenced_message: null, author: user(userId), attachments: [], reactions: [], encryption_version: 0 as const,
      ...(nonce ? { client_nonce: nonce } : {}),
    };
    if (nonce) this.nonces.set(`${userId}|${nonce}`, base.id);
    this.sent.set(content, [...(this.sent.get(content) ?? []), base.id]);
    if (kind === "channel") {
      const stored = this.channels.add(id, { ...base, channel_id: id, mentions: [], role_mentions: [] });
      const message = { ...stored, server_id: SERVER_ID };
      this.announce(kind, id, "message_create", message);
      return message;
    }
    const message = this.dms.add(id, { ...base, dm_channel_id: id, is_pinned: false });
    this.announce(kind, id, "dm_message_create", message);
    return message;
  }

  edit(kind: Kind, messageId: string, content: string): Message | DMMessage {
    const id = conversationOf(messageId);
    const message = this.log(kind).edit(id, messageId, content, now());
    this.announce(kind, id, kind === "channel" ? "message_update" : "dm_message_update", message);
    return message;
  }

  remove(kind: Kind, messageId: string) {
    const id = conversationOf(messageId);
    const place = this.log(kind).remove(id, messageId);
    this.removed.add(messageId);
    this.dropPin(id, messageId);
    this.announce(kind, id, kind === "channel" ? "message_delete" : "dm_message_delete",
      kind === "channel" ? { id: messageId, channel_id: id, ...place } : { id: messageId, dm_channel_id: id, ...place });
  }

  react(kind: Kind, messageId: string, userId: string, emoji: string) {
    const id = conversationOf(messageId);
    const change = this.log(kind).react(id, messageId, userId, emoji);
    this.announce(kind, id, kind === "channel" ? "reaction_update" : "dm_reaction_update", kind === "channel"
      ? { message_id: messageId, channel_id: id, actor_id: userId, message_author_id: "", added: true, ...change }
      : { dm_message_id: messageId, dm_channel_id: id, ...change });
  }

  pin(kind: Kind, messageId: string, userId: string): boolean {
    const id = conversationOf(messageId);
    if (this.pinsOf(kind, id).includes(messageId)) return false;
    const place = this.log(kind).pin(id, messageId);
    if (kind === "channel") {
      const pin = this.pinRow(messageId, userId);
      this.channelPins.set(id, [pin, ...(this.channelPins.get(id) ?? [])]);
      this.announce(kind, id, "message_pin", { ...pin, ...place });
    } else {
      const message = { ...must(this.dms.all(id).find((m) => m.id === messageId), messageId), ...place };
      this.announce(kind, id, "dm_message_pin", { dm_channel_id: id, message, ...place });
    }
    return true;
  }

  unpin(kind: Kind, messageId: string): boolean {
    const id = conversationOf(messageId);
    if (!this.pinsOf(kind, id).includes(messageId)) return false;
    const place = this.log(kind).unpin(id, messageId);
    this.dropPin(id, messageId);
    this.announce(kind, id, kind === "channel" ? "message_unpin" : "dm_message_unpin", {
      message_id: messageId, ...(kind === "channel" ? { channel_id: id } : { dm_channel_id: id }), ...place,
    });
    return true;
  }

  /** A ban deletes a user's messages at once: one hint goes out, not one event per message. */
  purge(kind: Kind, id: string, userId: string) {
    let place: ChangePosition | undefined;
    for (const message of this.log(kind).all(id).filter((m) => m.user_id === userId)) {
      place = this.log(kind).remove(id, message.id);
      this.removed.add(message.id);
      this.dropPin(id, message.id);
    }
    if (!place) return;
    this.announce(kind, id, "conversation_changed", {
      ...(kind === "channel" ? { channel_id: id } : { dm_channel_id: id }), change_seq: place.change_seq,
    });
  }

  /** Up to a message, or to the newest one; an older report moves nothing. */
  reach(tick: Tick, dm: string, userId: string, messageId = this.dms.ids(dm).at(-1)) {
    const message = this.dms.all(dm).find((m) => m.id === messageId);
    const key = [tick, dm, userId].join("|");
    const held = this.marks.get(key);
    if (!message || (held && placeOf(held.message_id) >= placeOf(message.id))) return;
    const mark = { message_id: message.id, created_at: message.created_at };
    this.marks.set(key, mark);
    const event = { op: TICK_OPS[tick], d: { dm_channel_id: dm, ...mark } };
    for (const connection of this.connections) {
      if (connection.userId === this.peerOf(dm, userId)) connection.receive(event);
    }
  }

  private peerOf(dm: string, userId: string) {
    return must(membersOf(dm).find((member) => member !== userId), dm);
  }

  /** The author's own ticks, as a page and the change feed carry them. */
  ticks(message: DMMessage): Record<Tick, boolean> {
    const reached = (tick: Tick) => {
      const dm = message.dm_channel_id;
      const mark = this.marks.get([tick, dm, this.peerOf(dm, message.user_id)].join("|"));
      return !!mark && placeOf(message.id) <= placeOf(mark.message_id);
    };
    return { delivered: reached("delivered"), read: reached("read") };
  }

  /** The newest message still there that the other member's mark covers. */
  private listed(tick: Tick, dm: string, me: string): DMPeerMark | undefined {
    const mark = this.marks.get([tick, dm, this.peerOf(dm, me)].join("|"));
    const covered = mark && this.dms.all(dm).filter((m) => placeOf(m.id) <= placeOf(mark.message_id)).at(-1);
    return covered && { message_id: covered.id, created_at: covered.created_at };
  }

  private withTicks<T extends { messages?: DMMessage[]; created?: DMMessage[]; edited?: DMMessage[] }>(answer: T, me: string): T {
    const own = (rows?: DMMessage[]) => rows?.map((m) => (m.user_id === me ? { ...m, ...this.ticks(m) } : m));
    return { ...answer, messages: own(answer.messages), created: own(answer.created), edited: own(answer.edited) };
  }

  private pinRow(messageId: string, userId: string): PinnedMessage {
    const id = conversationOf(messageId);
    return {
      id: "pin-" + messageId, message_id: messageId, channel_id: id, pinned_by: userId, created_at: now(), pinned_by_user: user(userId),
      message: must(this.channels.all(id).find((m) => m.id === messageId), messageId),
    };
  }

  private dropPin(id: string, messageId: string) {
    this.channelPins.set(id, (this.channelPins.get(id) ?? []).filter((pin) => pin.message_id !== messageId));
  }

  // ─── Connections ───

  servers(): ServerListItem[] {
    return [{ id: SERVER_ID, name: "Server", icon_url: null, e2ee_enabled: false, owner_id: "alice" }];
  }

  ready(): ServerEvent {
    return {
      op: "ready",
      d: {
        session_id: "socket", online_user_ids: [], servers: this.servers(), muted_server_ids: [], muted_channel_ids: [], pref_status: "online",
      },
    };
  }

  // ─── Routes ───

  issueTokens(userId: string) {
    const claims = btoa(JSON.stringify({ user_id: userId, sid: userId, exp: Math.floor(Date.now() / 1000) + ACCESS_TOKEN_S }));
    return { access_token: `h.${claims}.s`, refresh_token: `${userId}.r`, file_token: `h.${claims}.f` };
  }

  handle(method: string, path: string, body: Record<string, string>, token: string | undefined): Answer {
    const [route, search] = path.split("?");
    const query = new URLSearchParams(search);
    if (route === "/auth/login") return ok({ ...this.issueTokens(body.username), user: user(body.username) });
    if (route === "/auth/refresh") return ok(this.issueTokens(body.refresh_token.split(".")[0]));
    if (route === "/auth/logout") return ok({ message: "" });

    const claims = token ? (JSON.parse(atob(token.split(".")[1])) as { user_id: string; exp: number }) : undefined;
    if (!claims || claims.exp * 1000 <= Date.now()) return refused(401);
    const me = claims.user_id;
    if (route === "/users/me") return ok(user(me));
    if (route === "/dms") return ok(this.inbox(me));
    if (route === "/dms/delivered") return ok();
    const report = /^\/dms\/channels\/([^/]+)\/(read|delivered)$/.exec(route);
    if (report) {
      this.reach(report[2] as Tick, decodeURIComponent(report[1]), me, body.message_id ?? body.last_read_message_id);
      return ok({ unread_count: 0 });
    }
    if (route === `/servers/${SERVER_ID}/channels`) return ok(this.tree());

    const [, first, ...rest] = route.split("/").map(decodeURIComponent);
    if (first === "dms") return this.messageRoute("dm", rest, method, body, query, me) ?? this.missing(method, route);
    if (first === "servers" && rest[0] === SERVER_ID) {
      const inServer = rest.slice(1);
      // /channels/{id}/messages/{messageId}/pin
      if (inServer[0] === "channels" && inServer[4] === "pin") return this.pinRoute("channel", inServer[3], method, me);
      const parts = inServer[0] === "channels" ? inServer.slice(1) : inServer;
      return this.messageRoute("channel", parts, method, body, query, me) ?? this.missing(method, route);
    }
    return this.missing(method, route);
  }

  private missing(method: string, route: string): Answer {
    this.unknown.add(`${method} ${route}`);
    return refused(404);
  }

  private messageRoute(
    kind: Kind, [first, second, third]: string[], method: string, body: Record<string, string>, query: URLSearchParams, me: string,
  ): Answer | undefined {
    if (first === "messages" && second) {
      const held = this.log(kind).all(conversationOf(second)).find((m) => m.id === second);
      if (!held) return refused(404);
      if (third === "reactions") {
        this.react(kind, second, me, body.emoji);
        return ok({ status: "ok" });
      }
      if (third === "pin") return this.pinRoute(kind, second, method, me);
      if (held.user_id !== me) return refused(403);
      if (method === "PATCH") return ok(this.edit(kind, second, body.content));
      this.remove(kind, second);
      return ok({ message: "" });
    }
    if (!(kind === "channel" ? CHANNELS : DMS.filter((dm) => membersOf(dm).includes(me))).includes(first)) return undefined;
    const log = this.log(kind);
    if (second === "changes") {
      const after = Number(query.get("after"));
      return ok(kind === "dm" ? this.withTicks(this.dms.changes(first, after), me) : log.changes(first, after));
    }
    if (second === "pins") {
      return ok((this.channelPins.get(first) ?? []).map((pin) => ({ ...pin, message: this.pinRow(pin.message_id, pin.pinned_by).message })));
    }
    if (second === "pinned") return ok(this.dms.pinned(first));
    if (second !== "messages") return undefined;
    if (method === "POST") {
      // A nonce already used answers with the stored message, whatever happened since.
      const stored = this.nonces.get(`${me}|${body.client_nonce}`);
      if (!stored) return ok(this.send(kind, first, me, body.content, body.client_nonce));
      const message = log.all(first).find((m) => m.id === stored);
      // Deleted since: its nonce went with it.
      return ok(message ? { ...message, ...log.createPosition(first, message.id) } : this.send(kind, first, me, body.content, body.client_nonce));
    }
    const page = [first, query.get("before") ?? undefined, Number(query.get("limit") ?? 50)] as const;
    return ok(kind === "dm" ? this.withTicks(this.dms.page(...page), me) : log.page(...page));
  }

  private pinRoute(kind: Kind, messageId: string, method: string, me: string): Answer {
    if (!this.log(kind).ids(conversationOf(messageId)).includes(messageId)) return refused(404);
    const changed = method === "DELETE" ? this.unpin(kind, messageId) : this.pin(kind, messageId, me);
    return changed ? ok({ status: "ok" }) : refused(409);
  }

  private tree(): CategoryWithChannels[] {
    return [{
      category: { id: "", server_id: SERVER_ID, name: "", position: 0 },
      channels: CHANNELS.map((id, position) => ({
        id, name: id, type: "text", category_id: null, topic: null, position, user_limit: 0, bitrate: 0, created_at: "2026-01-01T00:00:00Z",
      })),
    }];
  }

  private inbox(me: string): DMChannelWithUser[] {
    return DMS.filter((dm) => membersOf(dm).includes(me)).map((id) => {
      const latest = this.dms.all(id).at(-1);
      return {
        id, other_user: user(must(membersOf(id).find((member) => member !== me), id)), e2ee_enabled: false, status: "accepted",
        initiated_by: null, created_at: "2026-01-01T00:00:00Z", last_message_at: latest?.created_at ?? null,
        is_pinned: false, is_muted: false, unread_count: 0,
        peer_delivered: this.listed("delivered", id, me), peer_read: this.listed("read", id, me),
        ...(latest ? {
          last_message: { id: latest.id, user_id: latest.user_id, edited_at: latest.edited_at, kind: "text", content: latest.content ?? "" },
        } : {}),
      };
    });
  }
}
