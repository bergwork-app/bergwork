// Strg K und sofort tippen, solange die Palette noch lädt (Produktionsbau: eigener Chunk, FUND 88): die Tasten landen in
// der Palette, nicht in der Mail dahinter (R antwortet, E archiviert); ein früh gedrücktes Enter öffnet den Treffer.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
test.beforeEach(klassischVorab);

/** Palette-Chunk (Dev: src/shell/Palette.tsx, Build: assets/Palette-<hash>.js) bis release() zurückhalten */
async function paletteHalten(page: Page) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route((url) => /\/Palette(\.tsx|-[\w-]+\.js)$/.test(url.pathname), async (route) => {
    await gate;
    await route.continue();
  });
  return release;
}

async function mailGewaehlt(page: Page) {
  await page.goto("#/personal/mail");
  const row = page.locator(".ml-row").first();
  await row.click();
  await expect(row).toHaveClass(/is-selected/);
  return { hash: await page.evaluate(() => location.hash), rows: await page.locator(".ml-row").count() };
}

test("Getipptes landet in der noch ladenden Palette, nicht in der Mail", async ({ page }) => {
  const release = await paletteHalten(page);
  const vorher = await mailGewaehlt(page);
  await page.keyboard.press("Control+k");
  await page.keyboard.type("Rechnung erledigen");
  // Mail unberührt: keine Antwort geöffnet, nichts archiviert
  expect(await page.evaluate(() => location.hash)).toBe(vorher.hash);
  await expect(page.locator(".ml-row")).toHaveCount(vorher.rows);
  await expect(page.locator("[data-composer]")).toHaveCount(0);
  release();
  await expect(page.locator(".palette-input input")).toHaveValue("Rechnung erledigen");
  await expect(page.locator(".palette-input input")).toBeFocused();
  await page.keyboard.type("!");
  await expect(page.locator(".palette-input input")).toHaveValue("Rechnung erledigen!");
  await page.keyboard.press("Escape");
  await expect(page.locator(".palette")).toHaveCount(0);
  await expect(page.locator(".ml-row")).toHaveCount(vorher.rows);
  await expect(page.locator("[data-composer]")).toHaveCount(0);
});

test("Enter vor dem Laden öffnet den ersten Treffer", async ({ page }) => {
  const release = await paletteHalten(page);
  await mailGewaehlt(page);
  await page.keyboard.press("Control+k");
  await page.keyboard.type("Unternehmenseinstellungen");
  await page.keyboard.press("Enter");
  release();
  await expect(page.getByRole("button", { name: /Arbeitsweise/ }).first()).toBeVisible();
  await expect(page.locator(".palette")).toHaveCount(0);
});

test("Esc vor dem Laden schließt die Palette, die Mail bleibt gewählt", async ({ page }) => {
  const release = await paletteHalten(page);
  const vorher = await mailGewaehlt(page);
  await page.keyboard.press("Control+k");
  await page.keyboard.type("re");
  await page.keyboard.press("Escape");
  release();
  await page.waitForTimeout(300);
  await expect(page.locator(".palette")).toHaveCount(0);
  expect(await page.evaluate(() => location.hash)).toBe(vorher.hash);
  // danach gehen Tasten wieder an die Ansicht
  await page.keyboard.press("Control+k");
  await expect(page.locator(".palette-input input")).toBeFocused();
});
