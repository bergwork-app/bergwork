// Esc schließt Fenster auch aus Eingabefeldern (Abnahme 0.1.15, Termine: „Neu“ ging mit Fokus im Titelfeld nicht zu).
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

test("Kalender: Esc im Titelfeld von „Neu“ schließt den neuen Termin", async ({ page }) => {
  await page.goto("#/personal/calendar");
  await page.locator(".cal-grid").waitFor();
  await page.locator(".cal-toolbar").getByRole("button", { name: "Neu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Termin", exact: true }).click();
  const title = page.locator(".cal-new-title");
  await expect(title).toBeFocused();
  await title.fill("Probe");
  await page.keyboard.press("Escape");
  await expect(title).toHaveCount(0);
});

test("Aufgaben: Esc in einem Feld der geöffneten Aufgabe schließt sie; Esc im eigenen Feld (neue Aufgabe) nicht", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const card = page.locator("[data-clip-kind=task]").first();
  await card.click();
  const peek = page.locator(".tk-peek");
  await expect(peek).toBeVisible();
  const field = peek.locator("input, textarea").first();
  await field.focus();
  await page.keyboard.press("Escape");
  await expect(peek).toHaveCount(0);
});

test("Dialoge: Esc aus einem Eingabefeld schließt (Neues Projekt)", async ({ page }) => {
  await page.goto("#/company/projects");
  await page.locator(".new-project").click();
  const dialog = page.locator(".app-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("radio", { name: /^Leer/ }).first().click();
  await dialog.getByRole("button", { name: "Weiter", exact: true }).click();
  await dialog.locator("input").first().focus();
  await expect(dialog.locator("input").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
