// 0.1.19, Nice-to-have T1, T3, T4, T5 (interne Notiz nice-to-have-0118): Aufgaben nach Fälligkeit mit Ziehen,
// gemerkte Aufgabenfilter, Objektadresse als Ort-Vorschlag mit „Karte“, Konflikt-Hinweis im Termin.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

// Mittwoch 10 Uhr: „Diese Woche“ hat Tage nach heute (sonntags gibt es die Gruppe nicht)
const NOW = new Date(2026, 10, 25, 10, 0);

const center = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
async function dragTo(page: Page, from: Locator, to: Locator) {
  const a = await center(from);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 8, a.y + 6, { steps: 3 });
  const b = await center(to);
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
}

test("Aufgaben nach Fälligkeit: Gruppen im Board, Ziehen setzt das Datum, Rückgängig; Tabelle gruppiert gleich", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tk-col").first().waitFor();
  // Gruppieren sitzt im Filter-Popover der Leiste
  await page.locator(".tk-toolbar").getByRole("button", { name: "Filter" }).click();
  await page.getByRole("radio", { name: "Fälligkeit" }).click();
  await page.keyboard.press("Escape");
  const titles = page.locator(".tk-col .tk-col-title");
  await expect(titles).toHaveText(["Überfällig", "Heute", "Diese Woche", "Später", "Ohne Datum"]);
  // Erledigte stehen eingeklappt am Ende
  await expect(page.locator('.tk-col.is-collapsed[data-col-id="due:done"]')).toHaveCount(1);

  const week = page.locator('.tk-col[data-col-id="due:week"]');
  const today = page.locator('.tk-col[data-col-id="due:today"]');
  const card = week.locator("[data-task-id]").first();
  const id = (await card.getAttribute("data-task-id"))!;
  const before = await today.locator("[data-task-id]").count();
  await dragTo(page, card, today.locator(".tk-col-body"));
  await expect(page.locator(".app-toast").last()).toContainText("Fällig: Heute");
  await expect(today.locator("[data-task-id]")).toHaveCount(before + 1);
  await expect(today.locator(`[data-task-id="${id}"]`)).toHaveCount(1);
  await page.locator(".app-toast").last().getByRole("button", { name: "Rückgängig" }).click();
  await expect(today.locator("[data-task-id]")).toHaveCount(before);
  await expect(week.locator(`[data-task-id="${id}"]`)).toHaveCount(1);

  // Überfällig ergibt sich aus dem Datum: Ablegen dort ändert nichts
  await dragTo(page, week.locator("[data-task-id]").first(), page.locator('.tk-col[data-col-id="due:overdue"] .tk-col-body'));
  await expect(page.locator(".app-toast").last()).toContainText("Überfällig ergibt sich aus dem Datum");

  // Tabelle: gleiche Gruppen
  await page.locator(".tk-toolbar").getByRole("radio", { name: "Tabelle" }).click();
  await expect(page.locator(".tk-due-group")).toHaveText(["Überfällig", "Heute", "Diese Woche", "Später", "Ohne Datum"]);
});

test("Aufgabenfilter bleiben je Bereich gemerkt (Reiterwechsel, Neuladen); Suche nicht", async ({ page }) => {
  await page.goto("#/company/tasks");
  await page.locator(".tk-col").first().waitFor();
  const toolbar = page.locator(".tk-toolbar");
  const count = toolbar.locator(".tk-filter-count");
  await toolbar.getByRole("button", { name: "Filter" }).click();
  await page.locator(".tk-pick-row", { hasText: "Diese Woche" }).click();
  await page.keyboard.press("Escape");
  await expect(count).toHaveText("1");
  await toolbar.getByRole("button", { name: "Suchen" }).click();
  await page.getByRole("textbox", { name: "Aufgaben durchsuchen" }).fill("zzz");
  await page.goto("#/company/mail");
  await page.goto("#/company/tasks");
  await page.locator(".tk-col").first().waitFor();
  await expect(count).toHaveText("1");
  await expect(page.getByRole("textbox", { name: "Aufgaben durchsuchen" })).toHaveCount(0);
  await page.reload();
  await page.locator(".tk-col").first().waitFor();
  await expect(count).toHaveText("1");
  await toolbar.getByRole("button", { name: "Filter" }).click();
  await expect(page.locator(".tk-pick-row.is-on", { hasText: "Diese Woche" })).toHaveCount(1);
  await page.keyboard.press("Escape");
  // aktiver Filter steht sichtbar über der Liste (wie Outlook/Planner), „Filter zurücksetzen“ zeigt wieder alle
  const note = page.locator(".tk-filtered");
  await expect(note).toContainText("Diese Woche");
  await expect(note).toContainText(/\d+ ausgeblendet/);
  await note.getByRole("button", { name: "Filter zurücksetzen" }).click();
  await expect(note).toHaveCount(0);
  await expect(count).toHaveCount(0);
  // je Gerät, nicht übers Konto (Planner/Outlook): nichts in den Kontoeinstellungen
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes("tasks-filter")).length)).toBeGreaterThan(0);
  await toolbar.getByRole("button", { name: "Filter" }).click();
  await page.locator(".tk-pick-row", { hasText: "Diese Woche" }).click();
  await page.keyboard.press("Escape");
  // anderer Bereich: eigener Filter
  await page.goto("#/personal/tasks");
  await page.locator(".tk-col").first().waitFor();
  await expect(toolbar.getByRole("button", { name: "Filter" })).toBeVisible();
  await expect(count).toHaveCount(0);
});

