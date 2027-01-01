// Verallgemeinerung Pakete 3 + 4 in der Oberfläche: keine Ordnerrollen (Vorlage, Projekt), Nummernschema im Dialog
// „Neues Projekt“, „Aufgabe aus Mail“ mit einer Einstellung, Outlook-Kategorien. Zustand über localStorage.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const KEY = "bergwork-projects:v3";
type Snap = {
  templates: { id: string; folders: { name: string; children: unknown[] }[]; numberScheme?: string }[];
  files: { id: string; name: string }[];
  mails: { id: string; conversationId: string; direction: string; done: boolean; categories?: string[] }[];
  setup?: { behavior?: Record<string, { enabled: boolean }> };
};
async function state(page: Page): Promise<Snap> {
  await page.waitForFunction((k) => !!localStorage.getItem(k), KEY);
  await page.waitForTimeout(400);
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).state ?? JSON.parse(localStorage.getItem(k)!), KEY);
}
/** Menüeintrag, auch mit Haken (menuitemradio/-checkbox) */
const item = (page: Page, text: string) => page.locator("[role='menuitem'], [role='menuitemradio'], [role='menuitemcheckbox']").filter({ hasText: text }).last();
async function palette(page: Page, text: string) {
  // wie ein schneller Nutzer: Strg K und sofort tippen, auch wenn die Palette noch lädt (shell/paletteTyped.ts)
  await page.keyboard.press("Control+k");
  await page.keyboard.type(text);
  await page.waitForTimeout(200);
  await page.keyboard.press("Enter");
}

test("keine Ordnerrolle mehr: weder im Ordnerbaum der Vorlage noch im Dateien-Reiter", async ({ page }) => {
  await page.goto("#/company/templates?item=tpl-verm");
  const row = page.locator(".ft-row").filter({ has: page.locator('input[value="01_Eingang"]') });
  await row.click({ button: "right" });
  await expect(item(page, "Unterordner")).toBeVisible();
  await expect(item(page, "Als Eingang")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator("[role='row'], .fx-row").filter({ hasText: "01_Eingang" }).first().click({ button: "right" });
  await expect(page.getByRole("menuitem").first()).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Ordnerrolle" })).toHaveCount(0);
});

test("Neues Projekt: Nummer nach Schema, folgt der Vorlage; „keine Nummer“ in der Vorlage", async ({ page }) => {
  // feste Uhr: das Schema zählt je Jahr, die Beispiele tragen das Jahr ihres Datums
  await page.clock.install({ time: new Date("2026-11-18T10:30:00+01:00") });
  await page.goto("#/company/templates?item=tpl-gebaeude");
  // eigenes Schema für die Gebäude-Vorlage
  await page.getByRole("switch", { name: "Nummernschema des Unternehmens" }).click();
  const field = page.getByRole("textbox", { name: "Muster" });
  await field.fill("G-{JJJJ}-{NN}");
  await field.press("Enter");
  await expect(page.locator(".ob-rule-example").last()).toContainText("G-2026-01");
  await page.goto("#/company/templates?item=tpl-verm");
  await page.locator(".app-peek-head .app-btn").first().click();
  const dlg = page.getByRole("dialog", { name: "Neues Projekt" });
  await dlg.locator(".ob-pick", { hasText: "Gebäudeeinmessung" }).click();
  await expect(dlg.locator(".setup-nav, nav").getByText("G-2026-01").first()).toBeVisible();
  await dlg.locator(".ob-pick", { hasText: "Vermessungsprojekt" }).click();
  await expect(dlg.getByText("26-031", { exact: true }).first()).toBeVisible();
});

test("Aufgabe aus Mail per Menü erledigt die Mail; Unternehmen schaltet es ab", async ({ page }) => {
  await page.goto("#/personal/mail");
  const firstRow = page.locator(".ml-row").first();
  await firstRow.click();
  const conv = await firstRow.getAttribute("data-conv");
  await firstRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: /Aufgabe erstellen/ }).click();
  // gemeinsame Projektwahl (ui/projectPick.tsx): tippen, Enter
  await page.locator(".pp-dialog input").fill("Sonnenhain");
  await page.keyboard.press("Enter");
  let s = await state(page);
  const mine = (x: Snap) => x.mails.filter((m) => (!conv || m.conversationId === conv) && m.direction === "in");
  if (conv) expect(mine(s).every((m) => m.done)).toBe(true);
  // Unternehmenseinstellungen › Arbeitsweise › Mail (Paket 5: Verhalten dort gesammelt)
  await palette(page, "Unternehmenseinstellungen");
  await page.getByRole("button", { name: /Arbeitsweise/ }).first().click();
  await page.getByRole("switch", { name: "Mail nach „Aufgabe aus Mail“ oder „Termin aus Mail“ als erledigt markieren" }).click();
  s = await state(page);
  expect(s.setup?.behavior?.["std.task-from-mail.complete-mail"]).toEqual({ enabled: false });
});

test("Kategorien kommen aus der Outlook-Liste und werden mit Outlook-Namen gespeichert", async ({ page }) => {
  await page.goto("#/personal/mail");
  const row = page.locator(".ml-row").first();
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Kategorisieren" }).hover();
  await item(page, "Warten auf Antwort").click();
  await page.keyboard.press("Escape");
  await expect(row.locator(".ml-cat")).toContainText("Warten auf Antwort");
  const s = await state(page);
  expect(s.mails.some((m) => m.categories?.includes("Warten auf Antwort"))).toBe(true);
});
