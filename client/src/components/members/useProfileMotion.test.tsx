import { useRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useProfileMotion } from "./useProfileMotion";

function Profile({ source }: { source: HTMLElement }) {
  const card = useRef<HTMLDivElement>(null);
  const dismiss = useProfileMotion(source, card, () => {});
  return <div ref={card} className="mc-avatar-ring"><div className="avatar" /><button onClick={dismiss}>Close</button></div>;
}

it("does not let a cancelled entrance clear the returning avatar", () => {
  const source = document.createElement("div");
  const avatar = document.createElement("div");
  avatar.className = "avatar";
  source.append(avatar);
  document.body.append(source);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 44, 44));
  const animation = () => ({ cancel: vi.fn(), onfinish: null as (() => void) | null });
  const entrance = animation();
  const exit = animation();
  const animate = vi.fn().mockReturnValueOnce(entrance).mockReturnValueOnce(exit);
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  try {
    const view = render(<Profile source={source} />);
    const stale = entrance.onfinish;
    expect(avatar).toHaveClass("profile-in-transit");
    fireEvent.click(screen.getByText("Close"));
    view.unmount();
    stale?.();
    expect(document.querySelectorAll(".profile-flight")).toHaveLength(1);
    exit.onfinish?.();
    expect(avatar).not.toHaveClass("profile-in-transit");
    expect(document.querySelector(".profile-flight")).toBeNull();
  } finally {
    source.remove();
    rect.mockRestore();
    if (original) Object.defineProperty(HTMLElement.prototype, "animate", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    vi.unstubAllGlobals();
  }
});
