// 0.1.18, Nice-to-have 5 und 7 (interne Notiz nice-to-have-0118): „Pfad kopieren“ liefert den echten Pfad auf
// dem PC (ein Pfad je Zeile), die Schnelleingabe in Klartext gibt es auch am Desktop.
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });

test("Dateien: „Pfad kopieren“ = lokaler Pfad im Sync-Ordner, Mehrfachauswahl ein Pfad je Zeile", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  const rows = page.locator(".fx-item");
  await rows.first().waitFor();
  const names = [await rows.nth(0).locator(".fx-name").first().getAttribute("title"), await rows.nth(1).locator(".fx-name").first().getAttribute("title")];
  expect(names.every(Boolean)).toBe(true);
  await rows.nth(0).click();
  await rows.nth(1).click({ modifiers: ["Control"] });
  await rows.nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pfad kopieren" }).click();
  await expect(page.locator(".app-toast").last()).toContainText("Pfade kopiert");
  const lines = (await page.evaluate(() => navigator.clipboard.readText())).split("\r\n");
  expect(lines).toHaveLength(2);
  for (const [i, line] of lines.entries()) {
    expect(line).toMatch(/^C:\\Users\\alex\.weber\\Kerbler Vermessung\\Projekte - Dokumente\\Neubau Sonnenhain\\/);
    expect(line.endsWith(`\\${names[i]}`)).toBe(true);
  }
  // „Link kopieren“ bleibt für SharePoint (nur ein Element)
  await rows.nth(0).click();
  await rows.nth(0).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Link kopieren" })).toBeVisible();
});

test("Aufgaben am Desktop: „Grenzpunkte morgen @Lukas #26-021“ – Chips „aus Text ×“, angelegt erst beim Senden", async ({ page }) => {
  await page.goto("#/personal/tasks");
  const add = page.locator(".tk-col-add").first();
  await add.click();
  const input = page.getByRole("textbox", { name: "Titel der neuen Aufgabe" });
  await input.fill("Grenzpunkte morgen @Lukas #26-021");
  const chips = page.locator(".tk-composer .tk-tchip");
  await expect(chips).toHaveCount(3);
  await expect(chips.filter({ hasText: "Lukas Brandt" })).toContainText("aus Text");
  await expect(chips.filter({ hasText: "26-021" })).toBeVisible();
  // × verwirft die Erkennung (der Text bleibt im Titel)
  await page.getByRole("button", { name: "„morgen“ verwerfen" }).click();
  await expect(chips).toHaveCount(2);
  // noch nichts angelegt
  await expect(page.locator(".tk-card", { hasText: "Grenzpunkte" })).toHaveCount(0);
  await input.press("Enter");
  await expect(input).toHaveValue("");
  // gehört Lukas: erscheint nicht in „Meine Aufgaben“, darum eine Meldung
  await expect(page.locator(".app-toast").last()).toContainText("„Grenzpunkte morgen“ angelegt");
  await page.goto("#/project/p-uferbogen/tasks");
  const card = page.locator(".tk-card", { hasText: "Grenzpunkte morgen" });
  await expect(card).toHaveCount(1);
  await expect(card.locator(".tk-card-title, .tk-title").first()).toHaveText("Grenzpunkte morgen");
  await card.click();
  await expect(page.locator(".tk-peek, .tk-detail").first()).toContainText("Lukas Brandt");
});

test("Aufgaben im Projekt: „#…“ bleibt Text (Projekt steht fest), Datum wird erkannt", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tk-col-add").first().click();
  const input = page.getByRole("textbox", { name: "Titel der neuen Aufgabe" });
  await input.fill("Absteckung heute #26-021");
  await expect(page.locator(".tk-composer .tk-tchip")).toHaveCount(1);
  await input.press("Enter");
  await expect(page.locator(".tk-card", { hasText: "Absteckung #26-021" })).toHaveCount(1);
});

test("Aufgaben-Tabelle: Chips der neuen Zeile zeigen Datum und Person, das Feld nimmt nur den Rest", async ({ page }) => {
  await page.goto("#/personal/tasks");
  await page.getByRole("radio", { name: "Tabelle" }).first().click();
  await page.locator(".tk-new-row .tk-new-btn").first().click();
  await page.getByRole("textbox", { name: "Titel der neuen Aufgabe" }).fill("Grenzpunkte morgen @Lukas #26-021");
  const chips = page.locator(".tk-new-row .tk-tchip");
  await expect(chips).toHaveCount(3);
  // nicht auf „aus Text ×“ zusammengedrückt: Datum und Name stehen ganz da
  for (const kind of ["due", "person"]) {
    const label = chips.and(page.locator(`[data-kind="${kind}"]`)).locator(".app-ellipsis");
    expect(await label.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
  }
  await expect(chips.and(page.locator('[data-kind="person"]'))).toContainText("Lukas Brandt");
});
