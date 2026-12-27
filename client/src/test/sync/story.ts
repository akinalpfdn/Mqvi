/**
 * One random story: people use several devices while networks, apps and connections misbehave. Now
 * and then everything calms down, and then every device has to hold exactly what the server holds.
 */
import { Device, type App, type Conversation, type SocketFate } from "./device";
import { CHANNELS, DMS, ModelServer, SERVER_ID, USERS, membersOf } from "./server";
import { World } from "./world";
import type { DMMessage } from "../../types";
import { isCovered } from "../../stores/shared/peerMarks";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Longer than any request, retry or frame still on its way needs. */
const QUIET_MS = 90 * SECOND;
const EMOJI = ["👍", "🎉"];

type Row = { id: string; user_id: string; created_at: string; content: string | null; edited_at: string | null; reactions: unknown; is_pinned?: boolean };
/** The person who holds a device; on the last one two people take turns. */
type Holder = { device: Device; people: string[]; turn: number };
type Send = { app: App; device: Device; content: string; userId: string; at: number };

export class Story {
  readonly world: World;
  readonly server = new ModelServer();
  /** What happened, for whoever has to understand a failing seed. */
  readonly trace: string[] = [];
  /** What the apps wrote to the console as a warning or an error. */
  readonly complaints: string[] = [];
  /** Found inside an app, where throwing would only reject a promise of the app's. */
  private readonly problems: string[] = [];
  private readonly holders: Holder[];
  private sends: Send[] = [];
  /** Contents that went with a sign-out or with an app killed before it could write them down. */
  private readonly givenUp = new Set<string>();
  private readonly checkedLists = new WeakSet<object>();
  private words = 0;

  constructor(seed: number) {
    this.world = new World(seed, Date.parse("2026-12-01T09:00:00Z"));
    const device = (name: string, isPhone: boolean) => new Device(name, isPhone, this.world, this.server);
    this.holders = [
      { device: device("alice's phone", true), people: ["alice"], turn: 0 },
      { device: device("alice's desktop", false), people: ["alice"], turn: 0 },
      { device: device("bob's phone", true), people: ["bob"], turn: 0 },
      { device: device("shared desktop", false), people: ["carol", "bob"], turn: 0 },
    ];
    this.world.onStep = () => this.checkNoRowTwice();
  }

  private log(what: string) {
    this.trace.push(`${new Date().toISOString().slice(11, 23)} ${what}`);
  }

  private fail(what: string): never {
    throw new Error(`${what}\n--- last events ---\n${this.trace.slice(-60).join("\n")}`);
  }

  private get random() {
    return this.world.random;
  }

  private word() {
    return `text ${++this.words}`;
  }

  async run(rounds: number, actions: number) {
    for (const id of CHANNELS) this.fill({ kind: "channel", id }, this.random.int(0, 130));
    for (const id of DMS) this.fill({ kind: "dm", id }, this.random.int(0, 130));
    for (const holder of this.holders) await this.startApp(holder);
    for (let round = 0; round < rounds; round++) {
      this.log(`— round ${round} —`);
      for (let n = 0; n < actions; n++) {
        await this.act();
        await this.world.advance(this.random.chance(0.5) ? this.random.int(0, 400) : this.random.int(400, 9000));
      }
      await this.calmDown();
      await this.checkEverything();
      for (const { device } of this.holders) device.network.calm = false;
    }
  }

  close() {
    for (const { device } of this.holders) device.kill();
    this.world.close();
  }

  // ─── Who and what ───

  private conversationsOf(userId: string): Conversation[] {
    return [
      ...CHANNELS.map((id) => ({ kind: "channel" as const, id })),
      ...DMS.filter((id) => membersOf(id).includes(userId)).map((id) => ({ kind: "dm" as const, id })),
    ];
  }

  private anyConversation(): Conversation {
    return this.random.pick([...CHANNELS.map((id) => ({ kind: "channel" as const, id })), ...DMS.map((id) => ({ kind: "dm" as const, id }))]);
  }

