// Englisch/Deutsch: Systemsprache (Browser), Umschalten in „Meine Einstellungen“ sofort ohne Neuladen und gemerkt,
// Kernpfade auf Englisch (Reiter, Menüs, Strg-K-Suche, Tastaturhilfe, Datum/Zeit).
import { expect, test, type Page } from "@playwright/test";
import { nachgeladen } from "./laden";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ locale: "en-US", viewport: { width: 1440, height: 900 } });

const tabs = (page: Page) => page.locator(".tab");

async function openSettings(page: Page) {
  await page.locator(".area-row").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /My settings|Meine Einstellungen/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
}

test("Systemsprache Englisch: Shell, Reiter und Werkzeugleiste englisch", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tk-card").first().waitFor();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(tabs(page).filter({ hasText: "Tasks" })).toBeVisible();
  await expect(tabs(page).filter({ hasText: "Files" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New project" })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Neue Aufgabe");
  // Beispieldaten in der App-Sprache (englische Kataloge, domain/seed-texts)
  await expect(page.locator(".tk-card").first()).toContainText(/[a-z]/);
  await expect(page.locator(".project-row[data-project=p-sonnenhain]")).toContainText("Sonnenhain new build");
});

test("Kontextmenü, Strg K und Tastaturhilfe auf Englisch", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const card = page.locator(".tk-card").first();
  await card.waitFor();
  await card.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Copy Ctrl C" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Delete/ }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await expect(page.getByPlaceholder(/Projects, emails, files/)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+/");
  await expect(page.getByRole("dialog")).toContainText("Keyboard shortcuts");
  await expect(page.getByRole("dialog")).toContainText("Ctrl K");
});

test("Web-Vorschau: ?lang=de schlägt die Browsersprache, ?seed=allgemein zeigt das allgemeine Büro in dieser Sprache (englisch mit englischen Namen)", async ({ page }) => {
  await page.goto("?seed=allgemein&lang=de#/project/p-sonnenhain/files");
  await page.locator(".fx-item").first().waitFor();
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(page.locator(".project-row[data-project=p-sonnenhain]")).toContainText("Büroumzug Sonnenhain");
  await page.goto("?seed=allgemein#/project/p-sonnenhain/files");
  await page.reload();
  await page.locator(".fx-item").first().waitFor();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator(".project-row[data-project=p-sonnenhain]")).toContainText("Sunnyside office move");
  await expect(page.locator("body")).not.toContainText(/Vermessung|Surveying|Lageplan|Kerbler|Sonnenh|Talheim|Weber/);
});

test("Datum und Uhrzeit im US-Format", async ({ page }) => {
  await page.goto("#/personal/calendar");
  await page.locator(".cal-block").first().waitFor();
  await expect(page.locator(".cal-gutter")).toContainText("1 AM");
  await expect(page.locator(".cal-block").first()).toHaveAttribute("aria-label", /\d:\d\d (AM|PM)/);
});

