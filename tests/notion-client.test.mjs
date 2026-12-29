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

test("does not retry before Notion's requested delay", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ message: "rate limited" }, { status: 429, headers: { "Retry-After": "60" } }),
  );
  await assert.rejects(notionFetch({ NOTION_TOKEN: "test" }, "/search"), /Notion 429/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("cancels retry backoff when the caller aborts", async (t) => {
  const controller = new AbortController();
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    setImmediate(() => controller.abort());
    return Response.json({ message: "rate limited" }, { status: 429, headers: { "Retry-After": "2" } });
  });
  await assert.rejects(
    notionFetch({ NOTION_TOKEN: "test" }, "/search", { signal: controller.signal }),
    { name: "AbortError" },
  );
  assert.equal(fetch.mock.callCount(), 1);
});

test("Notion 529 respects the body cooldown when a proxy omits Retry-After", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ additional_data: { retry_after: 17 } }, { status: 529 }),
  );
  await assert.rejects(notionFetch({ NOTION_TOKEN: "test" }, "/pages/page"), { retryAfter: 17 });
  assert.equal(fetch.mock.callCount(), 1);
});

test("Notion 529 retries a short cooldown once and prefers the HTTP header", async (t) => {
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async () => ++attempts === 1
    ? Response.json({ additional_data: { retry_after: 45 } }, { status: 529, headers: { "Retry-After": "0" } })
    : Response.json({ id: "page" }));
  const page = await notionFetch({ NOTION_TOKEN: "test" }, "/pages/page");
  assert.equal(page.id, "page");
  assert.equal(attempts, 2);
});
