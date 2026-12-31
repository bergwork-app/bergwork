// Auswertung (Reiter in persönlich, Projekt, Unternehmen): Kennzahlen, Klick auf Balken → bearbeitbare Segmente,
// Zuordnen-Eingang inkl. „In Outlook gelöscht → Wiederherstellen“, Budget, Abrechnungsstatus, Export, Freigabe.
// Regeln und Modell: docs/ZEITEN-ANALYTICS.md.
import { expect, test, type Page } from "@playwright/test";

function watch(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return errors;
}

// Auswertung „persönlich“ öffnet auf dem laufenden Monat; die Beispielzeiten liegen an den letzten Werktagen (W(-1),
// W(-5..-1)). An den ersten Tagen eines Monats fielen sie heraus (Balken mit 1 Zeile, Telefonat nicht im Monat). Feste
// Uhr mitten im Monat statt Lauftag (wie terminzaehlung.spec.ts)
const MID_MONTH = new Date("2026-11-18T10:30:00+01:00"); // Mi

const item = (page: Page, text: string | RegExp) => page.locator(".ui-menu [role^=menuitem]", { hasText: text }).first();
const toasts = (page: Page) => page.locator(".app-toast");

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("ins-test")) {
      localStorage.clear();
      sessionStorage.setItem("ins-test", "1");
    }
  });
});

test("persönlich: Kennzahlen, Verlauf, Klick auf Balken öffnet Segmente; Leistung setzen, Rückgängig", async ({ page }) => {
  const errors = watch(page);
  await page.clock.install({ time: MID_MONTH });
  await page.goto("#/personal/insights");
  await expect(page.getByRole("tab", { name: "Auswertung" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".ins-stat-label", { hasText: "Arbeitszeit" })).toBeVisible();
  await expect(page.locator(".ins-stat-label", { hasText: "Saldo" })).toBeVisible();
  await expect(page.locator(".ins-chart svg")).toBeVisible();
  // Verteilung: erster Balken (größtes Projekt) → Segmentliste rechts
  const first = page.locator(".ins-bar").first();
  const label = (await first.locator(".ins-bar-label").textContent())!.trim();
  await first.click();
  const side = page.locator(".ins-seg");
  await expect(side.locator("h3")).toHaveText(label);
  const rows = side.locator(".ins-seg-row");
  expect(await rows.count()).toBeGreaterThan(3);
  // Rechtsklick auf ein Segment → Leistung „Besprechung“
  const row = rows.nth(1);
  const id = await row.getAttribute("data-segment");
  await row.click({ button: "right" });
  await item(page, /^Leistung$/).click();
  await item(page, "Besprechung").click();
  await expect(side.locator(`[data-segment="${id}"] .app-tag`, { hasText: "Besprechung" })).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect(side.locator(`[data-segment="${id}"] .app-tag`, { hasText: "Besprechung" })).toHaveCount(0);
  // Säule im Verlauf: Klick öffnet die Segmente des Tages
  await page.locator(".ins-hit[tabindex='0']").first().click();
  await expect(side.locator(".ins-seg-row").first()).toBeVisible();
  await side.getByRole("button", { name: "Schließen" }).click();
  await expect(side).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Zuordnen-Eingang: Outlook-Termin einem Projekt zuordnen, in Outlook gelöschtes Segment wiederherstellen", async ({ page }) => {
  await page.clock.install({ time: MID_MONTH });
  await page.goto("#/personal/insights");
  const inbox = page.locator(".ins-inbox");
  await expect(inbox.getByText("Telefonat Stadtwerke")).toBeVisible();
  await inbox.locator(".ins-inbox-row", { hasText: "Telefonat Stadtwerke" }).getByRole("button", { name: "Zuordnen" }).click();
  await item(page, "Teilung Uferbogen").click();
  await item(page, "Ohne Aufgabe").click();
  await expect(inbox.getByText("Telefonat Stadtwerke")).toHaveCount(0);
  // Uferbogen hat jetzt das Telefonat (Titel bleibt)
  await page.locator(".ins-bar", { hasText: "Teilung Uferbogen" }).click();
  await expect(page.locator(".ins-seg-row input[value='Telefonat Stadtwerke']")).toHaveCount(1);
  // Gelöscht in Outlook → Wiederherstellen
  const deleted = inbox.locator(".ins-inbox-row", { hasText: "In Outlook gelöscht" });
  await deleted.getByRole("button", { name: "Wiederherstellen" }).click();
  await expect(toasts(page).filter({ hasText: "Wiederhergestellt" })).toBeVisible();
  await expect(deleted).toHaveCount(0);
});

test("Projekt: Budget ändern, Position anlegen, Segmente als abgerechnet markieren", async ({ page }) => {
  const errors = watch(page);
  await page.goto("#/project/p-uferbogen/insights");
  await expect(page.locator(".ins-stat-label", { hasText: "Budget verbraucht" })).toBeVisible();
  const hours = page.getByRole("textbox", { name: "Stundenbudget" });
  await hours.fill("90");
  await hours.press("Enter");
  await expect(page.locator(".ins-stat", { hasText: "Zeit gesamt" })).toContainText("von 90 h");
  await page.getByRole("button", { name: "Position", exact: true }).click();
  await expect(page.locator(".ins-pos-table input[aria-label='Position']").last()).toHaveValue("Neue Position");
  // Abrechnen: zwei offene Segmente auswählen → Rechnungsnummer
  await page.locator(".ins-bar").first().click();
  const side = page.locator(".ins-seg");
  const open = side.locator(".ins-seg-row").filter({ hasNot: page.locator(".app-tag.is-blue") });
  await open.nth(0).getByRole("checkbox").click();
  await open.nth(1).getByRole("checkbox").click();
  await expect(side.locator(".ins-seg-bulk")).toContainText("2 ausgewählt");
  await side.locator(".ins-seg-bulk").getByRole("button", { name: "Bearbeiten" }).click();
  await item(page, "Als abgerechnet markieren").click();
  await page.getByRole("textbox", { name: "Rechnungsnummer" }).fill("RE-2026-131");
  await page.getByRole("button", { name: /Segmente markieren/ }).click();
  await expect(side.locator(".app-tag", { hasText: "RE-2026-131" })).toHaveCount(2);
  expect(errors).toEqual([]);
});

test("Export: CSV (Excel, Semikolon) und XLSX der gefilterten Segmente", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/insights");
  await page.locator(".ins-toolbar").getByRole("button", { name: "Exportieren" }).click();
  const [csv] = await Promise.all([page.waitForEvent("download"), item(page, "CSV").click()]);
  expect(csv.suggestedFilename()).toMatch(/^Zeiten (26-014 )?Neubau Sonnenhain .*\.csv$/);
  const text = await (await csv.createReadStream()).toArray().then((c) => Buffer.concat(c).toString("utf8"));
  expect(text.startsWith("﻿Datum;Beginn;Ende;Stunden;Person")).toBe(true);
  expect(text.split("\r\n").length).toBeGreaterThan(20);
  expect(text).toContain("Außendienst");
  await page.locator(".ins-toolbar").getByRole("button", { name: "Exportieren" }).click();
  const [xlsx] = await Promise.all([page.waitForEvent("download"), item(page, "XLSX").click()]);
  expect(xlsx.suggestedFilename()).toMatch(/\.xlsx$/);
  const bytes = await (await xlsx.createReadStream()).toArray().then((c) => Buffer.concat(c));
  expect(bytes.subarray(0, 2).toString()).toBe("PK");
});

