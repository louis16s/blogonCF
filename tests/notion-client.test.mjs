import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../worker/notion-client.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { notionFetch } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

test("a malformed block list is retried rather than returned as empty content", async (t) => {
  const valid = { results: [{ id: "block" }], has_more: false };
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return Response.json(requests === 1 ? { has_more: false } : valid);
  });

  const result = await notionFetch({ NOTION_TOKEN: "test" }, "/blocks/page/children?page_size=100");
  assert.deepEqual(result, valid);
  assert.equal(requests, 2);
});
