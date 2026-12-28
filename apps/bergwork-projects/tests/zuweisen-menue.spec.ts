// Rückmeldung 27.11.2026, Foto vom Board (Kontextmenü einer Aufgabe › Zuweisen): Text läuft über und jetzt müsste sich die Kollegin oder der Kollege benachrichtigen lassen
// #243: Menüzeilen bleiben in ihrer Box – lange Beschriftung mit „…“, Häkchen-Kästchen immer im Menü.
// #244: der Hinweis „Planner schickt … eine Mail“ war Text am Zeilenende und verdrängte den Namen; jetzt Name als
//       Beschriftung, der Hinweis als Tooltip mit kleinem Mail-Symbol.
// #245: „Benachrichtigen ›“ im Kontextmenü der Karte (dazu Termin und Mail), dieselbe Liste wie der Knopf.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const LONG = "Vermessungsbüro Muster und Partner – Ingenieurbüro für Geodäsie und Bauvermessung";

/** Untermenü (eigene fixierte Box) mit genau diesen Zeilen */
const submenuWith = (page: Page, text: string) => page.locator(".ui-menu").filter({ has: page.locator(".ui-menu-item", { hasText: text }) }).last();

async function inside(row: Locator, box: Locator) {
  const [r, b] = [await row.boundingBox(), await box.boundingBox()];
  expect(r && b).toBeTruthy();
  expect(r!.x + r!.width).toBeLessThanOrEqual(b!.x + b!.width + 0.5);
}

test("Zuweisen: langer Name gekürzt, Kästchen im Menü, Planner-Mail als Tooltip statt Text (#243, #244)", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const card = page.locator(".tk-card").first();
  await expect(card).toBeVisible({ timeout: 20_000 });
  // eine Kollegin mit 80-Zeichen-Namen (wie ein Firmenpostfach mit langem Anzeigenamen)
  const other = await page.evaluate(async (name) => {
    const { applyExternal, getState } = await window.__bergworkMod("store/store");
    const id = getState().people.find((p) => p.id !== getState().me)!.id;
    applyExternal((d) => void (d.people.find((p) => p.id === id)!.name = name));
    return id;
  }, LONG);
  expect(LONG.length).toBeGreaterThanOrEqual(80);
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Zuweisen", exact: true }).hover();
  const sub = submenuWith(page, "Vermessungsbüro");
  await expect(sub).toBeVisible();
  const rows = sub.locator(".ui-menu-item");
  const n = await rows.count();
  expect(n).toBeGreaterThan(1);
  for (let i = 0; i < n; i += 1) {
    const row = rows.nth(i);
    await inside(row, sub);
    // Häkchen-Kästchen in der Zeile und damit in der Box
    const check = row.locator(".ui-check");
    if (await check.count()) await inside(check, sub);
    // der Name ist sichtbar (nicht auf null Breite verdrängt)
    expect((await row.locator(".ui-menu-label").boundingBox())!.width).toBeGreaterThan(30);
  }
  // langer Name: gekürzt (voller Text als Tooltip über Overlays)
  const long = rows.filter({ hasText: "Vermessungsbüro" }).locator(".ui-menu-label");
  expect(await long.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  // #244: kein Planner-Text als Beschriftung oder Wert am Zeilenende, sondern Tooltip und Mail-Symbol
  await expect(sub.locator(".ui-menu-hint")).toHaveCount(0);
  await expect(sub.getByText(/Planner schickt/)).toHaveCount(0);
  const row = rows.filter({ hasText: "Vermessungsbüro" });
  await expect(row).toHaveAttribute("data-tip", /Planner schickt .* eine Mail/);
  await expect(row.locator("svg.app-mail-mark")).toHaveCount(1);
  expect(other).toBeTruthy();
});

test("Karte › Benachrichtigen › Kollege: Benachrichtigung angelegt; Termin und Mail haben den Eintrag auch (#245)", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const card = page.locator(".tk-card").first();
  await expect(card).toBeVisible({ timeout: 20_000 });
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Benachrichtigen", exact: true }).hover();
  // Untermenü: die Box ohne die Einträge des Hauptmenüs
  const sub = page.locator(".ui-menu").filter({ hasNot: page.getByRole("menuitem", { name: "Öffnen", exact: true }) }).last();
  const person = sub.getByRole("menuitem").first();
  await expect(person).toBeVisible();
  const name = (await person.innerText()).trim().split("\n").pop()!.trim();
  await person.click();
  await expect(page.getByText(`${name} benachrichtigt`).first()).toBeVisible();
  const notices = await page.evaluate(async () => {
    const { getState } = await window.__bergworkMod("store/store");
    const s = getState();
    return (s.notices ?? []).map((n) => ({ from: n.from === s.me, to: s.people.find((p) => p.id === n.to)?.name, kind: n.kind }));
  });
  expect(notices).toContainEqual({ from: true, to: name, kind: "task" });

  // Termin im Projekt: Kontextmenü hat „Benachrichtigen“
  await page.goto("#/project/p-sonnenhain/calendar");
  const ev = page.locator(".cal-block.is-event").first();
  await expect(ev).toBeVisible({ timeout: 20_000 });
  await ev.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Benachrichtigen", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  // Mail-Zeile: Eintrag da (ohne Projekt gesperrt, mit Grund)
  await page.goto("#/personal/mail");
  const row = page.locator(".ml-row").first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Benachrichtigen", exact: true })).toBeVisible();
});
