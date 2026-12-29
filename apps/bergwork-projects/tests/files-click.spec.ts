// Klick-/Tastaturverhalten im Dateien-Reiter (Explorer/Finder-Erwartung, docs/INTERAKTION.md).
// Lauf: BERGWORK_TEST_URL=http://127.0.0.1:<port>/projects/ npx playwright test tests/files-click.spec.ts
import { expect, test, type Page } from "@playwright/test";

const FILES = "#/project/p-sonnenhain/files";

async function openFiles(page: Page, folder?: string) {
  await page.goto(FILES);
  await page.locator(".fx-item").first().waitFor();
  if (folder) {
    await page.locator(".fx-tree-row").filter({ hasText: folder }).first().click();
    await page.locator('.fx-item[data-kind="file"]').first().waitFor();
  }
}
/** Ordner mit Bildern (nur Dateien) */
const PHOTOS = "07_Bilder";
const firstFile = (page: Page) => page.locator('.fx-item[data-kind="file"]').first();
const firstFolder = (page: Page) => page.locator('.fx-item[data-kind="folder"]').first();
const selectedCount = (page: Page) => page.locator('.fx-item[aria-selected="true"]').count();

test.describe("Dateien – Maus", () => {
  test("Einfachklick wählt sofort aus, öffnet nichts; Klick auf Leerraum hebt auf", async ({ page }) => {
    await openFiles(page, PHOTOS);
    const file = firstFile(page);
    await file.click({ position: { x: 4, y: 8 } });
    await expect(file).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".fx-full")).toHaveCount(0);
    await expect(page.locator(".fx-rename")).toHaveCount(0);
    // erst messen, wenn die Vorschauspalte (erscheint nach 450 ms) steht – sonst trifft der Klick unter Last die Vorschau
    await page.locator(".fx-peek-pane").waitFor({ timeout: 3_000 }).catch(() => undefined);
    const box = (await page.locator(".fx-body").boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 6);
    await expect.poll(() => selectedCount(page)).toBe(0);
  });

  test("Doppelklick auf Ordner geht hinein, auf Datei öffnet die Vollansicht (Web) – ohne Umbenennen", async ({ page }) => {
    await openFiles(page);
    const folder = firstFolder(page);
    const name = await folder.locator(".fx-name").innerText();
    await folder.dblclick();
    await expect(page.locator(".fx-address")).toContainText(name);
    await page.locator(".fx-tree-row").filter({ hasText: PHOTOS }).first().click();
    const file = firstFile(page);
    await file.click();
    await page.waitForTimeout(700);
    await file.locator(".fx-name").dblclick();
    await expect(page.locator(".fx-full")).toHaveCount(1);
    await page.waitForTimeout(700);
    await expect(page.locator(".fx-rename")).toHaveCount(0);
  });

  test("Langsamer zweiter Klick auf den Namen der ausgewählten Datei benennt um; F2 auch", async ({ page }) => {
    await openFiles(page, PHOTOS);
    const file = firstFile(page);
    await file.locator(".fx-name").click();
    await page.waitForTimeout(800);
    await file.locator(".fx-name").click();
    await expect(page.locator(".fx-rename")).toHaveCount(1, { timeout: 2000 });
    await page.keyboard.press("Escape");
    await expect(page.locator(".fx-rename")).toHaveCount(0);
    await file.click();
    await page.keyboard.press("F2");
    await expect(page.locator(".fx-rename")).toHaveCount(1);
    await page.keyboard.press("Escape");
  });

  test("Zweiter Klick auf eine noch nicht ausgewählte Datei benennt nicht um", async ({ page }) => {
    await openFiles(page, PHOTOS);
    const items = page.locator(".fx-item");
    await items.nth(0).click();
    await items.nth(1).locator(".fx-name").click();
    await page.waitForTimeout(900);
    await expect(page.locator(".fx-rename")).toHaveCount(0);
  });

  test("Strg- und Umschalt-Klick: Mehrfachauswahl; Checkbox schaltet einzeln um", async ({ page }) => {
    await openFiles(page);
    const items = page.locator(".fx-item");
    await items.nth(0).click();
    await items.nth(2).click({ modifiers: ["Control"] });
    expect(await selectedCount(page)).toBe(2);
    await items.nth(3).click({ modifiers: ["Shift"] });
    expect(await selectedCount(page)).toBeGreaterThanOrEqual(2);
    await items.nth(0).click();
    expect(await selectedCount(page)).toBe(1);
    await items.nth(1).locator(".fx-check input, .fx-check button, .fx-check [role=checkbox]").first().click({ force: true });
    expect(await selectedCount(page)).toBe(2);
  });

  test("Strg-/Umschalt-Klick öffnet keine Vorschau, normaler Klick schon (Rückmeldung 26.11.)", async ({ page }) => {
    await openFiles(page, PHOTOS);
    const files = page.locator('.fx-item[data-kind="file"]');
    // 07_Bilder hat drei Dateien
    await files.nth(0).click({ modifiers: ["Control"] });
    await files.nth(1).click({ modifiers: ["Control"] });
    await files.nth(2).click({ modifiers: ["Shift"] });
    // länger als die Doppelklick-Zeit (450 ms), nach der die Vorschau sonst erscheint
    await page.waitForTimeout(900);
    await expect(page.locator(".fx-peek-pane")).toHaveCount(0);
    // Umschalt-Klick ersetzt die Auswahl durch den Bereich ab dem Anker (zuletzt Strg-geklickt: 1) – wie im Explorer
    expect(await selectedCount(page)).toBe(2);
    // normaler Klick: einzelne Auswahl, Vorschau wie gewohnt
    await files.nth(1).click();
    await page.locator(".fx-peek-pane").waitFor({ timeout: 3_000 });
    // offen bleibt sie auch bei Strg-Klick
    await files.nth(2).click({ modifiers: ["Control"] });
    await page.waitForTimeout(600);
    await expect(page.locator(".fx-peek-pane")).toHaveCount(1);
  });

  test("Mittelklick tut nichts", async ({ page }) => {
    await openFiles(page);
    const before = page.url();
    await firstFolder(page).click({ button: "middle" });
    expect(page.url()).toBe(before);
    await expect(page.locator(".fx-full")).toHaveCount(0);
  });

  test("Baum: Einfachklick öffnet den Ordner", async ({ page }) => {
    await openFiles(page);
    const row = page.locator(".fx-tree-row").filter({ hasText: "01_Eingang" }).first();
    if (!(await row.count())) test.skip();
    await row.click();
    await expect(page.locator(".fx-address")).toContainText("01_Eingang");
  });
});

