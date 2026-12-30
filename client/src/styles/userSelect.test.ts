import { describe, expect, it } from "vitest";

const sheets = import.meta.glob<string>("../**/*.css", { query: "?raw", import: "default", eager: true });

/** Innermost blocks, so a rule inside a media query is judged on its own. */
function rules(css: string) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...bare.matchAll(/([^{}]*)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
}

function valueOf(body: string, property: string) {
  return new RegExp(`(?:^|[;\\s])${property}\\s*:\\s*([a-z]+)`).exec(body)?.[1];
}

describe("text selection", () => {
  it("should say it with the prefixed name too: WebKit knows no other and the build adds none", () => {
    const found = Object.entries(sheets).flatMap(([file, css]) =>
      rules(css)
        .filter(({ body }) => valueOf(body, "user-select") !== undefined)
        .map(({ selector, body }) => ({
          rule: `${file} ${selector}`,
          matches: valueOf(body, "user-select") === valueOf(body, "-webkit-user-select"),
        })),
    );

    expect(found.length).toBeGreaterThan(0);
    expect(found.filter(({ matches }) => !matches).map(({ rule }) => rule)).toEqual([]);
  });

  it("should leave a sticker pack's name typable inside the sheet that turns selection off", () => {
    const field = rules(sheets["../components/stickers/stickers.css"]).find(({ selector }) => selector === ".sticker-sheet input");
    expect(valueOf(field?.body ?? "", "-webkit-user-select")).toBe("text");
  });
});
