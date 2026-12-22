// One instance per connection effect. Only a tagged ready enables the
// one-second foreground timer. Reconnect timing spans the intervening retries.
const TICK_MS = 1000;
function ms(value: number) {
  return Math.min(86_400_000, Math.max(0, Math.round(value)));
}

function closeReason(code: number, opened: boolean) {
  if (!navigator.onLine) return "offline";
  if (!opened) return "handshake";
  if (code === 1006) return "abnormal";
  return code === 1000 ? "normal" : "other";
}

export class SocketTimings {
  private timer?: ReturnType<typeof setInterval>;
  private enabled = false;
  private windowVisible = true;
  private unsubscribe?: () => void;
  private generation = 0;
  private lastTick = 0;
  private peak = 0;
  private background = false;
  private gap?: { reason: string; start: number; background: boolean };

  constructor() {
    document.addEventListener("visibilitychange", this.visibilityChanged);
    const observe = window.electronAPI?.onWindowVisibility;
    if (observe) {
      // Until the initial snapshot, a tray launch could look foreground.
      this.windowVisible = false;
      try {
        this.unsubscribe = observe((visible) => {
          if (visible === this.windowVisible) return;
          this.windowVisible = visible;
          this.visibilityChanged();
        });
      } catch {
        // A missing bridge must never prevent the socket from opening.
        this.windowVisible = true;
      }
    }
  }

  private get hidden() {
    return document.hidden || !this.windowVisible;
  }

  private readonly tick = () => {
    const now = performance.now();
    this.peak = Math.max(this.peak, now - this.lastTick - TICK_MS);
    this.lastTick = now;
  };

  private resetTimer() {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = this.enabled && !this.hidden ? setInterval(this.tick, TICK_MS) : undefined;
    this.lastTick = performance.now();
    this.peak = 0;
  }

  readonly visibilityChanged = () => {
    if (this.gap) this.gap.background = true;
    this.background = true;
    this.resetTimer();
  };

  stop() {
    this.retireSocket();
    this.gap = undefined;
    document.removeEventListener("visibilitychange", this.visibilityChanged);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  private retireSocket() {
    this.generation++;
    this.enabled = false;
    this.resetTimer();
  }

  // The first evidence of a drop owns the entire gap through failed
  // handshakes. Keep observing visibility even while there is no socket.
  private beginGap(reason: string) {
    this.gap ??= { reason, start: performance.now(), background: this.background || this.hidden };
  }

  closing(cause: "shutdown" | "heartbeat") {
    this.beginGap(cause);
  }

  closed(code?: number, opened = true) {
    this.beginGap(closeReason(code ?? 0, opened));
    this.retireSocket();
  }

  sample(id: number | undefined, ready: boolean, send: (frame: string) => void) {
    const gap = ready ? this.gap : undefined;
    if (ready) this.gap = undefined;
    if (id === undefined || !Number.isSafeInteger(id) || id <= 0) return;
    const received = performance.now();
    // A timed-out sample may still be processing on this very socket.
    const generation = ++this.generation;
    if (ready) {
      this.enabled = true;
      this.background = this.hidden || !!gap?.background;
      this.resetTimer();
    }
    if (!this.enabled) return;

    // Called inside the ordered route, after older events in this conversation.
    return async (route: () => Promise<void>) => {
      const start = performance.now();
      let failed = true;
      try {
        await route();
        failed = false;
      } finally {
        if (generation === this.generation) {
          const end = performance.now();
          const d = {
            id, failed, background: this.background || this.hidden,
            queue_ms: ms(start - received), handler_ms: ms(end - start),
            loop_ms: this.timer === undefined ? 0 : ms(Math.max(this.peak, end - this.lastTick - TICK_MS)),
            reconnect: gap?.reason,
            reconnect_ms: gap && ms(received - gap.start),
          };
          this.background = this.hidden;
          this.peak = 0;
          // An overdue tick can still be queued behind this reply. Its
          // delay through "end" is already in loop_ms. Keep any later delay.
          this.lastTick = Math.max(this.lastTick, end - TICK_MS);
          try {
            send(JSON.stringify({ op: "timing_ack", d }));
          } catch {
            // A closing socket can reject the optional ack. Never retry it.
          }
        }
      }
    };
  }
}
