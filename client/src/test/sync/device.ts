/**
 * A device: a disk, a network and at most one running app. The app is the real stores, engine, cache
 * and event handlers in a module graph of their own; only what React's effects do is written out here.
 */
import { vi } from "vitest";
import type { WSMessage } from "../../types";
import { memoryBackend } from "../memoryCacheBackend";
import { SERVER_ID, type Kind, type ModelServer, type ServerEvent } from "./server";
import { AppProcess, runningApp, type Disk, type World } from "./world";

/** The app's modules, loaded one after another: together they form import cycles. */
export async function loadApp() {
  vi.resetModules();
  const { useAuthStore } = await import("../../stores/authStore");
  const { useMessageStore } = await import("../../stores/messageStore");
  const { useDMStore } = await import("../../stores/dmStore");
  const { usePinStore } = await import("../../stores/pinStore");
  const { useDMPinStore } = await import("../../stores/dmPinStore");
  const { useOutboxStore } = await import("../../stores/outboxStore");
  const { useChannelStore } = await import("../../stores/channelStore");
  const { useAppFocusStore } = await import("../../stores/appFocusStore");
  const { useUIStore, getOpenConversations } = await import("../../stores/uiStore");
  const { resetUserState } = await import("../../stores/shared/resetUserState");
  const { channelSync } = await import("../../stores/channelSync");
  const { dmSync } = await import("../../stores/dmSync");
  const { startConversationCache, noteConversationOpened } = await import("../../cache/conversationCache");
  const { restoreFromCache } = await import("../../cache/cacheBoot");
  const { ensureFreshToken } = await import("../../api/client");
  const { watchDMInbox } = await import("../../hooks/dmInboxRecovery");
  const { dispatchInConversationOrder } = await import("../../hooks/ws/conversationOrder");
  const { handleChannelEvent } = await import("../../hooks/ws/channelEventHandlers");
  const { handleDMEvent } = await import("../../hooks/ws/dmEventHandlers");
  const { handleSystemEvent, stopPendingSendRecovery } = await import("../../hooks/ws/systemEventHandlers");
  const { APP_RESUME_EVENT } = await import("../../utils/nativePlugins");
  return {
    useAuthStore, useMessageStore, useDMStore, usePinStore, useDMPinStore, useOutboxStore, useChannelStore, useAppFocusStore,
    useUIStore, getOpenConversations, resetUserState, channelSync, dmSync, startConversationCache, noteConversationOpened,
    restoreFromCache, ensureFreshToken, watchDMInbox, dispatchInConversationOrder, handleChannelEvent, handleDMEvent,
    handleSystemEvent, stopPendingSendRecovery, APP_RESUME_EVENT,
  };
}
type Modules = Awaited<ReturnType<typeof loadApp>>;

export type Conversation = { kind: Kind; id: string };

/** What the network does to one device. */
export type Network = {
  online: boolean;
  /** Nothing is lost, repeated, refused or late. */
  calm: boolean;
};

const offline = () => new TypeError("Failed to fetch");

/** One connection to the server. Frames arrive in order, as over TCP, unless the network is not calm. */
class Socket {
  open = false;
  /** False once the network is gone, though neither end has noticed. */
  carries = true;
  /** Set while the app sleeps and the system throws away what arrives. */
  discards = false;
  private readonly stop: () => void;
  private lastArrival = 0;
  private readonly world: World;
  private readonly network: Network;
  private readonly app: AppProcess;
  private readonly receive: (event: ServerEvent) => void;

  constructor(
    world: World, network: Network, server: ModelServer, app: AppProcess, userId: string, receive: (event: ServerEvent) => void,
  ) {
    this.world = world;
    this.network = network;
    this.app = app;
    this.receive = receive;
    this.open = true;
    const connection = { userId, receive: (event: ServerEvent) => this.carry(event) };
    server.connections.add(connection);
    this.stop = () => server.connections.delete(connection);
    this.carry(server.ready(), true);
  }

