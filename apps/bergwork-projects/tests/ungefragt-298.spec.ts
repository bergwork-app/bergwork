// #298 (Rückmeldung 03.12.2026): Direktes Zuweisen, Bedienen an Ort und Stelle und das Speichern eines Termins dürfen kein
// Popup öffnen, das niemand angefordert hat; außerdem war bei Aufgaben die Fläche, die das Popup absichtlich öffnet, zu
// schmal.
// Regel: Was in der Zeile/Karte bedient wird, bleibt dort; die Aufgabe öffnet nur, wer sie öffnet – dann aber mit der
// ganzen Karte bzw. Zeile (Planner, To Do). Umbenennen mit F2 bzw. „Umbenennen“.
import { expect, test, type Locator, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 }, timezoneId: "Europe/Berlin" });
test.setTimeout(90_000);

const peek = (page: Page) => page.locator(".app-cpeek");

/** Klick wie mit der Maus an die Stelle eines Elements (der Titel nimmt keine Zeigerereignisse, die Karte bekommt sie) */
async function clickAt(page: Page, el: Locator) {
  const b = (await el.boundingBox())!;
  await page.mouse.click(b.x + Math.min(40, b.width / 2), b.y + b.height / 2);
}

/** Kurz warten und prüfen, dass kein Popup aufgeht (ein Popup käme im selben Zeichnen) */
async function noPeek(page: Page) {
  await page.waitForTimeout(400);
  await expect(peek(page)).toHaveCount(0);
}

async function board(page: Page) {
  await page.goto("#/project/p-sonnenhain/tasks");
  const card = page.locator(".tk-card[data-task-id]").nth(1);
  await expect(card).toBeVisible({ timeout: 60_000 });
  return card;
}

async function table(page: Page) {
  await page.goto("#/project/p-sonnenhain/tasks");
  await expect(page.locator(".tk-card[data-task-id]").first()).toBeVisible({ timeout: 60_000 });
  await page.getByRole("radio", { name: "Tabelle" }).click();
  const row = page.locator("tr[data-task-id]").nth(1);
  await expect(row).toBeVisible();
  return row;
}

const taskOf = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const { getState } = await window.__bergworkMod("store/store");
    const t = getState().tasks.find((x) => x.id === id)!;
    return { assigneeIds: [...t.assigneeIds], color: t.color, due: t.due ?? null, bucketId: t.bucketId };
  }, id);

const idOf = async (el: Locator) => (await el.getAttribute("data-task-id"))!;

test("Karte: Zuweisen im Kontextmenü weist zu und öffnet die Aufgabe nicht", async ({ page }) => {
  const card = await board(page);
  const id = await idOf(card);
  const before = await taskOf(page, id);
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Zuweisen", exact: true }).hover();
  const sub = page.locator(".ui-menu").last();
  const free = sub.locator(".ui-menu-item[aria-checked='false']").first();
  await expect(free).toBeVisible();
  await free.click();
  await expect.poll(async () => (await taskOf(page, id)).assigneeIds.length).toBe(before.assigneeIds.length + 1);
  await noPeek(page);
});

test("Karte: Farbe über „…“ und die Chips Zuständig/Fällig/Farbe öffnen die Aufgabe nicht", async ({ page }) => {
  const card = await board(page);
  const id = await idOf(card);
  await card.locator(".tk-card-more").click();
  await page.getByRole("menuitem", { name: "Farbe", exact: true }).hover();
  await page.locator(".ui-menu .ui-menu-item", { hasText: /^Grün$/ }).click();
  await expect.poll(async () => (await taskOf(page, id)).color).toBe("green");
  await noPeek(page);

  const before = await taskOf(page, id);
  await card.locator(".tk-people").click();
  await page.locator(".tk-popover .tk-pick-row[aria-pressed='false']").first().click();
  await expect.poll(async () => (await taskOf(page, id)).assigneeIds.length).toBe(before.assigneeIds.length + 1);
  await noPeek(page);
  await page.keyboard.press("Escape");

  await card.locator(".tk-due").click();
  // ein Schnelldatum, das nicht schon gesetzt ist (an manchen Wochentagen ist die Vorgabe schon „Nächster Montag“)
  await page.locator(".tk-popover .tk-date-quick button:not(.is-on)").first().click();
  await expect.poll(async () => (await taskOf(page, id)).due).not.toBe(before.due);
  await noPeek(page);
});

test("Tabelle: Status, Zuständig, Fällig und Menü in der Zeile öffnen die Aufgabe nicht", async ({ page }) => {
  const id = await idOf(await table(page));
  const before = await taskOf(page, id);
  // nach Status-Wechsel wandert die Zeile in eine andere Gruppe: über die ID suchen
  const row = page.locator(`tr[data-task-id="${id}"]`);
  const cells = row.locator(":scope > td");

  await cells.nth(1).locator("button").click();
  // Status: Einfachauswahl, nur der gewählte trägt aria-checked
  await page.locator(".ui-menu .ui-menu-item:not([aria-checked='true'])").first().click();
  await expect.poll(async () => (await taskOf(page, id)).bucketId).not.toBe(before.bucketId);
  await noPeek(page);

  await cells.nth(2).locator("button").click();
  await page.locator(".tk-popover .tk-pick-row[aria-pressed='false']").first().click();
  await expect.poll(async () => (await taskOf(page, id)).assigneeIds.length).toBe(before.assigneeIds.length + 1);
  await noPeek(page);
  await page.keyboard.press("Escape");

  await cells.nth(3).locator("button").click();
  // ein Schnelldatum, das nicht schon gesetzt ist (an manchen Wochentagen ist die Vorgabe schon „Nächster Montag“)
  await page.locator(".tk-popover .tk-date-quick button:not(.is-on)").first().click();
  await expect.poll(async () => (await taskOf(page, id)).due).not.toBe(before.due);
  await noPeek(page);

  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Zuweisen", exact: true }).hover();
  await page.locator(".ui-menu").last().locator(".ui-menu-item[aria-checked='false']").first().click();
  await expect.poll(async () => (await taskOf(page, id)).assigneeIds.length).toBe(before.assigneeIds.length + 2);
  await noPeek(page);
});

