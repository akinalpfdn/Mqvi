import { beforeEach, describe, expect, it } from "vitest";
import { readStickerSources, rememberStickerSource } from "./stickerSources";

describe("the files stickers were made from", () => {
  beforeEach(() => localStorage.clear());

  it("should know a scaled picture's file again, and store nothing for one that kept its bytes", () => {
    rememberStickerSource("file", "sticker");
    rememberStickerSource("same", "same");
    expect([...readStickerSources()]).toEqual([["file", "sticker"]]);
  });

  it("should let the oldest go once there are too many", () => {
    localStorage.setItem("mqvi_sticker_sources", JSON.stringify(Array.from({ length: 2000 }, (_, i) => [`f${i}`, `s${i}`])));
    rememberStickerSource("f0", "again");
    rememberStickerSource("new", "s");
    const known = readStickerSources();
    expect(known.size).toBe(2000);
    expect(known.get("f0")).toBe("again");
    expect(known.has("f1")).toBe(false);
  });

  it("should start over when what is stored is damaged", () => {
    for (const damaged of ["{", "{}", "null", "[1,[2,3],[\"a\"]]"]) {
      localStorage.setItem("mqvi_sticker_sources", damaged);
      expect(readStickerSources().size).toBe(0);
    }
  });
});
