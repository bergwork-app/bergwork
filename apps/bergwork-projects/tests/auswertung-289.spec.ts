// Auswertung #289 (Rückmeldung 30.11.2026: die Auswertung ist nicht schlüssig; ein Termin zählt nicht zur Arbeitszeit; interne Notiz auswertung-289).
// Laufende Uhr zählt live in Minuten mit; ein vergangener Projekttermin zählt als Zeit im Projekt (Auswertung,
// Kalender-Summe, Statusleiste), gleichzeitige Uhr nur einmal. Mit BERGWORK_SHOTS=<ordner> zusätzlich Bilder.
import { expect, test, type Page } from "@playwright/test";

test.use({ timezoneId: "Europe/Berlin", viewport: { width: 1440, height: 900 } });

const P = "p-sonnenhain";
const shots = process.env.BERGWORK_SHOTS;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};

type Mod = (name: string) => Promise<unknown>;

function watch(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return errors;
}

/** Projekt und eigene Zeiten leeren: nur, was der Test anlegt, zählt */
async function clean(page: Page) {
  await page.evaluate(async (projectId) => {
    const store = (await (window as unknown as { __bergworkMod: Mod }).__bergworkMod("store/store")) as { applyExternal(fn: (d: Record<string, unknown[]> & { me: string }) => void): void };
    store.applyExternal((d) => {
      d.work = (d.work as { userId: string }[]).filter((w) => w.userId !== d.me);
      d.activities = (d.activities as { userId: string; projectId: string }[]).filter((a) => a.userId !== d.me && a.projectId !== projectId);
      d.events = (d.events as { projectId?: string }[]).filter((e) => e.projectId !== projectId);
    });
  }, P);
}

const total = (page: Page) => page.locator(".ins-stat", { hasText: "Zeit gesamt" }).locator(".ins-stat-value");

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("a289")) {
      localStorage.clear();
      sessionStorage.setItem("a289", "1");
    }
  });
});

test("Uhr starten → Auswertung zählt live in Minuten mit (Kacheln, Verlauf, Nach Aufgabe)", async ({ page }) => {
  const errors = watch(page);
  await page.clock.install({ time: new Date("2026-11-30T14:26:00+01:00") });
  await page.goto(`#/project/${P}/insights`);
  await page.getByRole("radio", { name: "Woche" }).click();
  await clean(page);
  await expect(total(page)).toHaveText("0 min");
  await shot(page, "nachher-leer");

  await page.evaluate(async (projectId) => {
    const w = window as unknown as { __bergworkMod: Mod };
    const store = (await w.__bergworkMod("store/store")) as { mutate(label: string, fn: (d: unknown) => void): void };
    const time = (await w.__bergworkMod("domain/time")) as { startActivity(d: unknown, projectId: string): void };
    store.mutate("Uhr", (d) => time.startActivity(d, projectId));
  }, P);
  await page.clock.fastForward(2 * 60_000);
  await expect(total(page)).toHaveText("2 min");
  await expect(page.locator(".ins-stat", { hasText: "KW 49" }).locator(".ins-stat-value")).toHaveText("2 min");
  await expect(page.locator(".ins-bar-value").first()).toHaveText("2 min");
  // ein Eintrag: kein „100 %“ (mit Stundensatz steht der Betrag da)
  await expect(page.locator(".ins-bar").first()).not.toContainText("%");
  // Verlauf: Achse in Minuten, Balken heute sichtbar, heute hervorgehoben
  await expect(page.locator(".ins-chart .ins-axis", { hasText: "min" }).first()).toBeVisible();
  await expect(page.locator(".ins-chart .ins-col.is-today path").first()).toBeVisible();
  // leerer Tag: kein Tooltip mit „0“
  await page.locator(".ins-chart .ins-hit.is-empty").last().hover();
  await expect(page.locator(".ins-tip")).toHaveCount(0);
  // ohne Budget keine Budget-Kachel, keine Erklärtexte
  await expect(page.getByText("Nur eigene Zeiten")).toHaveCount(0);
  await page.clock.fastForward(3 * 60_000);
  await expect(total(page)).toHaveText("5 min");
  await page.locator(".ins-chart .ins-col.is-today .ins-hit").hover();
  await expect(page.locator(".ins-tip")).toContainText("5 min");
  await shot(page, "nachher-uhr-5min");
  expect(errors).toEqual([]);
});

test("Projekttermin 11:00–12:15 → 1:15 h; dazu Uhr 11:30–11:45 → weiter 1:15 h (Auswertung, Kalender, Statusleiste)", async ({ page }) => {
  const errors = watch(page);
  await page.clock.install({ time: new Date("2026-11-30T15:00:00+01:00") });
  await page.goto(`#/project/${P}/insights`);
  await page.getByRole("radio", { name: "Woche" }).click();
  await clean(page);
  await page.evaluate(async (projectId) => {
    const store = (await (window as unknown as { __bergworkMod: Mod }).__bergworkMod("store/store")) as { applyExternal(fn: (d: { events: unknown[]; me: string }) => void): void };
    store.applyExternal((d) => {
      d.events.push({ id: "ev-289", ownerId: d.me, title: "Abstimmung vor Ort", start: new Date(2026, 10, 30, 11).toISOString(), end: new Date(2026, 10, 30, 12, 15).toISOString(), attendeeIds: [d.me], projectId });
    });
  }, P);
  await expect(total(page)).toHaveText("1:15 h");
  // Herkunft sichtbar ohne Erklärtext: Kalendersymbol an der Zeile des Termins
  const row = page.locator(".ins-bar", { hasText: "Abstimmung vor Ort" });
  await expect(row.locator(".ins-event-mark")).toBeVisible();
  await expect(row.locator(".ins-bar-value")).toHaveText("1:15 h");
  await expect(page.locator(".time-value").first()).toHaveText("01:15:00");
  await shot(page, "nachher-termin");

  await page.evaluate(async (projectId) => {
    const w = window as unknown as { __bergworkMod: Mod };
    const store = (await w.__bergworkMod("store/store")) as { mutate(label: string, fn: (d: unknown) => void): void };
    const time = (await w.__bergworkMod("domain/time")) as { addActivity(d: unknown, projectId: string, taskId: undefined, a: Date, b: Date): unknown };
    store.mutate("Uhr", (d) => void time.addActivity(d, projectId, undefined, new Date(2026, 10, 30, 11, 30), new Date(2026, 10, 30, 11, 45)));
  }, P);
  await expect(page.locator(".ins-bar", { hasText: "Ohne Aufgabe" }).locator(".ins-bar-value")).toHaveText("15 min");
  await expect(total(page)).toHaveText("1:15 h");
  await expect(row.locator(".ins-bar-value")).toHaveText("1 h");
  await expect(page.locator(".time-value").first()).toHaveText("01:15:00");
  // Segmentliste: Termin nur lesen, mit Symbol
  await row.click();
  await expect(page.locator(".ins-seg-row.is-event")).toHaveCount(2);
  await expect(page.locator(".ins-seg-row.is-event").first().getByRole("checkbox")).toHaveCount(0);
  await shot(page, "nachher-termin-und-uhr");

  // Kalender-Summe des Tages im Projekt
  await page.goto(`#/project/${P}/calendar`);
  await expect(page.locator(".cal-dayhead.is-today .cal-dayhead-sum")).toHaveText("1:15 h");
  expect(errors).toEqual([]);
});
