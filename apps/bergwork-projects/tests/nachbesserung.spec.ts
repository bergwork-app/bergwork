// Nachbesserungen 11.11.: Menü-Auslassungspunkte, Notion-Datumsfelder, Kalender-Monat „+n weitere“, mobile Reiterleiste.
import { expect, test, type Page } from "@playwright/test";
import { klassisch, klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

test("Menüs: „…“ nur einmal (Ordner hinzufügen › Anderer Ordner …)", async ({ page }) => {
  await page.goto("#/personal/files");
  await page.locator(".fx-tree-row", { hasText: "Meine Dateien" }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /Ordner hinzufügen/ }).hover();
  await expect(page.getByRole("menuitem", { name: /Anderer Ordner/ })).toBeVisible();
  const labels = await page.locator(".ui-menu-label").allInnerTexts();
  expect(labels.some((l) => /Anderer Ordner/.test(l))).toBe(true);
  for (const l of labels) expect(l, l).not.toMatch(/(…|\.\.\.)\s*(…|\.\.\.)/);
  // eigenes „…“ im Text wird zur Library-Kennzeichnung (ohne Leerzeichen davor)
  expect(labels.filter((l) => /Speicherort ändern/.test(l)).every((l) => /ändern…$/.test(l))).toBe(true);
});

test("Erinnerung: Notion-Datumsauswahl mit Uhrzeit statt nativem Feld", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tk-card").first().click();
  await expect(page.locator('input[type="datetime-local"], input[type="date"], input[type="time"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Erinnerung", exact: true }).click();
  const pop = page.locator(".tk-popover");
  await pop.getByRole("textbox", { name: "Uhrzeit" }).fill("1430");
  await pop.getByRole("textbox", { name: "Uhrzeit" }).press("Enter");
  await pop.getByRole("button", { name: /^Morgen/ }).click();
  await expect(page.getByRole("button", { name: "Erinnerung", exact: true })).toContainText("14:30");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Erinnerung entfernen" }).click();
  await expect(page.getByRole("button", { name: "Erinnerung", exact: true })).toContainText("Leer");
});

test("Keine nativen Datums-/Zeitfelder oder <select> in der App", async ({ page }) => {
  for (const hash of ["#/project/p-sonnenhain/tasks", "#/personal/calendar", "#/personal/mail", "#/project/p-sonnenhain/insights"]) {
    await page.goto(hash);
    await page.waitForTimeout(400);
    await expect(page.locator('input[type="date"], input[type="time"], input[type="datetime-local"], select')).toHaveCount(0);
  }
});

async function monthView(page: Page) {
  await page.goto("#/personal/calendar");
  await page.locator(".cal-grid, .cal-month").first().waitFor();
  await page.keyboard.press("m");
  await page.locator(".cal-month").waitFor();
}

test("Kalender-Monat: nur ganze Zeilen, „+n weitere“ öffnet die Tagesliste", async ({ page }) => {
  // volle Zellen kommen aus den vergangenen Werktagen im Raster; ist der 1. ein Montag, zeigt das Raster keine – feste Uhr
  // mitten im Monat statt Lauftag (wie terminzaehlung.spec.ts)
  await page.clock.install({ time: new Date("2026-11-18T10:30:00+01:00") });
  await monthView(page);
  // keine Zelle schneidet einen Eintrag ab
  const cut = await page.locator(".cal-mcell").evaluateAll((cells) =>
    cells.filter((c) => {
      const box = c.getBoundingClientRect();
      return [...c.querySelectorAll(".cal-mchip, .cal-mmore")].some((x) => x.getBoundingClientRect().bottom > box.bottom + 0.5);
    }).length,
  );
  expect(cut).toBe(0);
  const more = page.locator(".cal-mmore").first();
  await expect(more).toBeVisible();
  const n = Number((await more.innerText()).match(/\d+/)![0]);
  const cell = page.locator(".cal-mcell").filter({ has: more }).first();
  const shown = await cell.locator(".cal-mchip").count();
  await more.click();
  const list = page.locator(".tk-popover .cal-daylist");
  await expect(list).toBeVisible();
  await expect(list.locator(".cal-mchip")).toHaveCount(shown + n);
  // Eintrag in der Liste öffnet ihn
  await list.locator(".cal-mchip.is-event, .cal-mchip").first().click();
  await expect(list).toHaveCount(0);
});

test("Mobil: Tab-Leiste mit höchstens fünf Plätzen – Auswertung über „Mehr“, anheften möglich", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await klassisch(ctx);
  const page = await ctx.newPage();
  await page.goto("#/project/p-sonnenhain/mail");
  const bar = page.getByRole("tablist", { name: "Reiter" });
  const slots = bar.locator(".tab");
  await expect(slots).toHaveCount(5);
  // Alle Plätze ganz sichtbar, nichts angeschnitten
  const b = (await bar.boundingBox())!;
  for (const box of await slots.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()))) {
    expect(box.x).toBeGreaterThanOrEqual(b.x - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(b.x + b.width + 1);
  }
  const more = bar.getByRole("button", { name: "Mehr" });
  await more.click();
  await page.getByRole("dialog", { name: "Mehr" }).getByRole("listitem").filter({ hasText: "Auswertung" }).click();
  await expect(page).toHaveURL(/\/insights/);
  await expect(more).toHaveClass(/is-on/);
  // Anpassen: Kalender anheften geht erst, wenn ein Platz frei ist (Chat ist seit Etappe 2 fester Reiter)
  await more.click();
  await page.getByRole("button", { name: "Tab-Leiste anpassen" }).click();
  const sheet = page.getByRole("dialog", { name: "Tab-Leiste" });
  await sheet.getByRole("listitem").filter({ hasText: "Kalender" }).getByRole("checkbox").click();
  await expect(sheet.getByRole("listitem").filter({ hasText: "Kalender" }).getByRole("checkbox")).toHaveAttribute("aria-checked", "false");
  await sheet.getByRole("listitem").filter({ hasText: "Chat" }).getByRole("checkbox").click();
  await sheet.getByRole("listitem").filter({ hasText: "Kalender" }).getByRole("checkbox").click();
  await sheet.getByRole("button", { name: "Fertig" }).click();
  await page.keyboard.press("Escape");
  await expect(bar.getByRole("tab", { name: "Kalender" })).toBeVisible();
  await expect(bar.getByRole("tab", { name: "Chat" })).toHaveCount(0);
  await ctx.close();
});
