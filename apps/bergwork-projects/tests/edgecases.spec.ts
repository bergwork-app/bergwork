// Extreme Daten (?seed=edge / ?seed=empty, src/domain/seed-edge.ts): jede Ansicht lädt ohne Fehler und bietet bei
// fehlenden Verknüpfungen eine knappe Aktion statt Leerfläche. Matrix: docs/EDGECASES.md.
import { expect, test, type Page } from "@playwright/test";
import { geladen } from "./laden";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

const TABS = ["files", "mail", "tasks", "chat", "calendar", "contacts", "notes"];
const PROJECTS = ["p-edge-bare", "p-edge-leer", "p-edge-long", "p-bulk-17"];

function watch(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return errors;
}

test.describe("?seed=edge", () => {
  test.setTimeout(240_000);
  test("alle Reiter persönlich, Unternehmen und Extremprojekte laden ohne Fehler", async ({ page }) => {
    const errors = watch(page);
    await page.goto("?seed=edge#/personal/mail");
    await page.locator(".tabbar").waitFor();
    const routes = [...TABS.map((t) => `/personal/${t}`), ...[...TABS, "projects", "people", "templates"].map((t) => `/company/${t}`), ...PROJECTS.flatMap((p) => TABS.map((t) => `/project/${p}/${t}`))];
    for (const r of routes) {
      await page.evaluate((h) => (location.hash = h), r);
      await page.waitForTimeout(150);
      await expect(page.locator(".main"), r).toBeVisible();
      expect(errors, r).toEqual([]);
    }
  });

  test("Projekt ohne alles: Ordner, Kanal, Notizbuch, Outlook-Ordner per knapper Aktion", async ({ page }) => {
    const errors = watch(page);
    await page.goto("?seed=edge#/project/p-edge-bare/files");
    await page.getByRole("button", { name: "Ordner anlegen" }).click();
    await expect(page.locator(".fx-address")).toContainText("Ohne alles");
    await page.evaluate(() => (location.hash = "/project/p-edge-bare/chat"));
    await page.getByRole("button", { name: "Kanal anlegen" }).click();
    await expect(page.locator(".cht-view textarea").first()).toBeVisible();
    await page.evaluate(() => (location.hash = "/project/p-edge-bare/notes"));
    await page.getByRole("button", { name: "Notizbuch anlegen" }).click();
    await expect(page.locator(".nt-row").first()).toBeVisible();
    await page.evaluate(() => (location.hash = "/project/p-edge-bare/mail"));
    await page.getByRole("button", { name: "Ordner anlegen" }).click();
    await expect(page.locator(".ml-folders")).not.toContainText("Ordner anlegen");
    expect(errors).toEqual([]);
  });

  test("leere Vorlage: erste Aufgabe legt die Buckets an; Aufgabe ohne Bucket ist sichtbar", async ({ page }) => {
    await page.goto("?seed=edge#/project/p-edge-leer/tasks");
    await page.locator(".tk-toolbar").getByRole("button", { name: "Neu", exact: true }).click();
    await expect(page.locator(".app-cpeek")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".tk-card")).toHaveCount(1);
    await page.evaluate(() => (location.hash = "/project/p-edge-bare/tasks"));
    await expect(page.locator('.tk-card[aria-label="Aufgabe ohne Bucket"]')).toBeVisible();
  });

  // Rückmeldung 23.11.: Buckets auch zeigen, wenn es noch keine Aufgaben gibt
  test("Projekt ohne Aufgaben und ohne Buckets: Spalten bzw. Gruppen des Ablaufs, Aufgabe in einer davon", async ({ page }) => {
    const errors = watch(page);
    await page.goto("?seed=edge#/project/p-edge-leer/tasks");
    const cols = page.locator(".tk-board .tk-col[data-col-id]");
    await geladen(cols.first());
    const count = await cols.count();
    expect(count).toBeGreaterThan(2);
    await expect(page.locator(".tk-card")).toHaveCount(0);
    // Tabelle: dieselben Gruppen, leer
    await page.getByRole("radio", { name: "Tabelle" }).click();
    await expect(page.locator(".tk-table tbody[data-col-id]")).toHaveCount(count);
    await page.getByRole("radio", { name: "Board" }).click();
    // in die dritte Spalte (nicht den Startstatus) eine Aufgabe schreiben
    const third = cols.nth(2);
    const title = (await third.getAttribute("aria-label"))!;
    await third.locator(".tk-col-add").click();
    await page.getByRole("textbox", { name: "Titel der neuen Aufgabe" }).fill("Erste in Spalte drei");
    await page.keyboard.press("Enter");
    await expect(page.locator(`.tk-col[aria-label="${title}"] .tk-card`)).toHaveCount(1);
    await expect(cols).toHaveCount(count);
    await expect(page.locator(".tk-card")).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("Projekt ohne Buckets: neuer Bucket kommt zum gezeigten Ablauf dazu", async ({ page }) => {
    await page.goto("?seed=edge#/project/p-edge-leer/tasks");
    const cols = page.locator(".tk-board .tk-col[data-col-id]");
    await geladen(cols.first());
    const count = await cols.count();
    await page.locator(".tk-col-new .tk-col-add").click();
    await page.locator(".tk-bucket-name").fill("Beim Kunden");
    await page.keyboard.press("Enter");
    await expect(cols).toHaveCount(count + 1);
    await expect(cols.last()).toHaveAttribute("aria-label", "Beim Kunden");
  });

  test("Neues Projekt ohne Angaben anlegen", async ({ page }) => {
    await page.goto("?seed=edge#/personal/mail");
    await page.locator(".new-project").click();
    await page.getByRole("button", { name: "Projekt anlegen" }).click();
    await expect(page.locator(".np-flow")).toHaveCount(0);
    await expect(page).toHaveURL(/#\/project\/.+\/files/);
  });
});

test("?seed=empty: keine Projekte – ruhige Leerzustände", async ({ page }) => {
  const errors = watch(page);
  await page.goto("?seed=empty#/company/projects");
  await expect(page.getByText("Noch keine Projekte")).toBeVisible();
  for (const t of TABS) {
    await page.evaluate((h) => (location.hash = h), `/personal/${t}`);
    await page.waitForTimeout(150);
    await expect(page.locator(".main")).toBeVisible();
  }
  expect(errors).toEqual([]);
});
