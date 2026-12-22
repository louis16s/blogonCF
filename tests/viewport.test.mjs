import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const source = await readFile(new URL("../app/components/whenNearViewport.ts", import.meta.url), "utf8");
const js = ts.transpile(source, { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 });
const { whenNearViewport } = await import("data:text/javascript," + encodeURIComponent(js));

test("bookmarks share one observer, skip distant and unmounted cards and load once", (t) => {
  let emit, created = 0, disconnected = 0;
  globalThis.IntersectionObserver = class {
    constructor(callback) { emit = callback; created++; }
    observe() {}
    unobserve() {}
    disconnect() { disconnected++; }
  };
  t.after(() => { delete globalThis.IntersectionObserver; });
  const cards = Array.from({ length: 100 }, () => ({}));
  const calls = [];
  const cleanup = cards.map((card, i) => whenNearViewport(card, () => calls.push(i)));
  assert.equal(created, 1);
  cleanup[0]();
  const entries = cards.map((target, i) => ({ target, isIntersecting: i < 4 }));
  emit(entries);
  emit(entries);
  assert.deepEqual(calls, [1, 2, 3]);
  cleanup.forEach((stop) => stop());
  assert.equal(disconnected, 1);
});

test("older browsers still load previews without IntersectionObserver", () => {
  let calls = 0;
  whenNearViewport({}, () => calls++)();
  assert.equal(calls, 1);
});
