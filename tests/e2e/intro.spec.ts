import { expect, test } from "@playwright/test";

test("home only transfers the camera selected for this screen and opens the cloud on demand", async ({ page }, testInfo) => {
  const seen: string[] = [];
  page.on("request", request => seen.push(new URL(request.url()).pathname));
  await page.route("**/api/content/word-cloud", route => route.fulfill({ json: { words: [], sourceCount: 0 } }));
  await page.goto("/");
  await expect(page.locator(".site-intro[data-ready]")).toBeVisible();
  expect(seen.filter(path => /\/s3-.*\.webp/.test(path))).toHaveLength(1);
  expect(seen.filter(path => path.includes("WordCloudDialog") || path.endsWith(".rsc"))).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.locator(".site-intro")).toHaveCount(0);
  await expect(page.locator(".blog-frame")).toHaveJSProperty("inert", false);
  if (testInfo.project.name === "chromium-mobile") await page.locator("details.mobile-menu > summary").click();
  await page.getByRole("link", { name: "词云", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "词云" })).toBeVisible();
  await expect(page.locator(".blog-frame")).toHaveJSProperty("inert", true);
  expect(seen.filter(path => path === "/api/content/word-cloud")).toHaveLength(1);
  await page.goBack();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".blog-frame")).toHaveJSProperty("inert", false);
  if (testInfo.project.name === "chromium-desktop") {
    await expect(page.getByRole("link", { name: "词云", exact: true })).toBeFocused();
  }
  await page.goForward();
  await expect(page.getByRole("dialog", { name: "词云" })).toBeVisible();
  expect(seen.filter(path => path === "/" || path.endsWith(".rsc"))).toEqual(["/"]);
  await expect(page.locator(".site-intro")).toHaveCount(0);
});

test("the home page stays usable when storage access is disabled", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() { throw new DOMException("Storage unavailable", "SecurityError"); },
    });
  });
  await page.goto("/");
  await page.locator(".toolbar-actions .icon-button").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(errors).toEqual([]);
});

test("an unavailable client bundle cannot strand visitors behind the intro", async ({ page }) => {
  await page.route("**/assets/*.js", route => route.abort());
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-intro", "complete");
  await expect(page.locator(".site-intro")).toBeHidden();
  await expect(page.locator(".blog-frame")).toHaveJSProperty("inert", false);
});

test("delayed camera never shows floating controls and a live motion change exits immediately", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/s3-.*\.webp$/, async route => { await gate; await route.continue(); });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".site-intro")).toBeVisible();
  await expect(page.locator(".intro-camera")).toHaveCount(0);
  release();
  await expect(page.locator(".intro-camera")).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator(".site-intro")).toHaveCount(0);
  await expect(page.locator("body")).not.toHaveClass(/intro-playing/);
  await expect(page.locator(".blog-frame")).toHaveJSProperty("inert", false);
});

test("missing camera texture leaves an interactive home page", async ({ page }) => {
  await page.route(/\/s3-.*\.webp$/, route => route.abort());
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-intro", "complete");
  await expect(page.locator(".site-intro")).toHaveCount(0);
  await expect(page.locator(".blog-frame")).toHaveJSProperty("inert", false);
});

test("a stalled texture times out once and cannot restart the intro on completion", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/s3-.*\.webp$/, async route => { await gate; await route.continue(); });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  try {
    await expect(page.locator("body")).toHaveClass(/intro-playing/);
    await expect(page.locator(".site-intro")).toHaveCount(0);
    await expect(page.locator(".blog-frame")).toHaveJSProperty("inert", false);
  } finally { release(); }
  await page.waitForLoadState("load");
  await expect(page.locator("html")).toHaveAttribute("data-intro", "complete");
  await expect(page.locator(".intro-camera")).toHaveCount(0);
});

test("the shutter finishes and releases focus without input", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await expect(page.locator(".site-intro[data-ready]")).toBeVisible();
  await expect(page.locator(".blog-frame")).toHaveJSProperty("inert", true);
  await expect(page.locator(".site-intro")).toHaveCount(0, { timeout: 8000 });
  await expect(page.locator("html")).toHaveAttribute("data-intro", "complete");
  await expect(page.locator(".blog-frame")).toHaveJSProperty("inert", false);
  await expect(page.locator("body")).not.toHaveClass(/intro-playing/);
});
