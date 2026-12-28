// Mehrfachauswahl-Popover bleiben offen – die Haken müssen sofort nachziehen (Florian, 11.11.).
import { expect, test } from "@playwright/test";
import { klassisch, klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

test("Zuständig: Haken im Popover aktualisieren sich live", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.getByRole("button", { name: /^Zuständig:/ }).first().click();
  const row = page.locator(".tk-popover .tk-pick-row").nth(2);
  const before = await row.getAttribute("aria-pressed");
  await row.click();
  await expect(row).toHaveAttribute("aria-pressed", before === "true" ? "false" : "true");
  await row.click();
  await expect(row).toHaveAttribute("aria-pressed", before ?? "false");
});

test("Filter Person/Farbe: Haken im Popover aktualisieren sich live", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tk-card").first().waitFor();
  // Schliff: Person, Fällig und Farbe stehen gemeinsam hinter dem Filter-Knopf; Farbe ist die letzte Liste
  await page.locator(".tk-toolbar").getByRole("button", { name: "Filter" }).click();
  const colors = page.locator(".tk-popover .tk-pick-list").last();
  const row = colors.locator(".tk-pick-row").first();
  await expect(row).not.toHaveClass(/is-on/);
  await row.click();
  await expect(row).toHaveClass(/is-on/);
  await expect(colors.locator(".tk-pick-row").nth(1)).not.toHaveClass(/is-on/);
  await expect(page.locator(".tk-popover")).toBeVisible();
});

// Grundprinzip „Auswahl ist live“: Untermenüs mit Mehrfachauswahl bleiben offen und zeigen den Haken sofort,
// Einfachauswahl schließt weiter (Notion-Verhalten).
test("Kontextmenü Zuweisen: bleibt offen, Haken live; Farbe schließt", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const card = page.locator(".tk-card").first();
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Zuweisen", exact: true }).hover();
  const sub = page.locator(".ui-menu-sub").filter({ has: page.getByRole("menuitemcheckbox") }).first();
  const row = sub.getByRole("menuitemcheckbox").nth(1);
  const before = await row.getAttribute("aria-checked");
  await row.click();
  await expect(row).toHaveAttribute("aria-checked", before === "true" ? "false" : "true");
  await expect(sub).toBeVisible();
  await row.click();
  await expect(row).toHaveAttribute("aria-checked", before ?? "false");
  // Einfachauswahl schließt das Menü
  await page.getByRole("menuitem", { name: "Farbe" }).hover();
  await page.locator(".ui-menu-sub").filter({ hasText: "Lila" }).getByRole("menuitem", { name: "Lila" }).click();
  await expect(page.locator(".ui-menu")).toHaveCount(0);
});

test("Kontextmenü Extern zuweisen: bleibt offen, Haken live", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tk-card").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Extern zuweisen" }).hover();
  const row = page.locator(".ui-menu-sub").getByRole("menuitemcheckbox").first();
  const before = await row.getAttribute("aria-checked");
  await row.click();
  await expect(row).toHaveAttribute("aria-checked", before === "true" ? "false" : "true");
  await row.click();
  await expect(row).toHaveAttribute("aria-checked", before ?? "false");
});

test("Mail Kategorisieren: bleibt offen, Haken live", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".ml-row").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Kategorisieren" }).hover();
  const menu = page.locator(".ui-menu-sub").filter({ has: page.getByRole("menuitemcheckbox") });
  const row = menu.getByRole("menuitemcheckbox").first();
  const before = await row.getAttribute("aria-checked");
  await row.click();
  await expect(row).toHaveAttribute("aria-checked", before === "true" ? "false" : "true");
  await expect(menu).toBeVisible();
  await row.click();
  await expect(row).toHaveAttribute("aria-checked", before ?? "false");
});

test("Termin Teilnehmer: Haken im Popover live", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/calendar");
  await page.locator(".cal-block.is-event").first().click();
  // Teilnehmer seit 0.1.15 (C): Suche + Liste aus Kollegen, Kontakten und Adressen; Auswahl wirkt sofort, die Liste
  // bleibt offen für den nächsten
  const chips = page.locator(".cal-attendee-main");
  const before = await chips.count();
  await page.getByRole("dialog", { name: "Termin" }).getByRole("button", { name: "Hinzufügen", exact: true }).click();
  const list = page.getByRole("listbox", { name: "Teilnehmer" });
  await list.getByRole("option").first().click();
  await expect(chips).toHaveCount(before + 1);
  await expect(list).toBeVisible();
});

test("Mobil: Untermenü Zuweisen als eigenes Menü, bleibt offen, Haken live", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await klassisch(ctx);
  const page = await ctx.newPage();
  await page.goto("#/project/p-sonnenhain/tasks");
  // am Handy startet Aufgaben als Liste (Etappe 2): fürs Kartenmenü aufs Board
  await page.locator(".tk-mtoolbar").getByText("Board", { exact: true }).click();
  await page.getByRole("button", { name: "Aufgabenmenü" }).first().click();
  await page.getByRole("menuitem", { name: "Zuweisen", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Zuweisen" });
  const row = menu.getByRole("menuitemcheckbox").nth(1);
  const before = await row.getAttribute("aria-checked");
  await row.click();
  await expect(row).toHaveAttribute("aria-checked", before === "true" ? "false" : "true");
  await expect(menu).toBeVisible();
  await ctx.close();
});
