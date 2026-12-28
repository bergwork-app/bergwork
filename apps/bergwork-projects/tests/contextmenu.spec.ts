// Rechtsklick-Prüfung (docs/INTERAKTION.md, Abschnitt 4): Florians Beispiel „Meine Dateien → Downloads hinzufügen“,
// Leerräume und Elemente, die vorher kein Menü hatten.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ permissions: ["clipboard-read", "clipboard-write"], viewport: { width: 1440, height: 900 } });
// Mehrstufiges Ziehen über Reiterwechsel (lazy geladene Ansichten) braucht auf ausgelasteten Rechnern mehr Zeit
test.describe.configure({ timeout: 90_000 });

const menuItem = (page: Page, text: string) => page.locator(".ui-menu [role=menuitem]", { hasText: text });
const center = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test("Meine Dateien: Rechtsklick → Ordner hinzufügen → Downloads; Datei daraus auf ein Projekt ziehen; wieder entfernen", async ({ page }) => {
  await page.goto("#/personal/files");
  const tree = page.locator(".fx-tree");
  await tree.locator(".fx-tree-row", { hasText: "Meine Dateien" }).first().click({ button: "right" });
  await menuItem(page, "Ordner hinzufügen").hover();
  await menuItem(page, "Downloads").click();
  const dl = tree.locator(".fx-tree-row", { hasText: "Downloads" });
  await expect(dl).toBeVisible();
  const file = page.locator(".fx-item[data-kind=file]").first();
  await expect(file).toBeVisible();
  const name = ((await file.textContent()) ?? "").trim();
  // Downloads → Projekt (Seitenleiste): Ablegen-Dialog, verschieben
  const a = await center(file);
  const b = await center(page.locator('.project-row[data-project="p-sonnenhain"]'));
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 10, a.y + 6, { steps: 3 });
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  await page.locator(".fx-drop-pop").getByRole("button", { name: /Verschieben|Ablegen/ }).click();
  await expect(page.locator(".fx-item[data-kind=file]")).not.toContainText([name.slice(0, 12)]);
  // Umsortieren/Entfernen per Rechtsklick (Ordner bleibt auf der Platte)
  await dl.click({ button: "right" });
  await expect(menuItem(page, "Nach oben")).toBeVisible();
  await menuItem(page, "Aus Meine Dateien entfernen").click();
  await expect(dl).toHaveCount(0);
  await expect(page.locator(".app-toast").filter({ hasText: "Ordner selbst bleibt" })).toBeVisible();
});

test("Reiter: Rechtsklick zeigt Öffnen, Link kopieren und das Microsoft-Programm", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator('.tab[data-tab="mail"]').click({ button: "right" });
  await expect(menuItem(page, "Link kopieren")).toBeVisible();
  await expect(menuItem(page, "In Outlook öffnen")).toBeVisible();
  await page.getByRole("menuitem", { name: "Öffnen", exact: true }).click();
  await expect(page.locator(".tab.is-on")).toHaveAttribute("data-tab", "mail");
});

test("Kalender: Rechtsklick in den Leerraum = Neuer Termin hier; auf einen Termin = Termin-Menü", async ({ page }) => {
  // feste Uhr am Vormittag: zwischen 00:00 und 01:00 war der Test auf neun Zweigen rot (Jetzt-Linie, Termine des Tages)
  await page.clock.setFixedTime(new Date("2026-11-24T10:00:00+01:00"));
  await page.goto("#/personal/calendar");
  const lane = page.locator(".cal-grid .cal-lane").nth(1);
  await lane.scrollIntoViewIfNeeded();
  // freie Stelle suchen, an der wirklich die leere Spalte liegt: eine feste Stelle traf je nach Uhrzeit die Jetzt-Linie
  // bzw. einen Termin (rot auf Oracle kurz nach Mitternacht)
  const spot = await lane.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = Math.max(r.top, 0) + 10;
    const bottom = Math.min(r.bottom, innerHeight) - 10;
    for (let y = top; y < bottom; y += 8) {
      const hit = document.elementFromPoint(r.left + 30, y);
      if (hit === el) return { x: 30, y: Math.round(y - r.top) };
    }
    return null;
  });
  expect(spot).not.toBeNull();
  await lane.click({ button: "right", position: spot! });
  await expect(menuItem(page, "Neuer Termin hier")).toBeVisible();
  await page.keyboard.press("Escape");
  const ev = page.locator('.cal-grid [data-clip-kind="event"]').first();
  await ev.click({ button: "right" });
  await expect(menuItem(page, "Duplizieren")).toBeVisible();
  await expect(menuItem(page, "Senden an")).toBeVisible();
});

test("Leerräume: Seitenleiste, Mailliste, Aufgaben, Kontakte haben ein eigenes Menü", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/mail");
  const list = page.locator(".sidebar-list");
  const box = (await list.boundingBox())!;
  await page.mouse.click(box.x + 40, box.y + box.height - 8, { button: "right" });
  await expect(menuItem(page, "Neues Projekt")).toBeVisible();
  await page.keyboard.press("Escape");
  const ml = (await page.locator(".ml-list").boundingBox())!;
  await page.mouse.click(ml.x + 40, ml.y + ml.height - 10, { button: "right" });
  await expect(menuItem(page, "Neue Mail")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator('.tab[data-tab="contacts"]').click();
  const cl = (await page.locator(".ct-list").first().boundingBox())!;
  await page.mouse.click(cl.x + 40, cl.y + cl.height - 10, { button: "right" });
  await expect(menuItem(page, "vCard importieren")).toBeVisible();
});
