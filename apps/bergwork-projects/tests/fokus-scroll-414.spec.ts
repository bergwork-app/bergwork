// #414: Zeile anklicken, mit dem Rad scrollen, bis sie aus dem gezeichneten Fenster fällt (der Fokus geht dann auf
// das Dokument) – Tastenkürzel wirken weiter, und Entf trifft nur, was sichtbar markiert ist: nach Ordnerwechsel
// nichts. Dateien (sehr großer Ordner, FileList-Zeilenfenster) und Mail (Verlauf, ui/windowed). „Nach Neuladen“ ist hier
// nicht prüfbar (interne Notiz index-ordner-tastatur-414, offener Prüfpunkt).
import { expect, test, type Locator, type Page } from "@playwright/test";

test.setTimeout(180_000);

/** Mit dem Rad über `over` scrollen, bis `row` nicht mehr im DOM ist */
async function wegscrollen(page: Page, over: Locator, row: Locator) {
  const handle = await row.elementHandle();
  const b = (await over.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  for (let i = 0; i < 30 && (await handle!.evaluate((el) => el.isConnected)); i++) await page.mouse.wheel(0, 2500);
  expect(await handle!.evaluate((el) => el.isConnected)).toBe(false);
}
const fokusAufDokument = (page: Page) => page.evaluate(() => document.activeElement === document.body || document.activeElement === null);
/** Namen im Papierkorb (lokale Dateien gehen in den Papierkorb des Systems, nicht als `trashedAt` in den Zustand) */
async function papierkorb(page: Page): Promise<string[]> {
  await page.locator(".fx-tree-row", { hasText: "Papierkorb" }).first().click();
  await page.waitForTimeout(800);
  return page.locator(".fx-body .fx-item .fx-name").allTextContents();
}

async function ordner(page: Page) {
  await page.goto("?seed=gross#/project/p-g299/files");
  await page.locator(".fx-item").first().waitFor({ timeout: 150_000 });
  await page.locator('.fx-item[data-kind="folder"]', { hasText: "Punktwolke Export" }).first().dblclick();
  await page.locator('.fx-item[data-id^="@ix:"]').nth(10).waitFor({ timeout: 60_000 });
}
const zeile = (page: Page, n: number) => page.locator(".fx-body .fx-item").nth(n);

test.describe("Dateien", () => {
  test("Pfeil, F2 und Strg A wirken nach dem Wegscrollen der angeklickten Zeile", async ({ page }) => {
    await ordner(page);
    const erste = zeile(page, 0);
    await erste.click();
    await wegscrollen(page, page.locator(".fx-body"), erste);
    test.info().annotations.push({ type: "fokus", description: (await fokusAufDokument(page)) ? "auf dem Dokument" : "in der Liste" });
    // Fokuszeile nicht mehr gezeichnet: der Pfeil wählt eine Zeile, die zu sehen ist (nie eine außerhalb des Bilds)
    await page.keyboard.press("ArrowDown");
    const markiert = page.locator('.fx-item[aria-selected="true"]');
    await expect(markiert).toHaveCount(1);
    await expect(markiert).toBeInViewport();
    await page.keyboard.press("F2");
    await expect(page.locator(".fx-rename")).toBeFocused();
    await page.keyboard.press("Escape");
    await wegscrollen(page, page.locator(".fx-body"), page.locator('.fx-item[aria-selected="true"]'));
    await page.keyboard.press("Control+a");
    await expect(page.locator(".fx-body .fx-item").first()).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  });

  test("Entf nach dem Wegscrollen: genau die markierte Datei, keine andere", async ({ page }) => {
    await ordner(page);
    const ziel = zeile(page, 2);
    const name = (await ziel.locator(".fx-name").textContent())!;
    await ziel.click();
    await expect(page.locator('.fx-item[aria-selected="true"] .fx-name')).toHaveText([name]);
    await wegscrollen(page, page.locator(".fx-body"), ziel);
    await page.keyboard.press("Delete");
    const dialog = page.locator(".app-dialog");
    if (await dialog.isVisible().catch(() => false)) await dialog.getByRole("button").last().click();
    await page.waitForTimeout(1000);
    expect(await papierkorb(page)).toEqual([name]);
  });

  test("Pfeil im sehr großen Ordner: die nächste Zeile in Index-Reihenfolge, sichtbar – nie eine andere Datei", async ({ page }) => {
    await ordner(page);
    await zeile(page, 4).click();
    const fuenfte = (await zeile(page, 5).locator(".fx-name").textContent())!;
    const sechste = (await zeile(page, 6).locator(".fx-name").textContent())!;
    await page.keyboard.press("ArrowDown");
    await expect(page.locator('.fx-item[aria-selected="true"] .fx-name')).toHaveText([fuenfte]);
    await page.keyboard.press("Shift+ArrowDown");
    await expect(page.locator('.fx-item[aria-selected="true"] .fx-name')).toHaveText([fuenfte, sechste]);
    // Tippen zum Namen: keine Auswahl außerhalb des Bilds
    await page.keyboard.press("a");
    await expect(page.locator('.fx-item[aria-selected="true"] .fx-name')).toHaveText([fuenfte, sechste]);
    // Ende: der Browser rollt die Liste nur ans Ende, die Auswahl bleibt (zurück oben wieder dieselben zwei)
    await page.keyboard.press("End");
    await page.waitForTimeout(500);
    await page.locator(".fx-body").evaluate((el) => (el.scrollTop = 0));
    await expect(page.locator('.fx-item[aria-selected="true"] .fx-name')).toHaveText([fuenfte, sechste]);
  });

  /** genau eine Zeile markiert, geladen (keine „…“) und im Bild – sonst träfe Entf etwas Unsichtbares */
  async function sichtbarMarkiert(page: Page, wo: string) {
    const m = page.locator('.fx-item[aria-selected="true"]');
    await expect(m, wo).toHaveCount(1);
    await expect(m, wo).toBeInViewport();
    await expect(m, wo).not.toHaveAttribute("data-id", /^@ix-wait:/);
  }
  async function rad(page: Page, px: number) {
    const b = (await page.locator(".fx-body").boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.wheel(0, px);
    await page.waitForTimeout(400);
  }

  test("↓ über den unteren Rand hinaus: nach jedem Druck ist die gewählte Zeile zu sehen", async ({ page }) => {
    await ordner(page);
    // letzte ganz sichtbare Zeile anklicken
    const b = (await page.locator(".fx-body").boundingBox())!;
    const letzte = await page.evaluate(({ y }) => {
      const rows = [...document.querySelectorAll<HTMLElement>(".fx-body .fx-item")].filter((r) => r.getBoundingClientRect().bottom <= y);
      return rows.length - 1;
    }, { y: b.y + b.height });
    await zeile(page, letzte).click();
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(120);
      await sichtbarMarkiert(page, `Druck ${i + 1}`);
    }
  });

  test("↓ nach Wegscrollen um gut 20 bzw. mehrere hundert Zeilen: gewählt wird eine Zeile im Bild", async ({ page }) => {
    await ordner(page);
    const rowH = await zeile(page, 0).evaluate((el) => el.getBoundingClientRect().height);
    await zeile(page, 1).click();
    await rad(page, rowH * 22);
    await page.keyboard.press("ArrowDown");
    await sichtbarMarkiert(page, "nach 22 Zeilen");
    await rad(page, rowH * 400);
    await page.keyboard.press("ArrowDown");
    await sichtbarMarkiert(page, "nach 400 Zeilen");
  });

  test("sehr schnelles ↓ während Seiten laden: Auswahl bleibt auf einer geladenen, sichtbaren Zeile", async ({ page }) => {
    await ordner(page);
    await zeile(page, 0).click();
    for (let i = 0; i < 60; i++) await page.keyboard.press("ArrowDown", { delay: 0 });
    await sichtbarMarkiert(page, "gleich danach");
    await page.waitForTimeout(1500);
    await sichtbarMarkiert(page, "nach dem Laden");
    // gehalten (Tastenwiederholung)
    await page.keyboard.down("ArrowDown");
    await page.waitForTimeout(1200);
    await page.keyboard.up("ArrowDown");
    await page.waitForTimeout(800);
    await sichtbarMarkiert(page, "gehalten");
  });

  test("Entf nach Ordnerwechsel: nichts markiert, nichts gelöscht", async ({ page }) => {
    await ordner(page);
    await zeile(page, 2).click();
    // anderer Ordner im Baum: Auswahl gehört zum alten Ordner
    await page.locator(".fx-tree-row", { hasText: "11_Dokumente" }).first().click();
    await expect(page.locator('.fx-item[aria-selected="true"]')).toHaveCount(0);
    await page.keyboard.press("Delete");
    await page.waitForTimeout(800);
    expect(await papierkorb(page)).toEqual([]);
  });
});

test.describe("Mail (Verlauf)", () => {
  test("Pfeil nach unten wirkt nach dem Wegscrollen der angeklickten Unterhaltung", async ({ page }) => {
    await page.goto("?seed=gross#/personal/mail");
    await page.locator(".vl-row").nth(5).waitFor({ timeout: 150_000 });
    // genug Unterhaltungen fürs Zeilenfenster (ab 120): „Alle Mails“
    await page.getByRole("button", { name: "Ordner", exact: true }).click();
    await page.getByRole("menuitemradio", { name: /Alle Mails/ }).or(page.getByRole("menuitem", { name: /Alle Mails/ })).first().click();
    await expect.poll(() => page.locator(".vl-list").evaluate((el) => el.scrollHeight > 120 * 60)).toBe(true);
    const rows = page.locator(".vl-row");
    const erste = rows.nth(1);
    await erste.click();
    await expect(page).toHaveURL(/item=/);
    const vorher = new URL(page.url()).hash;
    await wegscrollen(page, page.locator(".vl-list"), erste);
    test.info().annotations.push({ type: "fokus", description: (await fokusAufDokument(page)) ? "auf dem Dokument" : "in der Liste" });
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => new URL(page.url()).hash).not.toBe(vorher);
  });
});
