import { render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThemeId } from "../../styles/themes";
import { useStoryTheme } from "./useStoryTheme";

function Page({ theme }: { theme: ThemeId }) {
  const page = useRef<HTMLElement>(null);
  useStoryTheme(page, theme);
  return <main ref={page} />;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("should fade the page's own surfaces and never every element of it", () => {
  const { container, rerender } = render(<Page theme="midnight" />);
  const page = container.querySelector("main")!;
  expect(page).not.toHaveClass("welcome-recolouring");

  rerender(<Page theme="obsidianRose" />);
  expect(page).toHaveClass("welcome-recolouring");
  // The app's own class puts five transitions on everything, which halved the frame rate here.
  expect(page).not.toHaveClass("theme-transitioning");

  vi.advanceTimersByTime(400);
  expect(page).not.toHaveClass("welcome-recolouring");
});
