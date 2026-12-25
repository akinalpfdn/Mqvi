import { describe, expect, it } from "vitest";
import shell from "../../index.html?raw";
import en from "../i18n/locales/en/welcome.json";
import tr from "../i18n/locales/tr/welcome.json";
import { INFO, TOLD_IDS } from "../components/welcome/infoChats";
import { publicFiles } from "./publicPages";

const files = publicFiles(shell);
const read = (name: string) => new DOMParser().parseFromString(files[name], "text/html");
const meta = (page: Document, name: string) => page.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.getAttribute("content");

describe.each([["en", en, "https://mqvi.net/"], ["tr", tr, "https://mqvi.net/tr"]] as const)("the home page in %s", (lang, words, url) => {
  const page = read(`pages/home.${lang}.html`);

  it("should describe itself to search engines and link previews", () => {
    expect(page.documentElement.lang).toBe(lang);
    expect(page.title).toBe(words.seo.title);
    expect(meta(page, "description")).toBe(words.seo.description);
    expect(meta(page, "og:title")).toBe(words.seo.title);
    expect(meta(page, "og:image")).toBe(`https://mqvi.net/preview-${lang}.jpg`);
    expect(page.querySelector("link[rel='canonical']")?.getAttribute("href")).toBe(url);
    expect(page.querySelectorAll("link[hreflang]")).toHaveLength(3);
  });

  it("should fit into what a search result shows", () => {
    expect(words.seo.title.length).toBeLessThanOrEqual(60);
    expect(words.seo.description.length).toBeLessThanOrEqual(160);
  });

  it("should tell everything the conversations tell without JavaScript", () => {
    const text = page.querySelector("#root")!.textContent!;
    TOLD_IDS.forEach((chat) => INFO[chat].forEach(({ id }) => {
      const { text: told } = (words.info[chat] as unknown as Record<string, { text: string }>)[id];
      expect(text).toContain(told);
    }));
  });

  it("should carry structured data that names no price", () => {
    const data = page.querySelector("script[type='application/ld+json']")!.textContent!;
    expect(JSON.parse(data)["@graph"]).toHaveLength(2);
    expect(data).not.toMatch(/offers|price/);
  });

  it("should still start the app", () => {
    expect(page.querySelector("#app-loader")).not.toBeNull();
    expect(page.querySelector("script[type='module']")).not.toBeNull();
  });
});

it("should give the legal pages their own title, address and words", () => {
  const page = read("pages/privacy.en.html");
  expect(page.title).toBe("Privacy Policy | Mqvi");
  expect(page.querySelector("link[rel='canonical']")?.getAttribute("href")).toBe("https://mqvi.net/privacy");
  expect(page.querySelectorAll("#root h2").length).toBeGreaterThan(3);
});

it("should write a guide for AI assistants with every conversation", () => {
  expect(files["llms.txt"]).toMatch(/^# Mqvi\n\n> /);
  TOLD_IDS.forEach((chat) => expect(files["llms.txt"]).toContain(`## ${en.info[chat].title}`));
});

it("should stop the build when index.html no longer has its marks", () => {
  expect(() => publicFiles(shell.replace("<title>mqvi</title>", ""))).toThrow("index.html");
});
