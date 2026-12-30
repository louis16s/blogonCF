import { expect, test } from "@playwright/test";

test("the production shell renders without browser errors", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(error.message));
  const response = await page.goto("/", { waitUntil: "domcontentloaded" });
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle("louis16s' blog");
  await expect(page.locator("head > title")).toHaveCount(1);
  await expect(page.locator('head > link[rel="icon"]')).toHaveAttribute("href", /\/favicon\.svg$/);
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
  expect(texture).toMatch(/^\/s3-(compact|medium|chrome)\.webp$/);
  const transfers = await page.evaluate(path =>
    (performance.getEntriesByName(new URL(path!, location.href).href, "resource") as PerformanceResourceTiming[])
      .filter(entry => entry.transferSize > 0).length, texture);
  expect(transfers).toBe(1);
  const measurements = await camera.evaluate((node) => {
    const svg = node as SVGSVGElement;
    const blade = svg.querySelector("#s3-leaf") as SVGPathElement;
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
  expect(await page.evaluate(() => performance.getEntriesByType("resource").filter(r => r.name.includes("/s3-")))).toHaveLength(0);
});

test("S3 winds from its ready position and presses only the shutter plunger", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const camera = page.locator("svg.intro-camera");
  const poses = await camera.evaluate(svg => {
    const sample = (selector: string, phase: number) => {
      const part = svg.querySelector(selector)!;
      const animation = part.getAnimations()[0];
      if (animation) {
        animation.pause();
        animation.currentTime = 6000 * phase;
      }
      return new DOMMatrix(getComputedStyle(part).transform);
    };
    const angle = (phase: number) => {
      const m = sample(".s3-wind", phase);
      return Math.atan2(m.b, m.a) * 180 / Math.PI;
    };
    return {
      ready: angle(.15), wound: angle(.23), resting: angle(.30),
      plunger: [.75, .80, .84].map(t => sample(".s3-release", t).f),
      collar: sample(".s3-collar-edge", .8).f,
      counter: sample(".s3-counter", .27).b,
      gear: svg.querySelector(".s3-gear")?.getAnimations().length,
    };
  });
  expect(poses.ready).toBeCloseTo(-15);
  expect(poses.ready - poses.wound).toBeCloseTo(136);
  expect(poses.resting).toBeCloseTo(0);
  [0, 10, 0].forEach((position, i) => expect(poses.plunger[i]).toBeCloseTo(position, 2));
  expect(poses.collar).toBe(0);
  expect(poses.gear).toBe(1);
  expect(poses.counter).toBeGreaterThan(.14);
});

test("S3 aperture detents align independently, then the whole lens focuses", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const poses = await page.locator("svg.intro-camera").evaluate(node => {
    const svg = node as SVGSVGElement;
    svg.pauseAnimations();
    const barrel = svg.querySelector<SVGGElement>(".s3-focus")!;
    const index = barrel.querySelector<SVGCircleElement>(":scope > circle")!;
    const marks = barrel.querySelectorAll<SVGTextElement>(".s3-ring text");
    const blade = barrel.querySelector<SVGPathElement>("#s3-leaf")!;
    const angle = (matrix: DOMMatrix) => Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
    return [.26, .305, .345, .385, .425, .465, .505, .545, .74].map((phase, i) => {
      const focus = barrel.getAnimations()[0];
      focus.pause();
      focus.currentTime = phase * 6000;
      svg.setCurrentTime(phase * 6);
      const mark = marks[Math.min(i, 7)];
      const point = new DOMPoint(0, -222).matrixTransform(index.getCTM()!);
      const local = point.matrixTransform(mark.getCTM()!.inverse());
      return {
        barrel: angle(barrel.getCTM()!), offset: local.x, side: local.y,
        diameter: Math.abs(blade.getPointAtLength(0).y) * 2,
        stop: Number(mark.textContent),
      };
    });
  });
  expect(poses.map(p => p.stop)).toEqual([1.4, 2, 2.8, 4, 5.6, 8, 11, 16, 16]);
  for (const [i, pose] of poses.entries()) {
    expect(pose.barrel).toBeCloseTo(i === 8 ? 40 : 0);
    expect(pose.offset).toBeCloseTo(0, 1);
    expect(Math.abs(pose.side)).toBeLessThan(12);
    expect(pose.diameter).toBeCloseTo(152 * 1.4 / pose.stop, 1);
  }
});
