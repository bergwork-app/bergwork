// #389: Ein nachgeladener Dialog bzw. eine nachgeladene Ansicht erscheint auch, während sich der Zustand laufend ändert
// (Abgleich im Büro, Sekundenanzeige der Stempeluhr). Mit React.lazy/Suspense verwarf jede Änderung das angefangene
// Zeichnen, und der Teil kam nie (src/ui/nachladen.tsx). Hier: kleine sichtbare Änderungen in schneller Folge, keine
// Maschinenlast. Dazu: fehlt die Datei des Dialogs, zeigt das ein Fenster statt des Fehlerbilds über der ganzen App.
import { expect, test, type Page } from "@playwright/test";
import { geladen, LADEN_MS, startRuhig, tippsWeg } from "./laden";

test.describe.configure({ timeout: 120_000 });

type W = { __bergworkTest: { store: { applyExternal(fn: (d: { timerMemory: unknown }) => void): void } }; __takt?: number; __n?: number };

/** Änderung, die nur die Zeitleiste neu zeichnet, höchstens einmal je Bild (wie Änderungen aus dem Abgleich) */
const takt = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as W;
    w.__n = 0;
    w.__takt = window.setInterval(() => {
      w.__n! += 1;
      w.__bergworkTest.store.applyExternal((d) => void (d.timerMemory = d.timerMemory ? { ...d.timerMemory } : null));
    }, 16);
  });

test("Überblick erscheint bei laufenden Änderungen", async ({ page }) => {
  await page.goto("?seed=gross&e2e=1&haupt=1#/company/projects");
  await startRuhig(page);
  await tippsWeg(page);
  await page.getByRole("button", { name: "Konto", exact: true }).click();
  const punkt = page.getByRole("menuitem", { name: /^Überblick…?$/ });
  await expect(punkt).toBeVisible();
  await takt(page);
  await punkt.click();
  await geladen(page.getByRole("dialog", { name: "Überblick" }));
  expect(await page.evaluate(() => (window as unknown as W).__n)).toBeGreaterThan(3);
});

test("Ansicht erscheint bei laufenden Änderungen", async ({ page }) => {
  await page.goto("?seed=gross&e2e=1&haupt=1#/company/projects");
  await startRuhig(page);
  await takt(page);
  // Auswertung ist nicht vorgeladen (features/registry.tsx `warmViews`) und zeichnet länger als ein Takt
  await page.evaluate(() => void (location.hash = "#/company/insights"));
  await expect(page.locator(".page-header, .main").first()).toBeVisible();
  await expect(page.locator(".main-body .view-loading")).toHaveCount(0, { timeout: LADEN_MS });
  await geladen(page.locator(".main-body .view > *").first());
});

test("Datei des Dialogs fehlt: Fenster mit „Neu laden“, die App steht weiter", async ({ page }) => {
  await page.route("**/AboutDialog*", (r) => r.abort());
  await page.goto("?seed=gross&e2e=1&haupt=1#/company/projects");
  await startRuhig(page);
  await tippsWeg(page);
  await page.getByRole("button", { name: "Konto", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Über berg:work/ }).click();
  const fehler = page.getByRole("dialog", { name: "Hier ist etwas schiefgegangen" });
  await geladen(fehler);
  await expect(page.getByRole("button", { name: "Konto", exact: true })).toBeAttached();
  if (process.env.BERGWORK_SHOTS) await page.screenshot({ path: `${process.env.BERGWORK_SHOTS}/389-datei-fehlt.png` });
  await page.unroute("**/AboutDialog*");
  await fehler.getByRole("button", { name: "Neu laden" }).click();
  await expect(fehler).toHaveCount(0, { timeout: LADEN_MS });
  await startRuhig(page);
  await tippsWeg(page);
  await page.getByRole("button", { name: "Konto", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Über berg:work/ }).click();
  await geladen(page.getByRole("dialog", { name: /berg:work/ }));
});
