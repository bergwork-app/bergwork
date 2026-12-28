// Rückmeldung 23.11. (Punkte 1–3 aus interne Notiz bedienlogik-0121): Esc in Formular-Dialogen fragt erst,
// ausgegraute Knöpfe nennen den Grund, ein geleerter Projektordner-Name zeigt wieder den gespeicherten.
import { expect, test } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const KEY = "bergwork-projects:v3";

test("Esc im Dialog „Neues Projekt“: leer schließt sofort, mit Eingabe erst „Eingaben verwerfen?“", async ({ page }) => {
  await page.goto("#/company/templates?item=tpl-verm");
  const open = () => page.locator(".app-peek-head .app-btn").first().click();
  const dlg = page.getByRole("dialog", { name: "Neues Projekt" });
  await open();
  await expect(dlg).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await open();
  await dlg.locator(".ob-nav-btn").filter({ hasText: /^Projekt/ }).first().click();
  await dlg.getByRole("textbox", { name: "Bezeichnung" }).fill("Testprojekt Esc");
  await page.keyboard.press("Escape");
  const ask = page.getByRole("dialog", { name: "Eingaben verwerfen?" });
  await expect(ask).toBeVisible();
  // weiter bearbeiten: Eingabe ist noch da
  await ask.getByRole("button", { name: "Weiter bearbeiten" }).click();
  await expect(ask).toHaveCount(0);
  await expect(dlg.getByRole("textbox", { name: "Bezeichnung" })).toHaveValue("Testprojekt Esc");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Eingaben verwerfen?" }).getByRole("button", { name: "Verwerfen" }).click();
  await expect(dlg).toHaveCount(0);
});

test("gesperrter Knopf nennt den Grund: Mitglied-Schalter der Projektleitung im Dialog „Neues Projekt“", async ({ page }) => {
  await page.goto("#/company/templates?item=tpl-verm");
  await page.locator(".app-peek-head .app-btn").first().click();
  const dlg = page.getByRole("dialog", { name: "Neues Projekt" });
  await dlg.locator(".ob-nav-btn").filter({ hasText: /^Team/ }).first().click();
  const locked = dlg.locator(".ob-item button[role=switch][disabled]").first();
  await expect(locked).toHaveAttribute("data-tip", "Die Projektleitung gehört immer dazu");
});

test("Projektordner-Name in der Einrichtung: geleert zeigt das Feld wieder den gespeicherten Namen", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.waitForFunction((k) => !!localStorage.getItem(k), KEY);
  await page.waitForTimeout(500);
  await page.evaluate((k) => {
    const raw = JSON.parse(localStorage.getItem(k)!);
    const s = raw.state ?? raw;
    const storage = s.setup?.projectsStorage ?? { kind: "sharepoint", site: "Team", library: "Dokumente", path: "", url: "https://contoso.sharepoint.com/sites/team/Dokumente" };
    const own = ((s.personalSetup ??= {})[s.me] ??= { oneDriveConfirmed: false, mailboxIds: [], calendarIds: [], timeTracking: false });
    own.projectFolders = [{ id: "pb-test", name: "Eigene Projekte", storage: { ...storage, path: "Privat/Projekte" } }];
    localStorage.setItem(k, JSON.stringify(raw));
  }, KEY);
  await page.reload();
  await page.locator(".tabbar").waitFor();
  await page.getByRole("button", { name: "Projekt-Überordner hinzufügen" }).click();
  const name = page.getByRole("textbox", { name: "Name in der Projektleiste" });
  await expect(name).toHaveValue("Eigene Projekte");
  await name.fill("");
  await name.press("Enter");
  await expect(name).toHaveValue("Eigene Projekte");
  await name.fill("Meine Projekte");
  await name.press("Enter");
  await expect(name).toHaveValue("Meine Projekte");
});