test("Termin im Projekt: Objektadresse als Vorschlag „aus Projekt“, danach „Karte“", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto("#/project/p-sonnenhain/calendar");
  await page.locator(".cal-grid").waitFor();
  await page.locator(".cal-toolbar").getByRole("button", { name: "Neu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Termin", exact: true }).click();
  const suggest = page.locator(".cal-place-suggest");
  await expect(suggest).toContainText("Sonnenhalde 7, 88212 Talheim");
  await expect(suggest).toContainText("aus Projekt");
  await suggest.click();
  await expect(page.getByRole("textbox", { name: "Ort" })).toHaveValue("Sonnenhalde 7, 88212 Talheim");
  await expect(page.locator(".cal-place-link")).toHaveText("Karte");
});

test("Konflikt-Hinweis: im Entwurf („Überschneidet sich mit …“) und nach dem Verschieben, mit Rückgängig", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto("#/personal/calendar");
  await page.locator(".cal-grid").waitFor();
  const detail = page.locator(".cal-detail");
  const begin = detail.getByRole("textbox", { name: "Beginn", exact: true });
  const end = detail.getByRole("textbox", { name: "Ende", exact: true });
  // Entwurf am heutigen Tag (Mittwoch); ohne Teilnehmer heißt der Knopf „Speichern“ (domain/aussen.ts)
  const newEvent = async (title: string, from: string, to: string) => {
    await page.locator(".cal-toolbar").getByRole("button", { name: "Neu", exact: true }).click();
    await page.getByRole("menuitem", { name: "Termin", exact: true }).click();
    await page.locator(".cal-new-title").fill(title);
    await setField(begin, from);
    await setField(end, to);
  };
  // im Beispielbüro ist der Mittwoch 8–13 und 15–16:30 Uhr frei
  await newEvent("Probe A", "10:00", "11:00");
  await expect(page.locator(".cal-conflict")).toHaveCount(0);
  await detail.getByRole("button", { name: "Speichern", exact: true }).click();
  // Speichern schließt (#298, Outlook) – kein zweites Popup
  await expect(page.locator(".cal-new-title")).toHaveCount(0);
  await expect(detail).toHaveCount(0);
  await newEvent("Probe B", "10:30", "11:30");
  await expect(page.locator(".cal-conflict")).toContainText("Überschneidet sich mit „Probe A“");
  // nach Feierabend (Outlook-Arbeitszeit bis 16:30)
  await setField(begin, "15:30");
  await setField(end, "17:00");
  await expect(page.locator(".cal-conflict")).toHaveText(/^Außerhalb der Arbeitszeit$/);
  await setField(begin, "11:00");
  await setField(end, "12:00");
  await expect(page.locator(".cal-conflict")).toHaveCount(0);
  // Zeit ändern behält den Titel des Entwurfs (früher leerte jede Zeitänderung den Entwurf)
  await expect(page.locator(".cal-new-title")).toHaveValue("Probe B");
  await detail.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(detail).toHaveCount(0);
  // Probe B ausdrücklich öffnen (Klick im Raster) und auf die Zeit von Probe A verschieben (Beginn ändern, Dauer bleibt):
  // Meldung mit Rückgängig
  await page.locator(".cal-block", { hasText: "Probe B" }).first().click();
  await expect(begin).toHaveValue("11:00");
  await setField(begin, "10:00");
  const toast = page.locator(".app-toast").last();
  await expect(toast).toContainText("Verschoben · überschneidet sich mit „Probe A“");
  await toast.getByRole("button", { name: "Rückgängig" }).click();
  await expect(begin).toHaveValue("11:00");
});

test("Konflikt-Hinweis: Sonntag ist außerhalb der Arbeitszeit", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 10, 29, 10, 0));
  await page.goto("#/personal/calendar");
  await page.locator(".cal-grid").waitFor();
  await page.locator(".cal-toolbar").getByRole("button", { name: "Neu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Termin", exact: true }).click();
  await expect(page.locator(".cal-conflict")).toContainText("Außerhalb der Arbeitszeit");
});

async function setField(field: Locator, value: string) {
  await field.click();
  await field.fill(value);
  await field.press("Enter");
}