  private stored({ kind, id }: Conversation): Row[] {
    return kind === "channel" ? this.server.channels.all(id) : this.server.dms.all(id);
  }

  // ─── What happens ───

  private async act() {
    const kind = this.random.next();
    if (kind < 0.5) return this.useDevice(this.random.pick(this.holders));
    if (kind < 0.8) return this.someoneElse(this.anyConversation());
    return this.disturb(this.random.pick(this.holders));
  }

  /** A person on a device that is awake; what they see decides what they can touch. */
  private useDevice(holder: Holder) {
    const { app, name } = holder.device;
    if (!app || app.frozen) return;
    const me = app.signedInAs;
    if (!me) return this.signIn(holder);
    const on = this.onScreen(app);
    const action = this.random.next();
    if (on.length === 0 || action < 0.25) return this.open(holder.device, this.random.pick(this.conversationsOf(me)));
    const conversation = this.random.pick(on);
    const { kind, id } = conversation;
    const rows: Row[] = app.rows(conversation) ?? [];
    if (action < 0.55) return this.send(holder.device, conversation, this.word());
    if (action < 0.65) {
      this.log(`${name} scrolls up in ${id}`);
      return void app.do(({ useMessageStore, useDMStore }) => kind === "channel"
        ? useMessageStore.getState().fetchOlderMessages(id, SERVER_ID) : useDMStore.getState().fetchOlderMessages(id));
    }
    if (action < 0.68) return this.closeTab(holder.device, id);
    if (rows.length === 0) return;
    const recent = this.random.pick(rows.slice(-8));
    const mine = rows.filter((m) => m.user_id === me).slice(-5);
    app.do(({ useMessageStore, useDMStore, usePinStore }) => {
      const channels = useMessageStore.getState();
      const dms = useDMStore.getState();
      if (action < 0.78 && mine.length > 0) {
        const target = this.random.pick(mine).id;
        const text = this.word();
        this.log(`${name} edits ${target}`);
        void (kind === "channel" ? channels.editMessage(target, text, SERVER_ID) : dms.editMessage(target, text));
      } else if (action < 0.84 && mine.length > 0) {
        const target = this.random.pick(mine).id;
        this.log(`${name} deletes ${target}`);
        void (kind === "channel" ? channels.deleteMessage(target, SERVER_ID) : dms.deleteMessage(target));
      } else if (action < 0.93) {
        this.log(`${name} reacts to ${recent.id}`);
        const emoji = this.random.pick(EMOJI);
        void (kind === "channel" ? channels.toggleReaction(recent.id, id, emoji, SERVER_ID) : dms.toggleReaction(recent.id, id, emoji));
      } else {
        const pinned = this.server.pinsOf(kind, id).includes(recent.id);
        this.log(`${name} ${pinned ? "unpins" : "pins"} ${recent.id}`);
        if (kind === "channel") void usePinStore.getState()[pinned ? "unpin" : "pin"](id, recent.id, SERVER_ID);
        else void (pinned ? dms.unpinMessage(id, recent.id) : dms.pinMessage(id, recent.id));
      }
    });
  }

  private onScreen(app: App): Conversation[] {
    return app.do(({ getOpenConversations }) => getOpenConversations()).filter((tab) => tab.isOnScreen)
      .map((tab) => ({ kind: tab.type === "dm" ? "dm" as const : "channel" as const, id: tab.channelId }));
  }

  private open(device: Device, { kind, id }: Conversation) {
    this.log(`${device.name} opens ${id}`);
    device.app?.do(({ useUIStore, useDMStore }) => {
      if (kind === "dm") useDMStore.getState().selectDM(id);
      useUIStore.getState().openTab(id, kind === "dm" ? "dm" : "text", id,
        kind === "dm" ? undefined : { serverId: SERVER_ID, serverName: "Server", serverIconUrl: null });
    });
  }

  private closeTab(device: Device, id: string) {
    this.log(`${device.name} closes ${id}`);
    device.app?.do(({ useUIStore }) => {
      const { panels, closeTab } = useUIStore.getState();
      for (const panel of Object.values(panels)) {
        for (const tab of panel.tabs) if (tab.channelId === id) closeTab(panel.id, tab.id);
      }
    });
  }

