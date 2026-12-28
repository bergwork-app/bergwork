// Regressionsprüfung nach der Umstellung auf Schliff (docs/DESIGN-SCHLIFF.md): was vorher sichtbar war, bleibt an
// einem logischen Ort erreichbar.
import { expect, test } from "@playwright/test";

test.describe("Desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Dateien ohne Statuszeile: Sync-Aktion steht im „…“-Menü", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/files");
    await page.locator(".fx-item").first().waitFor();
    await page.locator(".fx").getByRole("button", { name: "Weitere Aktionen" }).click();
    await expect(page.getByRole("menuitem", { name: /Pfad kopieren\s*synchronisiert|Mit OneDrive synchronisieren/ })).toBeVisible();
  });

  test("Board: Spalte reicht bis unten – Leerraum unter den Karten bleibt Ablageziel", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/tasks");
    const col = page.locator(".tk-col").first();
    await col.locator(".tk-card").first().waitFor();
    const board = (await page.locator(".tk-board").boundingBox())!;
    const box = (await col.boundingBox())!;
    expect(box.y + box.height).toBeGreaterThan(board.y + board.height - 40);
  });
});

test.describe("Mobil", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("Projekteigenschaften über die Kopfleiste", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/tasks");
    await page.locator(".titlebar").getByRole("button", { name: "Eigenschaften" }).tap();
    await expect(page.locator(".peek-sheet-backdrop")).toBeVisible();
  });

  test("Großer Seitentitel schrumpft beim Scrollen in den Navigationstitel", async ({ page }) => {
    await page.goto("#/personal/contacts");
    await page.locator(".ct-row").nth(6).waitFor();
    await expect(page.locator(".large-title h1")).toHaveText("Kontakte");
    await expect(page.locator(".large-title")).not.toHaveClass(/is-collapsed/);
    await page.evaluate(() => {
      const el = [...document.querySelectorAll<HTMLElement>(".main *")].filter((e) => e.scrollHeight > e.clientHeight + 100 && getComputedStyle(e).overflowY !== "visible").sort((a, b) => b.clientHeight - a.clientHeight)[0]!;
      el.scrollTop = 300;
    });
    await expect(page.locator(".large-title")).toHaveClass(/is-collapsed/);
    await expect(page.locator(".titlebar .titlebar-screen")).toHaveText("Kontakte");
  });

  test("Schublade (Kontext oben links, ☰ entfällt seit Etappe 3): Projektname der laufenden Tätigkeit sichtbar", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/tasks");
    // Schublade wirklich offen (ein zu früher Tipp kam auf Oracle ins Leere; die Zeitleiste steht dann unsichtbar im
    // DOM – toHaveText ging durch, boundingBox war null)
    const timebar = page.locator(".timebar");
    await expect(async () => {
      if (!(await page.locator(".drawer-backdrop").isVisible())) await page.locator(".titlebar .titlebar-context").tap();
      await expect(page.locator(".drawer-backdrop")).toBeVisible({ timeout: 1500 });
      await expect(timebar).toBeVisible({ timeout: 1500 });
    }).toPass({ timeout: 15_000 });
    const resume = timebar.getByRole("button", { name: "Tätigkeit fortsetzen" });
    if (await resume.count()) await resume.tap();
    const name = timebar.locator(".activity-project");
    await expect(name).toBeVisible();
    await expect(name).toHaveText("Neubau Sonnenhain");
    expect((await name.boundingBox())!.width).toBeGreaterThan(100);
  });

  test("Kalender: Outlook-Links im Ansicht-Menü", async ({ page }) => {
    await page.goto("#/personal/calendar");
    await page.locator(".cal-mbar-view").tap();
    await expect(page.getByRole("menuitem", { name: /Kalender in Outlook öffnen/ })).toBeVisible();
  });
});
