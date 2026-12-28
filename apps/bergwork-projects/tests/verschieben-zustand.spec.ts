// #236/#237 (Rückmeldung 27.11.2026: nach dem Loslassen beim Verschieben bleibt die hellgraue Markierung stehen, und
// die Meldung unten bricht unschön um
//
// Ziehen wie der Browser: dragstart an der Zeile, drop am Ziel – die verschobene Zeile verschwindet aus der Liste, ein
// dragend an ihr erreicht die Seite dann nicht mehr (so auch im echten Browser).
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

const LONG = "Bestandsunterlagen und Vermessungsergebnisse Bauabschnitt 3b mit Ausgleichsflächen Teil 2 von 3 bis Ende 2027";

async function drag(page: Page, from: Locator, to: Locator) {
  const dt = await page.evaluateHandle(() => new DataTransfer());
  await from.dispatchEvent("dragstart", { dataTransfer: dt });
  // gedimmt erst im nächsten Bild
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await to.dispatchEvent("dragenter", { dataTransfer: dt });
  await to.dispatchEvent("dragover", { dataTransfer: dt });
  await to.dispatchEvent("drop", { dataTransfer: dt });
  return dt;
}

/** 07_Bilder öffnen (bei 1024 px ist der Baum zugeklappt: in der Liste per Doppelklick) */
async function openPictures(page: Page) {
  await page.goto("#/project/p-sonnenhain/files");
  const row = page.locator('.fx-item[data-kind="folder"]').filter({ hasText: "07_Bilder" }).first();
  await row.waitFor();
  await row.dblclick();
}

test.describe("Verschieben", () => {
  test.use({ viewport: { width: 1024, height: 720 } });

  test("Datei auf Ordner mit langem Namen: danach nichts mehr hellgrau, Meldung eine Zeile, voller Text als Tooltip", async ({ page }) => {
    await openPictures(page);
    const files = page.locator('.fx-item[data-kind="file"]');
    await files.nth(1).waitFor();
    // Zielordner mit langem Namen daneben anlegen
    await page.locator(".fx-body").click({ position: { x: 5, y: 5 } }).catch(() => undefined);
    await page.keyboard.press("Control+Shift+N");
    await page.keyboard.press("Control+a");
    await page.keyboard.type(LONG);
    await page.keyboard.press("Enter");
    const target = page.locator('.fx-item[data-kind="folder"]').filter({ hasText: LONG.slice(0, 30) });
    await expect(target).toHaveCount(1);
    const before = await files.count();
    const name = (await files.first().innerText()).split("\n")[0]!.trim();
    await files.first().click();
    await drag(page, files.first(), target);
    await expect(files).toHaveCount(before - 1);
    // #236: kein Eintrag bleibt im Zieh-Zustand – hier und im Zielordner
    await expect(page.locator(".is-drag-source")).toHaveCount(0);
    await target.dblclick();
    await expect(page.locator('.fx-item[data-kind="file"]').filter({ hasText: name.slice(0, 12) })).toHaveCount(1);
    await expect(page.locator(".is-drag-source")).toHaveCount(0);
    // #237: Meldung „Nach „…“ verschoben“ in einer Zeile, Knopf ohne Umbruch, voller Text im Tooltip
    const toast = page.locator(".app-toast").filter({ hasText: "verschoben" }).last();
    await expect(toast).toBeVisible();
    const box = (await toast.boundingBox())!;
    expect(box.height).toBeLessThanOrEqual(44);
    const text = toast.locator(".app-toast-text");
    const h = await text.evaluate((el) => ({ h: el.getBoundingClientRect().height, line: parseFloat(getComputedStyle(el).lineHeight) || 20 }));
    expect(h.h).toBeLessThan(h.line * 1.5);
    await expect(text).toHaveAttribute("data-tip", new RegExp(LONG.slice(-20)));
    for (const b of await toast.getByRole("button").all()) expect((await b.boundingBox())!.height).toBeLessThanOrEqual(30);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1024);
  });

  test("Ziehen abgebrochen (Escape, ohne dragend): nichts bleibt hellgrau", async ({ page }) => {
    await openPictures(page);
    const files = page.locator('.fx-item[data-kind="file"]');
    await files.nth(1).waitFor();
    const dt = await page.evaluateHandle(() => new DataTransfer());
    await files.first().dispatchEvent("dragstart", { dataTransfer: dt });
    await expect(page.locator(".fx-item.is-drag-source")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator(".is-drag-source")).toHaveCount(0);
  });

  test("Ende vor dem ersten Bild (Windows: Ziehen über das Betriebssystem endet vor dem verzögerten Dimmen): nichts bleibt hellgrau", async ({ page }) => {
    await openPictures(page);
    const files = page.locator('.fx-item[data-kind="file"]');
    await files.nth(1).waitFor();
    await files.first().evaluate((el) => {
      const dt = new DataTransfer();
      el.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
      el.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer: dt }));
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await expect(page.locator(".is-drag-source")).toHaveCount(0);
  });

  test("Mail auf einen Ordner gezogen: das Gespräch verlässt die Liste, nichts bleibt hellgrau", async ({ page }) => {
    await page.goto("#/personal/mail");
    const rows = page.locator(".ml-row");
    await rows.nth(2).waitFor();
    const before = await rows.count();
    const folder = page.locator(".ml-folder").filter({ hasText: /Archiv/ }).first();
    await drag(page, rows.first(), folder);
    await expect(rows).toHaveCount(before - 1);
    await expect(page.locator(".is-drag-source")).toHaveCount(0);
    await folder.click();
    await rows.first().waitFor();
    await expect(page.locator(".is-drag-source")).toHaveCount(0);
  });
});