  private send(device: Device, { kind, id }: Conversation, content: string) {
    const { app } = device;
    const userId = app?.signedInAs;
    if (!app || !userId) return;
    this.log(`${device.name} sends "${content}" to ${id}`);
    void app.do(async ({ useMessageStore, useDMStore }) => {
      const at = Date.now();
      const taken = kind === "channel"
        ? await useMessageStore.getState().sendMessage(id, content, undefined, undefined, SERVER_ID)
        : await useDMStore.getState().sendMessage(id, content);
      // Refused up front: the composer keeps the text.
      if (taken) this.sends.push({ app, device, content, userId, at });
    });
  }

  /** Someone on a device that is not part of the story. */
  private someoneElse({ kind, id }: Conversation) {
    const people = kind === "channel" ? USERS : membersOf(id);
    const who = this.random.pick(people);
    const rows = this.stored({ kind, id });
    const action = this.random.next();
    if (kind === "dm" && rows.length > 0 && this.random.chance(0.35)) {
      const { id: upTo } = this.random.pick(rows.slice(-20));
      const tick = this.random.chance(0.7) ? "read" : "delivered";
      this.log(`${who} has ${tick} up to ${upTo}`);
      return this.server.reach(tick, id, who, upTo);
    }
    if (rows.length === 0 || action < 0.5) return this.fill({ kind, id }, this.random.int(1, 6), who);
    const { id: target } = this.random.pick(this.random.chance(0.8) ? rows.slice(-10) : rows);
    if (action < 0.62) {
      this.log(`${target} is edited`);
      this.server.edit(kind, target, this.word());
    } else if (action < 0.75) {
      this.log(`${target} is deleted`);
      this.server.remove(kind, target);
    } else if (action < 0.85) {
      this.log(`${target} gets a reaction`);
      this.server.react(kind, target, who, this.random.pick(EMOJI));
    } else if (action < 0.93) {
      this.log(`${target} is pinned or unpinned`);
      if (!this.server.unpin(kind, target)) this.server.pin(kind, target, who);
    } else if (action < 0.96) {
      const count = this.random.int(60, 320);
      this.fill({ kind, id }, count, who);
    } else if (action < 0.98) {
      this.log(`everything ${who} wrote in ${id} is deleted`);
      this.server.purge(kind, id, who);
    } else {
      this.log("the server drops its old change records");
      this.server.log(kind).prune();
    }
  }

  private fill({ kind, id }: Conversation, count: number, who?: string) {
    const people = kind === "channel" ? USERS : membersOf(id);
    this.log(`${count} new messages in ${id}`);
    for (let n = 0; n < count; n++) this.server.send(kind, id, who ?? this.random.pick(people), this.word());
  }

  /** The network, the system or the person holding the device gets in the way. */
  private async disturb(holder: Holder) {
    const { device } = holder;
    const { app, name, network } = device;
    if (!app) return this.startApp(holder);
    if (app.frozen) return this.random.chance(0.2) ? this.kill(holder) : this.wake(device);
    const action = this.random.next();
    if (action < 0.25) {
      if (network.online) {
        this.log(`${name} loses its network`);
        device.goOffline(this.random.int(0, 45 * SECOND));
      } else {
        this.log(`${name} is online again`);
        network.online = true;
      }
    } else if (action < 0.4) {
      this.log(`${name}'s connection breaks`);
      app.cutSocket(this.random.int(0, 45 * SECOND));
    } else if (action < 0.75) {
      const fates: SocketFate[] = device.isPhone ? ["kept", "emptied", "closed"] : ["kept", "closed"];
      const fate = this.random.pick(fates);
      // The server gives up on a silent connection, and a phone does not throw away frames at once.
      const asleep = fate === "kept" ? this.random.int(100, 60 * SECOND)
        : this.random.chance(0.8) ? this.random.int(2 * SECOND, 5 * MINUTE) : this.random.int(10 * MINUTE, 40 * MINUTE);
      this.log(`${name} sleeps, connection ${fate}`);
      app.freeze(fate);
      this.world.after(asleep, () => { if (device.app === app && app.frozen) this.wake(device); });
      if (asleep > 5 * MINUTE) await this.world.advance(asleep);
    } else if (action < 0.9) {
      this.kill(holder);
      if (this.random.chance(0.7)) await this.startApp(holder);
    } else {
      return this.signOut(holder);
    }
  }

