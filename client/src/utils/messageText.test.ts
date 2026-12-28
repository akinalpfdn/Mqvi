import { expect, it } from "vitest";
import i18n from "../i18n";
import { isGifLink, messageLine, plainText } from "./messageText";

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

it("should name a sticker in the reader's language, by its flag and not its stored text", async () => {
  await i18n.changeLanguage("tr");
  i18n.addResource("tr", "chat", "sticker", "Çıkartma");
  expect(messageLine({ content: "Sticker", sticker: { id: "s" } }, [], [])).toBe("Çıkartma");
  expect(messageLine({ content: "Sticker", sticker: true }, [], [])).toBe("Çıkartma");
  expect(messageLine({ content: "Sticker", sticker: false }, [], [])).toBe("Sticker");
  expect(messageLine({ content: null }, [], [])).toBe("");
});
