import { expect, it } from "vitest";
import { isGifLink, plainText } from "./messageText";

const gif = "https://static.klipy.com/ii/abc/00/12/cat.gif";

it("should say GIF instead of a GIF's address, and leave every other text to be read", () => {
  const members = [{ id: "a1", username: "alice", display_name: null }];
  expect(plainText(` ${gif}\n`, members, [])).toBe("GIF");
  expect(plainText("hi <@a1>", members, [])).toBe("hi @alice");
  expect(plainText(`look ${gif}`, members, [])).toBe(`look ${gif}`);
  expect(plainText("https://example.com/cat.gif", members, [])).toBe("https://example.com/cat.gif");
});

it("should call nothing a GIF when there is no text", () => {
  expect([null, undefined, ""].map(isGifLink)).toEqual([false, false, false]);
});
