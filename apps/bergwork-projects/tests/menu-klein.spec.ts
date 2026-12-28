// Menüs im kleinen Fenster (Windows-Prüfung 21.11.2026: 800 × 600, Datei-Kontextmenü höher als das Fenster, untere
// Einträge wie die Automationen unerreichbar). Gemeinsamer Baustein (Schliff placement.ts/submenu.ts): Menü und
// Untermenü bleiben im Fenster, klappen nach oben, sonst max-height mit Scrollen – der letzte Eintrag ist erreichbar.
import { expect, test, type Locator, type Page } from "@playwright/test";

const inside = async (page: Page, l: Locator) => {
  const b = (await l.boundingBox())!;
  const v = page.viewportSize()!;
  expect(b.y, "oben im Fenster").toBeGreaterThanOrEqual(0);
  expect(b.x, "links im Fenster").toBeGreaterThanOrEqual(0);
  expect(b.y + b.height, "unten im Fenster").toBeLessThanOrEqual(v.height);
  expect(b.x + b.width, "rechts im Fenster").toBeLessThanOrEqual(v.width);
};

for (const size of [
  { width: 800, height: 600 },
  { width: 1024, height: 640 },
]) {
  test.describe(`${size.width} × ${size.height}`, () => {
    test.use({ viewport: size });

    test("Datei-/Ordner-Kontextmenü: ganz im Fenster, letzter Eintrag erreichbar und klickbar; Untermenü ebenso", async ({ page }) => {
      await page.goto("#/project/p-sonnenhain/files");
      const file = page.locator(".fx-item").first();
      await expect(file).toBeVisible();
      // Rechtsklick tief im Fenster: dort ist der Platz unten am kleinsten
      const fb = (await file.boundingBox())!;
      await page.mouse.click(fb.x + fb.width / 2, Math.min(fb.y + fb.height / 2, size.height - 40), { button: "right" });
      const menu = page.locator(".ui-menu[role=menu]").first();
      await expect(menu).toBeVisible();
      await inside(page, menu);

      // Untermenü (z. B. „Senden an“, „Automationen“): im Fenster, sein letzter Eintrag erreichbar
      const subRow = menu.locator(".ui-menu-sub-anchor > .ui-menu-item").last();
      if (await subRow.count()) {
        await subRow.scrollIntoViewIfNeeded();
        await subRow.hover();
        const sub = page.locator(".ui-menu.ui-menu-sub");
        await expect(sub).toBeVisible();
        await inside(page, sub);
        const subLast = sub.locator(".ui-menu-item").last();
        await subLast.scrollIntoViewIfNeeded();
        await inside(page, subLast);
        await page.keyboard.press("Escape");
        await page.mouse.click(fb.x + fb.width / 2, Math.min(fb.y + fb.height / 2, size.height - 40), { button: "right" });
        await expect(menu).toBeVisible();
      }

      // Letzter Eintrag (Eigenschaften): ins Bild scrollen, im Fenster, klickbar – das Menü schließt
      const last = menu.locator(".ui-menu-item:not(:disabled)").last();
      await last.scrollIntoViewIfNeeded();
      await inside(page, last);
      await last.click();
      await expect(page.locator(".ui-menu[role=menu]")).toHaveCount(0);
    });
  });
}
