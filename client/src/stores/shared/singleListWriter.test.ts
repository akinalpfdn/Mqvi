/** Lost messages came from several writers of one list. This keeps the conversation sync the only one. */
import ts from "typescript";
import { expect, it } from "vitest";

const sources = import.meta.glob<string>(["../../**/*.{ts,tsx}", "!../../**/*.test.{ts,tsx}", "!../../test/**"], {
  query: "?raw", import: "default", eager: true,
});
const LISTS = new Set(["messagesByChannel", "arrivedByChannel"]);

/** Places that put one of the lists in an object, as `set` and `setState` need, or assign to it. */
function writes(path: string, code: string) {
  const found: string[] = [];
  const file = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
  const isList = (node: ts.Node): boolean =>
    ts.isPropertyAccessExpression(node) ? LISTS.has(node.name.text)
      : ts.isElementAccessExpression(node) && isList(node.expression);
  const visit = (node: ts.Node) => {
    const put = (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && LISTS.has(node.name.getText());
    const assigned = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && isList(node.left);
    if (put || assigned) found.push(`${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

it("should recognise every way of writing a list", () => {
  expect(writes("a.ts", "set({ messagesByChannel: next }); set({ arrivedByChannel }); s.messagesByChannel[id] = rows;")).toHaveLength(3);
  expect(writes("a.ts", "const { messagesByChannel } = get(); type A = { messagesByChannel: X }; use(s.messagesByChannel[id]);")).toEqual([]);
});

it("should leave the message lists to the conversation sync", () => {
  const writers = Object.entries(sources)
    // Voice-room chat keeps no history on the server; its store has a list of its own.
    .filter(([path]) => !path.endsWith("/voiceMessageStore.ts"))
    .filter(([, code]) => /messagesByChannel|arrivedByChannel/.test(code))
    .flatMap(([path, code]) => writes(path, code));
  expect(writers.length).toBeGreaterThan(0);
  expect(writers.filter((place) => !place.includes("conversationSync.ts:"))).toEqual([]);
});
