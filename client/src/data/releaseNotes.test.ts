import { describe, expect, it } from "vitest";
import { parseRelease, releaseNotes } from "./releaseNotes";

describe("parseRelease", () => {
  it("should keep all of an item that is wrapped over several lines", () => {
    const { date, sections } = parseRelease("v1.0.0", "<!-- date: 2026-01-02 -->\n## v1.0.0\n\n### New\n\n- **dm**: groups: create them,\n  add members\n  and leave\n- plain item\n");
    expect(date).toBe("2026-01-02");
    expect(sections).toEqual([{ heading: "New", items: [
      { scope: "dm", text: "groups: create them, add members and leave" }, { scope: null, text: "plain item" },
    ] }]);
  });

  it("should not take text before the first item for a part of one", () => {
    expect(parseRelease("v1.0.0", "### New\nintroduction\n- item").sections).toEqual([{ heading: "New", items: [{ scope: null, text: "item" }] }]);
  });
});

it("should list the releases newest first", () => {
  const versions = releaseNotes.map(({ version }) => version);
  const newestFirst = [...versions].sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  expect(versions.length).toBeGreaterThan(10);
  expect(versions).toEqual(newestFirst);
});

it("should find something to read in every release", () => {
  expect(releaseNotes.every(({ sections }) => sections.some(({ items }) => items.length))).toBe(true);
});
