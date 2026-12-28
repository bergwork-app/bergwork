// Downloads als offene Punkte (Rückmeldung 21.11.2026): Ziffer an der Downloads-Wurzel und am eigenen Namen; verschieben,
// löschen oder „Erledigt“ senken sie, „Aus“ in Meine Einstellungen nimmt sie weg. Web-Vorschau: Inhalt simuliert
// (5 Beispiel-Downloads der letzten Tage, Einrichtung vor 110 Tagen → alle neu).
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

const nameCount = async (page: Page) => {
  const badge = page.locator(".area-row").first().locator(".app-count");
  return (await badge.count()) ? Number(await badge.innerText()) : 0;
};

test("Downloads zählen am Ordner und am Namen; Erledigt, Verschieben, Löschen und „Aus“ nehmen sie aus der Zahl", async ({ page }) => {
  await page.goto("#/personal/files");
  await expect(page.locator(".fx-tree-row", { hasText: "Meine Dateien" }).first()).toBeVisible();
  const before = await nameCount(page);

  await page.locator(".fx-tree-row", { hasText: "Meine Dateien" }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /Ordner hinzufügen/ }).hover();
  await page.getByRole("menuitem", { name: "Downloads", exact: true }).click();

  const root = page.locator(".fx-tree-row", { hasText: "Downloads" }).first();
  await expect(root.locator(".app-count")).toHaveText("5");
  await expect(root.locator(".app-count")).toHaveAttribute("data-tip", "5 Downloads noch einzusortieren");
  await expect.poll(() => nameCount(page)).toBe(before + 5);
  // Rückmeldung 26.11.: die Zahl auch am Reiter „Dateien“ oben (einzusortieren: Downloads + eigener Eingang)
  const filesTab = page.locator(".tabbar .tab[data-tab=files] .tab-count");
  const filesBefore = Number((await filesTab.count()) ? await filesTab.innerText() : 0);
  expect(filesBefore).toBeGreaterThanOrEqual(5);
  // offene Downloads tragen den Punkt wie ungelesene Mails
  await expect(page.locator(".fx-open-dot")).toHaveCount(5);

  const row = (name: string) => page.locator(".fx-row, [role=row]", { hasText: name }).first();

  // Erledigt ohne Verschieben
  await row("Lageplan_Entwurf_v3.pdf").click({ button: "right" });
  await page.getByRole("menuitemradio", { name: "Erledigt", exact: true }).click();
  await expect(root.locator(".app-count")).toHaveText("4");
  await expect.poll(() => nameCount(page)).toBe(before + 4);
  await expect(row("Lageplan_Entwurf_v3.pdf")).toBeVisible();

  // In ein Projekt verschieben
  await row("Angebot_Bauamt_Gebuehren.pdf").click({ button: "right" });
  await page.locator(".ui-menu [role=menuitem]", { hasText: "In Projekt verschieben" }).click();
  // gemeinsame Projektwahl (ui/projectPick.tsx): tippen, Enter
  await page.locator(".pp-dialog input").fill("Mühlenhof");
  await page.keyboard.press("Enter");
  await expect(root.locator(".app-count")).toHaveText("3");
  await expect(row("Angebot_Bauamt_Gebuehren.pdf")).toHaveCount(0);

  // Löschen
  await row("Koordinatenliste_Export.csv").click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Löschen/ }).click();
  await expect(root.locator(".app-count")).toHaveText("2");
  await expect.poll(() => nameCount(page)).toBe(before + 2);

  await expect(filesTab).toHaveText(String(filesBefore - 3));
  // abschaltbar direkt am Downloads-Ordner (Rechtsklick „Als offen zählen“), wieder an
  await root.click({ button: "right" });
  await page.getByRole("menuitemradio", { name: "Als offen zählen" }).click();
  await expect(root.locator(".app-count")).toHaveCount(0);
  await expect.poll(() => nameCount(page)).toBe(before);
  await root.click({ button: "right" });
  await page.getByRole("menuitemradio", { name: "Als offen zählen" }).click();
  await expect(root.locator(".app-count")).toHaveText("2");

  // Meine Einstellungen › Postfächer und Kalender › Downloads zählen: Aus
  await page.locator(".area-row").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /Meine Einstellungen/ }).click();
  await page.getByRole("button", { name: "Postfächer und Kalender" }).click();
  await expect(page.getByText("Downloads-Ordner", { exact: true })).toBeVisible();
  await page.getByRole("radio", { name: "Aus", exact: true }).last().click();
  await page.keyboard.press("Escape");
  await expect(root.locator(".app-count")).toHaveCount(0);
  await expect.poll(() => nameCount(page)).toBe(before);
});
