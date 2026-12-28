// Rückmeldung 23.11.: Neue Vorlage – den ersten Bucket umbenennen scheiterte an „mindestens einer muss als erledigt
// gelten“, auf erledigt gestellt an „mindestens einer muss als offen gelten“. Bearbeiten sperrt jetzt nie; die Lücke
// steht am Status, das neue Projekt füllt sie.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

const item = (page: Page, text: string) => page.locator("[role='menuitem'], [role='menuitemradio'], [role='menuitemcheckbox']").filter({ hasText: text }).last();
const rows = (page: Page) => page.locator(".st-list > .st-row");

async function rename(page: Page, index: number, name: string) {
  const input = rows(page).nth(index).locator("input.st-name");
  await input.fill(name);
  await input.press("Enter");
  await expect(rows(page).nth(index).locator("input.st-name")).toHaveValue(name);
}
async function kind(page: Page, index: number, label: string) {
  await rows(page).nth(index).locator(".st-kind").click();
  await item(page, label).click();
  await expect(rows(page).nth(index).locator(".st-kind")).toContainText(label);
}

test("leere Vorlage: Status anlegen, umbenennen, Grundart umstellen – nichts sperrt, Lücke steht am Status", async ({ page }) => {
  await page.goto("?seed=edge#/company/templates?item=tpl-leer");
  const add = page.getByRole("button", { name: "Status hinzufügen" });
  await add.click();
  await expect(rows(page)).toHaveCount(1);
  // erster Status: umbenennen, auf erledigt, zurück auf offen – keine Sperre
  await rename(page, 0, "Anfrage");
  await kind(page, 0, "Erledigt");
  await expect(page.getByRole("status").filter({ hasText: "Kein Status zum Starten" })).toBeVisible();
  await kind(page, 0, "Offen");
  await expect(page.getByRole("status").filter({ hasText: "Kein Status zählt als erledigt" })).toBeVisible();
  // zwei weitere: der letzte springt als „gilt als erledigt“ ein, bis einer wirklich erledigt ist
  await add.click();
  await add.click();
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).nth(2).locator(".st-gap")).toHaveText("gilt als erledigt");
  await rename(page, 2, "Fertig");
  await rename(page, 1, "Planung");
  await kind(page, 2, "Erledigt");
  await kind(page, 1, "In Arbeit");
  await expect(page.locator(".st-gap, .st-gap-note")).toHaveCount(0);
  await expect(page.getByText(/Mindestens ein Status/)).toHaveCount(0);
  for (const [i, name] of ["Anfrage", "Planung", "Fertig"].entries()) await expect(rows(page).nth(i).locator("input.st-name")).toHaveValue(name);
});

test("Startstatus-Schalter bei einem erledigten Status nennt den Grund im Tooltip", async ({ page }) => {
  await page.goto("#/company/templates?item=tpl-verm");
  const done = rows(page).filter({ has: page.locator(".st-kind", { hasText: "Erledigt" }) }).first();
  await done.getByRole("button", { name: "Eigenschaften" }).click();
  await expect(done.locator(".st-flag-label", { hasText: "Startstatus" })).toHaveAttribute("data-tip", "Der Startstatus kann nicht erledigt oder verworfen sein");
});

test("abgelehnte Eingabe im Inline-Feld: nach dem Verlassen steht wieder der gespeicherte Name (leerer Vorlagenname)", async ({ page }) => {
  await page.goto("#/company/templates?item=tpl-verm");
  const name = page.getByRole("textbox", { name: "Vorlagenname" });
  const before = await name.inputValue();
  expect(before.length).toBeGreaterThan(0);
  await name.fill("");
  await name.press("Enter");
  await expect(name).toHaveValue(before);
  // eine angenommene Änderung bleibt stehen
  await name.fill(`${before} 2`);
  await name.press("Enter");
  await expect(name).toHaveValue(`${before} 2`);
});
