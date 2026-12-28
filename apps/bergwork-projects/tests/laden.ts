// Laden in Prüfungen (#361): wo eine Prüfung auf das ERSTE Bild nach einem Seitenaufruf (goto, reload, neues Fenster)
// oder auf das erste Öffnen eines nachgeladenen Teils (Dialog, Ansicht) wartet. Am Vite-Entwicklungsserver lädt die App
// dabei ~600 Einzelmodule nacheinander (gebaut: wenige Dateien). Auf Oracle unter 4–8 Workern dauerte das laut Traces
// 6–12 s (Neuladen der Mail-Ansicht: 467 Anfragen über 6 s, Median 58 ms statt 28 ms), mit `?seed=gross` blockierte der
// Start den Hauptfaden zusätzlich 5–7 s am Stück – die 5 s der übrigen Erwartungen reichten dafür nicht.
// Nur diese Stellen bekommen mehr Zeit, und nur am Entwicklungsserver: gegen den gebauten Stand (BERGWORK_TEST_URL,
// Satz projects-build) bleibt es bei Playwrights 5 s. Alle Erwartungen danach (Bedienung im geladenen Teil) bleiben bei 5 s.
import { expect, type Locator, type Page } from "@playwright/test";

/** Entwicklungsserver (Module einzeln, Übersetzung beim ersten Abruf) statt gebautem Stand */
export const DEV_SERVER = !process.env.BERGWORK_TEST_URL && !process.env.BERGWORK_STATIC_TEST;

/** Zeit für das erste Bild nach einem Seitenaufruf bzw. das erste Öffnen eines nachgeladenen Teils */
export const LADEN_MS = DEV_SERVER ? 30_000 : 5_000;

/** Erstes Bild: `loc` sichtbar (nach goto/reload bzw. im neuen Fenster) */
export async function geladen(loc: Locator) {
  await expect(loc).toBeVisible({ timeout: LADEN_MS });
}

/** Seite aufrufen und auf ihr erstes Bild warten */
export async function oeffne(page: Page, url: string, bild: string | Locator) {
  await page.goto(url);
  await geladen(typeof bild === "string" ? page.locator(bild).first() : bild);
}

/**
 * Nachgeladene Teile da: kein eingehängter Teil wartet mehr auf sein Modul (src/ui/nachladen.tsx setzt unter
 * Testautomatisierung `data-nachladen` am `<html>`). Nach einem Ansichtswechsel statt einer festen Wartezeit – sonst trifft
 * die Prüfung unter Last die noch leere Ansicht (#397: Kontakte nach `.view` + 400 ms noch leer).
 */
export async function nachgeladen(page: Page) {
  await expect(page.locator("html[data-nachladen]")).toHaveCount(0, { timeout: LADEN_MS });
}

type TestApi = { sync: { settled(): Promise<void> } };

/**
 * Hauptfaden der Seite frei: ein Leerlauf-Rückruf kommt, ohne dass seine Frist (1 s) abläuft. Der Start mit
 * `?seed=gross` belegte ihn unter Last 5–7 s am Stück (Traces #361) – eine Erwartung danach sah ihr Ergebnis erst
 * nach ihren 5 s. Braucht keinen Testzugang (`?e2e=1`).
 */
export async function leerlauf(page: Page) {
  await expect
    .poll(() => page.evaluate(() => new Promise<boolean>((r) => requestIdleCallback((d) => r(!d.didTimeout), { timeout: 1_000 }))), { timeout: 90_000 })
    .toBe(true);
}

/**
 * App fertig gestartet und ruhig: Testzugang da, der Dateiabgleich des Starts abgeschlossen und der Hauptfaden frei. Mit
 * `?seed=gross` rechnet der Start nach dem Testzugang noch Sekunden; wer davor klickt oder den Zustand ändert, trifft
 * unter Last eine halb fertige App (der Klick kam an, das Ergebnis erst nach > 5 s).
 */
export async function startRuhig(page: Page) {
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __bergworkTest?: TestApi }).__bergworkTest), { timeout: 90_000 }).toBe(true);
  await page.evaluate(() => (window as unknown as { __bergworkTest: TestApi }).__bergworkTest.sync.settled());
  await leerlauf(page);
}

/** Tipps („Verstanden“) wegklicken, die über dem Kontomenü liegen können */
export async function tippsWeg(page: Page) {
  for (let i = 0; i < 3; i += 1) {
    const tip = page.getByRole("button", { name: "Verstanden" }).first();
    if (!(await tip.isVisible().catch(() => false))) return;
    await tip.click({ timeout: 3_000 }).catch(() => undefined);
  }
}

/** Überblick (#343) über Kontomenü › Überblick öffnen; der Dialog ist nachgeladen (erstes Öffnen: LADEN_MS) */
export async function oeffneUeberblick(page: Page) {
  await tippsWeg(page);
  await page.getByRole("button", { name: "Konto", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Überblick…?$/ }).click();
  const dialog = page.getByRole("dialog", { name: "Überblick" });
  await expect(dialog).toBeVisible({ timeout: LADEN_MS });
  return dialog;
}
