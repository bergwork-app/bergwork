// Mehrfachauswahl wie Explorer/Outlook in jeder Liste (Rückmeldung 23.11.2026: Grundlegendes wie Mehrfachauswahl mit
// Strg und Umschalt). Echte Klicks mit Modifikatoren; Baustein src/ui/selection.ts, Regeln docs/INTERAKTION.md §9.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

/** Wartet, bis die Vorschauspalte nach der Doppelklick-Zeit erschienen ist (bei zu wenig Platz bleibt sie weg). */
const settled = async (page: Page) => {
  await page.locator(".fx-peek-pane").waitFor({ timeout: 3_000 }).catch(() => undefined);
};

const selectedIn = (rows: Locator) => rows.filter({ has: rows.page().locator(":scope.is-selected, :scope[aria-selected='true']") });
const isSel = async (row: Locator) => (await row.getAttribute("aria-selected")) === "true" || ((await row.getAttribute("class")) ?? "").includes("is-selected");
async function selectedIndexes(rows: Locator): Promise<number[]> {
  const n = await rows.count();
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) if (await isSel(rows.nth(i))) out.push(i);
  return out;
}

test.describe("Dateien", () => {
  const open = async (page: Page) => {
    await page.goto("#/project/p-sonnenhain/files");
    await page.locator(".fx-item").nth(5).waitFor();
    return page.locator(".fx-item");
  };

  test("Klick, Strg-Klick, Umschalt-Klick, Strg+Umschalt-Klick", async ({ page }) => {
    const rows = await open(page);
    await rows.nth(0).click();
    await rows.nth(2).click({ modifiers: ["Control"] });
    expect(await selectedIndexes(rows)).toEqual([0, 2]);
    await rows.nth(0).click({ modifiers: ["Control"] });
    expect(await selectedIndexes(rows)).toEqual([2]);
    // Bereich vom Anker (zuletzt Strg-geklickte Zeile 0)
    await rows.nth(3).click({ modifiers: ["Shift"] });
    expect(await selectedIndexes(rows)).toEqual([0, 1, 2, 3]);
    await rows.nth(1).click();
    await rows.nth(2).click({ modifiers: ["Shift"] });
    expect(await selectedIndexes(rows)).toEqual([1, 2]);
    // Strg+Umschalt: Bereich hinzufügen (Anker 1)
    await rows.nth(5).click({ modifiers: ["Control"] });
    await rows.nth(7).click({ modifiers: ["Control", "Shift"] });
    expect(await selectedIndexes(rows)).toEqual([1, 2, 5, 6, 7]);
  });

  test("Tastatur: Strg A, Umschalt+Pfeile, Strg+Pfeil und Strg+Leertaste, Esc", async ({ page }) => {
    const rows = await open(page);
    await rows.nth(1).click();
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    expect(await selectedIndexes(rows)).toEqual([1, 2, 3]);
    await page.keyboard.press("Control+ArrowDown");
    await page.keyboard.press("Control+ArrowDown");
    await page.keyboard.press("Control+Space");
    expect(await selectedIndexes(rows)).toEqual([1, 2, 3, 5]);
    await page.keyboard.press("Escape");
    expect(await selectedIndexes(rows)).toEqual([]);
    await rows.nth(0).click();
    await page.keyboard.press("Control+a");
    expect((await selectedIndexes(rows)).length).toBe(await rows.count());
  });

  test("Klick ins Leere hebt auf, Rahmen aufziehen wählt, Rechtsklick wirkt auf alle", async ({ page }) => {
    await open(page);
    await page.locator(".fx-tree-row").filter({ hasText: "07_Bilder" }).first().click();
    const rows = page.locator('.fx-item[data-kind="file"]');
    await rows.nth(2).waitFor();
    await rows.nth(0).click();
    await rows.nth(1).click({ modifiers: ["Shift"] });
    // Die Vorschauspalte erscheint absichtlich erst nach der Doppelklick-Zeit (450 ms, FilesView) und macht die Liste
    // schmaler. Vorher gemessen, traf der Klick „unten rechts“ unter Last die eben erschienene Vorschau statt den
    // Leerraum (rot auf Oracle und Laptop, 24.11.). Erst messen, wenn die Spalte steht.
    await settled(page);
    const body = (await page.locator(".fx-body").boundingBox())!;
    await page.mouse.click(body.x + body.width - 20, body.y + body.height - 8);
    await expect.poll(() => selectedIndexes(rows)).toEqual([]);
    // Rahmen von unten rechts (Leerraum) nach oben über die letzten Zeilen
    const last = (await rows.last().boundingBox())!;
    await page.mouse.move(body.x + body.width - 20, body.y + body.height - 8);
    await page.mouse.down();
    await page.mouse.move(last.x + last.width / 2, last.y - 40, { steps: 6 });
    await page.mouse.up();
    expect((await selectedIndexes(rows)).length).toBeGreaterThanOrEqual(2);
    // Rechtsklick auf eine der ausgewählten Zeilen: Menü für alle (Öffnen ist gesperrt, Löschen nimmt alle)
    const n = (await selectedIndexes(rows)).length;
    const before = await rows.count();
    await rows.last().click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: /Öffnen/ }).first()).toBeDisabled();
    await page.getByRole("menuitem", { name: /Papierkorb|Löschen/ }).first().click();
    await expect(rows).toHaveCount(before - n);
  });

  test("Ziehen nimmt die ganze Auswahl mit", async ({ page }) => {
    await open(page);
    await page.locator(".fx-tree-row").filter({ hasText: "07_Bilder" }).first().click();
    const files = page.locator('.fx-item[data-kind="file"]');
    await files.nth(2).waitFor();
    await files.nth(0).click();
    await files.nth(2).click({ modifiers: ["Control"] });
    const dt = await page.evaluateHandle(() => new DataTransfer());
    await files.nth(2).dispatchEvent("dragstart", { dataTransfer: dt });
    const carried = await dt.evaluate((d) => d.getData("text/plain").split("\n").length);
    expect(carried).toBe(2);
    await expect(page.locator(".fx-item.is-drag-source")).toHaveCount(2);
    await files.nth(2).dispatchEvent("dragend", { dataTransfer: dt });
  });

  test("Papierkorb und Suchtreffer: dieselbe Auswahl", async ({ page }) => {
    const rows = await open(page);
    await rows.nth(0).click();
    await page.keyboard.press("Control+f");
    await page.keyboard.type("e");
    const hits = page.locator(".fx-item");
    await hits.nth(2).waitFor();
    await hits.nth(0).click();
    await hits.nth(2).click({ modifiers: ["Shift"] });
    expect(await selectedIndexes(hits)).toEqual([0, 1, 2]);
    // drei Dateien in den Papierkorb, dort Strg/Umschalt
    await page.goto("#/project/p-sonnenhain/files");
    await page.locator(".fx-tree-row").filter({ hasText: "07_Bilder" }).first().click();
    const files = page.locator('.fx-item[data-kind="file"]');
    await files.nth(2).waitFor();
    await files.nth(0).click();
    await files.nth(2).click({ modifiers: ["Shift"] });
    await page.keyboard.press("Delete");
    await page.locator(".fx-tree-row").filter({ hasText: "Papierkorb" }).first().click();
    const trash = page.locator(".fx-item");
    await trash.nth(2).waitFor();
    await trash.nth(0).click();
    await trash.nth(2).click({ modifiers: ["Control"] });
    expect(await selectedIndexes(trash)).toEqual([0, 2]);
    await trash.nth(1).click({ modifiers: ["Control", "Shift"] });
    expect(await selectedIndexes(trash)).toEqual([0, 1, 2]);
  });
});

