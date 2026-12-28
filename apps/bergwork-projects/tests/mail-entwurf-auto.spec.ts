// Rückmeldung 22.11.2026 (ebenfalls umsetzen, Nice-to-have M7): der Mail-Entwurf speichert sich nach einer kurzen
// Tipp-Pause selbst – lokal sofort und als Outlook-Entwurf – und übersteht so einen Absturz (hier: Stand der Speicher
// im Moment nach der Pause in einen neuen Browser, ohne Schließen und ohne reguläres Speichern danach).
import { expect, test, type Page } from "@playwright/test";
import { klassisch, klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const composer = (page: Page) => page.locator("[data-composer]").first();

async function write(page: Page, subject: string, body: string) {
  await page.goto("#/personal/mail");
  await page.locator(".tabbar").waitFor();
  await page.getByRole("button", { name: "Neu", exact: true }).first().click();
  await composer(page).getByRole("textbox", { name: "An", exact: true }).fill("daniel.roth@example.com");
  await composer(page).getByRole("textbox", { name: "Betreff", exact: true }).fill(subject);
  const text = composer(page).getByRole("textbox", { name: "Nachricht", exact: true });
  await text.press("Control+Home");
  await text.pressSequentially(body);
}

async function openDrafts(page: Page) {
  await page.locator("button.ml-folder").filter({ hasText: /^Entwürfe/ }).first().click();
}

test("Tipp-Pause speichert den Entwurf; nach einem Absturz steht er in „Entwürfe“", { tag: "@critical" }, async ({ page, context, browser, baseURL }) => {
  await write(page, "Absteckung Lindenweg", "Hallo Herr Roth, die Absteckung ist für Donnerstag geplant.");
  // ohne Knopf: „Gespeichert …“ erscheint nach der Pause, „Entwurf speichern“ ist wieder aus
  await expect(composer(page).locator(".ml-saved")).toHaveText(/Gespeichert/);
  await expect(composer(page).getByRole("button", { name: "Entwurf speichern" })).toBeDisabled();

  // Absturz: Stand der Speicher genau jetzt (localStorage, IndexedDB), ohne Schließen, ohne weiteres Speichern
  const crashed = await context.storageState({ indexedDB: true });
  const next = await browser.newContext({ storageState: crashed, viewport: { width: 1440, height: 900 }, locale: "de-DE" });
  await klassisch(next);
  const again = await next.newPage();
  await again.goto(`${baseURL}#/personal/mail`);
  await again.locator(".tabbar").waitFor();
  await openDrafts(again);
  const row = again.locator(".ml-row").filter({ hasText: "Absteckung Lindenweg" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("für Donnerstag geplant");
});

test("Senden nach dem Autospeichern: kein Entwurf bleibt zurück, gesendet genau einmal", async ({ page }) => {
  await write(page, "Termin Grenzfeststellung", "Hallo Herr Roth, der Termin passt.");
  await expect(composer(page).locator(".ml-saved")).toHaveText(/Gespeichert/);
  await page.keyboard.press("Control+Enter");
  await expect(page.locator("[data-composer]")).toHaveCount(0);
  await openDrafts(page);
  await expect(page.locator(".ml-row").filter({ hasText: "Termin Grenzfeststellung" })).toHaveCount(0);
  await page.locator("button.ml-folder").filter({ hasText: /^Gesendet/ }).first().click();
  await expect(page.locator(".ml-row").filter({ hasText: "Termin Grenzfeststellung" })).toHaveCount(1);
});

test("Verwerfen nach dem Autospeichern nimmt den Entwurf weg und holt ihn nach dem Neuladen nicht zurück", async ({ page }) => {
  await write(page, "Verworfene Rückfrage", "Hallo Herr Roth, kurze Frage.");
  await expect(composer(page).locator(".ml-saved")).toHaveText(/Gespeichert/);
  await composer(page).getByRole("button", { name: "Verwerfen", exact: true }).click();
  await expect(page.locator("[data-composer]")).toHaveCount(0);
  await page.reload();
  await page.locator(".tabbar").waitFor();
  await openDrafts(page);
  await expect(page.locator(".ml-row").filter({ hasText: "Verworfene Rückfrage" })).toHaveCount(0);
});
