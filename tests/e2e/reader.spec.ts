import { expect, test, type Page } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const root = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const short = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const long = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const heading = (id: string) => ({ id, label: "章节 " + id, level: 2 });
const block = (id: string) => ({ id, type: "heading_2", richText: [{ text: "章节 " + id }] });
const paragraphs = (prefix: string) => Array.from({ length: 110 }, (_, i) => ({
  id: prefix + i, type: "paragraph", richText: [{ text: "正文段落 " + i }],
}));

test("a failed Page waits for manual retry and keeps the recovered password gate", async ({ page }) => {
  const calls: string[] = [];
  const post = { id: root, title: "阅读测试", slug: "recovery", tags: [] };
  await page.route("**/api/content/page/recovery", route => {
    const method = route.request().method();
    calls.push(method);
    return route.fulfill({ json: method === "GET" ? { post, locked: true } : {
      post, locked: false, blocks: [block("restored")],
    } });
  });
  await page.route("**/api/content/unlock-session?slug=recovery&kind=page", route => {
    calls.push("verify");
    return route.fulfill({ json: { unlocked: true } });
  });
  expect((await page.goto("/page/recovery"))?.status()).toBe(503);
  await page.getByRole("button", { name: "重试读取" }).click();
  await expect(page.locator(".password-card")).toBeVisible();
  expect(calls).toEqual(["GET"]);
  await expect(page.locator("#restored")).toHaveCount(0);
  const field = page.locator("#article-password");
  await field.fill("test-only");
  await field.press("Enter");
  await expect(page.locator("#restored")).toBeVisible();
  expect(calls).toEqual(["GET", "POST", "verify"]);
});

// Exercise the compiled SSR shell and its actual hydration, without a live
// Notion data source. A worker process runs one test at a time.
async function installArticle(page: Page) {
  const worker = (await import(pathToFileURL(resolve("dist/server/index.js")).href)).default;
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input) => String(input).includes("/children")
      ? Response.json({ results: [short, long].map((id, index) => ({
        id, type: "child_page", has_children: true, child_page: { title: index ? "长篇" : "短篇" },
      })), has_more: false })
      : Response.json({ results: [{ id: root, properties: {
        title: { title: [{ plain_text: "目录示例" }] }, slug: { rich_text: [{ plain_text: "reader" }] },
        category: { select: { name: "阅读" } }, tags: { multi_select: [] }, date: { date: { start: "2026-01-01" } },
      } }] });
    const response = await worker.fetch(new Request("http://127.0.0.1:43117/blog/reader", {
      headers: { accept: "text/html", "user-agent": "Mozilla/5.0" },
    }),
      { NOTION_TOKEN: "fixture", NOTION_DATA_SOURCE_ID: "fixture" }, { waitUntil() {}, passThroughOnException() {} });
    expect(response.status).toBe(200);
    const body = await response.text();
    await page.route("**/blog/reader*", route => route.fulfill({ contentType: "text/html", body }));
  } finally { globalThis.fetch = originalFetch; }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/content/posts", route => route.fulfill({ json: { posts: [], links: [] } }));
}

async function chapter(page: Page, mobile: boolean, id: string) {
  // A child can show its first block before its complete outline arrives.
  // Resolve the target inside the intended menu before inspecting its state.
  const group = mobile
    ? page.locator("details.mobile-menu-group").filter({ has: page.locator(".mobile-toc-list") })
    : page.locator("details.sidebar-toc");
  const target = group.locator('a[href="#' + id + '"]');
  await expect(target).toBeAttached();
  if (mobile) {
    await page.locator("details.mobile-menu > summary").click();
  }
  if (!(await group.evaluate(node => node.hasAttribute("open")))) await group.locator("summary").click();
  await group.getByRole("link", { name: "章节 " + id, exact: true }).click();
}

test("short children open once and history reuses already mounted ancestors", async ({ page }) => {
  await installArticle(page);
  const requests: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/content/child*", async route => {
    const { pageId } = route.request().postDataJSON();
    requests.push(pageId);
    if (pageId === long) await gate;
    const blocks = pageId === short
      ? [block("a"), { id: long, type: "child_page", pageId: long, caption: "嵌套子页" }]
      : [block("b")];
    await route.fulfill({ json: { child: { id: pageId, title: pageId === short ? "短篇" : "嵌套子页", blocks, headings: [heading(pageId === short ? "a" : "b")] } } });
  });
  await page.goto("/blog/reader?child=" + short);
  await expect(page.locator(".child-document #a")).toBeVisible();
  await expect(page.locator(".notion-child-page")).toHaveAttribute("href", "?child=" + short + "&child=" + long);
  await page.locator(".notion-child-page").click();
  await expect.poll(() => requests.length).toBe(2);
  release();
  await expect(page.locator(".child-document #b")).toBeVisible();
  await page.getByRole("button", { name: "返回 短篇" }).click();
  await expect(page.locator(".child-document #a")).toBeVisible();
  await page.goForward();
  await expect(page.locator(".child-document #b")).toBeVisible();
  expect(requests).toEqual([short, long, long]);
  await expect(page.locator(".site-intro")).toHaveCount(0);
});