test("Umschalten in „Meine Einstellungen“: sofort, ohne Neuladen, gemerkt; Systemsprache wieder wählbar", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx-item").first().waitFor();
  await page.evaluate(() => ((window as unknown as { __noReload: boolean }).__noReload = true));
  await openSettings(page);
  const lang = page.getByRole("radiogroup", { name: "Language" });
  await expect(lang.getByRole("radio", { name: "System (English)" })).toHaveAttribute("aria-checked", "true");
  await lang.getByRole("radio", { name: "Deutsch" }).click();
  // Dialog bleibt offen, alles sofort deutsch
  await expect(page.getByRole("dialog")).toContainText("Meine Einstellungen");
  await expect(page.getByRole("radiogroup", { name: "Sprache" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tabs(page).filter({ hasText: "Dateien" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
  // gemerkt
  await page.reload();
  await page.locator(".fx-item").first().waitFor();
  await expect(tabs(page).filter({ hasText: "Dateien" })).toBeVisible();
  // zurück auf Systemsprache
  await openSettings(page);
  await page.getByRole("radiogroup", { name: "Sprache" }).getByRole("radio", { name: "Systemsprache (English)" }).click();
  await expect(page.getByRole("dialog")).toContainText("My settings");
  await page.keyboard.press("Escape");
  await expect(tabs(page).filter({ hasText: "Files" })).toBeVisible();
});

test("Export-Spalten in Nutzersprache, JSON mit englischen Schlüsseln", async ({ page }) => {
  await page.goto("#/personal/insights");
  await page.locator(".ins-stat").first().waitFor();
  // Lädt Quellmodule direkt – geht nur gegen den Dev-Server; gegen einen Build (vite preview) wird übersprungen
  const rows = await page.evaluate(async () => {
    try {
      const billing = await window.__bergworkMod("domain/billing");
      const { getState } = await window.__bergworkMod("store/store");
      const s = getState();
      const r = billing.exportRows(s, s.activities.filter((a) => a.end).slice(0, 2));
      return { csv: billing.toCsv(r).split("\r\n")[0], json: Object.keys(JSON.parse(billing.toJson(s, r)).rows[0]) };
    } catch {
      return null;
    }
  });
  test.skip(rows === null, "nur gegen den Dev-Server (lädt Quellmodule)");
  if (!rows) return;
  expect(rows.csv).toContain("Date,Start,End,Hours");
  expect(rows.json).toContain("projectNumber");
});

test("keine rohen Übersetzungsschlüssel sichtbar (Englisch und Deutsch)", async ({ page }) => {
  test.setTimeout(90_000); // 14 Seiten mit Neuladen
  const KEY = /\b(?:common|files|mail|tasks|calendar|chat|contacts|notes|insights|projects|shell|setup|api|sync|dnd|onboarding|people|ui|keys|m365|platform)\.[a-z][A-Za-z0-9]+\b/;
  for (const lang of ["en", "de"]) {
    if (lang === "de") await page.evaluate(() => localStorage.setItem("bergwork-projects:lang", "de"));
    for (const hash of ["/project/p-sonnenhain/files", "/personal/mail", "/project/p-sonnenhain/tasks", "/personal/calendar", "/project/p-sonnenhain/insights", "/company/projects", "/company/templates"]) {
      await page.goto(`#${hash}`);
      await page.reload();
      await page.locator(".view").first().waitFor();
      // Ansicht wirklich da: sonst läse die Prüfung den leeren Rahmen und fände keinen Schlüssel (#397)
      await nachgeladen(page);
      const text = await page.locator("body").innerText();
      expect(text.match(KEY)?.[0] ?? null, `${lang} ${hash}`).toBeNull();
    }
  }
});

test("Outlook-Standardordner in Nutzersprache, eigene Ordner wie benannt", async ({ page }) => {
  await page.goto("#/personal/mail");
  const pane = page.locator(".ml-folders");
  for (const name of ["Inbox", "Drafts", "Sent", "Archive", "Deleted items"]) await expect(pane.getByText(name, { exact: true })).toBeVisible();
  await expect(pane).not.toContainText(/Posteingang|Entwürfe|Gesendet|Gelöschte Elemente/);
  // eigene Ordner („Projects“ aus den englischen Beispieldaten) und Projektordner behalten ihren Namen
  await expect(pane).toContainText("Projects");
  await expect(pane).toContainText("Sonnenhain new build");
});

test("Dateigrößen im englischen Zahlenformat (Punkt statt Komma)", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx-item[data-kind=folder]").first().waitFor();
  await page.locator(".fx-item[data-kind=folder]").filter({ hasText: /07_(Bilder|Images)/ }).dblclick();
  const file = page.locator(".fx-item[data-kind=file]").first();
  await file.waitFor();
  await file.click();
  const body = page.locator("body");
  await expect(page.locator(".app-prop-value").filter({ hasText: /MB$/ }).first()).toHaveText(/^\d+\.\d MB$/);
  expect(await body.innerText()).not.toMatch(/\d,\d+ (MB|GB)\b/);
});

test("Sprachwahl übersteht ein Neuladen vor dem nächsten Timer (#455)", async ({ page }) => {
  await page.clock.install();
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx-item").first().waitFor();
  await openSettings(page);
  const deutsch = page.getByRole("radiogroup", { name: "Language" }).getByRole("radio", { name: "Deutsch" });
  await expect(deutsch).toBeVisible();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  // Die Navigation kommt vor dem nächsten Timer zum Zug. Die Wahl ist schon sichtbar.
  await deutsch.dispatchEvent("click");
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await page.reload();
  await page.clock.resume();
  await page.locator(".fx-item").first().waitFor();
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(tabs(page).filter({ hasText: "Dateien" })).toBeVisible();
});
