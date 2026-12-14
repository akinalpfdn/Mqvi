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