test("Schnell anlegen in Spalte und Tabelle öffnet die neue Aufgabe nicht", async ({ page }) => {
  await board(page);
  await page.locator(".tk-col-add").first().click();
  await page.keyboard.type("Schnell im Board");
  await page.keyboard.press("Enter");
  await expect(page.locator(".tk-card", { hasText: "Schnell im Board" })).toBeVisible();
  await noPeek(page);
  await page.keyboard.press("Escape");

  await page.getByRole("radio", { name: "Tabelle" }).click();
  await page.locator(".tk-new-btn").first().click();
  await page.keyboard.type("Schnell in der Tabelle");
  await page.keyboard.press("Enter");
  await expect(page.locator("tr[data-task-id]", { has: page.locator("input[value='Schnell in der Tabelle']") })).toHaveCount(1);
  await noPeek(page);
});

test("Ziehen einer Karte in eine andere Spalte öffnet nichts", async ({ page }) => {
  const card = await board(page);
  const id = await idOf(card);
  const before = await taskOf(page, id);
  const target = page.locator("[data-col-id]").nth(3);
  const b = (await card.boundingBox())!;
  const t = (await target.boundingBox())!;
  // am linken Rand der Karte greifen (nicht auf Haken, Titel oder Knöpfe)
  await page.mouse.move(b.x + 5, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 15, b.y + b.height / 2 + 8, { steps: 3 });
  await page.mouse.move(t.x + t.width / 2, t.y + 80, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await taskOf(page, id)).bucketId).not.toBe(before.bucketId);
  await noPeek(page);
});

test("Klickfläche: Klick auf den Titel öffnet die Aufgabe – in Karte und Zeile", async ({ page }) => {
  const card = await board(page);
  await clickAt(page, card.locator(".tk-card-title"));
  await expect(peek(page)).toBeVisible();
  expect(await page.evaluate(() => !!document.activeElement?.closest(".tk-card .tk-card-title"))).toBe(false);
  await page.keyboard.press("Escape");
  await expect(peek(page)).toHaveCount(0);

  const row = await table(page);
  await clickAt(page, row.locator(".tk-td-title-in .app-inline-text"));
  await expect(peek(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(peek(page)).toHaveCount(0);
  // ganze Zeile: auch rechts neben dem Titeltext (bis an die Zeilenknöpfe, „…“ öffnet sein Menü)
  await row.hover();
  const box = (await row.locator(".tk-row-actions").boundingBox())!;
  await page.mouse.click(box.x - 12, box.y + box.height / 2);
  await expect(peek(page)).toBeVisible();
});

test("Umbenennen bleibt: F2 und „Umbenennen“ im Kontextmenü bearbeiten den Titel in der Zeile", async ({ page }) => {
  const card = await board(page);
  const id = await idOf(card);
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Umbenennen/ }).click();
  const field = card.locator(".tk-card-title");
  await expect(field).toBeFocused();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("Neu benannt");
  // mehrzeiliger Kartentitel: Verlassen des Felds speichert
  await page.keyboard.press("Tab");
  await expect.poll(() => page.evaluate(async (id) => (await window.__bergworkMod("store/store")).getState().tasks.find((t) => t.id === id)!.title, id)).toBe("Neu benannt");
  await noPeek(page);

  const row = await table(page);
  await row.focus();
  await page.keyboard.press("F2");
  await expect(row.locator(".tk-td-title-in .app-inline-text")).toBeFocused();
  await noPeek(page);
});

test("Kalender: Speichern eines neuen Termins schließt, statt ihn nochmal zu öffnen", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-24T08:00:00+01:00"));
  await page.goto("#/personal/calendar");
  await page.locator(".cal-grid").waitFor({ timeout: 60_000 });
  await page.keyboard.press("w");
  const lane = page.locator('.cal-lane[data-day="2026-11-24"]');
  const box = (await lane.boundingBox())!;
  const y = (h: number) => box.y + (h / 24) * box.height + 4;
  const x = box.x + box.width / 2;
  await page.mouse.move(x, y(15));
  await page.mouse.down();
  await page.mouse.move(x + 4, y(15) + 6, { steps: 3 });
  await page.mouse.move(x, y(16), { steps: 10 });
  await page.mouse.up();
  const draft = page.locator(".cal-detail");
  await draft.getByLabel("Titel").fill("Baubesprechung");
  await draft.getByLabel("Titel").press("Enter");
  await expect(lane.locator(".cal-block", { hasText: "Baubesprechung" })).toBeVisible();
  await noPeek(page);
  await expect(page.locator(".app-toast", { hasText: "Termin angelegt" })).toBeVisible();
  // Verschieben im Raster öffnet ebenfalls nichts
  const block = lane.locator(".cal-block", { hasText: "Baubesprechung" });
  const b = (await block.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + 8, { steps: 3 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + box.height / 24, { steps: 10 });
  await page.mouse.up();
  await noPeek(page);
  // ausdrücklich öffnen: Klick auf den Termin
  await block.click();
  await expect(peek(page)).toBeVisible();
});
