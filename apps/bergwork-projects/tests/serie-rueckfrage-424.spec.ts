// #424: „Ganze Serie“ mit Ganztägig umschalten. Hat die Serie einzeln geänderte Termine, fragt die App vorher (vorhandenes
// Rückfragefenster): Abbrechen lässt alles, „Ganze Serie ändern“ schreibt. Ohne einzeln geänderte Termine keine Rückfrage.
// Desktop und Handy (dasselbe Termindetail, am Handy über „Bearbeiten“).
import { expect, test, type Page } from "@playwright/test";

type Ev = { id: string; ownerId: string; title: string; start: string; end: string; attendeeIds: string[]; allDay?: boolean; recurrence?: { freq: string; interval: number; exceptions?: string[] } };
type Store = { getState(): { me: string; events: Ev[] }; applyExternal(fn: (d: { me: string; events: Ev[] }) => void): void };
const S = "ev-serie-424";
const OCC = `${S}@2027-01-11`;

async function oeffnen(page: Page, ausnahme: boolean, handy: boolean) {
  await page.goto("#/personal/calendar");
  await page.locator(".cal-view").first().waitFor();
  await page.evaluate(async (ausnahme) => {
    const store = (await window.__bergworkMod("store/store")) as Store;
    store.applyExternal((d) => {
      d.events.push({ id: "ev-serie-424", ownerId: d.me, title: "Jour fixe 424", start: new Date(2026, 11, 7, 9).toISOString(), end: new Date(2026, 11, 7, 10).toISOString(), attendeeIds: [], recurrence: { freq: "weekly", interval: 1, ...(ausnahme ? { exceptions: ["2026-12-21"] } : {}) } });
    });
  }, ausnahme);
  await page.evaluate((occ) => void (location.hash = `#/personal/calendar?item=${encodeURIComponent(occ)}`), OCC);
  if (handy) await page.getByRole("button", { name: /^(Bearbeiten|Edit)$/ }).click();
  await page.getByRole("radio", { name: /^(Ganze Serie|Whole series)$/ }).or(page.getByRole("button", { name: /^(Ganze Serie|Whole series)$/ })).first().click();
}
const ganztags = (page: Page) => page.evaluate(async () => !!((await window.__bergworkMod("store/store")) as Store).getState().events.find((e) => e.id === "ev-serie-424")?.allDay);
const umschalten = (page: Page) => page.getByRole("checkbox", { name: /^(Ganztägig|All day)$/ }).first().click();
const frage = (page: Page) => page.getByText(/Einzeln geänderte Termine dieser Serie werden dabei zurückgesetzt\.|Events in this series that were changed individually will be reset\./);

for (const handy of [false, true]) {
  test.describe(handy ? "Handy" : "Desktop", () => {
    test.use({ viewport: handy ? { width: 390, height: 844 } : { width: 1440, height: 900 }, ...(handy ? { hasTouch: true, isMobile: true } : {}) });

    test("mit einzeln geändertem Termin: Rückfrage, Abbrechen lässt alles, „Ganze Serie ändern“ schreibt", async ({ page }) => {
      await oeffnen(page, true, handy);
      await umschalten(page);
      await expect(frage(page)).toBeVisible();
      await page.getByRole("button", { name: /^(Abbrechen|Cancel)$/ }).click();
      await expect(frage(page)).toBeHidden();
      expect(await ganztags(page)).toBe(false);
      await umschalten(page);
      await expect(frage(page)).toBeVisible();
      await page.getByRole("button", { name: /^(Ganze Serie ändern|Change whole series)$/ }).click();
      await expect.poll(() => ganztags(page)).toBe(true);
    });

    test("ohne einzeln geänderte Termine: keine Rückfrage", async ({ page }) => {
      await oeffnen(page, false, handy);
      await umschalten(page);
      await expect.poll(() => ganztags(page)).toBe(true);
      await expect(frage(page)).toBeHidden();
    });
  });
}