test.describe("Mail", () => {
  const open = async (page: Page) => {
    await page.goto("#/personal/mail");
    const rows = page.locator(".ml-row");
    await rows.nth(4).waitFor();
    return rows;
  };

  test("Strg-, Umschalt-, Strg+Umschalt-Klick, Strg A, Umschalt+Pfeil, Esc", async ({ page }) => {
    const rows = await open(page);
    await rows.nth(0).click();
    await rows.nth(2).click({ modifiers: ["Control"] });
    expect(await selectedIndexes(rows)).toEqual([0, 2]);
    await expect(page.locator(".ml-bulk")).toBeVisible();
    // Umschalt: Bereich vom Anker (2) ersetzt die Auswahl
    await rows.nth(4).click({ modifiers: ["Shift"] });
    expect(await selectedIndexes(rows)).toEqual([2, 3, 4]);
    await rows.nth(0).click({ modifiers: ["Control", "Shift"] });
    expect(await selectedIndexes(rows)).toEqual([0, 1, 2, 3, 4]);
    await page.keyboard.press("Escape");
    await expect(page.locator(".ml-bulk")).toHaveCount(0);
    await rows.nth(1).click();
    await page.keyboard.press("Shift+ArrowDown");
    expect(await selectedIndexes(rows)).toEqual([1, 2]);
    await page.keyboard.press("Control+a");
    expect((await selectedIndexes(rows)).length).toBe(await rows.count());
  });

  test("Rechtsklick auf die Auswahl wirkt auf alle", async ({ page }) => {
    const rows = await open(page);
    const n = await rows.count();
    await rows.nth(0).click();
    await rows.nth(1).click({ modifiers: ["Shift"] });
    await rows.nth(1).click({ button: "right" });
    await page.getByRole("menuitem", { name: /Archivieren/ }).first().click();
    await expect(rows).toHaveCount(n - 2);
  });

  test("Ziehen nimmt alle ausgewählten Konversationen mit", async ({ page }) => {
    const rows = await open(page);
    await rows.nth(0).click();
    await rows.nth(2).click({ modifiers: ["Control"] });
    const dt = await page.evaluateHandle(() => new DataTransfer());
    await rows.nth(2).dispatchEvent("dragstart", { dataTransfer: dt });
    const carried = await dt.evaluate((d) => d.getData("text/plain").split("\n").length);
    await rows.nth(2).dispatchEvent("dragend", { dataTransfer: dt });
    expect(carried).toBe(2);
  });
});

