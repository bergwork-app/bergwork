// Rückmeldung 20.11.2026: ein Projekt in einem eigenen Fenster öffnen, nur mit seinen Reitern, ohne Unternehmensbereich
// und andere Projekte (platform/fenster.ts).
// Die Ansicht des Projektfensters (`?fenster=<id>`); Abgleich mit dem Hauptfenster gibt es nur in der Desktop-App
// (store/fenster-*.test.ts, Windows-Prüfung).
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

/**
 * erste Ansicht gezeichnet (App.tsx `bw:first-view`: Modul der Ansicht geladen, Inhalt da). Ein frisch geöffnetes
 * Fenster lädt unter der Last des vollen Laufs kalt vom Dev-Server (Trace b5ef83413: 189 Anfragen, die letzte 5,06 s
 * nach main.tsx) – erst warten, dann prüfen (wie tests/ansicht-je-fenster.spec.ts).
 */
const firstView = (p: Page) => p.waitForFunction(() => performance.getEntriesByName("bw:first-view").length > 0, undefined, { timeout: 20_000 });

test.use({ viewport: { width: 1100, height: 760 } });

test("Projektfenster: nur das Projekt mit seinen Reitern – keine Seitenleiste, Stempeluhr, Konto", async ({ page }) => {
  await page.goto("?fenster=p-sonnenhain#/project/p-sonnenhain/mail");
  await firstView(page);
  await expect(page.locator(".app.is-project-window")).toBeVisible();
  await expect(page.locator(".titlebar-project-name")).toHaveText(/Sonnenhain/);
  expect(await page.locator(".tabs [role=tab]").count()).toBeGreaterThan(4);
  await expect(page.locator(".tabs [role=tab][aria-selected=true]")).toHaveAttribute("data-tab", "mail");
  await expect(page.locator(".sidebar-slot, .sidebar-list")).toHaveCount(0);
  await expect(page.locator("footer.timebar")).toHaveCount(0);
  await expect(page.locator(".titlebar-account, .brand")).toHaveCount(0);
  // Reiter wechseln bleibt im Projekt
  await page.locator(".tabs [role=tab][data-tab=tasks]").click();
  await expect(page).toHaveURL(/fenster=p-sonnenhain#\/project\/p-sonnenhain\/tasks/);
});

test("Projektfenster: andere Orte öffnet das Hauptfenster, das Projektfenster bleibt beim Projekt", async ({ page }) => {
  await page.goto("?fenster=p-sonnenhain#/project/p-sonnenhain/files");
  await firstView(page);
  await expect(page.locator(".app.is-project-window")).toBeVisible();
  // Link auf den eigenen Bereich (z. B. aus der Suche): ohne öffnendes Fenster wird dieser Tab zur Hauptansicht
  await page.evaluate(() => (location.hash = "#/personal/mail"));
  await expect(page).toHaveURL(/\/projects\/#\/personal\/mail$/);
  await expect(page.locator(".sidebar-list")).toBeVisible();
  await expect(page.locator(".app.is-project-window")).toHaveCount(0);
});

test("Projektfenster aus dem Hauptfenster geöffnet: Ziel außerhalb landet im Hauptfenster", async ({ page, context }) => {
  await page.goto("#/project/p-sonnenhain/files");
  await firstView(page);
  await page.locator(".sidebar-list .project-row").first().waitFor();
  const [popup] = await Promise.all([context.waitForEvent("page"), page.evaluate(() => void window.open(`${location.pathname}?fenster=p-sonnenhain#/project/p-sonnenhain/mail`, "_blank", "popup"))]);
  await firstView(popup);
  await expect(popup.locator(".app.is-project-window")).toBeVisible();
  await popup.evaluate(() => (location.hash = "#/company/projects"));
  await expect(page).toHaveURL(/#\/company\/projects/);
  // das Projektfenster bleibt beim Projekt
  await expect(popup).toHaveURL(/fenster=p-sonnenhain#\/project\/p-sonnenhain\/mail/);
  await expect(popup.locator(".app.is-project-window")).toBeVisible();
});

test("Schmales Projektfenster: Projektname statt Navigationsknopf, Reiter unten", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 760 });
  await page.goto("?fenster=p-sonnenhain#/project/p-sonnenhain/mail");
  await firstView(page);
  await expect(page.locator(".titlebar-project-name")).toHaveText(/Sonnenhain/);
  await expect(page.getByRole("button", { name: "Navigation", exact: true })).toHaveCount(0);
  // auch zwei Fenster nebeneinander auf 800 px: der Name bleibt lesbar (Knöpfe verdrängen ihn nicht)
  await page.setViewportSize({ width: 400, height: 552 });
  expect((await page.locator(".titlebar-project-name").boundingBox())!.width).toBeGreaterThan(80);
  expect(await page.locator(".tabs [role=tab]").count()).toBeGreaterThan(2);
});

test("Web-Vorschau: kein Knopf „In eigenem Fenster“ (nur Desktop), Hauptfenster sieht aus wie bisher", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  await firstView(page);
  await page.locator(".tabbar-actions").waitFor();
  await expect(page.getByRole("button", { name: "In eigenem Fenster öffnen" })).toHaveCount(0);
  await page.locator(".sidebar-list .project-row").first().click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "In eigenem Fenster öffnen" })).toHaveCount(0);
});