test.describe("Dateien – Tastatur", () => {
  test("Enter öffnet, Leertaste = Schnellansicht (und schließt sie wieder)", async ({ page }) => {
    await openFiles(page, PHOTOS);
    const file = firstFile(page);
    await file.click();
    await page.keyboard.press(" ");
    await expect(page.locator(".fx-full")).toHaveCount(1);
    await page.keyboard.press(" ");
    await expect(page.locator(".fx-full")).toHaveCount(0);
    await file.click();
    await page.keyboard.press("Enter");
    await expect(page.locator(".fx-full")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator(".fx-full")).toHaveCount(0);
  });

  test("Strg D dupliziert", async ({ page }) => {
    await openFiles(page, PHOTOS);
    const n = await page.locator(".fx-item").count();
    await firstFile(page).click();
    await page.keyboard.press("Control+d");
    await expect(page.locator(".fx-item")).toHaveCount(n + 1);
  });
});

test.describe("Dateien – Papierkorb", () => {
  test("Doppelklick zeigt Eigenschaften statt zu öffnen", async ({ page }) => {
    await openFiles(page, PHOTOS);
    await firstFile(page).click();
    await page.keyboard.press("Delete");
    // auf das Wort: rechts daneben liegt gleich der Hinweis „… in den Papierkorb verschoben“
    await page.locator(".fx-tree-row").getByText("Papierkorb", { exact: true }).first().click();
    const item = page.locator(".fx-item").first();
    await item.dblclick();
    await expect(page.locator(".app-dialog")).toHaveCount(1);
    await expect(page.locator(".fx-full")).toHaveCount(0);
  });
});

test.describe("Dateien – Touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  async function longPress(page: Page, x: number, y: number) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await page.waitForTimeout(700);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  test("Antippen öffnet den Ordner", async ({ page }) => {
    await openFiles(page);
    const folder = firstFolder(page);
    const name = await folder.locator(".fx-name").innerText();
    await folder.tap();
    // seit Etappe 3 am Handy: Ordnername in der einen Leiste (.fx-mbar) statt im Adressfeld
    await expect(page.locator(".fx-address, .fx-mobile-path, .fx-toolbar, .fx-mbar")).toContainText(name);
  });

  test("Langes Drücken wählt aus, danach schaltet Antippen die Auswahl um", async ({ page }) => {
    await openFiles(page);
    const items = page.locator(".fx-item");
    const b = (await items.nth(0).boundingBox())!;
    await longPress(page, b.x + b.width / 2, b.y + b.height / 2);
    await expect(items.nth(0)).toHaveAttribute("aria-selected", "true");
    await items.nth(1).tap();
    expect(await selectedCount(page)).toBe(2);
    await expect(page.locator(".fx-full")).toHaveCount(0);
  });
});
