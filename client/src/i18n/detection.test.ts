import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Opens the app at an address, as a page load does. */
async function open(path: string, browser: string) {
  window.history.replaceState(null, "", path);
  vi.spyOn(navigator, "languages", "get").mockReturnValue([browser]);
  vi.spyOn(navigator, "language", "get").mockReturnValue(browser);
  vi.resetModules();
  return import("./index");
}

// The first load reads every translation, which takes long on a busy machine.
beforeAll(() => import("./index"));
beforeEach(() => {
  localStorage.clear();
  document.documentElement.lang = "";
});
afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("the language a page opens in", () => {
  it.each(["/tr", "/tr/"])("should be Turkish at %s for a visitor who has been here before", async (address) => {
    await open("/", "en-US");
    const { default: i18n } = await open(address, "en-US");
    expect(i18n.language).toBe("tr");
  });

  it("should be Turkish at the Turkish address even when English was chosen before", async () => {
    localStorage.setItem("language", "en");
    const { default: i18n } = await open("/tr", "en-US");
    expect(i18n.language).toBe("tr");
  });

  it("should follow the browser again after a visit to the Turkish address", async () => {
    await open("/tr", "en-US");
    const { default: i18n } = await open("/", "en-US");
    expect(i18n.language).toBe("en");
    expect(localStorage.getItem("language")).toBeNull();
  });

  it("should stay what the visitor chose", async () => {
    const { changeLanguage } = await open("/", "en-US");
    changeLanguage("tr");
    const { default: i18n } = await open("/login", "en-US");
    expect(i18n.language).toBe("tr");
  });
});

describe("the language of the document", () => {
  it("should be the app's own when the server sent the page in another one", async () => {
    localStorage.setItem("language", "en");
    document.documentElement.lang = "tr";
    await open("/login", "tr-TR");
    expect(document.documentElement.lang).toBe("en");
  });

  it("should follow a change of language", async () => {
    const { changeLanguage } = await open("/", "en-US");
    changeLanguage("tr");
    expect(document.documentElement.lang).toBe("tr");
  });
});
