// bedienlogik-0121.md, Punkte 5 und 7: Felder werden erst nach dem Verlassen rot; ein Grundart-Wechsel, der eigene
// Eigenschaften zurücksetzt, sagt das und bietet Rückgängig.
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

test("E-Mail-Adresse der IT: beim Tippen nicht rot, nach dem Verlassen schon, korrigiert wieder gut", async ({ page }) => {
  await page.goto("./?seed=neu&consentRequired&lang=de");
  await page.evaluate(() => localStorage.clear());
  await page.goto("./?seed=neu&consentRequired&lang=de");
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  const field = page.getByPlaceholder("E-Mail-Adresse der IT");
  await field.fill("");
  await field.pressSequentially("it@fir");
  await expect(field).toHaveAttribute("aria-invalid", "false");
  await field.blur();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await field.pressSequentially("ma.example");
  await expect(field).toHaveAttribute("aria-invalid", "false");
});

test("Grundart wechseln setzt eigene Eigenschaften zurück – mit Hinweis und Rückgängig", async ({ page }) => {
  await page.goto("#/company/templates?item=tpl-verm");
  // „Prüfung“: In Arbeit mit eigener Eigenschaft „Prüfstatus“
  const row = page.locator(".st-list > .st-row").filter({ has: page.locator('input[value="Prüfung"]') });
  await row.locator(".st-kind").click();
  await page.locator("[role='menuitem'], [role='menuitemradio'], [role='menuitemcheckbox']").filter({ hasText: "Wartet" }).last().click();
  await expect(row.locator(".st-kind")).toContainText("Wartet");
  const toast = page.locator(".app-toast, .toast").filter({ hasText: "Eigenschaften auf den Standard von" });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Rückgängig" }).click();
  await expect(row.locator(".st-kind")).toContainText("In Arbeit");
});
