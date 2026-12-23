import type { ChangePosition, ChangesOf, PageOf } from "../types";

type Kind = "create" | "edit" | "delete" | "pin";
type Row = { id: string; content: string | null; created_at: string; is_pinned?: boolean };

/**
 * A server's messages and change log for the client tests, after `changeLog.since`, `record` and
 * `head` in server/repository/sqlite_change_log.go: one sequence for every conversation of the log.
 */
export class MessageLog<T extends Row> {
  private rows = new Map<string, T[]>();
  private log: { seq: number; conversation: string; id: string; kind: Kind }[] = [];
  private seq = 0;
  private pruned = 0;
  private make: (conversation: string, n: number) => T;
  /** False: a server from before the log. */
  positions = true;

  constructor(make: (conversation: string, n: number) => T) {
    this.make = make;
  }

  ids(conversation: string) {
    return (this.rows.get(conversation) ?? []).map((m) => m.id);
  }

  /** Stores messages `from`..`to`; answers with what their live events carry. */
  create(conversation: string, from: number, to = from): T[] {
    const events: T[] = [];
    for (let n = from; n <= to; n++) {
      const row = this.make(conversation, n);
      this.rows.set(conversation, [...(this.rows.get(conversation) ?? []), row]);
      events.push({ ...row, ...this.record(conversation, row.id, "create") });
    }
    return events;
  }

  edit(conversation: string, id: string, content: string): T {
    const row = this.change(conversation, id, { content });
    return { ...row, ...this.record(conversation, id, "edit") };
  }

  pin(conversation: string, id: string): ChangePosition {
    this.change(conversation, id, { is_pinned: true });
    return this.record(conversation, id, "pin");
  }

  /** The log does not tell a pin from its removal. */
  unpin(conversation: string, id: string): ChangePosition {
    this.change(conversation, id, { is_pinned: false });
    return this.record(conversation, id, "pin");
  }

  /** Newest message first, as `GetPinnedMessages` in sqlite_dm.go answers. */
  pinned(conversation: string): T[] {
    return (this.rows.get(conversation) ?? []).filter((m) => m.is_pinned).reverse();
  }

  remove(conversation: string, id: string): ChangePosition {
    this.rows.set(conversation, (this.rows.get(conversation) ?? []).filter((m) => m.id !== id));
    return this.record(conversation, id, "delete");
  }

  prune() {
    this.pruned = this.seq;
    this.log = [];
  }

  /** The database was put back from an older copy: its log is shorter than positions already given out. */
  restoreTo(seq: number) {
    this.log = this.log.filter((change) => change.seq <= seq);
    this.seq = seq;
  }

  get head() {
    return this.seq;
  }

  page(conversation: string, before: string | undefined, limit: number): PageOf<T> {
    const rows = this.rows.get(conversation) ?? [];
    const at = before === undefined ? rows.length : rows.findIndex((m) => m.id === before);
    const from = Math.max(0, at - limit);
    return {
      messages: at < 0 ? [] : rows.slice(from, at),
      has_more: from > 0 && at >= 0,
      ...(this.positions ? { cursor_missing: at < 0, changes_seq: this.seq } : {}),
    };
  }

  changes(conversation: string, after: number, limit = 200): ChangesOf<T> {
    if (after > this.seq) return { created: [], edited: [], deleted: [], seq: this.seq, has_more: false, complete: false };
    const found = this.log.filter((change) => change.conversation === conversation && change.seq > after);
    const taken = found.slice(0, limit);
    const kinds = new Map<string, Kind>();
    for (const { id, kind } of taken) if (!kinds.has(id) || kind === "delete") kinds.set(id, kind);
    const rows = this.rows.get(conversation) ?? [];
    const having = (wanted: (kind: Kind) => boolean) => rows.filter((m) => {
      const kind = kinds.get(m.id);
      return kind !== undefined && wanted(kind);
    });
    const hasMore = found.length > limit;
    return {
      created: having((kind) => kind === "create"),
      edited: having((kind) => kind === "edit" || kind === "pin"),
      deleted: [...kinds].filter(([, kind]) => kind === "delete").map(([id]) => id),
      pins_changed: taken.some((change) => change.kind === "pin"),
      seq: hasMore ? taken[taken.length - 1].seq : this.seq,
      has_more: hasMore,
      complete: after >= this.pruned,
    };
  }

  private change(conversation: string, id: string, patch: Partial<Row>): T {
    const rows = this.rows.get(conversation) ?? [];
    const held = rows.find((m) => m.id === id);
    if (!held) throw new Error(`no message ${id}`);
    const next = { ...held, ...patch };
    this.rows.set(conversation, rows.map((m) => (m.id === id ? next : m)));
    return next;
  }

  private record(conversation: string, id: string, kind: Kind): ChangePosition {
    const before = this.log.filter((change) => change.conversation === conversation).at(-1)?.seq ?? this.pruned;
    this.log.push({ seq: ++this.seq, conversation, id, kind });
    return this.positions ? { change_seq: this.seq, prev_seq: before } : {};
  }
}
