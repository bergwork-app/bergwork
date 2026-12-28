// Projekt-Auswertung: Stunden aller einblenden (Rückmeldung 26.11.2026: Stunden eines Projekts sollen für das Team
// sichtbar sein, wenn man sie sehen will; interne Notiz project-hours-visible).
// Ohne Freigabe der Zeiten anderer: Verwaltung (Beispieldaten: Alex, Team-Besitzer) hat in der Projekt-Auswertung
// den Schalter „Alle Stunden“, Standard aus; eingeschaltet je Person. Unternehmenseinstellung „Stunden im Projekt“.
import { expect, test, type Page } from "@playwright/test";

function watch(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return errors;
}

const item = (page: Page, text: string | RegExp) => page.locator(".ui-menu [role^=menuitem]", { hasText: text }).first();
const hours = (page: Page) => page.locator(".ins-stat", { hasText: "Zeit gesamt" }).locator(".ins-stat-value");
/** „1.234:05 h“, „40 h“, „45 min“ → Minuten (fmtDuration, #289) */
const num = (s: string | null) => {
  const t = (s ?? "").replace(/\./g, "");
  const m = /(\d+):(\d+) h/.exec(t) ?? /(\d+)() h/.exec(t);
  if (m) return Number(m[1]) * 60 + Number(m[2] || 0);
  return Number(/(\d+) min/.exec(t)?.[1] ?? 0);
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("ps-test")) {
      localStorage.clear();
      sessionStorage.setItem("ps-test", "1");
    }
  });
});

test("Projekt: Verwaltung blendet „Alle Stunden“ ein (Standard aus), Einstellung „Stunden im Projekt“", async ({ page }) => {
  const errors = watch(page);
  // Freigabe der Zeiten anderer zurücknehmen (Standard ohne Betriebsvereinbarung)
  await page.goto("#/company/insights");
  await page.getByRole("button", { name: "Abrechnung und Freigabe" }).click();
  await page.getByRole("radio", { name: "Freigabe" }).click();
  await page.getByRole("radio", { name: "Nur eigene" }).click();
  // Standard seit 0.1.39: nicht teilen – die Verwaltung schaltet es ein
  await expect(page.getByRole("radio", { name: "Nicht teilen" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("radio", { name: "Verwaltung und Projektleitung" }).click();
  await expect(page.getByRole("radio", { name: "Verwaltung und Projektleitung" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Fertig" }).click();

  await page.goto("#/project/p-sonnenhain/insights");
  const toggle = page.locator(".ins-toolbar").getByRole("button", { name: "Alle Stunden" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  // Schalter statt Hinweis „nicht freigegeben“
  await expect(page.getByText("Nur eigene Zeiten")).toHaveCount(0);
  await expect(page.locator(".ins-reach")).toHaveCount(0);
  const own = num(await hours(page).textContent());
  // aus: Gruppieren nach Person gibt es nicht
  await page.locator(".ins-toolbar").getByRole("button", { name: "Gruppieren" }).click();
  await expect(item(page, /^Person$/)).toHaveCount(0);
  await page.keyboard.press("Escape");

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => num(await hours(page).textContent())).toBeGreaterThan(own);
  await page.locator(".ins-toolbar").getByRole("button", { name: "Gruppieren" }).click();
  await expect(item(page, /^Person$/)).toHaveCount(1);
  await page.keyboard.press("Escape");
  // wieder aus: nur eigene
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => num(await hours(page).textContent())).toBe(own);

  // Unternehmenseinstellung: alle sehen alle Stunden in ihren Projekten
  await page.goto("#/company/insights");
  // „Nur ich“ (Freigabe zurückgenommen): bei der Verwaltung öffnet die Kennzeichnung die Freigabe
  await page.locator(".ins-reach", { hasText: "Nur ich" }).click();
  await page.getByRole("radio", { name: "Alle im Projekt" }).click();
  await expect(page.getByRole("radio", { name: "Alle im Projekt" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Fertig" }).click();
  expect(errors).toEqual([]);
});
