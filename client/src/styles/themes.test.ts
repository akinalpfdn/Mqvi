import { expect, it } from "vitest";
import { applyTheme, THEMES } from "./themes";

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