test("the reader resumes a throttled child and outline without a second click", async ({ page }) => {
  await installArticle(page);
  const reads = { body: 0, headings: 0 };
  await page.route("**/api/content/child*", async route => {
    const key = route.request().url().includes("headings=1") ? "headings" : "body";
    if (++reads[key] === 1) {
      await route.fulfill({ status: 503, headers: { "retry-after": "1" }, json: { error: "请稍后重试" } });
      return;
    }
    const child = key === "body"
      ? { id: short, title: "短篇", blocks: [block("a")], headings: [], headingsPending: true }
      : { id: short, headings: [heading("a")] };
    await route.fulfill({ json: { child } });
  });
  await page.goto("/blog/reader");
  await page.getByRole("link", { name: "短篇" }).click();
  await expect(page.locator(".child-document #a")).toBeVisible();
  await expect(page.locator('.sidebar-toc a[href="#a"], .mobile-toc-list a[href="#a"]').first()).toBeAttached();
  expect(reads).toEqual({ body: 2, headings: 2 });
  await page.getByRole("button", { name: "返回 目录示例" }).click();
  await expect(page.locator(".article-head h1")).toBeVisible();
  await expect(page.locator(".child-page-error")).toHaveCount(0);
});

test("an automatic short outline does not override the next outline or a manual choice", async ({ page }, testInfo) => {
  const mobile = testInfo.project.name === "chromium-mobile";
  await installArticle(page);
  await page.route("**/api/content/child*", async route => {
    const { pageId } = route.request().postDataJSON();
    const ids = pageId === short ? ["a"] : Array.from("abcdefghi");
    await route.fulfill({ json: { child: {
      id: pageId, title: pageId === short ? "短篇" : "长篇",
      blocks: ids.map(block), headings: ids.map(heading),
    } } });
  });
  await page.goto("/blog/reader");
  await expect(page).toHaveTitle("目录示例 · louis16s' blog");
  const menuButton = page.locator("details.mobile-menu > summary");
  const group = mobile
    ? page.locator("details.mobile-menu-group").filter({ has: page.locator(".mobile-toc-list") })
    : page.locator("details.sidebar-toc");
  const back = page.getByRole("button", { name: "返回 目录示例" });
  await page.getByRole("link", { name: "短篇" }).click();
  await expect(group.locator("a")).toHaveCount(1);
  await expect(group).toHaveJSProperty("open", !mobile);
  await back.click();
  await expect(group).toHaveCount(0);
  await page.getByRole("link", { name: "长篇" }).click();
  await expect(group.locator("a")).toHaveCount(9);
  await expect(group).toHaveJSProperty("open", false);
  if (mobile) await menuButton.click();
  await group.locator("summary").click();
  await expect(group.getByRole("link", { name: "章节 i" })).toBeVisible();
  if (mobile) await menuButton.click();
  await back.click();
  await expect(group).toHaveCount(0);
  await page.getByRole("link", { name: "长篇" }).click();
  // Only the desktop sidebar remembers the manual choice between articles.
  await expect(group).toHaveJSProperty("open", !mobile);
});

test("returning to the parent aborts an in-flight child continuation", async ({ page }) => {
  await installArticle(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/content/child*", async route => {
    const { cursor } = route.request().postDataJSON();
    if (cursor) await gate;
    await route.fulfill({ json: { child: {
      id: short, title: "短篇", blocks: [block(cursor ? "late" : "a")], headings: [heading("a")],
      headingsPending: false, nextCursor: cursor ? undefined : "slow",
    } } }).catch(() => {});
  });
  await page.goto("/blog/reader");
  const continuing = page.waitForRequest(req => req.url().endsWith("/api/content/child") && req.postDataJSON()?.cursor === "slow");
  await page.getByRole("link", { name: "短篇" }).click();
  await continuing;
  const cancelled = page.waitForEvent("requestfailed", req => req.url().endsWith("/api/content/child"));
  await page.getByRole("button", { name: "返回 目录示例" }).click();
  await expect(page.locator(".article-head h1")).toBeVisible();
  release();
  await cancelled;
  await expect(page.locator("#late, .child-document, .child-page-error")).toHaveCount(0);
});

test("the last TOC click wins without duplicate pagination or late jumps", async ({ page }, testInfo) => {
  await installArticle(page);
  const mobile = testInfo.project.name === "chromium-mobile";
  const cursors: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/content/child*", async route => {
    const { cursor } = route.request().postDataJSON();
    const index = route.request().url().includes("headings=1");
    if (index) {
      await route.fulfill({ json: { child: { id: long, headings: ["a","b","c"].map(heading) } } });
      return;
    }
    if (cursor) cursors.push(cursor);
    if (cursor === "second") await gate;
    const id = !cursor ? "a" : cursor === "second" ? "b" : "c";
    await route.fulfill({ json: { child: {
      id: long, title: "长篇", headings: [], headingsPending: !cursor,
      blocks: [block(id), ...paragraphs(id)], nextCursor: id === "a" ? "second" : id === "b" ? "third" : undefined,
    } } });
  });
  await page.goto("/blog/reader?child=" + long);
  await expect(page.locator(".child-document #a")).toBeVisible();
  await chapter(page, mobile, "c");
  await expect.poll(() => cursors.length).toBe(1);
  await chapter(page, mobile, "b");
  release();
  await expect(page).toHaveURL(/#b$/);
  await expect(page.locator("#b")).toBeInViewport();
  expect(cursors).toEqual(["second"]);
  await chapter(page, mobile, "c");
  await expect(page.locator("#c")).toBeInViewport();
  await expect(page).toHaveURL(/#c$/);
  expect(cursors).toEqual(["second", "third"]);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect(page.locator("#a")).toBeInViewport();
  await page.getByRole("button", { name: "返回 目录示例" }).click();
  await expect(page).toHaveURL(/\/blog\/reader$/);
  await expect(page.locator(".article-head h1")).toHaveText("目录示例");
});
