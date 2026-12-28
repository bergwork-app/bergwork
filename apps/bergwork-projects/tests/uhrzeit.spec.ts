// Zu jeder Uhrzeit (nachts, früh, mittags, spät): Beispieldaten liegen nicht in der Zukunft, Neues steht am Ende,
// Ungelesenes bleibt ungelesen. Früher scheiterten Chat und Mail zwischen 0 und 9:30 Uhr („heute 09:02“).
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
import { LADEN_MS } from "./laden";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 }, timezoneId: "Europe/Berlin" });

const TIMES = ["00:30", "08:00", "12:00", "23:30"];

async function at(page: Page, time: string) {
  await page.clock.install({ time: new Date(`2026-11-12T${time}:00+01:00`) });
}

for (const time of TIMES) {
  test.describe(`um ${time}`, () => {
    test("Chat: Tagestrenner, Neu-Linie, eigene Nachricht am Ende", async ({ page }) => {
      await at(page, time);
      await page.goto("#/project/p-sonnenhain/chat");
      // erstes Bild nach dem Aufruf (Tagestrenner sind als Element versteckt, darum die Anzahl mit Ladezeit, #361)
      await expect(page.locator(".cht-conv .cht-day")).toHaveCount(3, { timeout: LADEN_MS });
      await expect(page.locator(".cht-new")).toHaveCount(1);
      const composer = page.locator(".cht-conv .cht-composer textarea");
      await composer.fill("Uhrzeittest");
      await composer.press("Enter");
      const last = page.locator(".cht-conv .cht-msg").last();
      await expect(last).toContainText("Uhrzeittest");
      await expect(last).toHaveClass(/is-own/);
      await page.goto("#/personal/chat");
      await expect(page.locator(".cht-row", { hasText: "Allgemein" })).toHaveClass(/is-unread/);
    });

    // neueste Nachricht oben wie Outlook (#169)
    test("Mail: Antwort steht oben in der Konversation", async ({ page }) => {
      await at(page, time);
      await page.goto("#/project/p-sonnenhain/mail");
      await page.locator('.ml-row[data-conv="conv-lenz-abstand"]').click();
      await page.locator(".ml-thread .ml-msg").last().waitFor();
      await page.keyboard.press("r");
      const body = page.getByRole("textbox", { name: /Nachricht|Text/ }).last();
      await body.click();
      await page.keyboard.type("Uhrzeittest Antwort");
      await page.getByRole("button", { name: "Senden", exact: true }).click();
      await expect(page.locator(".ml-thread .ml-msg").first()).toContainText("Uhrzeittest Antwort");
    });
  });
}
