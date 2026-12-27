import { expect, it } from "vitest";
import { applyTheme, customPalette, readCustomTheme, themeFromPreset, THEMES, themeScheme } from "./themes";
import css from "./globals.css?raw";

function luminance(hex: string) {
  expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
  const value = Number.parseInt(hex.slice(1), 16);
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const channel = ((value >> (16 - 8 * i)) & 255) / 255;
    return sum + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  }, 0);
}

it.each(Object.values(THEMES))("keeps primary controls readable at rest and on hover in $id", ({ id }) => {
  applyTheme(id);
  const style = document.documentElement.style;
  for (const suffix of ["", "-h"]) {
    const bg = luminance(style.getPropertyValue("--primary" + suffix));
    const fg = luminance(style.getPropertyValue("--t-on-primary" + suffix));
    expect((Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05)).toBeGreaterThanOrEqual(4.5);
  }
});

it.each(Object.values(THEMES))("preserves all hand-tuned tokens when starting from $id", ({ id }) => {
  const draft = themeFromPreset(id);
  expect(readCustomTheme(draft)).toEqual(draft);
  expect(customPalette(draft).colors).toEqual(THEMES[id].colors);
});

it("accepts only known sources and safe, contrasting colors from storage", () => {
  const draft = themeFromPreset("midnight");
  for (const invalid of [
    { source: "toString" }, { source: "custom" }, { scheme: "light" },
    { primary: "url(https://example.com)" }, { secondary: "#ffaa00ff" },
    { text: draft.base }, { bubble: draft.text }, { primary: draft.base },
  ]) {
    expect(readCustomTheme({ ...draft, ...invalid })).toBeNull();
  }
  expect(readCustomTheme({ ...draft, extra: "ignored" })).toEqual(draft);
});

it("rejects readable main text when its muted labels fail on the base or bubble", () => {
  const draft = { ...themeFromPreset("midnight"), text: "#FFFFFF", primary: "#FFFFFF" };
  expect(readCustomTheme({ ...draft, base: "#767676" })).toBeNull();
  expect(readCustomTheme({ ...draft, bubble: "#767676" })).toBeNull();
  expect(readCustomTheme({ ...themeFromPreset("porcelain"), base: "#777777", text: "#000000", primary: "#000000" })).toBeNull();
});

// The read tick keeps its own blue, so it has to stand out on whatever each theme puts behind it.
it.each(Object.values(THEMES))("keeps the read tick visible on own bubbles and rows in $id", ({ id, colors }) => {
  const [dark, light] = [...css.matchAll(/--tick-read:(#[0-9a-f]{6})/gi)].map((match) => match[1]);
  const tick = luminance(themeScheme(id) === "light" ? light : dark);
  const channel = (hex: string, i: number) => Number.parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16);
  // PhoneChat.css: an own bubble is the theme's color at 24% over --bg-2.
  const bubble = "#" + [0, 1, 2].map((i) =>
    Math.round(channel(colors["--primary"], i) * 0.24 + channel(colors["--bg-2"], i) * 0.76).toString(16).padStart(2, "0")).join("");
  for (const behind of [bubble, colors["--bg-0"]].map(luminance)) {
    expect((Math.max(tick, behind) + 0.05) / (Math.min(tick, behind) + 0.05)).toBeGreaterThanOrEqual(3);
  }
});
