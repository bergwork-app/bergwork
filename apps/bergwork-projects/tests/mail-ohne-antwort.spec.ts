// Rückmeldung 22.11.2026 (ebenfalls umsetzen, Nice-to-have M6): Filter „Ohne Antwort“ – eigene Mails an Externe ohne
// Antwort seit N Tagen (Standard 3, Meine Einstellungen › Mail), Antwort über die Konversation erkannt, „Erledigt“
// nimmt sie heraus. Beispieldaten: „Antrag Übernahme Gebäudeeinmessung Kirchplatz 4“ (4 Werktage) und „Vermessung
// Sonnenhalde 7 – Auftrag“ (20 Tage) warten; beantwortete Unterhaltungen nicht.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

/** Filter wählen: als Leiste (breite Liste) oder im Menü „Filter“ (Standardbreite) */
async function pick(page: Page, name: string) {
  const seg = page.locator(".ml-toolbar .app-segments [role=radio]", { hasText: name });
  if (await seg.count()) return seg.click();
  await page.locator(".ml-toolbar").getByRole("button", { name: "Filter" }).first().click();
  await page.locator("[role^=menuitem]", { hasText: name }).first().click();
}
const rows = (page: Page) => page.locator(".ml-list .ml-row");
const KIRCHPLATZ = "Antrag Übernahme Gebäudeeinmessung Kirchplatz 4";
const SONNENHALDE = "Vermessung Sonnenhalde 7 – Auftrag";

test("„Ohne Antwort“ listet unbeantwortete Mails an Externe; „Erledigt“ nimmt sie heraus, Rückgängig holt sie zurück", { tag: "@critical" }, async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".tabbar").waitFor();
  await pick(page, "Ohne Antwort");
  await expect(rows(page).filter({ hasText: KIRCHPLATZ })).toHaveCount(1);
  await expect(rows(page).filter({ hasText: SONNENHALDE })).toHaveCount(1);
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).filter({ hasText: KIRCHPLATZ })).toContainText("An:");

  await rows(page).filter({ hasText: KIRCHPLATZ }).getByRole("checkbox", { name: "Als erledigt abhaken" }).click();
  await expect(rows(page).filter({ hasText: KIRCHPLATZ })).toHaveCount(0);
  await page.getByRole("button", { name: "Rückgängig" }).last().click();
  await expect(rows(page).filter({ hasText: KIRCHPLATZ })).toHaveCount(1);
});

test("Frist einstellbar: „nach 14 Tagen“ lässt nur die ältere stehen", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".tabbar").waitFor();
  await page.locator(".area-row").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /Meine Einstellungen/ }).click();
  await page.getByRole("button", { name: "Postfächer und Kalender" }).click();
  await page.getByRole("button", { name: "Ohne Antwort", exact: true }).click();
  await page.getByRole("menuitem", { name: "nach 14 Tagen" }).click();
  await page.keyboard.press("Escape");
  await pick(page, "Ohne Antwort");
  await expect(rows(page).filter({ hasText: SONNENHALDE })).toHaveCount(1);
  await expect(rows(page)).toHaveCount(1);
});
