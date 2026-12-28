// Verallgemeinerung Paket 7 (docs/VERALLGEMEINERUNG.md §5): Module ein/aus (Unternehmen) und eigene Reiter (Person),
// Benennungsmuster mit „Bestehende angleichen“, Projektleitung als Standardrolle, Projekt ohne Nummer in der Sortierung.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

function watch(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return errors;
}

const tabs = (page: Page) => page.locator(".tabbar [data-tab]");

async function companySettings(page: Page, step: string) {
  await page.getByRole("button", { name: "Konto" }).click();
  await page.getByRole("menuitem", { name: "Unternehmenseinstellungen" }).click();
  await page.locator(".ob-nav-btn", { hasText: step }).click();
}

test("Agentur nutzt kein OneNote: kein Notizen-Reiter, alte Adresse fällt auf Dateien zurück", async ({ page }) => {
  const errors = watch(page);
  await page.goto("?seed=agentur#/project/p-alpenmilch/notes");
  await page.locator(".tabbar").waitFor();
  await expect(tabs(page)).not.toHaveCount(0);
  expect(await tabs(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.tab))).not.toContain("notes");
  await expect(page.locator(".tabbar [data-tab='files']")).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/#\/project\/p-alpenmilch\/files/);
  // Unternehmen: ebenfalls kein Notizen-Reiter; Projekt ohne Nummer steht nach Titel (nicht oben)
  await page.evaluate(() => (location.hash = "/company/projects"));
  await expect(page.locator(".tabbar [data-tab='notes']")).toHaveCount(0);
  const rows = page.locator(".main tbody tr");
  // Projekte ohne Nummer stehen nach Titel hinten (dort jetzt auch das Ordner-Projekt „Pitch Bergbahnen 2027“)
  await expect(rows.filter({ hasText: "Agentur-Website" })).toHaveCount(1);
  const texts = await rows.allInnerTexts();
  expect(texts.findIndex((t) => t.includes("Agentur-Website"))).toBeGreaterThan(texts.length - 3);
  // Dateiwurzel heißt wie der Ordner im Explorer = Bezeichnung (Rückmeldung 20.11.2026; die Nummer steht nur im Feld)
  await page.evaluate(() => (location.hash = "/project/p-alpenmilch/files"));
  await expect(page.locator(".main")).toContainText("Projekte - Dokumente/Herbstkampagne Alpenmilch");
  await expect(page.locator(".main")).not.toContainText("(NL-2026-041)");
  expect(errors).toEqual([]);
});

test("Programme: Notizen und Stempeluhr aus- und wieder einschalten", async ({ page }) => {
  const errors = watch(page);
  await page.goto("#/project/p-sonnenhain/notes");
  await page.locator(".tabbar").waitFor();
  await expect(page.locator(".timebar")).toBeVisible();
  await companySettings(page, "Programme");
  const dialog = page.locator(".app-dialog");
  await dialog.getByRole("switch", { name: "Notizen" }).click();
  await dialog.getByRole("switch", { name: "Stempeluhr" }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".tabbar [data-tab='notes']")).toHaveCount(0);
  await expect(page.locator(".tabbar [data-tab='files']")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".timebar")).toHaveCount(0);
  // Projekteinstellungen › Verknüpfungen: kein OneNote-Abschnitt
  await companySettings(page, "Neue Projekte");
  await expect(dialog.locator(".ob-row", { hasText: /^OneNote$/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  // wieder einschalten
  await companySettings(page, "Programme");
  await dialog.getByRole("switch", { name: "Notizen" }).click();
  await dialog.getByRole("switch", { name: "Stempeluhr" }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".tabbar [data-tab='notes']")).toHaveCount(1);
  await expect(page.locator(".timebar")).toBeVisible();
  expect(errors).toEqual([]);
});

test("Reiter für sich ausblenden (Rechtsklick) und in Meine Einstellungen wieder einblenden", async ({ page }) => {
  const errors = watch(page);
  await page.goto("#/project/p-sonnenhain/contacts");
  await page.locator(".tabbar").waitFor();
  await page.locator(".tabbar [data-tab='contacts']").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Reiter ausblenden" }).click();
  await expect(page.locator(".tabbar [data-tab='contacts']")).toHaveCount(0);
  await expect(page.locator(".tabbar [data-tab='files']")).toHaveAttribute("aria-selected", "true");
  // gilt in allen Bereichen
  await page.evaluate(() => (location.hash = "/personal/mail"));
  await expect(page.locator(".tabbar [data-tab='contacts']")).toHaveCount(0);
  // Dateien lässt sich nicht ausblenden
  await page.locator(".tabbar [data-tab='files']").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Reiter ausblenden" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Konto" }).click();
  await page.getByRole("menuitem", { name: "Meine Einstellungen" }).click();
  await page.locator(".app-dialog").getByRole("switch", { name: "Kontakte" }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".tabbar [data-tab='contacts']")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("Bezeichnung = Ordnername: Umbenennen prüft den Ordnernamen, Outlook-Ordner ziehen mit", async ({ page }) => {
  const errors = watch(page);
  await page.goto("#/company/projects");
  await page.locator(".tabbar").waitFor();
  await page.locator(".project-row", { hasText: "Neubau Sonnenhain" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Variablen & Rollen" }).click();
  const ps = page.locator(".ps-dialog");
  await ps.getByRole("radio", { name: "Allgemein" }).click();
  const name = ps.locator(".app-form-row", { hasText: "Bezeichnung" }).locator("input");
  // verbotenes Zeichen: abgelehnt, Name bleibt
  await name.fill("Neubau/Sonnenhain");
  await name.press("Enter");
  await expect(ps.locator(".app-form-row", { hasText: "Bezeichnung" })).toContainText("/");
  await expect(page.locator(".project-row", { hasText: "Neubau Sonnenhain" })).toHaveCount(1);
  // gültig: Projekt, Projektordner und Outlook-Ordner heißen neu
  await name.fill("Neubau Sonnenhain Süd");
  await name.press("Enter");
  await expect(page.locator(".project-row", { hasText: "Neubau Sonnenhain Süd" })).toHaveCount(1);
  await ps.getByRole("radio", { name: "Verknüpfungen" }).click();
  await expect(ps.locator(".ob-section", { hasText: "Outlook-Ordner" })).toContainText("Neubau Sonnenhain Süd");
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});

test("Projektleitung ist Standardrolle (Projekt und Vorlage)", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".tabbar").waitFor();
  await page.locator(".project-row", { hasText: "Neubau Sonnenhain" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Variablen & Rollen" }).click();
  const ps = page.locator(".ps-dialog");
  await ps.getByRole("radio", { name: "Rollen" }).click();
  await expect(ps.locator(".ps-row.is-lead")).toContainText("Projektleitung");
  await expect(ps.locator(".ps-row.is-lead")).toContainText("f{rollen.lead.name}");
  await page.keyboard.press("Escape");
  await page.evaluate(() => (location.hash = "/company/templates?item=tpl-verm"));
  await expect(page.locator(".tv-task.is-fixed")).toContainText("Projektleitung");
});
