import { expect, it } from "vitest";
import styles from "../../styles/globals.css?raw";

// jsdom computes neither min() nor var(), so this reads the rule itself.
it("should let the room beside the button shrink the picker, never stretch it past its own height", () => {
  const rule = styles.match(/\.gif-picker\.gif-picker-anchored \{[^}]*\}/)?.[0];
  expect(rule).toMatch(/max-height:min\(var\(--picker-panel-height\),\s*var\(--gif-picker-max-h,/);
  expect(styles).toMatch(/--picker-panel-height:\d+px;/);
});