  private wake(device: Device) {
    this.log(`${device.name} wakes up`);
    device.app?.thaw();
  }

  private async startApp(holder: Holder) {
    this.log(`${holder.device.name} starts`);
    await holder.device.start();
    // Reading the disk takes no time worth waiting for.
    await this.world.settle();
    if (!holder.device.app?.signedInAs) this.signIn(holder);
  }

  private kill({ device }: Holder) {
    this.log(`${device.name} is killed`);
    const written = new Set([...device.cache.outbox.values()].map((entry) => entry.content));
    for (const { app, content, at } of this.sends) {
      if (app === device.app && !written.has(content) && Date.now() - at < 5) this.givenUp.add(content);
    }
    device.kill();
  }

  private signIn({ device, people, turn }: Holder) {
    const { app } = device;
    if (!app || app.do(({ useAuthStore }) => useAuthStore.getState().isLoading)) return;
    // A stored session is still being resumed.
    if (app.do(({ useAuthStore }) => !useAuthStore.getState().isInitialized || useAuthStore.getState().isServerUnreachable)) return;
    const who = people[turn % people.length];
    this.log(`${who} signs in on ${device.name}`);
    void app.do(({ useAuthStore }) => useAuthStore.getState().login(who, "pw"));
  }

  private signOut(holder: Holder) {
    const { app, name } = holder.device;
    if (!app?.signedInAs) return;
    this.log(`${app.signedInAs} signs out on ${name}`);
    for (const { content, device } of this.sends) if (device === holder.device) this.givenUp.add(content);
    holder.turn++;
    void app.do(async ({ useAuthStore }) => {
      const done = useAuthStore.getState().logout();
      // Nobody can send anything into a session that is ending.
      if (app.signedInAs) this.problems.push(`${name} stays open while it signs out`);
      await done;
      this.checkLeftNothing(holder.device, app);
    });
  }

  // ─── The end of a round ───

  /** One of the ways a device learns what it missed. */
  private async calmDown() {
    const ending = this.random.pick(["reconnect", "resume", "one more event", "a ban"] as const);
    this.log(`calm, then ${ending}`);
    for (const holder of this.holders) {
      const { device } = holder;
      device.network.online = true;
      device.network.calm = true;
      if (!device.app) await this.startApp(holder);
      else if (device.app.frozen) this.wake(device);
    }
    await this.world.advance(QUIET_MS);
    for (const holder of this.holders) if (!holder.device.app?.signedInAs) this.signIn(holder);
    await this.world.advance(QUIET_MS);
    const conversations: Conversation[] = [
      ...CHANNELS.map((id) => ({ kind: "channel" as const, id })), ...DMS.map((id) => ({ kind: "dm" as const, id })),
    ];
    for (const { device } of this.holders) {
      const { app } = device;
      if (!app || ending === "one more event" || ending === "a ban") continue;
      if (ending === "resume" && device.isPhone) {
        app.freeze("emptied");
        await this.world.advance(2 * SECOND);
        app.thaw();
      } else {
        app.cutSocket(0);
      }
    }
    if (ending === "one more event") {
      for (const conversation of conversations) this.fill(conversation, 1);
    }
    if (ending === "a ban") {
      for (const { kind, id } of conversations) {
        const banned = this.random.pick(kind === "channel" ? USERS : membersOf(id));
        // At least one, or no hint goes out.
        this.fill({ kind, id }, 1, banned);
        this.server.purge(kind, id, banned);
      }
    }
    // Nothing says that a receipt was lost; the list or the next receipt makes up for it.
    if (ending === "one more event" || ending === "a ban") {
      for (const dm of DMS) for (const who of membersOf(dm)) for (const tick of ["delivered", "read"] as const) this.server.reach(tick, dm, who);
    }
    await this.world.advance(QUIET_MS);
    this.checkSends(ending === "reconnect");
  }

