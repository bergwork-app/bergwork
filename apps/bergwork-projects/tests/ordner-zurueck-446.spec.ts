import { expect, test } from "@playwright/test";

const start = "#/project/p-sonnenhain/files";
const folder = '.fx-body .fx-item[data-kind="folder"]';

test.describe("Ordner am Handy", () => {
  test.use({ viewport: { width: 390, height: 440 }, hasTouch: true, isMobile: true });
  test("Hochgehen erhält die Scrollstelle und der nächste Tipp öffnet", async ({ page }) => {
    await page.goto(start);
    const list = page.locator(".fx-body");
    const row = page.locator(folder).last();
    await row.scrollIntoViewIfNeeded();
    const id = await row.getAttribute("data-id");
    const target = list.locator(`[data-id="${id}"]`);
    const top = () => list.evaluate((el) => el.scrollTop);
    await expect.poll(top).toBeGreaterThan(0);
    // Erst die tatsächlich sichtbare Scrollstelle nach dem Einklappen des großen Titels merken.
    await expect(page.locator(".large-title")).toHaveCSS("height", "0px");
    const before = await top();
    await target.tap();
    await expect(target).toHaveCount(0);
    await page.locator(".fx-mbar-back").tap();
    await expect(target).toBeInViewport();
    await expect(page.locator(".bw-selmode-head")).toHaveCount(0);
    await expect(list.locator('[aria-selected="true"]')).toHaveCount(0);
    await expect.poll(top).toBe(before);
    await target.tap();
    await expect(target).toHaveCount(0);
    await page.goBack();
    await expect(target).toBeInViewport();
    await expect(page.locator(".bw-selmode-head")).toHaveCount(0);
    await expect.poll(top).toBe(before);
    await target.tap();
    await expect(target).toHaveCount(0);
  });
});

test("Auf dem Desktop bleibt der verlassene Ordner markiert", async ({ page }) => {
  await page.goto(start);
  const row = page.locator(folder).first();
  const id = await row.getAttribute("data-id");
  const target = page.locator(`.fx-body [data-id="${id}"]`);
  await target.dblclick();
  await expect(target).toHaveCount(0);
  await page.getByRole("button", { name: /Übergeordneter Ordner/ }).click();
  await expect(target).toHaveAttribute("aria-selected", "true");
});
