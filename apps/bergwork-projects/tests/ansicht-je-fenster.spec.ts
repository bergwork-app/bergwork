// Rückmeldung 24.11.2026: eine geänderte Sortierung in einem Fenster ändert auch das andere Fenster; verwandte Fehler
// suchen (src/ui/ansicht.ts). Zwei Fenster derselben App (zwei Seiten im
// selben Browserkontext: gemeinsamer localStorage, storage-Ereignisse wie zwischen Haupt- und Projektfenster):
// Ändern in A lässt B, wie es ist – auch wenn B danach neu zeichnet (anderer Reiter und zurück). Ein neues Fenster
// bekommt den Stand des zuletzt geänderten.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

/** erste Ansicht gezeichnet (App.tsx `bw:first-view`: Modul der Ansicht geladen, Inhalt da) */
const firstView = (p: Page) => p.waitForFunction(() => performance.getEntriesByName("bw:first-view").length > 0, undefined, { timeout: 20_000 });

async function twoWindows(page: Page, context: BrowserContext, hash: string): Promise<[Page, Page]> {
  await page.goto(hash);
  const b = await context.newPage();
  await b.goto(hash);
  // Jede Seite lädt die Module ihrer Ansicht selbst vom Dev-Server (ein neuer Browserkontext, ~850 Module): unter Last
  // auf Oracle war der Dateibereich nach 5 s noch nicht gezeichnet, ohne Fehler (Trace 46d8ae28c/1f02f75e6: Module der
  // Dateiansicht kamen bis 5,6 s nach dem Laden). Vergleicht wird erst, wenn beide Seiten ihre Ansicht zeigen.
  await Promise.all([firstView(page), firstView(b)]);
  return [page, b];
}

/** B zeichnet neu: anderer Reiter und zurück (liest dabei alles Gemerkte erneut) */
async function revisit(p: Page, away: string, back: string) {
  await p.locator(".tabs").getByRole("tab", { name: away, exact: true }).click();
  await p.waitForTimeout(150);
  await p.locator(".tabs").getByRole("tab", { name: back, exact: true }).click();
}

const radio = (p: Page, group: string, name: string) => p.getByRole("radiogroup", { name: group }).first().getByRole("radio", { name, exact: true });


test("Dateien: Sortierung in A ändert B nicht; neues Fenster bekommt die zuletzt geänderte", { tag: "@critical" }, async ({ page, context }) => {
  const [a, b] = await twoWindows(page, context, "#/project/p-sonnenhain/files");
  const nameA = a.locator(".fx-head [role=columnheader]", { hasText: "Name" });
  const nameB = b.locator(".fx-head [role=columnheader]", { hasText: "Name" });
  await expect(nameA).toHaveAttribute("aria-sort", "ascending");
  await expect(nameB).toHaveAttribute("aria-sort", "ascending");
  await nameA.click();
  await expect(nameA).toHaveAttribute("aria-sort", "descending");
  await b.waitForTimeout(400);
  await expect(nameB).toHaveAttribute("aria-sort", "ascending");
  await revisit(b, "Mail", "Dateien");
  await expect(nameB).toHaveAttribute("aria-sort", "ascending");
  // B sortiert nach Größe: A bleibt bei Name absteigend
  await b.locator(".fx-head [role=columnheader]", { hasText: "Größe" }).click();
  await expect(b.locator(".fx-head [role=columnheader]", { hasText: "Größe" })).toHaveAttribute("aria-sort", /ascending|descending/);
  await a.waitForTimeout(400);
  await expect(nameA).toHaveAttribute("aria-sort", "descending");
  // neues Fenster: der zuletzt geänderte Stand (B: Größe)
  const c = await context.newPage();
  await c.goto("#/project/p-sonnenhain/files");
  await expect(c.locator(".fx-head [role=columnheader]", { hasText: "Größe" })).toHaveAttribute("aria-sort", /ascending|descending/);
});

test("Dateien: Ansicht (Kacheln) und Breite des Navigationsbereichs je Fenster", async ({ page, context }) => {
  const [a, b] = await twoWindows(page, context, "#/project/p-sonnenhain/files");
  await expect(b.locator(".fx-details")).toBeVisible();
  // Ansicht über „Weitere Aktionen“ (ruhige Werkzeugleiste zeigt den Umschalter nicht)
  await a.getByRole("button", { name: "Weitere Aktionen" }).first().click();
  await a.getByRole("menuitem", { name: "Ansicht" }).click();
  await a.locator(".ui-menu [role^=menuitem]", { hasText: "Kacheln" }).first().click();
  await expect(a.locator(".fx-tiles")).toBeVisible();
  const dividerA = a.getByRole("separator", { name: "Navigationsbereich" });
  const dividerB = b.getByRole("separator", { name: "Navigationsbereich" });
  const width = await dividerB.getAttribute("aria-valuenow");
  await dividerA.focus();
  await a.keyboard.press("ArrowRight");
  await a.keyboard.press("ArrowRight");
  await expect(dividerA).not.toHaveAttribute("aria-valuenow", width ?? "");
  await b.waitForTimeout(400);
  await revisit(b, "Mail", "Dateien");
  await expect(b.locator(".fx-details")).toBeVisible();
  await expect(b.locator(".fx-tiles")).toHaveCount(0);
  await expect(dividerB).toHaveAttribute("aria-valuenow", width ?? "");
});