  private carry(event: ServerEvent, first = false) {
    const { random } = this.world;
    const calm = this.network.calm || first;
    const inOrder = Math.max(this.lastArrival, performance.now() + random.int(5, 80));
    if (!calm && random.chance(0.06)) return;
    // Two sends can be announced in the wrong order; a slow frame holds up those after it.
    const overtaken = !calm && random.chance(0.08);
    const arrival = overtaken ? inOrder + random.int(1, 600) : inOrder + (!calm && random.chance(0.03) ? random.int(500, 4000) : 0);
    if (!overtaken) this.lastArrival = arrival;
    const frame = structuredClone(event);
    this.deliver(frame, arrival);
    if (!calm && random.chance(0.04)) this.deliver(structuredClone(frame), arrival + random.int(0, 900));
  }

  private deliver(event: ServerEvent, arrival: number) {
    this.world.after(arrival - performance.now(), () => {
      if (!this.carries || !this.open || this.discards) return;
      this.app.deliver(() => { if (this.open) this.receive(event); });
    });
  }

  close() {
    this.open = false;
    this.stop();
  }
}

/** How a frozen app finds its connection when it comes back; "emptied" is still open but lost what it carried. */
export type SocketFate = "kept" | "emptied" | "closed";

export class App {
  private readonly device: Device;
  private readonly process: AppProcess;
  readonly modules: Modules;
  private userId: string | undefined;
  private socket: Socket | undefined;
  private connecting = false;
  private attempts = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private stopCache: (() => void) | undefined;
  private inbox: ReturnType<Modules["watchDMInbox"]> | undefined;
  private onScreen = new Set<string>();
  private frozenAt = 0;
  private fate: SocketFate = "kept";

  constructor(device: Device, process: AppProcess, modules: Modules) {
    this.device = device;
    this.process = process;
    this.modules = modules;
  }

  /** Calls into the app, as a tap would. */
  do<T>(task: (modules: Modules) => T): T {
    return this.process.run(() => task(this.modules));
  }

  get signedInAs() {
    return this.modules.useAuthStore.getState().user?.id;
  }

  get frozen() {
    return this.process.frozen;
  }

  rows({ kind, id }: Conversation) {
    const { useMessageStore, useDMStore } = this.modules;
    return kind === "channel" ? useMessageStore.getState().messagesByChannel[id] : useDMStore.getState().messagesByChannel[id];
  }

  hasMore({ kind, id }: Conversation) {
    const { useMessageStore, useDMStore } = this.modules;
    return (kind === "channel" ? useMessageStore : useDMStore).getState().hasMoreByChannel[id];
  }

  pending() {
    return Object.values(this.modules.useOutboxStore.getState().pendingByConversation).flat();
  }

  // ─── What App.tsx and the layout do ───

  launch() {
    this.do(({ useAuthStore, useUIStore, useAppFocusStore, resetUserState }) => {
      useAppFocusStore.getState().setForeground(true);
      useUIStore.getState().setSingleConversation(this.device.isPhone);
      useAuthStore.subscribe((state, previous) => {
        if (previous.user && !state.user) resetUserState();
        queueMicrotask(() => this.followSession());
      });
      useUIStore.subscribe(() => queueMicrotask(() => this.followScreen()));
      void this.boot();
    });
  }

  private async boot() {
    const { useAuthStore, restoreFromCache } = this.modules;
    await useAuthStore.getState().initialize(() => restoreFromCache());
    if (useAuthStore.getState().isServerUnreachable) setTimeout(() => void this.boot(), 3000);
  }

  private followSession() {
    const { useAuthStore, startConversationCache, watchDMInbox } = this.modules;
    const { user, isSessionConfirmed } = useAuthStore.getState();
    if (user?.id !== this.userId) {
      this.userId = user?.id;
      this.stopCache?.();
      this.disconnect();
      this.onScreen.clear();
      this.stopCache = user ? startConversationCache(user.id) : undefined;
      if (user) {
        void this.connect();
        this.followScreen();
      }
    }
    // Only a phone tells the app that it was away.
    const confirmed = this.device.isPhone && isSessionConfirmed ? user?.id : undefined;
    if (!!confirmed !== !!this.inbox) {
      this.inbox?.dispose();
      this.inbox = confirmed === undefined ? undefined : watchDMInbox({
        current: () => useAuthStore.getState().isSessionConfirmed && useAuthStore.getState().user?.id === confirmed,
        isSocketOpen: () => this.socket?.open === true, waiting: () => false, exhausted: () => {},
      });
    }
  }

