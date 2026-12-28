// 0.1.17 Terminzählung (Befund 1–3 aus projects-konzepte/zaehlgewicht.md) in der echten Oberfläche, Uhr gestellt:
// Die Projektleiste rechnet neu, wenn ein Termin vorbei ist – ohne jede Zustandsänderung; ein Serientermin wird nur
// für dieses Vorkommen abgehakt.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 }, timezoneId: "Europe/Berlin" });

/** Offen-Zahl einer Projektzeile (0, wenn keine Kennung steht) */
async function rowCount(page: Page, projectId: string): Promise<number> {
  const badge = page.locator(`[data-project="${projectId}"] .project-open`).first();
  return (await badge.count()) ? Number((await badge.innerText()).trim()) : 0;
}

/** Zahl am Reiter „Kalender“ (0, wenn keine steht) */
async function calendarTabCount(page: Page): Promise<number> {
  const badge = page.locator('[role="tab"][data-tab="calendar"] .tab-count');
  return (await badge.count()) ? Number((await badge.innerText()).trim()) : 0;
}

test("Projektleiste: vorbeigegangener Termin fällt ohne Zutun aus der Zahl (Zeitgeber)", async ({ page }) => {
  // Demo: „Abstimmung Lageplan mit Studio Lenz“ heute 13:30–14:15 in Sonnenhain (domain/seed.ts)
  await page.clock.install({ time: new Date("2026-11-19T14:10:00+01:00") });
  await page.goto("#/personal");
  const row = page.locator('[data-project="p-sonnenhain"]').first();
  await row.waitFor();
  await expect(row.locator(".project-open")).toHaveAttribute("data-tip", /Termin/);
  const before = await rowCount(page, "p-sonnenhain");
  expect(before).toBeGreaterThan(0);
  // nichts anklicken, nur die Uhr laufen lassen: 14:15 ist vorbei
  await page.clock.runFor("06:00");
  await expect.poll(() => rowCount(page, "p-sonnenhain")).toBe(before - 1);
});

// Prüfmandant mit Test-Schnittstelle (wie tests/ort-einmal.spec.ts)
const BASE = "?seed=gross&e2e=1";
const PROJECT = "p-g299";
type Api = { store: { mutate(label: string, fn: (d: { me: string; events: unknown[]; projects: { id: string; name: string; number: string }[] }) => void): void } };

async function api(page: Page) {
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __bergworkTest?: Api }).__bergworkTest), { timeout: 90_000 }).toBe(true);
}

test("Serie: zählt an ihrem Tag einmal, Abhaken gilt nur für dieses Vorkommen", async ({ page }) => {
  test.setTimeout(180_000);
  // Montag früh: das Vorkommen um 09:00 zählt heute (Variante B)
  await page.clock.install({ time: new Date("2026-11-23T08:00:00+01:00") });
  await page.goto(`${BASE}#/project/${PROJECT}/calendar`);
  await api(page);
  await page.locator('[role="tab"][data-tab="calendar"]').waitFor({ timeout: 90_000 });
  const before = await calendarTabCount(page);
  // Jour fixe jeden Montag 09:00–10:00 seit dem 02.11., ohne Ende
  await page.evaluate((projectId) => {
    const t = (window as unknown as { __bergworkTest: Api }).__bergworkTest;
    t.store.mutate("Testserie", (d) => void d.events.push({ id: "e2e-jf", ownerId: d.me, attendeeIds: [], response: "accepted", projectId, title: "Jour fixe", start: "2026-11-02T08:00:00.000Z", end: "2026-11-02T09:00:00.000Z", recurrence: { freq: "weekly", interval: 1 } }));
  }, PROJECT);
  await expect.poll(() => calendarTabCount(page)).toBe(before + 1); // eine Serie zählt einmal

  // Vorkommen am 23.11. öffnen und abhaken
  await page.evaluate((projectId) => (location.hash = `/project/${projectId}/calendar?item=e2e-jf@2026-11-23`), PROJECT);
  const check = page.getByRole("checkbox", { name: "Erledigt", exact: true });
  await expect(check).toHaveAttribute("aria-checked", "false");
  // keine Erklärzeile: der Hinweis steht am Haken
  await expect(check).toHaveAttribute("data-tip", /^gilt nur für dieses Vorkommen der Serie\nzählt an seinem Tag offen/);
  await check.click();
  await expect(check).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => calendarTabCount(page)).toBe(before);

  // nächstes Vorkommen (30.11.) bleibt offen
  await page.evaluate((projectId) => (location.hash = `/project/${projectId}/calendar?item=e2e-jf@2026-11-30`), PROJECT);
  await expect(page.getByRole("checkbox", { name: "Erledigt", exact: true })).toHaveAttribute("aria-checked", "false");
});

test("Geplant: Projekt nur mit späterem Termin – eigene Gruppe, Datum statt Zahl, am Termintag oben mit Zahl", async ({ page }) => {
  test.setTimeout(180_000);
  await page.clock.install({ time: new Date("2026-11-17T12:00:00+01:00") }); // Di
  await page.goto(`${BASE}#/personal`);
  await api(page);
  await page.evaluate(() => {
    const t = (window as unknown as { __bergworkTest: Api }).__bergworkTest;
    t.store.mutate("Testprojekt", (d) => {
      const base = d.projects.find((p) => p.id === "p-g299")!;
      d.projects.push({ ...JSON.parse(JSON.stringify(base)), id: "p-e2e-geplant", name: "Zzplan Absteckung", number: "" });
      d.events.push({ id: "e2e-abst", ownerId: d.me, attendeeIds: [], response: "accepted", projectId: "p-e2e-geplant", title: "Absteckung vor Ort", start: "2026-11-19T07:00:00.000Z", end: "2026-11-19T08:00:00.000Z" });
    });
  });
  await page.getByRole("button", { name: "Projekte durchsuchen" }).first().click();
  await page.getByRole("textbox", { name: "Projekt suchen" }).fill("Zzplan");
  const row = page.locator('[data-project="p-e2e-geplant"]');
  await expect(row.locator(".project-next")).toHaveText("Do 08:00");
  await expect(row.locator(".project-next")).toHaveAttribute("data-tip", "Nächster Termin: Do 08:00 Absteckung vor Ort");
  await expect(row.locator(".project-open")).toHaveCount(0);
  await expect(page.locator(".sidebar-group", { has: row }).locator(".app-group-head")).toContainText("Geplant");
  // Mitternacht vor dem Termin: ohne Zutun nach oben, mit Zahl
  await page.clock.setSystemTime(new Date("2026-11-19T00:00:30+01:00"));
  await page.clock.runFor("01:05");
  await expect(row.locator(".project-open")).toHaveText("1");
  await expect(page.locator(".sidebar-group", { has: row }).locator(".app-group-head")).toHaveCount(0);
});