test("Dateien: „wo war ich“ – Ordner in A lenkt B beim Reiterwechsel nicht um", async ({ page, context }) => {
  const [a, b] = await twoWindows(page, context, "#/project/p-sonnenhain/files");
  const hashOf = (p: Page) => p.evaluate(() => decodeURIComponent(location.hash));
  await b.locator(".fx-item[data-kind=folder]").first().waitFor();
  // B war in Dateien (Wurzel) und wechselt zu Mail
  await b.locator(".tabs").getByRole("tab", { name: "Mail" }).click();
  await expect.poll(() => hashOf(b)).toMatch(/\/mail/);
  // A geht in einen Ordner
  const folder = a.locator(".fx-item[data-kind=folder]").first();
  await folder.dblclick();
  await expect.poll(() => hashOf(a)).toMatch(/files\?item=/);
  await b.waitForTimeout(500);
  // B zurück zu Dateien: dort, wo B war (Wurzel), nicht im Ordner von A
  await b.locator(".tabs").getByRole("tab", { name: "Dateien" }).click();
  await expect.poll(() => hashOf(b)).toBe("#/project/p-sonnenhain/files");
});

test("Aufgaben: Board/Tabelle je Fenster", async ({ page, context }) => {
  const [a, b] = await twoWindows(page, context, "#/project/p-sonnenhain/tasks");
  const before = (await radio(b, "Ansicht", "Board").getAttribute("aria-checked")) === "true" ? "Board" : "Tabelle";
  const other = before === "Board" ? "Tabelle" : "Board";
  await radio(a, "Ansicht", other).click();
  await expect(radio(a, "Ansicht", other)).toHaveAttribute("aria-checked", "true");
  await b.waitForTimeout(400);
  await revisit(b, "Dateien", "Aufgaben");
  await expect(radio(b, "Ansicht", before)).toHaveAttribute("aria-checked", "true");
});

test("Kalender: Ansicht je Fenster", async ({ page, context }) => {
  const [a, b] = await twoWindows(page, context, "#/project/p-sonnenhain/calendar");
  // ruhige Werkzeugleiste: Knopf mit der Ansicht, Menü mit Tag/Woche/Monat/Agenda
  const viewBtn = (p: Page, name: string) => p.locator(".cal-view").getByRole("button", { name, exact: true }).first();
  // der Kalender wird nachgeladen (kalter Dev-Server unter Last: mehr als 5 s)
  await expect(viewBtn(a, "Woche")).toBeVisible({ timeout: 20_000 });
  await expect(viewBtn(b, "Woche")).toBeVisible({ timeout: 20_000 });
  await viewBtn(a, "Woche").click();
  await a.locator(".ui-menu [role^=menuitem]", { hasText: "Monat" }).first().click();
  await expect(viewBtn(a, "Monat")).toBeVisible();
  await b.waitForTimeout(400);
  await revisit(b, "Dateien", "Kalender");
  await expect(viewBtn(b, "Woche")).toBeVisible({ timeout: 20_000 });
});

test("Mail: gewählter Ordner je Fenster", async ({ page, context }) => {
  const [a, b] = await twoWindows(page, context, "#/personal/mail");
  const selectedB = b.locator(".ml-folder.is-selected");
  await selectedB.waitFor();
  const before = (await selectedB.textContent())!;
  await a.locator(".ml-folder:not(.is-selected)").nth(1).click();
  await expect(a.locator(".ml-folder.is-selected")).not.toHaveText(before);
  await a.waitForTimeout(500);
  await revisit(b, "Dateien", "Mail");
  await expect(b.locator(".ml-folder.is-selected")).toHaveText(before);
});

test("Projektleiste: Meine/Alle und aufgeklappte Gruppen je Fenster", async ({ page, context }) => {
  const [a, b] = await twoWindows(page, context, "#/personal/mail");
  const filterA = a.locator(".list-filter [role=radio]");
  const filterB = b.locator(".list-filter [role=radio]");
  await filterB.first().waitFor();
  const onB = await filterB.evaluateAll((els) => els.findIndex((e) => e.getAttribute("aria-checked") === "true"));
  await filterA.nth(onB === 0 ? 1 : 0).click();
  await expect(filterA.nth(onB === 0 ? 1 : 0)).toHaveAttribute("aria-checked", "true");
  await b.waitForTimeout(400);
  await expect(filterB.nth(onB)).toHaveAttribute("aria-checked", "true");
  // Gruppe in A aufklappen: B bleibt zu, auch nach Neuzeichnen
  await filterA.nth(onB).click();
  const closedB = b.locator('.sidebar-list .app-group-head button[aria-expanded="false"]').first();
  test.skip((await closedB.count()) === 0, "keine zugeklappte Gruppe im Beispiel");
  const label = (await closedB.textContent())!.trim();
  await a.locator(".sidebar-list .app-group-head button", { hasText: label }).click();
  await expect(a.locator(".sidebar-list .app-group-head button", { hasText: label })).toHaveAttribute("aria-expanded", "true");
  await b.waitForTimeout(400);
  await revisit(b, "Dateien", "Mail");
  await expect(b.locator(".sidebar-list .app-group-head button", { hasText: label })).toHaveAttribute("aria-expanded", "false");
});
