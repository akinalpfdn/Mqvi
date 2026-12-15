import { afterEach, expect, it, vi } from "vitest";
import { animateBubbleSend } from "./bubbleSendMotion";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each(["input-area", "input-area phone-composer"])("moves only the composed text in %s, from the field width to the measured bubble, then releases the row", (composer) => {
  vi.useFakeTimers();
  const chat = document.createElement("div");
  chat.className = "chat-area";
  chat.innerHTML = `<div class="${composer}"><div class="input-box"><textarea></textarea></div></div><div class="msg-body"><div class="msg-text">hello<span class="bubble-stamp">09:30</span></div></div>`;
  document.body.append(chat);
  const body = chat.querySelector<HTMLElement>(".msg-body")!;
  Object.defineProperty(body, "offsetWidth", { value: 90 });
  const field = chat.querySelector("textarea")!;
  vi.spyOn(field, "getBoundingClientRect").mockReturnValue(new DOMRect(50, 630, 260, 44));
  vi.spyOn(body, "getBoundingClientRect").mockReturnValue(new DOMRect(265, 545, 90, 40));
  const motion = { onfinish: null as (() => void) | null, cancel: vi.fn() };
  const animate = vi.fn(() => motion);
  Object.defineProperty(HTMLElement.prototype, "animate", { value: animate, configurable: true });
  try {
    const done = vi.fn();
    animateBubbleSend(body, chat, done);
    expect(body).toHaveAttribute("data-sending");
    vi.advanceTimersToNextFrame();
    expect(chat.querySelector(".bubble-flight")?.textContent).toBe("hello");
    expect(animate).toHaveBeenCalledWith([
      expect.objectContaining({ width: "276px", transform: "translate3d(42px,630px,0)" }),
      expect.objectContaining({ offset: .43 }),
      expect.objectContaining({ offset: .84 }),
      expect.objectContaining({ width: "90px", transform: "translate3d(265px,545px,0)" }),
    ], expect.anything());
    motion.onfinish?.();
    expect(done).toHaveBeenCalledOnce();
    expect(chat.querySelector(".bubble-flight")).toBeNull();
    expect(body).not.toHaveAttribute("data-sending");

    const cancel = animateBubbleSend(body, chat, done);
    cancel?.();
    vi.advanceTimersToNextFrame();
    expect(animate).toHaveBeenCalledOnce();
    expect(body).not.toHaveAttribute("data-sending");
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
  }
});

it("lifts only rows that can enter the viewport and cancels them together on interruption", () => {
  vi.useFakeTimers();
  const chat = document.createElement("div");
  chat.className = "chat-area";
  chat.innerHTML = `
    <div class="input-area"><div class="input-box"><textarea></textarea></div></div>
    <div class="messages-scroll"><div class="bubble-stack">
      <div data-side="in"></div><div data-side="in"></div><div data-side="in"></div>
      <div data-side="out"><div class="msg-body"><div class="msg-text">send</div></div></div>
    </div></div>`;
  document.body.append(chat);
  const stack = chat.querySelector<HTMLElement>(".bubble-stack")!;
  const body = chat.querySelector<HTMLElement>(".msg-body")!;
  const rows = Array.from(stack.children);
  Object.defineProperty(body, "offsetWidth", { value: 90 });
  Object.defineProperty(rows[3], "offsetHeight", { value: 40 });
  vi.spyOn(chat.querySelector("textarea")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 200, 200, 44));
  vi.spyOn(stack.parentElement!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 200, 80));
  vi.spyOn(body, "getBoundingClientRect").mockReturnValue(new DOMRect(110, 140, 90, 40));
  rows.forEach((row, i) => vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 20 + 40 * i, 200, 40)));
  const cancel = vi.fn();
  const animate = vi.fn(() => ({ cancel }));
  Object.defineProperty(HTMLElement.prototype, "animate", { value: animate, configurable: true });
  try {
    const stop = animateBubbleSend(body, stack, vi.fn());
    vi.advanceTimersToNextFrame();
    expect(animate.mock.contexts).not.toContain(stack);
    expect(animate.mock.contexts).not.toContain(rows[0]);
    for (const row of rows.slice(1)) expect(animate.mock.contexts).toContain(row);
    stop?.();
    expect(cancel).toHaveBeenCalledTimes(4);
    expect(body).not.toHaveAttribute("data-sending");
    expect(chat.querySelector(".bubble-flight")).toBeNull();
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
  }
});
