import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MOBILE_LAYOUT_QUERY, useIsMobile } from "./useMediaQuery";
import styles from "../styles/globals.css?raw";

afterEach(() => { vi.unstubAllGlobals(); });

it("uses the same touch portrait breakpoint in every mobile CSS block and React", () => {
  const rules = styles.split("\n").filter((line) => line.includes("@media (max-width: 768px)"));
  expect(rules.length).toBeGreaterThan(0);
  for (const rule of rules) expect(rule.trim()).toBe(`@media ${MOBILE_LAYOUT_QUERY} {`);
  expect(MOBILE_LAYOUT_QUERY).toContain("(pointer: coarse) and (orientation: portrait) and (max-width: 1024px)");
});

it("responds to rotation without a reload and detaches on unmount", () => {
  const events = new EventTarget();
  const remove = vi.spyOn(events, "removeEventListener");
  const query = Object.assign(events, { matches: true });
  vi.stubGlobal("matchMedia", vi.fn(() => query));
  const { result, unmount } = renderHook(useIsMobile);
  expect(window.matchMedia).toHaveBeenCalledWith(MOBILE_LAYOUT_QUERY);
  expect(result.current).toBe(true);
  for (const matches of [false, true]) {
    query.matches = matches;
    act(() => { events.dispatchEvent(new Event("change")); });
    expect(result.current).toBe(matches);
  }
  unmount();
  expect(remove).toHaveBeenCalledWith("change", expect.any(Function));
});
