import { expect, test, type Page } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const post = { title: "阅读测试", slug: "media", tags: [] };

async function showBlocks(page: Page, blocks: object[]) {
  await page.route("**/api/content/page/media", route => route.fulfill({ json: { post, locked: false, blocks } }));
  await page.goto("/page/media");
  await page.getByRole("button", { name: "重试读取" }).click();
  await expect(page.locator(".notion-content")).toBeVisible();
}

test("inline and display equations load KaTeX and its styles in the reader", async ({ page }) => {
  const inline = "E=mc^2";
  const display = "\\frac{1}{2}";
  await showBlocks(page, [
    { id: "inline", type: "paragraph", richText: [{ text: "能量 " }, { text: inline, equation: inline }] },
    { id: "display", type: "equation", caption: display },
  ]);
  const line = page.locator(".notion-content p .equation-inline");
  const block = page.locator(".notion-content .equation .katex-display");
  for (const [formula, expression] of [[line, inline], [block, display]] as const) {
    await expect(formula.locator(".katex-html")).toBeVisible();
    await expect(formula.locator("math annotation")).toHaveText(expression);
    await expect(formula.locator(".katex")).toHaveCSS("font-family", /KaTeX_Main/);
  }
  await expect(line.locator(".katex-display")).toHaveCount(0);
  await expect(page.locator(".katex-error")).toHaveCount(0);
});

test("long inline code, file names and Maps links stay inside the reader", async ({ page }) => {
  const file = "/_notion/media?id=example&signature=" + "x".repeat(300);
  const map = "https://maps.app.goo.gl/abc123";
  const embed = "https://www.google.com/maps/embed?pb=abc";
  await page.route(embed, route => route.fulfill({ contentType: "text/html", body: "<p>地图</p>" }));
  await showBlocks(page, [
    { id: "intro", type: "paragraph", richText: [{ code: true, text: "micropython".repeat(40) }] },
    { id: "example", type: "code", richText: [{ text: "let ".repeat(150) }] },
    { id: "file", type: "file", url: file, caption: "report".repeat(32) + ".pdf" },
    { id: "unnamed", type: "file", url: file },
    { id: "map", type: "embed", url: map },
    { id: "preview", type: "embed", url: embed },
  ]);
  const content = page.locator(".notion-content");
  await expect(content).not.toContainText("signature=");
  await expect(content.getByRole("link", { name: "下载附件", exact: true })).toHaveAttribute("href", file);
  await expect(content.getByRole("link", { name: "在 Google 地图中打开" })).toHaveAttribute("href", map);
  await expect(content.locator("iframe")).toHaveCount(1);
  await expect(content.locator("iframe")).toHaveAttribute("src", embed);
  await expect(content.getByRole("link", { name: "打开原网页" })).toHaveAttribute("href", embed);
  for (const width of [320, 375, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 860 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth), "overflow at " + width).toBeLessThanOrEqual(width);
    expect(await content.locator("pre").evaluate(pre => pre.scrollWidth > pre.clientWidth)).toBe(true);
  }
});

test("an unloaded gallery reserves space, retries one image and loads the last on scroll", async ({ page }) => {
  let release!: () => void;
  const stalled = new Promise<void>(resolve => { release = resolve; });
  const requested: string[] = [];
  await page.route("**/test-gallery/*.svg", async route => {
    const path = new URL(route.request().url()).pathname;
    requested.push(path);
    const first = path.endsWith("/0.svg") && requested.filter(item => item === path).length === 1;
    await stalled;
    if (first) return route.fulfill({ status: 502, body: "" });
    await route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"></svg>' });
  });
  await showBlocks(page, Array.from({ length: 29 }, (_, i) => ({
    id: "photo" + i, type: "image", url: "/test-gallery/" + i + ".svg", caption: "照片 " + i,
  })));
  const photos = page.locator(".notion-photo img");
  try {
    await expect(photos).toHaveCount(29);
    await expect.poll(() => requested.length).toBeGreaterThan(0);
    expect(await photos.first().evaluate(photo => photo.clientHeight)).toBeGreaterThan(160);
    // Native lazy loading uses a different lookahead on mobile connections.
    // Most of the gallery should still be deferred even on those connections.
    expect(requested.length).toBeLessThan((await photos.count()) / 2);
    expect(requested).not.toContain("/test-gallery/28.svg");
  } finally { release(); }
  await page.getByRole("button", { name: "重新加载图片" }).click();
  await expect.poll(() => page.locator(".notion-photo").first().locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(800);
  expect(requested.filter(item => item === "/test-gallery/0.svg")).toHaveLength(2);
  const tail = photos.last();
  await tail.scrollIntoViewIfNeeded();
  await expect.poll(() => tail.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(800);
  expect(await tail.evaluate(img => Math.abs(img.clientWidth - 2 * img.clientHeight))).toBeLessThanOrEqual(1);
});

test("SSR honors a Notion cooldown once, recovers a locked article and never replays a password", async ({ page }) => {
  const worker = (await import(pathToFileURL(resolve("dist/server/index.js")).href)).default;
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({}, { status: 429, headers: { "Retry-After": "4" } });
    const response = await worker.fetch(new Request("http://127.0.0.1:43117/blog/media", { headers: { accept: "text/html" } }),
      { NOTION_TOKEN: "test", NOTION_DATA_SOURCE_ID: "test" }, { waitUntil() {}, passThroughOnException() {} });
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("4");
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = await response.text();
    await page.route("**/blog/media", route => route.fulfill({ contentType: "text/html", status: 503, body }));
  } finally { globalThis.fetch = original; }
  const calls: string[] = [];
  await page.route("**/api/content/post/media", route => {
    const method = route.request().method();
    calls.push(method);
    if (method === "POST") return route.fulfill({ status: 503, headers: { "Retry-After": "1" }, json: { error: "请稍后重试" } });
    return route.fulfill({ json: { post, locked: true } });
  });
  await page.clock.install();
  await page.goto("/blog/media");
  await expect(page.getByText("内容源请求较多，稍后会自动重试。")).toBeVisible();
  await page.clock.fastForward(3000);
  expect(calls).toEqual([]);
  await page.clock.fastForward(1100);
  await expect(page.locator(".password-card")).toBeVisible({ timeout: 6000 });
  const field = page.locator('.password-card input[type="password"]');
  await field.fill("test-only");
  await field.press("Enter");
  await expect(page.getByText("请稍后重试", { exact: true })).toBeVisible();
  await page.clock.fastForward(10000);
  expect(calls).toEqual(["GET", "POST"]);
});
