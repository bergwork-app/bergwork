// #232 (Rückmeldung 27.11.2026): Rückweg ohne Update – der Schalter „Mails mit Formatierung und Bildern senden“ ist im
// Menü „Weitere Aktionen“ der Mailansicht erreichbar, steht ab Werk auf an, lässt sich ausschalten und bleibt nach dem Neuladen aus.
import { expect, test, type Page } from "@playwright/test";
import { klassisch } from "./darstellung";

test.use({ viewport: { width: 1440, height: 900 } });

const item = (page: Page) => page.locator("[role='menuitem'], [role='menuitemcheckbox'], [role='menuitemradio']").filter({ hasText: "Mails mit Formatierung und Bildern senden" }).last();
const openMenu = async (page: Page) => {
  await page.getByRole("button", { name: "Weitere Aktionen" }).first().click();
  await expect(item(page)).toBeVisible();
};

// Klassisch ausdrücklich gewählt (Standard ist seit 27.11.2026 der Verlauf, unten derselbe Schalter dort)
test("Schalter „Mails mit Formatierung und Bildern senden“: ab Werk an, aus bleibt aus", async ({ page, context }) => {
  await klassisch(context);
  test.setTimeout(60_000);
  await page.goto("#/project/p-lindenweg/mail");
  await expect(page.locator(".ml-row").first()).toBeVisible({ timeout: 20_000 });
  await openMenu(page);
  await expect(item(page)).toHaveAttribute("aria-checked", "true");
  await item(page).click();
  await openMenu(page);
  await expect(item(page)).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.locator(".ml-row").first()).toBeVisible({ timeout: 20_000 });
  await openMenu(page);
  await expect(item(page)).toHaveAttribute("aria-checked", "false");
});

// Verlauf (Standard seit 27.11.2026): derselbe Schalter an derselben Stelle (Mail-Leiste › „Weitere Aktionen“), ab Werk an,
// aus bleibt aus – nach dem Neuladen und beim Wechsel nach Klassisch (eine Einstellung je Gerät für beide Darstellungen)
test("Verlauf: Schalter „Mails mit Formatierung und Bildern senden“ ab Werk an, aus bleibt aus, gilt auch in Klassisch", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("#/project/p-lindenweg/mail");
  await expect(page.locator(".vl-view .vl-row").first()).toBeVisible({ timeout: 20_000 });
  await openMenu(page);
  await expect(item(page)).toHaveAttribute("aria-checked", "true");
  await item(page).click();
  await openMenu(page);
  await expect(item(page)).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.locator(".vl-view .vl-row").first()).toBeVisible({ timeout: 20_000 });
  await openMenu(page);
  await expect(item(page)).toHaveAttribute("aria-checked", "false");
  await page.getByRole("menuitem", { name: "Darstellung" }).hover();
  await page.getByRole("menuitemradio", { name: "Klassisch" }).click();
  await expect(page.locator(".ml-row").first()).toBeVisible({ timeout: 20_000 });
  await openMenu(page);
  await expect(item(page)).toHaveAttribute("aria-checked", "false");
});