  private async checkEverything() {
    for (const { device } of this.holders) {
      const { app, name } = device;
      const me = app?.signedInAs;
      if (!app || !me) {
        return this.fail(`${name} has nobody signed in after a calm minute: ${JSON.stringify(app?.modules.useAuthStore.getState())}, ${JSON.stringify([...device.disk.storage])}`);
      }
      this.checkInbox(name, app, me);
      // First what is on screen already, untouched; then everything, as a person would look at it.
      for (const conversation of this.onScreen(app)) this.checkRows(name, app, conversation);
      for (const conversation of this.conversationsOf(me)) {
        this.open(device, conversation);
        await this.world.advance(5 * SECOND);
        this.checkRows(name, app, conversation);
        await this.scrollToStart(name, app, conversation);
      }
    }
    if (this.problems.length > 0) this.fail(this.problems.join("\n"));
    if (this.complaints.length > 0) this.fail(`an app complained: ${[...new Set(this.complaints)].slice(0, 5).join("\n")}`);
    if (this.server.unknown.size > 0) this.log(`unanswered routes: ${[...this.server.unknown].join(", ")}`);
  }

  private async scrollToStart(name: string, app: App, conversation: Conversation) {
    const { kind, id } = conversation;
    for (let page = 0; app.hasMore(conversation); page++) {
      if (page > 60) this.fail(`${name}: the history of ${id} has no beginning`);
      app.do(({ useMessageStore, useDMStore }) => void (kind === "channel"
        ? useMessageStore.getState().fetchOlderMessages(id, SERVER_ID) : useDMStore.getState().fetchOlderMessages(id)));
      await this.world.advance(SECOND);
    }
    this.checkRows(name, app, conversation);
  }

  // ─── What has to hold ───

  private checkNoRowTwice() {
    for (const { device } of this.holders) {
      const { app } = device;
      if (!app) continue;
      const lists: Record<string, Row[]>[] = [
        app.modules.useMessageStore.getState().messagesByChannel, app.modules.useDMStore.getState().messagesByChannel,
      ];
      for (const held of lists) {
        for (const [id, rows] of Object.entries(held)) {
          if (this.checkedLists.has(rows)) continue;
          this.checkedLists.add(rows);
          if (new Set(rows.map((m) => m.id)).size !== rows.length) this.fail(`${device.name} shows a message of ${id} twice`);
        }
      }
    }
  }

  private checkRows(name: string, app: App, conversation: Conversation) {
    const { kind, id } = conversation;
    const shown: Row[] | undefined = app.rows(conversation);
    if (!shown) return this.fail(`${name} has no history of ${id}`);
    const all = this.stored(conversation);
    const expected = app.hasMore(conversation) ? all.slice(all.length - shown.length) : all;
    const written = (m: Row) => JSON.stringify([m.id, m.content, m.edited_at ?? null, m.reactions, kind === "dm" && m.is_pinned]);
    const has = shown.map(written);
    const wants = expected.map(written);
    if (has.length !== wants.length || has.some((row, n) => row !== wants[n])) {
      const at = wants.findIndex((row, n) => row !== has[n]);
      const missing = wants.filter((row) => !has.includes(row)).slice(0, 5);
      const extra = has.filter((row) => !wants.includes(row)).slice(0, 5);
      this.fail(`${name} differs from the server in ${id}: ${has.length} rows, server ${wants.length}` +
        `\nmissing: ${missing.join("\n  ") || "–"}\nextra: ${extra.join("\n  ") || "–"}` +
        `\nfrom row ${at}: ${shown.slice(at, at + 6).map((m) => m.id).join(" ")}, server ${expected.slice(at, at + 6).map((m) => `${m.id} ${m.created_at.slice(11, 19)}`).join(" ")}`);
    }
    if (kind === "dm") return this.checkTicks(name, app, id, shown as DMMessage[]);
    const pins = (app.modules.usePinStore.getState().pins[id] ?? []).map((pin) => [pin.message_id, pin.message?.content]);
    const wanted = this.server.pinsOf(kind, id).map((messageId) => [messageId, all.find((m: Row) => m.id === messageId)?.content]);
    if (JSON.stringify(pins) !== JSON.stringify(wanted)) {
      this.fail(`${name} shows other pins in ${id}: ${JSON.stringify(pins)}, server ${JSON.stringify(wanted)}`);
    }
  }

