import { chromium, expect } from "@playwright/test";

const browser = await chromium.launch({ channel: "chrome" });
const url = process.env.MVO_URL ?? "http://127.0.0.1:1420/";
try {
  for (const fallback of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
    const workers = [], errors = [];
    page.on("worker", w => workers.push(w));
    page.on("pageerror", error => errors.push(error.message));
    if (fallback) await page.addInitScript(() => {
      Object.defineProperty(window, "OffscreenCanvas", { value: undefined });
    });
    await page.goto(url, { waitUntil: "networkidle" });
    await expect(page.locator(".home-shell")).toHaveAttribute("data-optics", "ready");
    await page.locator(".recent-main").first().click();
    await page.mouse.move(8, 12);
    const bar = page.locator(".assets-toolbar");
    const assets = page.locator(".asset-scroll");
    const timeline = page.locator(".timeline-controls");
    await expect(page.locator("[data-bar-cache]")).toHaveCount(3);
    await assets.evaluate(el => { el.scrollTop = 245; });
    await expect(bar).not.toHaveAttribute("data-bar-cache");
    await expect(bar).toHaveCSS("backdrop-filter", /optic-/);
    await assets.evaluate(el => { el.scrollTop = 0; });
    await expect(bar).toHaveAttribute("data-bar-cache");
    const image = async node => node.locator(":scope > canvas.pane-glass").evaluate(c => c.toDataURL());
    const before = await image(timeline);
    await page.locator(".asset-card-main").first().click();
    await expect.poll(() => image(timeline)).not.toBe(before);
    await page.evaluate(() => document.documentElement.dataset.theme = "dark");
    await expect(page.locator("[data-bar-cache]")).toHaveCount(3);
    for (const width of [1312, 1714, 1296, 1488, 1520, 1380]) {
      await page.setViewportSize({ width, height: 840 + (width % 77) });
    }
    // The final bitmap must match the final control, even if a different
    // worker finishes rendering an intermediate size after the drag.
    const matches = async () => page.evaluate(async () => {
      const panes = [...document.querySelectorAll('[data-optic="pane"],[data-optic="bar"]')];
      return Promise.all(panes.map(async el => {
        const id = el.style.getPropertyValue("--optic").match(/optic-\d+/)[0];
        const img = new Image();
        img.src = document.querySelector("#" + id + " feImage").getAttribute("href");
        await img.decode();
        const scale = el.offsetHeight < 48 ? 2 : 1;
        return img.width === el.offsetWidth * scale && img.height === el.offsetHeight * scale;
      }));
    });
    // Selecting a card also opens the live selection bar.
    await expect(page.locator(".selection-bar")).toBeVisible();
    await expect.poll(matches).toEqual([true, true, true, true, true, true]);
    await expect(page.locator("[data-bar-cache]")).toHaveCount(3);
    expect(workers.length).toBeLessThanOrEqual(2);
    if (fallback) expect(workers.length).toBe(0);
    else if (await page.evaluate(() => navigator.hardwareConcurrency > 1)) expect(workers.length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
    console.log("Toolbar sampling, tint, theme and resize passed. Workers", workers.length);
    await page.close();
  }
} finally {
  await browser.close();
}
