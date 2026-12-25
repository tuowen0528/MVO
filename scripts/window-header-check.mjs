import { chromium, expect } from "@playwright/test";

const browser = await chromium.launch(process.env.CHROME_PATH
  ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://127.0.0.1:1420/", { waitUntil: "networkidle" });
  const controls = page.locator(".window-controls");
  const label = page.locator(".brand-inline");
  const header = page.locator("header[data-tauri-drag-region=deep]");
  const project = page.locator(".recent-main").first();

  async function checkLayout() {
    await expect(header).toBeVisible();
    await expect(controls.getByRole("button")).toHaveCount(3);
    for (const width of [1024, 1101, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: width < 1280 ? 700 : 920 });
      const brand = await label.boundingBox();
      const lights = await controls.boundingBox();
      const right = await page.locator(".window-trailing").boundingBox();
      expect(Math.abs(brand.x + brand.width / 2 - width / 2)).toBeLessThan(1);
      expect(lights.x + lights.width).toBeLessThan(brand.x);
      expect(brand.x + brand.width).toBeLessThan(right.x);
      expect(await header.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
  }

  await checkLayout();
  await expect(page.locator(".window-light")).toHaveText(["", "", ""]);
  await expect(page.locator(".home-footer")).toContainText("MVO 1.1.3");
  await controls.hover();
  await expect(controls.locator("svg").first()).toHaveCSS("opacity", "1");
  // A browser preview must never close or minimize the user's browser.
  await controls.getByRole("button", { name: "关闭窗口" }).click();
  await expect(page.getByText("窗口控制仅在桌面版中可用。")).toBeVisible();
  await page.evaluate(() => {
    const store = window.__JINGXU_STORE__;
    const item = store.getState().recents[0];
    store.setState({ recents: Array.from({ length: 12 }, (_, i) =>
      ({ ...item, workspaceId: String(i), path: item.path + i })) });
  });
  await page.locator(".recent-main").last().scrollIntoViewIfNeeded();
  expect(await page.locator(".home-scroll").evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect((await header.boundingBox()).y).toBe(0);
  await page.reload({ waitUntil: "networkidle" });
  await project.click();
  await page.waitForSelector(".workspace-shell");
  await checkLayout();
  await page.evaluate(() => window.__JINGXU_STORE__.getState().setLanguage("en-US"));
  await expect(controls.getByRole("button", { name: "Maximize window" })).toBeVisible();
  await checkLayout();
  await page.getByRole("button", { name: "Back to projects" }).click();
  await checkLayout();
  expect(errors).toEqual([]);
  console.log("Window header alignment, controls, localization and scroll passed.");
} finally {
  await browser.close();
}
