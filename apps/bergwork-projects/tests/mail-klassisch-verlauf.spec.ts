// Klassische Darstellung mit den Verbesserungen des Verlaufs (Rückmeldung 27.11.2026 10:15: die Chat-Ansicht wird Standard; die Verbesserungen auch für die klassische Darstellung einbauen): zitierter Verlauf über den Zerleger
// gegliedert (Weiterleitung mit Kopf in App-Zeit statt Roh-Kopf, „↑“ zur Nachricht), Zwischenmails gestrichelt und Hops
// in der Konversation, Formatleiste „Aa“ im Composer. Beispieldaten `?seed=verlauf`, feste Uhr.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
import { geladen } from "./laden";
// klassische Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-27T10:00:00+01:00"));
});

const reader = (page: Page) => page.locator(".ml-reader").first();
const entries = (page: Page) => reader(page).locator(".ml-thread > *");

async function open(page: Page, conv: string) {
  await page.goto(`?seed=verlauf#/personal/mail?item=${conv}`);
  await geladen(reader(page).locator(".ml-thread"));
}

test("Zitat gegliedert: Weiterleitung mit Kopf und Zeit im App-Format statt Roh-Kopf; Zwischenmails gestrichelt in der Konversation", { tag: "@critical" }, async ({ page }) => {
  await open(page, "conv-v-keller");
  const newest = entries(page).first();
  await expect(newest.getByRole("button", { name: /Weitergeleitete Nachricht von Nina Sauter/ })).toHaveAttribute("aria-expanded", "true");
  const head = newest.locator(".vl-emb-head").first();
  await expect(head).toContainText("Nina Sauter");
  await expect(head).toContainText("Do 26.11. 15:40");
  await expect(newest).toContainText("bei 509,60 m liegen wir im Grundwasser");
  // kein Roh-Kopf aus der Mail („Von: … Gesendet: Donnerstag, 26. November 2026 15:40“)
  await expect(newest).not.toContainText("Gesendet: Donnerstag");
  // Florians Beispiel: Clara → Nina und Nina → Clara (man war nicht beteiligt) gestrichelt zwischen den Nachrichten
  await expect(reader(page).locator(".ml-zwischen .vl-card.is-between")).toHaveCount(2);
});

test("„↑“ im aufgeklappten Zitat springt zur Nachricht der Konversation und klappt sie auf", async ({ page }) => {
  await open(page, "conv-v-halle");
  const newest = entries(page).first();
  await newest.getByRole("button", { name: "Verlauf anzeigen" }).first().click();
  // im Klassischen bleibt der Text der eingebetteten Nachrichten offen (wie bisher), dazu „↑“
  const georg = newest.locator(".vl-emb", { hasText: "Der Bagger ist für Mittwoch" }).first();
  await expect(georg).toBeVisible();
  await expect(reader(page).locator('article.ml-msg[data-ml-key="m-v-h3"]')).toHaveCount(0);
  await georg.getByRole("button", { name: "Im Verlauf" }).click();
  await expect(reader(page).locator('article.ml-msg[data-ml-key="m-v-h3"]')).toBeVisible();
  await expect(reader(page).locator('article.ml-msg[data-ml-key="m-v-h3"]')).toBeInViewport();
});

// #316: Auf Oracle kam der Zerleger (verlauf/klassisch.tsx, nachgeladen) erst nach dem Klick auf „···“; dessen
// Zitat hatte einen eigenen Zustand und war wieder zu. Hier wird das Laden erzwungen verzögert: der Klick davor
// bleibt gültig.
test("„···“ vor dem Nachladen der Gliederung geklickt: das Zitat bleibt offen, wenn sie ankommt", async ({ page }) => {
  let gegliedert = false;
  await page.route(/\/verlauf\/klassisch\.tsx/, async (route) => {
    await new Promise((r) => setTimeout(r, 2500));
    gegliedert = true;
    await route.continue();
  });
  await open(page, "conv-v-halle");
  const newest = entries(page).first();
  await newest.getByRole("button", { name: "Verlauf anzeigen" }).first().click();
  // der Klick lag wirklich vor der Gliederung
  expect(gegliedert).toBe(false);
  const georg = newest.locator(".vl-emb", { hasText: "Der Bagger ist für Mittwoch" }).first();
  await expect(georg).toBeVisible({ timeout: 10_000 });
  await georg.getByRole("button", { name: "Im Verlauf" }).click();
  await expect(reader(page).locator('article.ml-msg[data-ml-key="m-v-h3"]')).toBeVisible();
});

test("Hop: Zeile zur Konversation mit gemeinsamer Vorgeschichte öffnet sie", async ({ page }) => {
  await open(page, "conv-v-halle");
  const hop = reader(page).locator(".ml-hop .vl-hop-link").first();
  await hop.scrollIntoViewIfNeeded();
  await expect(hop).toContainText("Halle Maier – Fundamentpunkte");
  await hop.click();
  await expect(reader(page).locator(".ml-reader-title")).toHaveText("Halle Maier – Fundamentpunkte");
});

// Antwort-Anfrage (R) gilt einmal (features/mail/antwortAnfrage.ts): Laptop-Lauf 27.11.2026, signatur-bilder.spec.ts –
// nach dem Senden und erneutem Öffnen der Konversation ging die Antwort von selbst auf, die nächste Taste landete im Editor
test("R antwortet einmal: nach dem Senden und erneutem Öffnen der Konversation geht keine Antwort von selbst auf", { tag: "@critical" }, async ({ page }) => {
  await open(page, "conv-v-halle");
  await page.keyboard.press("r");
  const composer = page.locator("[data-composer]").first();
  const text = composer.getByRole("textbox", { name: "Nachricht", exact: true });
  await text.press("Control+Home");
  await text.pressSequentially("Donnerstag passt.");
  await page.keyboard.press("Control+Enter");
  await expect(page.locator("[data-composer]")).toHaveCount(0);
  // Auswahl aufheben, ohne die Seite neu zu laden (wie in signatur-bilder.spec.ts), dann die Konversation wieder öffnen
  await page.evaluate(() => (location.hash = "#/personal/mail"));
  await expect(reader(page)).toHaveCount(0);
  await page.locator(".ml-row", { hasText: "Neue Halle" }).first().click();
  await expect(reader(page).locator(".ml-reader-title")).toHaveText("Neue Halle – wo genau abstecken?");
  await page.waitForTimeout(800);
  await expect(page.locator("[data-composer]")).toHaveCount(0);
  // R öffnet weiter eine Antwort
  await page.keyboard.press("r");
  await expect(page.locator("[data-composer]")).toHaveCount(1);
});

test("Composer: Formatleiste mit „Aa“ über dem Text, Fett wirkt auf die Auswahl", async ({ page }) => {
  await open(page, "conv-v-halle");
  await page.keyboard.press("r");
  const composer = page.locator("[data-composer]").first();
  const bar = composer.getByRole("toolbar", { name: "Weitere Formatierung" });
  await expect(bar).toBeVisible();
  await expect(bar.getByRole("button", { name: "Weitere Formatierung" })).toBeVisible();
  const text = composer.getByRole("textbox", { name: "Nachricht", exact: true });
  await text.press("Control+Home");
  await text.pressSequentially("Achse A");
  await text.press("Shift+Home");
  await bar.getByRole("button", { name: "Fett" }).click();
  await expect(text.locator("b, strong").first()).toHaveText("Achse A");
});
