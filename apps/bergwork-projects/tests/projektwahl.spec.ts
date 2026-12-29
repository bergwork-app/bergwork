// Nice-to-have 0.1.18 (Rückmeldung 22.11.2026: alle Punkte umsetzen; Notiz interne Notiz nice-to-have-0118):
// Punkt 2 (Seitenleiste ↑/↓/Enter), 3 („Meine“ findet auch die übrigen Projekte), 9 (eine Suchform: Umlaute, ß,
// Trennzeichen), 10 (Strg K ohne Eingabe: zuletzt besuchte Projekte und geöffnete Dateien) und die gemeinsame
// Projektwahl (Tippsuche, Vorschlag mit „Warum“, „Zuletzt“) beim Zuordnen von Mails, „Neu“ in Meine Aufgaben und
// „Tätigkeit wählen“.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

type Snap = { conversations: Record<string, string | null>; projects: { id: string }[]; activities: { projectId: string; end?: string }[] };

async function state(page: Page): Promise<Snap> {
  return page.evaluate(async () => (await window.__bergworkMod("store/store")).getState());
}

/** Fremdes Projekt (nicht unter „Meine“): ohne eigene Aufgaben, Mails, Termine */
async function addForeignProject(page: Page) {
  await page.evaluate(async () => {
    const store = await window.__bergworkMod("store/store");
    store.mutate("Testprojekt", (d: { projects: Record<string, unknown>[] }) => {
      const base = d.projects.find((p) => p.id === "p-lindenweg")!;
      d.projects.push({ ...JSON.parse(JSON.stringify(base)), id: "p-e2e-ried", name: "Zzgrenze Riedbach", number: "25-998", ownerId: "u-jana", memberIds: [] });
    });
  });
}

const sidebarSearch = (page: Page) => page.getByRole("textbox", { name: "Projekt suchen" });

test("Seitenleiste: Suche faltet Umlaute und Trennzeichen, ↑/↓ wählt, Enter öffnet", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  await page.getByRole("button", { name: "Projekte durchsuchen" }).first().click();
  for (const q of ["muehlenhof", "muhlenhof", "26027"]) {
    await sidebarSearch(page).fill(q);
    await expect(page.locator(".sidebar-list .project-row")).toHaveCount(1);
    await expect(page.locator(".sidebar-list .project-row")).toHaveAttribute("data-project", "p-muehlenhof");
  }
  // „26-0“ trifft mehrere: der erste ist vorgewählt, ↓ wandert, Enter öffnet
  await sidebarSearch(page).fill("26-0");
  const rows = page.locator(".sidebar-list .project-row");
  expect(await rows.count()).toBeGreaterThan(2);
  await expect(rows.first()).toHaveClass(/is-cursor/);
  await sidebarSearch(page).press("ArrowDown");
  await sidebarSearch(page).press("ArrowDown");
  await expect(rows.nth(2)).toHaveClass(/is-cursor/);
  await sidebarSearch(page).press("ArrowUp");
  const second = await rows.nth(1).getAttribute("data-project");
  await expect(rows.nth(1)).toHaveClass(/is-cursor/);
  await sidebarSearch(page).press("Enter");
  await expect(page).toHaveURL(new RegExp(`#/project/${second}/`));
  // Suche bleibt offen, Fokus im Feld
  await expect(sidebarSearch(page)).toBeFocused();
});

