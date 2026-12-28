// #298 Aufgabe in eigenem Fenster (Rückmeldung 03.12.2026: eine angeklickte Aufgabe in einem eigenen Fenster zeigen,
// dessen Größe sich ändern lässt). Die Desktop-App öffnet `index.html?objekt=task:<id>` als eigenes Fenster
// (src-tauri/src/fenster.rs); die Web-Vorschau zeigt unter derselben Adresse dieselbe Ansicht – hier geprüft: Inhalt
// füllt das Fenster in jeder Größe, Strg W schließt, Esc schließt erst ohne offene Eingabe, gelöschte Aufgabe schließt.
// Browser bzw. Testmodus öffnen die Aufgabe weiter als Popup (Rückfall, unten).
import { expect, test, type Page } from "@playwright/test";

test.setTimeout(90_000);

async function firstTask(page: Page) {
  await page.goto("#/project/p-sonnenhain/tasks");
  await expect(page.locator(".tk-card[data-task-id]").first()).toBeVisible({ timeout: 60_000 });
  return page.evaluate(async () => {
    const { getState, persistNow } = await window.__bergworkMod("store/store");
    const t = getState().tasks.find((x) => x.projectId === "p-sonnenhain" && !x.deleted && x.notes)!;
    // Web-Vorschau: Beispieldaten bekommen beim Laden neue IDs, bis der Stand gespeichert ist (Desktop: das Fenster
    // liest den Stand des Hauptfensters) – speichern, damit die neue Seite dieselbe Aufgabe findet
    await persistNow();
    return { id: t.id, title: t.title };
  });
}

/** Fenster der Web-Vorschau: `window.close()` mitschreiben (ein per Adresse geöffneter Tab ließe sich nicht schließen) */
async function openItemWindow(page: Page, id: string, size = { width: 780, height: 820 }) {
  await page.setViewportSize(size);
  await page.addInitScript(() => {
    (window as unknown as { __closed: number }).__closed = 0;
    window.close = () => void ((window as unknown as { __closed: number }).__closed += 1);
  });
  await page.goto(`?objekt=task:${encodeURIComponent(id)}#/`);
  await expect(page.locator(".item-window .tk-peek")).toBeVisible({ timeout: 60_000 });
}
const closed = (page: Page) => page.evaluate(() => (window as unknown as { __closed: number }).__closed);

test("Aufgabenfenster: nur die Aufgabe, füllt das Fenster – groß und klein ohne seitliches Scrollen", async ({ page }) => {
  const t = await firstTask(page);
  await openItemWindow(page, t.id);
  // keine Hülle: keine Seitenleiste, keine Reiter, kein Popup
  await expect(page.locator(".sidebar-slot, .page-header, .app-cpeek")).toHaveCount(0);
  await expect(page.locator(".item-window .tk-peek textarea").first()).toHaveValue(t.title);
  for (const size of [{ width: 480, height: 360 }, { width: 780, height: 820 }, { width: 1600, height: 1000 }]) {
    await page.setViewportSize(size);
    const peek = (await page.locator(".item-window .tk-peek").boundingBox())!;
    expect(Math.round(peek.width)).toBe(size.width);
    expect(Math.round(peek.height)).toBe(size.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `${test.info().outputDir}/aufgabenfenster-${size.width}.png` });
  }
});

test("Aufgabenfenster: Strg W schließt; Esc verwirft zuerst die Eingabe im Feld, dann schließt es", async ({ page }) => {
  const t = await firstTask(page);
  await openItemWindow(page, t.id);
  const title = page.locator(".item-window .tk-peek textarea").first();
  await title.click();
  await page.keyboard.type(" geändert");
  await page.keyboard.press("Escape");
  expect(await closed(page)).toBe(0);
  await expect(title).toHaveValue(t.title);
  await page.keyboard.press("Escape");
  expect(await closed(page)).toBe(1);
  await page.keyboard.press("Control+w");
  expect(await closed(page)).toBe(2);
});

test("Aufgabenfenster: Menü offen – Esc schließt erst das Menü", async ({ page }) => {
  const t = await firstTask(page);
  await openItemWindow(page, t.id);
  await page.getByRole("button", { name: "Aufgabenmenü" }).click();
  await expect(page.locator(".ui-menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ui-menu")).toHaveCount(0);
  expect(await closed(page)).toBe(0);
});

test("Aufgabenfenster: gelöschte Aufgabe schließt das Fenster", async ({ page }) => {
  const t = await firstTask(page);
  await openItemWindow(page, t.id);
  await page.evaluate(async (id) => {
    const { mutate } = await window.__bergworkMod("store/store");
    const { deleteTask } = await window.__bergworkMod("domain/tasks");
    mutate("Löschen", (d) => void deleteTask(d, id));
  }, t.id);
  await expect.poll(() => closed(page)).toBe(1);
});

test("Terminfenster: Termin füllt das Fenster, Kopf mit Art, Strg W schließt", async ({ page }) => {
  await page.goto("#/personal/calendar");
  await page.locator(".cal-grid").waitFor({ timeout: 60_000 });
  const ev = await page.evaluate(async () => {
    const { getState, persistNow } = await window.__bergworkMod("store/store");
    const e = getState().events.find((x) => !x.deleted && x.title)!;
    await persistNow();
    return { id: e.id, title: e.title };
  });
  await page.setViewportSize({ width: 640, height: 720 });
  await page.addInitScript(() => {
    (window as unknown as { __closed: number }).__closed = 0;
    window.close = () => void ((window as unknown as { __closed: number }).__closed += 1);
  });
  await page.goto(`?objekt=event:${encodeURIComponent(ev.id)}#/`);
  const detail = page.locator(".item-window .cal-detail");
  await expect(detail).toBeVisible({ timeout: 60_000 });
  await expect(detail.getByLabel("Titel")).toHaveValue(ev.title);
  const box = (await detail.boundingBox())!;
  expect(Math.round(box.width)).toBe(640);
  await page.screenshot({ path: `${test.info().outputDir}/terminfenster-640.png` });
  await page.keyboard.press("Control+w");
  expect(await closed(page)).toBe(1);
});

test("Browser: Klick auf eine Aufgabe öffnet weiter das Popup (kein eigenes Fenster ohne Desktop-App)", async ({ page }) => {
  await firstTask(page);
  const popups: string[] = [];
  page.on("popup", (p) => popups.push(p.url()));
  await page.locator(".tk-card[data-task-id]").first().click();
  await expect(page.locator(".app-cpeek .tk-peek")).toBeVisible();
  expect(popups).toEqual([]);
});