test("Unternehmen: Freigabe zurücknehmen → „Nur ich“, keine Auslastung; wieder erlauben", async ({ page }) => {
  await page.goto("#/company/insights");
  // freigegeben je Person: keine Kennzeichnung, kein Erklärtext (#289)
  await expect(page.locator(".ins-reach")).toHaveCount(0);
  await expect(page.locator(".ins-note")).toHaveCount(0);
  await expect(page.locator(".ins-section-head h3", { hasText: "Auslastung" })).toBeVisible();
  await expect(page.locator(".ins-section-head h3", { hasText: "Projekte im Vergleich" })).toBeVisible();
  await page.getByRole("button", { name: "Abrechnung und Freigabe" }).click();
  await page.getByRole("radio", { name: "Freigabe" }).click();
  await page.getByRole("radio", { name: "Nur eigene" }).click();
  await page.getByRole("button", { name: "Fertig" }).click();
  await expect(page.locator(".ins-reach")).toHaveText("Nur ich");
  await expect(page.getByText("Nur eigene Zeiten")).toHaveCount(0);
  await expect(page.locator(".ins-section-head h3", { hasText: "Auslastung" })).toHaveCount(0);
  // Filter nach Person gibt es dann nicht
  await page.locator(".ins-toolbar").getByRole("button", { name: "Filter" }).click();
  await expect(item(page, /^Person/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  // Verwaltung: die Kennzeichnung öffnet die Freigabe
  await page.locator(".ins-reach").click();
  await page.getByRole("radio", { name: "Freigabe" }).click();
  await page.getByRole("radio", { name: "Je Person" }).click();
  await page.getByRole("button", { name: "Fertig" }).click();
  await expect(page.locator(".ins-section-head h3", { hasText: "Auslastung" })).toBeVisible();
});

test("Leistungen und Stundensätze anlegen; Filter nach Leistung", async ({ page }) => {
  // am Monatsersten gibt es noch keine Stunden zu gruppieren
  await page.clock.install({ time: MID_MONTH });
  await page.goto("#/company/insights");
  await page.getByRole("button", { name: "Abrechnung und Freigabe" }).click();
  await page.getByRole("button", { name: "Leistung", exact: true }).click();
  const name = page.locator(".ins-settings-table input[aria-label='Name']").last();
  await expect(name).toHaveValue("Neue Leistung");
  await name.fill("Gutachten");
  await name.press("Enter");
  await page.getByRole("radio", { name: "Stundensätze" }).click();
  const before = await page.locator(".ins-settings-table tbody tr").count();
  await page.getByRole("button", { name: "Stundensatz", exact: true }).click();
  await expect(page.locator(".ins-settings-table tbody tr")).toHaveCount(before + 1);
  await page.getByRole("button", { name: "Fertig" }).click();
  await page.locator(".ins-toolbar").getByRole("button", { name: "Filter" }).click();
  await item(page, /^Leistung/).click();
  await item(page, "Außendienst").click();
  await expect(page.locator(".ins-toolbar .app-count")).toHaveText("1");
  await page.locator(".ins-toolbar").getByRole("button", { name: /Gruppieren/ }).click();
  await item(page, "Leistung").click();
  await expect(page.locator(".ins-bar")).toHaveCount(1);
  await expect(page.locator(".ins-bar-label")).toHaveText("Außendienst");
});

test("Stempeluhr aus: Auswertung bietet Einschalten an, Projekte funktionieren weiter", async ({ page }) => {
  await page.goto("#/personal/insights");
  // „Meine Arbeitszeit“ öffnet Meine Einstellungen › Arbeitszeit (eine Stelle für Stempeluhr, Sollzeit, Zeitkalender)
  await page.getByRole("button", { name: "Meine Arbeitszeit" }).click();
  await page.getByRole("switch", { name: "Stempeluhr" }).click();
  await page.getByRole("button", { name: "Fertig" }).click();
  await expect(page.getByText("Stempeluhr ist aus.")).toBeVisible();
  await page.evaluate(() => (location.hash = "/project/p-sonnenhain/insights"));
  await expect(page.locator(".ins-stat-label", { hasText: "Budget verbraucht" })).toBeVisible();
  await page.evaluate(() => (location.hash = "/personal/insights"));
  await page.getByRole("button", { name: "Stempeluhr einschalten" }).click();
  await expect(page.locator(".ins-stat-label", { hasText: "Arbeitszeit" })).toBeVisible();
});

test("mobil: Segmentliste ersetzt die Ansicht, Zurück führt zurück", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errors = watch(page);
  await page.goto("#/project/p-sonnenhain/insights");
  await page.locator(".ins-bar").first().click();
  await expect(page.locator(".ins-seg")).toBeVisible();
  await expect(page.locator(".ins-main")).toHaveCount(0);
  const menuBtn = page.locator(".ins-seg-row").first().getByRole("button", { name: "Aktionen" });
  const box = await menuBtn.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(40);
  await page.getByRole("button", { name: "Zurück" }).first().click();
  await expect(page.locator(".ins-main")).toBeVisible();
  expect(errors).toEqual([]);
  await ctx.close();
});

test("Extremdaten und leerer Stand: Auswertung lädt überall ohne Fehler", async ({ page }) => {
  const errors = watch(page);
  for (const seed of ["edge", "empty"]) {
    await page.goto(`?seed=${seed}#/personal/insights`);
    await page.locator(".tabbar").waitFor();
    for (const r of ["/personal/insights", "/company/insights", ...(seed === "edge" ? ["/project/p-edge-bare/insights", "/project/p-bulk-17/insights"] : [])]) {
      await page.evaluate((h) => (location.hash = h), r);
      await page.waitForTimeout(200);
      await expect(page.locator(".ins-view"), r).toBeVisible();
      for (const range of ["Woche", "Jahr", "Gesamt"]) await page.getByRole("radio", { name: range }).click();
    }
  }
  expect(errors).toEqual([]);
});
