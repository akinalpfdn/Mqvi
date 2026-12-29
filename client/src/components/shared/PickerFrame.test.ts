import { expect, it } from "vitest";
import styles from "../../styles/globals.css?raw";

// jsdom computes neither min() nor var(), so this reads the rule itself.
it("should let the room beside the button shrink the picker, never stretch it past its own height", () => {
  const rule = styles.match(/\.gif-picker\.gif-picker-anchored \{[^}]*\}/)?.[0];
  expect(rule).toMatch(/max-height:min\(var\(--picker-panel-height\),\s*var\(--gif-picker-max-h,/);
  expect(styles).toMatch(/--picker-panel-height:\d+px;/);
});

it("should be the same glass as every other panel that floats over the chat", () => {
  const rules = Array.from(styles.matchAll(/([^{}]+)\{([^{}]*)\}/g), ([, selector, body]) => ({ selector, body }));
  const background = (selector: string) => rules.filter((rule) => rule.selector.includes(selector))
    .map((rule) => /(?:^|[;\s])background:([^;]+);/.exec(rule.body)?.[1]).filter(Boolean);
  expect(rules.find((rule) => rule.selector.trim().endsWith("\n.gif-picker"))?.body).toContain("background:var(--panel-bg);");
  expect(background(".emoji-picker-anchored")).toEqual(["var(--panel-bg)"]);
  // Inside a dialog that is frosted itself the glass would vanish.
  expect(background("\n.emoji-picker em-emoji-picker")).toContain("var(--picker-bg)");
});
