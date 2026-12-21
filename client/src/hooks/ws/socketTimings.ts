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
  private generation = 0;
  private lastTick = 0;
  private peak = 0;
  private background = false;
  private cause?: "shutdown" | "heartbeat";
  private gap?: { reason: string; start: number; background: boolean };

  private readonly tick = () => {
    const now = performance.now();
    if (document.hidden) this.background = true;
    this.peak = Math.max(this.peak, now - this.lastTick - TICK_MS);
    this.lastTick = now;
  };

  readonly visibilityChanged = () => {
    if (this.gap) this.gap.background = true;
    this.background = true;
    this.lastTick = performance.now();
    this.peak = 0;
  };

  stop() {
    this.generation++;
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.cause = undefined;
    document.removeEventListener("visibilitychange", this.visibilityChanged);
  }

  closing(cause: "shutdown" | "heartbeat") {
    this.cause ??= cause;
  }

  closed(code: number, opened: boolean) {
    const reason = this.cause ?? closeReason(code, opened);
    this.gap ??= { reason, start: performance.now(), background: this.background || document.hidden };
    this.stop();
    document.addEventListener("visibilitychange", this.visibilityChanged);
  }

  sample(id: number | undefined, ready: boolean, send: (frame: string) => void) {
    const gap = ready ? this.gap : undefined;
    if (ready) this.gap = undefined;
    if (id === undefined || !Number.isSafeInteger(id) || id <= 0) return;
    const received = performance.now();
    // A timed-out sample may still be processing on this very socket.
    const generation = ++this.generation;
    if (ready && this.timer === undefined) {
      this.background = document.hidden || !!gap?.background;
      this.lastTick = received;
      this.peak = 0;
      this.timer = setInterval(this.tick, TICK_MS);
      document.addEventListener("visibilitychange", this.visibilityChanged);
    }
    if (this.timer === undefined) return;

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
            id, failed, background: this.background || document.hidden,
            queue_ms: ms(start - received), handler_ms: ms(end - start),
            loop_ms: ms(Math.max(this.peak, end - this.lastTick - TICK_MS)),
            reconnect: gap?.reason,
            reconnect_ms: gap && ms(received - gap.start),
          };
          this.background = document.hidden;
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