test("Seitenleiste: Suche unter „Meine“ findet die übrigen Projekte unter „Weitere Projekte“", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  await addForeignProject(page);
  await page.getByRole("radio", { name: "Meine" }).click();
  await expect(page.locator('[data-project="p-e2e-ried"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Projekte durchsuchen" }).first().click();
  await sidebarSearch(page).fill("zzgrenze");
  const group = page.locator(".sidebar-group", { has: page.locator('[data-project="p-e2e-ried"]') });
  await expect(group.locator(".app-group-head")).toContainText("Weitere Projekte");
  await sidebarSearch(page).press("Enter");
  await expect(page).toHaveURL(/#\/project\/p-e2e-ried\//);
  // ohne Suche ist die Gruppe wieder weg
  await page.getByRole("button", { name: "Suche schließen" }).click();
  await expect(page.locator(".app-group-head", { hasText: "Weitere Projekte" })).toHaveCount(0);
});

test("Strg K ohne Eingabe: zuletzt besuchte Projekte und zuletzt geöffnete Dateien oben (#246: eine Gruppe, gemischt)", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  await page.locator('.sidebar-list [data-project="p-uferbogen"]').click();
  await expect(page).toHaveURL(/p-uferbogen/);
  await page.locator('.sidebar-list [data-project="p-muehlenhof"]').click();
  await expect(page).toHaveURL(/p-muehlenhof/);
  // eine Datei über Strg K öffnen (Suchform: „gerate“ findet „Geräteliste“)
  await page.keyboard.press("Control+k");
  await page.locator(".palette input").fill("gerateliste");
  const hit = page.locator(".palette .palette-item", { hasText: "Geräteliste" }).first();
  await hit.waitFor();
  const name = (await hit.locator(".app-ellipsis").first().innerText()).trim();
  await page.keyboard.press("Enter");
  await expect(page.locator(".palette")).toHaveCount(0);
  await page.keyboard.press("Control+k");
  const groups = page.locator(".palette .palette-group");
  await expect(groups.nth(0)).toHaveText("Zuletzt geöffnet");
  await expect(groups.nth(1)).toHaveText("Meine Projekte");
  // ohne Eingabe keine Befehle und keine Arten (#246)
  await expect(page.locator(".palette .palette-group", { hasText: "Befehle" })).toHaveCount(0);
  await expect(page.locator(".palette-kinds")).toHaveCount(0);
  const items = page.locator(".palette .palette-item");
  // gemischt: zuerst die zuletzt geöffnete Datei, dann das zuletzt besuchte Projekt
  await expect(items.nth(0)).toContainText(name);
  await expect(items.nth(1)).toContainText("Absteckung Mühlenhof");
  // das Projekt der Datei wurde zuletzt besucht (Strg K öffnet sie dort)
  await expect(page.locator(".palette .palette-item", { hasText: "Absteckung Mühlenhof" })).toHaveCount(1);
  await expect(items.filter({ hasText: "Teilung Uferbogen 12" })).toHaveCount(1);
  await expect(page.locator(".palette .palette-item", { hasText: name }).first()).toBeVisible();
  // Strg K findet auch mit „muehlenhof“
  await page.locator(".palette input").fill("muehlenhof");
  await expect(items.first()).toContainText("Absteckung Mühlenhof");
});

test("Mail zuordnen: Projektwahl mit Vorschlag und „Warum“, Tippsuche, Enter", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".ml-row").filter({ hasText: "Neue Halle – wo genau abstecken?" }).click({ button: "right" });
  await page.locator("[role='menuitem']").filter({ hasText: "Projekt zuordnen" }).last().click();
  const dialog = page.locator(".pp-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".pp-head").first()).toHaveText("Vorschlag");
  await expect(dialog.locator(".pp-row.is-suggest")).toContainText("Absteckung Mühlenhof");
  await expect(dialog.locator(".pp-why")).toHaveText("Warum: Georg Maier ist Auftraggeber in diesem Projekt");
  // Tippen: „26 021“ (ohne Bindestrich) → Uferbogen, Enter ordnet zu
  await dialog.locator("input").fill("26021");
  await expect(dialog.locator(".pp-row").first()).toContainText("Teilung Uferbogen 12");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await state(page)).conversations["conv-maier-anfrage"]).toBe("p-uferbogen");
  // nächstes Mal steht Uferbogen unter „Zuletzt verwendet“
  await page.locator(".ml-row:not(.is-leaving)").first().click({ button: "right" });
  await page.locator("[role='menuitem']").filter({ hasText: "Projekt zuordnen" }).last().click();
  const recent = dialog.locator(".pp-head", { hasText: "Zuletzt verwendet" });
  await expect(recent).toBeVisible();
  await expect(dialog.locator(".pp-head").filter({ hasText: "Zuletzt verwendet" }).locator("xpath=following-sibling::*[1]")).toContainText("Teilung Uferbogen 12");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("Projektwahl-Fenster: Tab bleibt im Suchfeld, Esc schließt nur das Fenster", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".ml-row").filter({ hasText: "Neue Halle – wo genau abstecken?" }).click();
  await page.locator(".ml-row").filter({ hasText: "Neue Halle – wo genau abstecken?" }).click({ button: "right" });
  await page.locator("[role='menuitem']").filter({ hasText: "Projekt zuordnen" }).last().click();
  const dialog = page.locator(".pp-dialog");
  const input = dialog.locator("input");
  await expect(input).toBeFocused();
  for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
  await expect(input).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  // die geöffnete Mail dahinter bleibt offen
  await expect(page).toHaveURL(/item=conv-maier-anfrage/);
});

test("Meine Aufgaben „Neu“: Projektwahl mit Tippsuche und ↑/↓", async ({ page }) => {
  await page.goto("#/personal/tasks");
  await page.getByRole("button", { name: "Neue Aufgabe" }).first().click();
  // Projekt-Chip des neuen Eintrags (vorbelegt mit dem Projekt der Spalte bzw. leer)
  await page.locator(".tk-composer .tk-chip").first().click();
  const pop = page.locator(".tk-popover .pp");
  await expect(pop).toBeVisible();
  // breit genug für Name und Nummer („Teilung Uferbogen 12  26-021“ ohne Abschneiden)
  expect((await page.locator(".tk-popover").first().boundingBox())!.width).toBeGreaterThanOrEqual(320);
  await pop.locator("input").fill("26-0");
  const rows = pop.locator(".pp-row");
  await expect(rows.first()).toHaveClass(/is-cursor/);
  await pop.locator("input").press("ArrowDown");
  await expect(rows.nth(1)).toHaveClass(/is-cursor/);
  const second = (await rows.nth(1).locator(".pp-name").innerText()).trim();
  await pop.locator("input").press("Enter");
  await expect(pop).toHaveCount(0);
  await expect(page.locator(".tk-composer .tk-chip").first()).toHaveText(second);
});