test.describe("Aufgaben", () => {
  const openBoard = async (page: Page) => {
    await page.goto("#/project/p-sonnenhain/tasks");
    const cards = page.locator(".tk-card[data-task-id]:not(.is-ghost)");
    await cards.nth(3).waitFor();
    return cards;
  };

  test("Board: Strg-Klick wählt statt zu öffnen, Umschalt-Klick Bereich, Strg A, Esc, Klick ins Leere", async ({ page }) => {
    const cards = await openBoard(page);
    // Klick (öffnet) setzt den Anker, Esc schließt
    await cards.nth(0).locator(".tk-card-top").click({ position: { x: 2, y: 2 } });
    await expect(page.locator(".app-cpeek")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator(".app-cpeek")).toHaveCount(0);
    await cards.nth(1).click({ modifiers: ["Control"], position: { x: 4, y: 4 } });
    await cards.nth(3).click({ modifiers: ["Control"], position: { x: 4, y: 4 } });
    await expect(page.locator(".app-cpeek")).toHaveCount(0);
    expect(await selectedIndexes(cards)).toEqual([1, 3]);
    await cards.nth(2).click({ modifiers: ["Shift"], position: { x: 4, y: 4 } });
    expect(await selectedIndexes(cards)).toEqual([2, 3]);
    await cards.nth(0).click({ modifiers: ["Control", "Shift"], position: { x: 4, y: 4 } });
    expect(await selectedIndexes(cards)).toEqual([0, 1, 2, 3]);
    await page.keyboard.press("Escape");
    expect(await selectedIndexes(cards)).toEqual([]);
    await page.locator(".tk-board").click({ position: { x: 4, y: 4 } });
    await page.keyboard.press("Control+a");
    expect((await selectedIndexes(cards)).length).toBe(await cards.count());
    const box = (await page.locator(".tk-board").boundingBox())!;
    await page.mouse.click(box.x + box.width - 10, box.y + box.height - 10);
    expect(await selectedIndexes(cards)).toEqual([]);
  });

  test("Rechtsklick auf die Auswahl wirkt auf alle (Löschen mit Rückgängig)", async ({ page }) => {
    const cards = await openBoard(page);
    const n = await cards.count();
    await cards.nth(0).click({ modifiers: ["Control"], position: { x: 4, y: 4 } });
    await cards.nth(1).click({ modifiers: ["Control"], position: { x: 4, y: 4 } });
    await cards.nth(1).click({ button: "right", position: { x: 4, y: 4 } });
    await page.getByRole("menuitem", { name: "Löschen" }).click();
    await expect(cards).toHaveCount(n - 2);
    await page.getByRole("button", { name: "Rückgängig" }).first().click();
    await expect(cards).toHaveCount(n);
  });

  test("Tabelle: Strg-, Umschalt-Klick und Ziehen nimmt alle mit", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/tasks");
    await page.getByRole("radio", { name: /Tabelle/ }).first().click();
    const rows = page.locator("tr[data-task-id]");
    await rows.nth(3).waitFor();
    await rows.nth(0).click({ modifiers: ["Control"], position: { x: 4, y: 4 } });
    await rows.nth(2).click({ modifiers: ["Shift"], position: { x: 4, y: 4 } });
    expect(await selectedIndexes(rows)).toEqual([0, 1, 2]);
    await expect(page.locator(".app-cpeek")).toHaveCount(0);
  });
});

