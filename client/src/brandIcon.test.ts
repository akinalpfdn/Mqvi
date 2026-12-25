import { expect, it } from "vitest";
import shell from "../index.html?raw";

const sources = import.meta.glob("./**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** mqvi-icon.svg was a 1 MB picture in an SVG and is gone. The logo is shown at 48 px or less. */
it("should show the small logo everywhere", () => {
  const heavy = Object.entries({ ...sources, "index.html": shell }).filter(([, text]) => text.includes("mqvi-icon.svg"));
  expect(heavy.map(([name]) => name)).toEqual([]);
});