  /** Mounts what came on screen. */
  private followScreen() {
    if (!this.userId) return;
    const shown = this.modules.getOpenConversations().filter((tab) => tab.isOnScreen);
    const before = this.onScreen;
    this.onScreen = new Set(shown.map((tab) => tab.channelId));
    for (const { type, channelId } of shown) {
      if (!before.has(channelId)) this.mount({ kind: type === "dm" ? "dm" : "channel", id: channelId });
    }
  }

  private mount({ kind, id }: Conversation) {
    const { useMessageStore, useDMStore, usePinStore, noteConversationOpened } = this.modules;
    if (kind === "dm") {
      noteConversationOpened({ kind, id });
      void useDMStore.getState().fetchMessages(id);
      return;
    }
    noteConversationOpened({ kind, id, serverId: SERVER_ID });
    void useMessageStore.getState().fetchMessages(id, SERVER_ID);
    void usePinStore.getState().fetchPins(id, SERVER_ID);
  }

  // ─── What useWebSocket does ───

  private async connect() {
    if (this.connecting) return;
    this.connecting = true;
    clearTimeout(this.retry);
    const userId = this.userId;
    const token = await this.modules.ensureFreshToken().catch(() => null);
    const arrives = token !== null && (await this.device.handshake());
    this.connecting = false;
    if (userId === undefined || userId !== this.userId) {
      if (this.userId) void this.connect();
      return;
    }
    if (!arrives) return this.reconnectLater();
    this.socket?.close();
    this.attempts = 0;
    const socket: Socket = new Socket(this.device.world, this.device.network, this.device.server, this.process, userId, (event) => {
      if (this.socket === socket) this.route(event);
    });
    this.socket = socket;
  }

  private reconnectLater() {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.connect(), Math.min(1500 * 2 ** this.attempts++, 20_000));
  }

  private route(event: ServerEvent) {
    const { dispatchInConversationOrder, handleChannelEvent, handleDMEvent, handleSystemEvent, useChannelStore } = this.modules;
    // The server's own shape for this op.
    void dispatchInConversationOrder(event as WSMessage, async (msg) => {
      if (await handleChannelEvent(msg)) return;
      if (await handleDMEvent(msg)) return;
      await handleSystemEvent(msg, { sendVoiceJoin: () => {} }, () => {});
    });
    // AppLayout reads the tree of the server it shows.
    if (event.op === "ready") void useChannelStore.getState().fetchChannels(SERVER_ID);
  }

  /** The app learns that its connection is gone. */
  socketClosed() {
    if (!this.socket) return;
    this.disconnect();
    this.reconnectLater();
  }

  private disconnect() {
    this.modules.stopPendingSendRecovery();
    clearTimeout(this.retry);
    this.socket?.close();
    this.socket = undefined;
  }

  /** The connection carries nothing any more; the app notices when its heartbeats go unanswered. */
  cutSocket(noticedAfter: number) {
    const { socket } = this;
    if (!socket) return;
    socket.carries = false;
    this.device.world.after(noticedAfter, () => this.process.deliver(() => {
      if (this.socket === socket) this.socketClosed();
    }));
  }

  // ─── The app's life ───

  /** `fate`: what becomes of the connection meanwhile. */
  freeze(fate: SocketFate) {
    this.frozenAt = Date.now();
    this.do(({ useAppFocusStore }) => {
      useAppFocusStore.getState().setForeground(false);
      window.dispatchEvent(new Event("pagehide"));
    });
    this.fate = fate;
    if (this.socket) {
      if (fate === "closed") this.socket.carries = false;
      this.socket.discards = fate === "emptied";
    }
    this.process.freeze();
  }

  thaw() {
    const inactiveMs = Date.now() - this.frozenAt;
    this.process.thaw();
    if (this.socket) this.socket.discards = false;
    this.do(({ useAppFocusStore, APP_RESUME_EVENT }) => {
      useAppFocusStore.getState().setForeground(true);
      if (this.fate === "closed") this.socketClosed();
      // Desktops never report that they slept.
      if (!this.device.isPhone) return;
      window.dispatchEvent(new CustomEvent(APP_RESUME_EVENT, { detail: { inactiveMs, resumedAt: performance.now() } }));
      if (!this.socket && this.userId) void this.connect();
    });
  }

  kill() {
    this.process.kill();
    this.socket?.close();
  }
}