  private checkTicks(name: string, app: App, id: string, shown: DMMessage[]) {
    for (const m of shown) {
      if (m.user_id !== app.signedInAs) {
        if (m.delivered || m.read) this.fail(`${name} puts a tick on ${m.id}, which somebody else wrote`);
        continue;
      }
      const { delivered, read } = this.server.ticks(m);
      if (!!m.delivered !== delivered || !!m.read !== read) {
        this.fail(`${name} shows ${m.id} in ${id} as ${JSON.stringify([!!m.delivered, !!m.read])}, server ${JSON.stringify([delivered, read])}`);
      }
    }
  }

  /** The next person on this device must not find anything of the last one. */
  private checkLeftNothing({ name, cache }: Device, app: App) {
    const { useMessageStore, useDMStore, usePinStore, useDMPinStore } = app.modules;
    const left = [
      useMessageStore.getState().messagesByChannel, useDMStore.getState().messagesByChannel, useDMStore.getState().channels,
      usePinStore.getState().pins, useDMPinStore.getState().pins, app.pending(),
      Object.fromEntries(cache.conversations), Object.fromEntries(cache.shells), Object.fromEntries(cache.outbox),
    ].map((held) => Object.keys(held).length);
    if (left.some((count) => count > 0)) this.problems.push(`${name} kept something after the sign-out: ${left.join(" ")}`);
  }

  private checkInbox(name: string, app: App, me: string) {
    const { channels, deliveredMarks, readMarks, messagesByChannel } = app.modules.useDMStore.getState();
    for (const id of DMS.filter((dm) => membersOf(dm).includes(me))) {
      const preview = channels.find((dm) => dm.id === id)?.last_message;
      const latest = this.server.dms.all(id).at(-1);
      if (preview?.id !== latest?.id || (preview && preview.content !== latest?.content)) {
        this.fail(`${name}: the inbox shows ${preview?.id} for ${id}, the server's newest is ${latest?.id}`);
      }
      if (latest?.user_id !== me) continue;
      // As the inbox row decides it.
      const held = messagesByChannel[id]?.find((m) => m.id === latest.id);
      const shown = {
        delivered: !!held?.delivered || isCovered(latest, deliveredMarks[id]), read: !!held?.read || isCovered(latest, readMarks[id]),
      };
      const { delivered, read } = this.server.ticks(latest);
      if (shown.delivered !== delivered || shown.read !== read) {
        this.fail(`${name}: the inbox shows ${latest.id} as ${JSON.stringify(shown)}, server ${JSON.stringify({ delivered, read })}`);
      }
    }
  }

  /** Nothing a person sent is stored twice, and nothing disappears without a word. */
  private checkSends(reconnected: boolean) {
    for (const { content, device, userId } of this.sends) {
      const copies = this.server.copiesOf(content);
      if (copies > 1) this.fail(`"${content}" is stored ${copies} times`);
      if (this.server.wasStored(content) || this.givenUp.has(content)) continue;
      const waiting = device.app?.signedInAs === userId && device.app.pending().some((entry) => entry.content === content);
      if (!waiting || reconnected) this.fail(`"${content}" sent on ${device.name} ${waiting ? "is still waiting" : "is gone"}`);
    }
    for (const { device } of this.holders) {
      const sent = device.app?.pending().find((entry) => this.server.wasStored(entry.content));
      if (sent && reconnected) this.fail(`${device.name} still shows "${sent.content}" as unsent`);
    }
    this.sends = this.sends.filter(({ content }) => !this.server.wasStored(content) && !this.givenUp.has(content));
  }
}
