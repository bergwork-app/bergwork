// Rückmeldung 22.11.2026 (alle Punkte umsetzen, Nice-to-have #6): steht im eigenen Text „anbei“, „im Anhang“,
// „attached“ … und hängt nichts an, fragt Senden einmal nach („Trotzdem senden“ / „Anhang hinzufügen“). Die zitierte
// Vormail zählt nicht; nach der Rückfrage fragt derselbe Entwurf nicht noch einmal.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const composer = (page: Page) => page.locator("[data-composer]").first();
const dialog = (page: Page) => page.getByRole("dialog", { name: "Anhang vergessen?" });

async function write(page: Page, body: string) {
  await page.goto("#/personal/mail");
  await page.locator(".tabbar").waitFor();
  await page.getByRole("button", { name: "Neu", exact: true }).first().click();
  await composer(page).getByRole("textbox", { name: "An", exact: true }).fill("daniel.roth@example.com");
  await composer(page).getByRole("textbox", { name: "Betreff", exact: true }).fill("Pläne");
  const text = composer(page).getByRole("textbox", { name: "Nachricht", exact: true });
  await text.press("Control+Home");
  await text.pressSequentially(body);
}

test("„anbei“ ohne Anhang: Rückfrage, „Anhang hinzufügen“ öffnet das Anhängen-Menü, danach keine zweite Rückfrage", { tag: "@critical" }, async ({ page }) => {
  await write(page, "Hallo Herr Roth, anbei die Pläne.");
  await composer(page).getByRole("button", { name: "Senden", exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toContainText("„anbei“");
  await dialog(page).getByRole("button", { name: "Anhang hinzufügen" }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByRole("menuitem", { name: "Vom Computer hochladen" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(composer(page)).toBeVisible();
  // einmalig: zweites Senden geht ohne Rückfrage raus
  await composer(page).getByRole("button", { name: "Senden", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator("[data-composer]")).toHaveCount(0);
});

test("„Trotzdem senden“ sendet; ohne solches Wort keine Rückfrage", async ({ page }) => {
  await write(page, "Please find the plan attached.");
  await page.keyboard.press("Control+Enter");
  await dialog(page).getByRole("button", { name: "Trotzdem senden" }).click();
  await expect(page.locator("[data-composer]")).toHaveCount(0);

  await write(page, "Hallo Herr Roth, der Termin passt.");
  await page.keyboard.press("Control+Enter");
  await expect(page.locator("[data-composer]")).toHaveCount(0);
  await expect(dialog(page)).toHaveCount(0);
});

test("Esc in der Rückfrage schließt nur die Rückfrage, der Entwurf bleibt offen", async ({ page }) => {
  for (let i = 0; i < 4; i++) {
    await write(page, "Hallo Herr Roth, anbei die Pläne.");
    await composer(page).getByRole("button", { name: "Senden", exact: true }).click();
    await expect(dialog(page)).toBeVisible();
    // die Mail-Ansicht zeichnet nach dem Öffnen neu und meldet ihren Tasten-Zuhörer danach wieder an (wie bei neuer Post)
    await page.evaluate(async (n) => {
      const store = await window.__bergworkMod("store/store");
      store.mutate("Test", (d: { mails: { flagged: boolean }[] }) => {
        d.mails[n]!.flagged = !d.mails[n]!.flagged;
      });
    }, i);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(composer(page)).toBeVisible();
    await expect(composer(page).getByRole("textbox", { name: "Nachricht", exact: true })).toContainText(/anbei die Pläne/);
  }
});

test("Antwort: „anbei“ nur im Zitat der Vormail fragt nicht nach", async ({ page }) => {
  await page.goto("#/personal/mail");
  // Mail von Nina Sauter: „anbei das Bodengutachten …“
  await page.locator(".ml-row").filter({ hasText: "Bodengutachten Sonnenhalde" }).first().click();
  await page.keyboard.press("r");
  const text = composer(page).getByRole("textbox", { name: "Nachricht", exact: true });
  await expect(text).toBeFocused();
  // Verlauf hängt eingeklappt unter dem Editor (#169/#187), nicht im eigenen Text
  await composer(page).getByRole("button", { name: "Verlauf anzeigen" }).click();
  await expect(composer(page).locator(".ml-compose-quote-body")).toContainText(/anbei das Bodengutachten/);
  await text.press("Control+Home");
  await text.pressSequentially("Danke, ist angekommen.");
  await page.keyboard.press("Control+Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator("[data-composer]")).toHaveCount(0);
});