export class Device {
  readonly name: string;
  readonly isPhone: boolean;
  readonly world: World;
  readonly server: ModelServer;
  readonly network: Network = { online: true, calm: false };
  readonly cache = memoryBackend();
  readonly disk: Disk = { storage: new Map(), cache: this.cache.backend };
  app: App | undefined;

  constructor(name: string, isPhone: boolean, world: World, server: ModelServer) {
    this.name = name;
    this.isPhone = isPhone;
    this.world = world;
    this.server = server;
    requests.set(this.disk, (url, init) => this.request(url, init));
  }

  async start() {
    const process = new AppProcess(this.world, this.disk);
    const modules = await process.run(loadApp);
    this.app = new App(this, process, modules);
    this.app.launch();
  }

  kill() {
    this.app?.kill();
    this.app = undefined;
  }

  goOffline(noticedAfter: number) {
    this.network.online = false;
    this.app?.cutSocket(noticedAfter);
  }

  /** Opening a connection takes a round trip. */
  handshake(): Promise<boolean> {
    const app = runningApp();
    return new Promise((resolve) => {
      this.world.after(this.world.random.int(20, 200), () => app.deliver(() => resolve(this.network.online)));
    });
  }

  private request(url: string, init: RequestInit = {}): Promise<Response> {
    const { world, network, server } = this;
    const { random } = world;
    const app = runningApp();
    const calm = network.calm;
    const latency = () => (calm || random.chance(0.9) ? random.int(5, 150) : random.int(500, 20_000));
    const fate = calm ? "answered" : random.pick([...Array<string>(20).fill("answered"), "lost", "unanswered", "refused", "silent"]);
    return new Promise((resolve, reject) => {
      const { signal } = init;
      const aborted = () => reject(new DOMException("aborted", "AbortError"));
      if (signal?.aborted) return aborted();
      signal?.addEventListener("abort", aborted, { once: true });
      const reply = (ms: number, run: () => void) => world.after(ms, () => app.deliver(run));
      // The system gives up in the end.
      if (fate === "silent") return reply(60_000, () => reject(offline()));
      world.after(latency(), () => {
        if (!network.online || fate === "lost") return reply(random.int(5, 2000), () => reject(offline()));
        const token = new Headers(init.headers).get("Authorization")?.split(" ")[1];
        const { status, body } = fate === "refused" ? { status: 503, body: { success: false } } : server.handle(
          init.method ?? "GET", url.slice(url.indexOf("/api/") + 4),
          typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, string>) : {}, token,
        );
        const answer = JSON.stringify(body);
        reply(latency(), () => {
          if (!network.online || fate === "unanswered") return reject(offline());
          // The parts of a Response api/client.ts reads. A real one settles outside the clock.
          resolve({
            status, ok: status < 400, statusText: "", json: () => Promise.resolve(JSON.parse(answer)),
          } as Response);
        });
      });
    });
  }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
const requests = new WeakMap<Disk, Fetch>();

/** The global fetch: each app's goes through its own device's network. */
export const deviceFetch: Fetch = (url, init) => {
  const send = requests.get(runningApp().disk);
  if (!send) throw new Error("no network");
  return send(url, init);
};
