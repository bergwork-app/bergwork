// Rückmeldung 22.11.2026 (alle Punkte umsetzen), Nice-to-have #4 und #8 im Empfängerfeld des Composers:
//   #4 eingefügte Listen aus Outlook/Excel richtig zerlegen („Roth, Daniel“ bleibt ein Empfänger), Doppelte weg
//   #8 leeres An-Feld schlägt Projektrollen, Team und zuletzt Angeschriebene vor; beim Tippen häufige zuerst
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const composer = (page: Page) => page.locator("[data-composer]").first();
const to = (page: Page) => composer(page).getByRole("textbox", { name: "An", exact: true });
const chips = (page: Page) => composer(page).locator('.ml-field:has(input[aria-label="An"]) .ml-chip');
const suggestions = (page: Page) => composer(page).getByRole("listbox", { name: "Vorschläge" });

async function newMail(page: Page, route = "#/personal/mail") {
  await page.goto(route);
  await page.locator(".tabbar").waitFor();
  await page.getByRole("button", { name: "Neu", exact: true }).first().click();
  await expect(to(page)).toBeFocused();
}

async function paste(page: Page, text: string) {
  await to(page).evaluate((el, t) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", t);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
}

test("eingefügte Outlook-Liste: „Nachname, Vorname <mail>“ bleibt ein Empfänger, Doppelte fallen weg", { tag: "@critical" }, async ({ page }) => {
  await newMail(page);
  await paste(page, 'Roth, Daniel <daniel.roth@example.com>; "Berg, Anna" <anna.berg@example.com>, Eva Müller <eva@example.com>\nDANIEL.ROTH@example.com');
  await expect(chips(page)).toHaveCount(3);
  await expect(chips(page)).toHaveText([/Roth, Daniel/, /Berg, Anna/, /Eva Müller/]);
  await expect(chips(page).and(page.locator(".is-invalid"))).toHaveCount(0);
  await expect(to(page)).toHaveValue("");
  // noch einmal einfügen: schon Eingetragene kommen nicht doppelt
  await paste(page, "anna.berg@example.com; neu@example.com");
  await expect(chips(page)).toHaveCount(4);
  await expect(chips(page).last()).toHaveAttribute("data-tip", "neu@example.com");
});

test("leeres An-Feld im Projekt: Rollen und Team vorgeschlagen, Tab wählt nichts aus", async ({ page }) => {
  await newMail(page, "#/project/p-sonnenhain/mail");
  const list = suggestions(page);
  await expect(list).toBeVisible();
  const options = list.getByRole("option");
  expect(await options.count()).toBeGreaterThan(2);
  // erste: Projektrolle (Rolle als Hinweis), nichts vorausgewählt
  await expect(options.first().locator(".ml-suggest-hint")).not.toHaveText("");
  await expect(list.locator("[aria-selected=true]")).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(chips(page)).toHaveCount(0);
  // ↓ + Enter nimmt den ersten Vorschlag, danach ist das Feld nicht mehr leer und die Liste weg
  await to(page).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(chips(page)).toHaveCount(1);
  await expect(list).toBeHidden();
});

test("zuletzt Angeschriebene: im leeren Feld oben, beim Tippen auch ohne Kontakt gefunden", async ({ page }) => {
  await newMail(page);
  await to(page).fill("Ralf Lenz <ralf.lenz@example.com>");
  await composer(page).getByRole("textbox", { name: "Betreff", exact: true }).fill("Pläne");
  await composer(page).getByRole("textbox", { name: "Nachricht", exact: true }).fill("Hallo Herr Lenz,\nwie besprochen.");
  await page.keyboard.press("Control+Enter");
  await expect(page.locator("[data-composer]")).toHaveCount(0);
  // Merker folgt dem Konto (accountPrefs); geschrieben nach dem Senden (setTimeout, domain/account-prefs.ts) – unter
  // Last später als die Prüfung, darum abwarten (Oracle 27.11.: leer gelesen, im zweiten Lauf grün)
  await expect.poll(() => page.evaluate(() => localStorage.getItem("bergwork-projects:prefs") ?? "")).toContain("ralf.lenz@example.com");

  await page.getByRole("button", { name: "Neu", exact: true }).first().click();
  await expect(to(page)).toBeFocused();
  await expect(suggestions(page).getByRole("option").first()).toContainText("ralf.lenz@example.com");
  // beim Tippen: der Angeschriebene ohne Kontakt wird gefunden (Reihenfolge nach Häufigkeit: recipients.test.ts)
  await to(page).pressSequentially("lenz");
  await expect(suggestions(page)).toContainText("ralf.lenz@example.com");
  await expect(suggestions(page)).toContainText("c.lenz@studio-lenz.example");
  await to(page).fill("ralf.lenz");
  await expect(suggestions(page).getByRole("option").first()).toContainText("ralf.lenz@example.com");
  await page.keyboard.press("Enter");
  await expect(chips(page)).toHaveText([/Ralf Lenz/]);
});
