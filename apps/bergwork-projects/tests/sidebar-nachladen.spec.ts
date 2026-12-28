// Projektleiste vor dem Nachladen (shell/sidebarExtras.ts: Grund der Gruppe, „Als erledigt markieren“): direkt nach dem
// Start Menü öffnen bzw. über eine Zeile fahren, solange das Modul noch lädt – nie ein Absturz oder leeres Menü; das
// offene Menü bekommt „Warum hier“ und „Erledigt“, sobald das Modul da ist, der Tooltip ebenso.
import { expect, test } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test("Projektmenü und Tooltip, bevor die Zusätze der Projektleiste geladen sind", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route("**/sidebarExtras*", async (route) => {
    await gate;
    await route.continue();
  });

  await page.goto("#/personal/mail");
  const row = page.locator(".sidebar .project-row").first();
  await row.waitFor();

  // Zeile hovern: noch kein Grund im Tooltip, aber kein Fehler
  await row.hover();
  // Menü öffnen, solange das Modul hängt: die übrigen Einträge sind da
  await row.click({ button: "right" });
  const menu = page.locator(".ui-menu");
  await expect(menu.locator("[role=menuitem]", { hasText: "Eigenschaften" })).toBeVisible();
  await expect(menu.locator("[role=menuitem]", { hasText: "Als erledigt markieren" })).toHaveCount(0);

  // Modul kommt: das noch offene Menü wird vervollständigt
  release();
  await expect(menu.locator("[role=menuitem]", { hasText: "Als erledigt markieren" })).toBeVisible();
  await expect(menu.locator("[role=menuitem]", { hasText: "Warum hier:" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Tooltip der Zeile trägt jetzt den Grund der Gruppe
  await expect(row.locator(".project-line")).toHaveAttribute("data-tip", /\S/);
  expect(errors).toEqual([]);
});
