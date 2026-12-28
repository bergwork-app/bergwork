// #208 (Rückmeldung 26.11.: eine Überschneidung mit einer anderen Aktivität ist höchstens eine Warnung und wird in der
// Auswertung markiert): Zeitblock über einen anderen legen gelingt – Warnung mit Rückgängig, Auswertung markiert beide Segmente und
// nennt in der Summe die doppelt gezählte Zeit.
import { expect, test, type Page } from "@playwright/test";
import { geladen } from "./laden";

const MID_MONTH = new Date("2026-11-18T10:30:00+01:00"); // Mi, wie analytics.spec.ts
const item = (page: Page, text: string | RegExp) => page.locator(".ui-menu [role^=menuitem]", { hasText: text }).first();

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("ins-test")) {
      localStorage.clear();
      sessionStorage.setItem("ins-test", "1");
    }
  });
});

test("Zeit über einen anderen Block: Warnung statt Fehler, Segmente markiert, Summe nennt doppelt Gezähltes, Rückgängig", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.clock.install({ time: MID_MONTH });
  await page.goto("#/personal/insights");
  const side = page.locator(".ins-seg");
  // Tag im Verlauf mit mindestens zwei eigenen beendeten Segmenten
  const hits = page.locator(".ins-hit[tabindex='0']");
  await geladen(hits.first());
  let day = side.locator("section").first().locator(".ins-seg-row");
  for (let i = 0; i < (await hits.count()); i += 1) {
    await hits.nth(i).click();
    day = side.locator("section").first().locator(".ins-seg-row");
    await expect(day.first()).toBeVisible();
    if ((await day.count()) >= 2 && !(await day.nth(0).textContent())?.includes("läuft") && !(await day.nth(1).textContent())?.includes("läuft")) break;
  }
  expect(await day.count()).toBeGreaterThanOrEqual(2);
  await expect(side.locator(".app-tag", { hasText: "Überschneidung" })).toHaveCount(0);
  const span = (await day.nth(0).locator(".ins-seg-time > span").first().textContent())!.trim();
  const [from, to] = span.split("–").map((x) => x.trim());
  const other = day.nth(1);
  const id = await other.getAttribute("data-segment");
  await other.click({ button: "right" });
  await item(page, "Zeit bearbeiten").click();
  const dialog = page.getByRole("dialog", { name: "Zeit bearbeiten" });
  await dialog.getByLabel("Von").fill(from!);
  await dialog.getByLabel("Von").press("Enter");
  await dialog.getByLabel("Bis").fill(to!);
  await dialog.getByLabel("Bis").press("Enter");
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog).toHaveCount(0);
  const toast = page.locator(".app-toast", { hasText: "Überschneidet sich mit einer anderen Tätigkeit" });
  await expect(toast).toBeVisible();
  await expect(side.locator(`[data-segment="${id}"] .app-tag`, { hasText: "Überschneidung" })).toBeVisible();
  await expect(side.locator(".app-tag", { hasText: "Überschneidung" })).toHaveCount(2);
  await expect(side.locator(".ins-seg-head .app-tag", { hasText: /davon .* doppelt/ })).toBeVisible();
  await toast.getByRole("button", { name: "Rückgängig" }).click();
  await expect(side.locator(".app-tag", { hasText: "Überschneidung" })).toHaveCount(0);
  expect(errors).toEqual([]);
});