test.describe("Projekte und Kontakte", () => {
  test("Projekte: Strg-Klick wählt statt zu öffnen, Umschalt-Bereich, Rechtsklick archiviert alle", async ({ page }) => {
    await page.goto("#/company/projects");
    const rows = page.locator(".pv-table tbody tr[aria-selected], .pv-table tbody tr:has(.pv-name)");
    await rows.nth(3).waitFor();
    const url = page.url();
    await rows.nth(0).click({ modifiers: ["Control"] });
    await rows.nth(2).click({ modifiers: ["Shift"] });
    expect(page.url()).toBe(url);
    expect(await selectedIndexes(rows)).toEqual([0, 1, 2]);
    const n = await rows.count();
    await rows.nth(1).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Archivieren" }).click();
    await expect(rows).toHaveCount(n - 3);
    await page.getByRole("button", { name: "Rückgängig" }).first().click();
    await expect(rows).toHaveCount(n);
    await rows.nth(0).click({ modifiers: ["Control"] });
    await page.keyboard.press("Escape");
    expect(await selectedIndexes(rows)).toEqual([]);
  });

  test("Kontakte: Strg-/Umschalt-Klick, Umschalt+Pfeil, Rechtsklick „Mail schreiben“ an alle", async ({ page }) => {
    await page.goto("#/personal/contacts");
    const rows = page.locator(".ct-row[role=option]");
    await rows.nth(3).waitFor();
    await rows.nth(0).click();
    await rows.nth(2).click({ modifiers: ["Shift"] });
    expect(await selectedIndexes(rows)).toEqual([0, 1, 2]);
    await rows.nth(3).click({ modifiers: ["Control"] });
    expect(await selectedIndexes(rows)).toEqual([0, 1, 2, 3]);
    await page.keyboard.press("Escape");
    await rows.nth(1).click();
    await page.keyboard.press("Shift+ArrowDown");
    expect(await selectedIndexes(rows)).toEqual([1, 2]);
    await rows.nth(2).click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Mail schreiben" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Kopieren" })).toBeVisible();
    await page.keyboard.press("Escape");
  });
});

test("Mail-Anhänge: Strg-Klick wählt statt Vorschau, Rechtsklick und Ziehen nehmen alle", async ({ page }) => {
  await page.goto("#/personal/mail");
  const rows = page.locator(".ml-row");
  await rows.first().waitFor();
  const chips = page.locator(".ml-reader .ml-att");
  let found = false;
  for (let i = 0; i < Math.min(8, await rows.count()) && !found; i += 1) {
    await rows.nth(i).click();
    await page.waitForTimeout(150);
    found = (await chips.count()) >= 2;
  }
  test.skip(!found, "Keine Konversation mit zwei Anhängen in den Beispieldaten");
  await chips.nth(0).locator(".ml-att-main").click({ modifiers: ["Control"] });
  await chips.nth(1).locator(".ml-att-main").click({ modifiers: ["Shift"] });
  expect(await selectedIndexes(chips)).toEqual([0, 1]);
  await chips.nth(1).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /2 Anhänge speichern/ })).toBeVisible();
  await page.keyboard.press("Escape");
});

void selectedIn;