test("Tätigkeit wählen: Projektwahl, danach die eigenen Aufgaben des Projekts", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".timebar").getByRole("button", { name: "Tätigkeit wählen" }).click();
  const dialog = page.locator(".pp-dialog");
  await expect(dialog).toBeVisible();
  await dialog.locator("input").fill("sonnenhain");
  await page.keyboard.press("Enter");
  // Sonnenhain hat eigene Aufgaben: Menü mit „Projekt allgemein“ und den Aufgaben
  const general = page.locator("[role='menuitem']", { hasText: "Projekt allgemein" });
  await expect(general).toBeVisible();
  await general.click();
  await expect(page.locator(".timebar .activity-project")).toHaveText("Neubau Sonnenhain");
});

test("Aufgaben ohne Projekt: „Neu“ im Kopf öffnet die gemeinsame Projektwahl statt eines Menüs mit allen Projekten", async ({ page }) => {
  await page.goto("#/personal/tasks");
  await page.locator(".tabbar").waitFor();
  const count = async () => page.evaluate(async () => (await window.__bergworkMod("store/store")).getState().tasks.filter((t: { projectId: string }) => t.projectId === "p-muehlenhof").length);
  const before = await count();
  await page.getByRole("button", { name: "Neu", exact: true }).first().click();
  const dialog = page.locator(".pp-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.locator(".ui-menu")).toHaveCount(0);
  await dialog.locator("input").fill("muehlenhof");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect.poll(count).toBe(before + 1);
});

test.describe("Handy 390 px", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("Schublade: Suchform wie am Desktop, unter „Meine“ auch „Weitere Projekte“", async ({ page }) => {
    await page.goto("#/personal/mail");
    await page.locator(".titlebar-context").tap();
    const drawer = page.locator(".mdrawer");
    await expect(drawer).toBeVisible();
    await addForeignProject(page);
    for (const q of ["muehlenhof", "muhlenhof", "26027"]) {
      await drawer.getByRole("searchbox").fill(q);
      await expect(drawer.locator(".mdrawer-project")).toHaveCount(1);
      await expect(drawer.locator(".mdrawer-project")).toContainText("Mühlenhof");
    }
    await drawer.getByRole("radio", { name: "Meine" }).tap();
    await drawer.getByRole("searchbox").fill("zzgrenze");
    await expect(drawer.locator(".mdrawer-group-head", { hasText: "Weitere Projekte" })).toBeVisible();
    await expect(drawer.locator(".mdrawer-project")).toContainText("Zzgrenze Riedbach");
    await expect(drawer.locator(".mdrawer-empty")).toHaveCount(0);
    await drawer.getByRole("searchbox").fill("");
    await expect(drawer.locator(".mdrawer-group-head", { hasText: "Weitere Projekte" })).toHaveCount(0);
  });

  test("Schnelleingabe: der Projekt-Chip öffnet den Zielwähler (gemeinsame Projektwahl)", async ({ page }) => {
    await page.goto("#/personal/tasks");
    await page.locator(".tk-qbar").tap();
    await page.locator(".tk-qinput").fill("Grenzpunkte prüfen");
    await page.locator(".tk-qchip-main").first().tap();
    await expect(page.locator(".ui-menu")).toHaveCount(0);
    const search = page.getByRole("searchbox", { name: "Projekt oder Nummer suchen" });
    await expect(search).toBeVisible();
    await search.fill("26021");
    await page.locator(".bw-pick-row", { hasText: "Teilung Uferbogen 12" }).first().tap();
    await expect(page.locator(".tk-qchip-main").first()).toContainText("Teilung Uferbogen 12");
    await expect(page.locator(".tk-qinput")).toHaveValue("Grenzpunkte prüfen");
  });
});

test("Tätigkeit wählen: vorgewählt ist das erste Projekt, „Tätigkeit beenden“ nur mit ↑", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".timebar").getByRole("button", { name: "Tätigkeit wählen" }).click();
  const dialog = page.locator(".pp-dialog");
  await expect(dialog.locator(".pp-row.is-extra")).toContainText("Tätigkeit beenden");
  await expect(dialog.locator(".pp-row.is-cursor")).toHaveCount(1);
  await expect(dialog.locator(".pp-row.is-cursor")).not.toHaveClass(/is-extra/);
  await page.keyboard.press("ArrowUp");
  await expect(dialog.locator(".pp-row.is-cursor")).toHaveClass(/is-extra/);
  await page.keyboard.press("Escape");
  await expect(page.locator(".timebar .activity-project")).toHaveText("Neubau Sonnenhain");
});
