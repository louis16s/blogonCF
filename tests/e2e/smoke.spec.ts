import { expect, test } from "@playwright/test";

test("the production shell renders without browser errors", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(error.message));
  const response = await page.goto("/", { waitUntil: "domcontentloaded" });
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle(/louis16s/i);
  await expect(page.getByText("请先配置 Notion 内容源")).toBeVisible();
  await expect(page.locator("[data-nextjs-dialog-overlay], vite-error-overlay")).toHaveCount(0);
  if (testInfo.project.name === "chromium-mobile") {
    const menu = page.locator("details.mobile-menu");
    await menu.locator(":scope > summary").click();
    await expect(menu).toHaveAttribute("open", "");
    await expect(page.getByRole("navigation", { name: "移动端菜单" })).toBeVisible();
  } else {
    await expect(page.getByRole("complementary", { name: "站点导航" })).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("missing content produces an in-site error page rather than a framework overlay", async ({ page }) => {
  const response = await page.goto("/blog/not-configured", { waitUntil: "domcontentloaded" });
  expect(response?.status()).toBe(503);
  await expect(page.getByText(/Notion connection is not configured|文章暂时无法读取/)).toBeVisible();
  await expect(page.locator("[data-nextjs-dialog-overlay], vite-error-overlay")).toHaveCount(0);
});

test("rangefinder stops down, skips and respects reduced motion", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  await page.goto("/");
  const camera = page.locator("svg.intro-camera");
  await expect(camera).toBeVisible();
  await expect(camera.locator(".s3-blade")).toHaveCount(9);
  const texture = await camera.locator("#s3-body").getAttribute("href");
  expect(texture).toBe("/s3-chrome.webp");
  expect(await page.evaluate(path => performance.getEntriesByName(new URL(path!, location.href).href).length, texture)).toBe(1);
  const measurements = await camera.evaluate((node) => {
    const svg = node as SVGSVGElement;
    const blade = svg.querySelector(".s3-blade") as SVGPathElement;
    svg.pauseAnimations();
    return [1, 2.4, 3.7].map(t => {
      svg.setCurrentTime(t);
      return Math.abs(blade.getPointAtLength(0).y);
    });
  });
  expect(measurements[0]).toBeCloseTo(76);
  expect(measurements[1]).toBeLessThan(40);
  expect(measurements[1]).toBeGreaterThan(15);
  expect(measurements[2]).toBeCloseTo(6.65);
  await page.getByRole("button", { name: "跳过", exact: true }).click();
  await expect(camera).toBeHidden();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect(camera).toBeHidden();
});
