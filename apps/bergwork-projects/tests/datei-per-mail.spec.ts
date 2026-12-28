// Rückmeldung 26.11.2026: beim Senden einer Datei per Mail wechselt die Ansicht zu Mail, ohne einen Entwurf mit dem
// Anhang anzulegen – die Anhänge werden erst nach dem Wechsel fertig; die schon offene Mailansicht muss den Auftrag übernehmen.
import { expect, test } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

test("Datei „Per Mail senden“: Mail öffnet mit neuem Entwurf und der Datei als Anhang", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx-tree-row").filter({ hasText: "07_Bilder" }).first().click();
  const file = page.locator('.fx-item[data-kind="file"]').first();
  await file.waitFor();
  const name = (await file.getAttribute("data-name")) ?? (await file.innerText()).split("\n")[0]!.trim();
  await file.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Per Mail senden" }).click();
  await expect(page).toHaveURL(/\/mail/);
  const composer = page.locator(".ml-composer");
  await expect(composer).toBeVisible();
  await expect(composer.locator(".ml-atts")).toContainText(name.replace(/\.[^.]+$/, ""));
  // Betreff = Dateiname
  await expect(composer.locator("input").first()).toBeVisible();
});
