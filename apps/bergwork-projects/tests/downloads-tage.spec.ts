// Downloads nach Tagen gruppiert (Rückmeldung 24.11.2026: es wird nicht nach Tagen gruppiert, ältere Ordner stehen ganz
// oben). Wie im Explorer: Downloads neueste zuerst, nach Änderungsdatum
// gruppiert (Heute … Vor langer Zeit), Gruppen klappen auf und zu, Ordner stehen nach Datum zwischen den Dateien.
// Andere Ordner bleiben ohne Gruppen und mit Ordnern zuerst. Umschalten: Spaltenkopf bzw. Ansicht › Gruppieren nach.
// Uhr fest: Downloads und ein Ordner entstehen im Juni, ein neuer Ordner am Dienstag, 24.11.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

const SHOTS = process.env.DOWNLOADS_SHOTS;
const JUNE = new Date(2026, 5, 10, 10);
const JUNE_4 = new Date(2026, 5, 4, 10);
const TUESDAY = new Date(2026, 10, 24, 10);

const names = (page: Page) => page.locator(".fx-details .fx-item .fx-name").allInnerTexts();
const heads = (page: Page) => page.locator(".fx-group button");

/** leerer Bereich unten in der Liste (Fenstergröße egal) */
async function blank(page: Page, button: "left" | "right" = "left") {
  const box = (await page.locator(".fx-body").boundingBox())!;
  await page.locator(".fx-body").click({ button, position: { x: box.width / 2, y: box.height - 12 } });
}

async function newFolder(page: Page, name: string) {
  await blank(page);
  await page.keyboard.press("Control+Shift+N");
  const input = page.locator(".fx-rename");
  await input.fill(name);
  await input.press("Enter");
  await expect(page.locator(".fx-item .fx-name", { hasText: name })).toBeVisible({ timeout: 15_000 });
}

/** Downloads mit den 5 Beispieldateien (1.–9. Juni), Ordner „Fotos Sommerfest“ (4. Juni) und „Pläne Neubau“ (heute) */
async function downloadsMitAltemOrdner(page: Page) {
  await page.clock.setFixedTime(JUNE);
  await page.goto("#/personal/files");
  await page.locator(".fx-tree-row", { hasText: "Meine Dateien" }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /Ordner hinzufügen|Add folder/ }).hover();
  await page.getByRole("menuitem", { name: "Downloads", exact: true }).click();
  await page.locator(".fx-tree-row", { hasText: "Downloads" }).first().click();
  await expect(page.locator(".fx-item")).toHaveCount(5);
  await page.clock.setFixedTime(JUNE_4);
  await newFolder(page, "Fotos Sommerfest");
  await page.clock.setFixedTime(TUESDAY);
  await newFolder(page, "Pläne Neubau");
  await blank(page);
}

test("Downloads: nach Tagen gruppiert, Ordner nach Datum zwischen den Dateien, Gruppen klappen", { tag: "@critical" }, async ({ page }) => {
  await downloadsMitAltemOrdner(page);

  // Standard im Downloads-Ordner: nach Änderung ↓, gruppiert; der Juni-Ordner steht nicht über neueren Dateien
  await expect(heads(page)).toHaveText([/^Heute\s*1$/, /^Früher in diesem Jahr\s*6$/]);
  expect(await names(page)).toEqual(["Pläne Neubau", "Lageplan_Entwurf_v3.pdf", "Angebot_Bauamt_Gebuehren.pdf", "Koordinatenliste_Export.csv", "Baustelle_Nordseite.jpg", "Fotos Sommerfest", "Grundbuchauszug_Flst_412.pdf"]);
  await expect(page.locator(".fx-th", { hasText: /^Geändert$/ })).toHaveAttribute("aria-sort", "descending");

  // zuklappen: nur noch der Kopf; Pfeiltasten überspringen die Einträge darin
  await heads(page).nth(1).click();
  await expect(heads(page).nth(1)).toHaveAttribute("aria-expanded", "false");
  expect(await names(page)).toEqual(["Pläne Neubau"]);
  await heads(page).nth(1).click();
  await expect(page.locator(".fx-details .fx-item")).toHaveCount(7);

  // Spaltenkopf › Gruppieren nach › (Keine): flach, weiter nach Datum gemischt
  await page.locator(".fx-head").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Gruppieren nach" }).hover();
  await page.getByRole("menuitemradio", { name: "(Keine)" }).click();
  await expect(page.locator(".fx-group")).toHaveCount(0);
  expect((await names(page)).indexOf("Fotos Sommerfest")).toBe(5);

  // nach Namen (nicht gruppiert): Ordner zuerst wie im Explorer
  await page.locator(".fx-th", { hasText: /^Name$/ }).click();
  expect((await names(page)).slice(0, 2)).toEqual(["Fotos Sommerfest", "Pläne Neubau"]);

  // wieder gruppiert (Hintergrundmenü › Gruppieren nach › Änderungsdatum): innerhalb der Tage nach Namen, Ordner gemischt
  await blank(page, "right");
  await page.getByRole("menuitem", { name: "Gruppieren nach" }).hover();
  await page.getByRole("menuitemradio", { name: "Änderungsdatum" }).click();
  await expect(heads(page)).toHaveCount(2);
  expect(await names(page)).toEqual(["Pläne Neubau", "Angebot_Bauamt_Gebuehren.pdf", "Baustelle_Nordseite.jpg", "Fotos Sommerfest", "Grundbuchauszug_Flst_412.pdf", "Koordinatenliste_Export.csv", "Lageplan_Entwurf_v3.pdf"]);

  // übrige Ordner: eigene Ansicht, ohne Gruppen, Ordner zuerst
  await page.locator(".fx-tree-row", { hasText: "Meine Dateien" }).first().click();
  await expect(page.locator(".fx-details .fx-item").first()).toBeVisible();
  await expect(page.locator(".fx-group")).toHaveCount(0);
  await expect(page.locator(".fx-th", { hasText: /^Name$/ })).toHaveAttribute("aria-sort", "ascending");
  const kinds = await page.locator(".fx-details .fx-item").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-kind")));
  expect(kinds.join(",")).toMatch(/^(folder,)*(file,?)*$/);
});

test("Abnahmebilder Downloads nach Tagen", async ({ browser }) => {
  test.skip(!SHOTS, "nur mit DOWNLOADS_SHOTS");
  test.setTimeout(120_000);
  for (const theme of ["light", "dark"] as const) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "de-DE", colorScheme: theme });
    await ctx.addInitScript((t) => {
      try {
        localStorage.setItem("bergwork-projects:theme", t);
      } catch {
        // ohne Speicher: Standard
      }
    }, theme);
    const page = await ctx.newPage();
    await downloadsMitAltemOrdner(page);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${theme}-1-gruppiert.png` });
    await heads(page).nth(1).click();
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${SHOTS}/${theme}-2-zugeklappt.png` });
    await heads(page).nth(1).click();
    await page.locator(".fx-head").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Gruppieren nach" }).hover();
    await page.getByRole("menuitemradio", { name: "(Keine)" }).waitFor();
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${SHOTS}/${theme}-3-menue-gruppieren.png` });
    await ctx.close();
  }
});
