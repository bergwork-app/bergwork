// Nice-to-have 11–20, Teil Projekte/Dateien/Strg K (Rückmeldung 22.11.2026: ebenfalls umsetzen; Notiz
// interne Notiz nice-to-have-0118, Zeilen P7, P8, P10): Projekte anheften (persönlich, oben in „Meine“ und
// „Alle“, Reihenfolge per Ziehen und Alt ↑/↓), Rückfrage bei geänderter Dateiendung, Strg K öffnet eingefügte Pfade
// und Links.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const menuItem = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
const pinnedRows = (page: Page) => page.locator('.sidebar-list [data-group="pinned"] .project-row');
const pinnedIds = (page: Page) => pinnedRows(page).evaluateAll((rows) => rows.map((r) => r.getAttribute("data-project")));

async function stored(page: Page): Promise<string[] | undefined> {
  return page.evaluate(async () => {
    const s = (await window.__bergworkMod("store/store")).getState();
    return s.personalSetup?.[s.me]?.pinnedProjects;
  });
}

/** Fremdes Projekt (nicht unter „Meine“): ohne eigene Aufgaben, Mails, Termine */
async function addForeignProject(page: Page) {
  await page.evaluate(async () => {
    const store = await window.__bergworkMod("store/store");
    store.mutate("Testprojekt", (d: { projects: Record<string, unknown>[] }) => {
      const base = d.projects.find((p) => p.id === "p-lindenweg")!;
      d.projects.push({ ...JSON.parse(JSON.stringify(base)), id: "p-e2e-fremd", name: "Zzfremd Bachgasse", number: "25-997", ownerId: "u-jana", memberIds: [] });
    });
  });
}

async function pinViaMenu(page: Page, id: string) {
  await page.locator(`.sidebar-list [data-project="${id}"]`).first().click({ button: "right" });
  await menuItem(page, "Anheften").click();
}

test("Anheften: steht oben in „Meine“ auch ohne eigene Arbeit und in „Alle“, Lösen nimmt es wieder heraus", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  await addForeignProject(page);
  await page.getByRole("radio", { name: "Alle" }).click();
  // ohne Aufgaben: unter „Alle“ in „Nichts offen“ (seit 0.1.22, Notiz alle-wie-meine.md), zugeklappt
  const nothing = page.locator('.sidebar-list [data-group="nothing"] .app-group-head button');
  if ((await nothing.getAttribute("aria-expanded")) === "false") await nothing.click();
  await pinViaMenu(page, "p-e2e-fremd");
  await expect(pinnedRows(page)).toHaveCount(1);
  expect(await stored(page)).toEqual(["p-e2e-fremd"]);
  // nicht doppelt: unter „Angeheftet“, nicht noch einmal in der Liste darunter
  await expect(page.locator('.sidebar-list [data-project="p-e2e-fremd"]')).toHaveCount(1);
  await page.getByRole("radio", { name: "Meine" }).click();
  await expect(pinnedIds(page)).resolves.toEqual(["p-e2e-fremd"]);
  // „Angeheftet“ ist die erste Gruppe
  await expect(page.locator(".sidebar-list .sidebar-group").first()).toHaveAttribute("data-group", "pinned");
  // über „…“ lösen
  await pinnedRows(page).first().hover();
  await pinnedRows(page).first().getByRole("button", { name: "Projektmenü" }).click();
  await menuItem(page, "Lösen").click();
  await expect(pinnedRows(page)).toHaveCount(0);
  await expect(page.locator('.sidebar-list [data-project="p-e2e-fremd"]')).toHaveCount(0);
  expect(await stored(page)).toEqual([]);
});

test("Anheften: Reihenfolge mit Alt ↑/↓ und per Ziehen, Fokus bleibt auf der Zeile", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  await page.getByRole("radio", { name: "Alle" }).click();
  for (const id of ["p-sonnenhain", "p-uferbogen", "p-muehlenhof"]) await pinViaMenu(page, id);
  await expect(pinnedIds(page)).resolves.toEqual(["p-sonnenhain", "p-uferbogen", "p-muehlenhof"]);
  // Tastatur
  await pinnedRows(page).first().focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(() => pinnedIds(page)).toEqual(["p-uferbogen", "p-sonnenhain", "p-muehlenhof"]);
  await expect(page.locator('[data-group="pinned"] [data-project="p-sonnenhain"]')).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(() => pinnedIds(page)).toEqual(["p-uferbogen", "p-muehlenhof", "p-sonnenhain"]);
  // am Ende: nichts passiert
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(() => pinnedIds(page)).toEqual(["p-uferbogen", "p-muehlenhof", "p-sonnenhain"]);
  // Menü kennt „Nach oben“ (und am Ende kein „Nach unten“)
  await page.locator('[data-group="pinned"] [data-project="p-sonnenhain"]').click({ button: "right" });
  // Name samt Kürzel („Nach oben Alt ↑“)
  await expect(page.getByRole("menuitem", { name: /^Nach oben/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Nach unten/ })).toHaveCount(0);
  await page.getByRole("menuitem", { name: /^Nach oben/ }).click();
  await expect.poll(() => pinnedIds(page)).toEqual(["p-uferbogen", "p-sonnenhain", "p-muehlenhof"]);
  // Ziehen: letzte Zeile auf die obere Hälfte der ersten
  const from = (await pinnedRows(page).nth(2).boundingBox())!;
  const to = (await pinnedRows(page).nth(0).boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + from.height / 2 - 12, { steps: 3 });
  await page.mouse.move(to.x + 40, to.y + 6, { steps: 8 });
  await expect(page.locator(".app-drop-pill")).toHaveText("Hierher verschieben");
  await page.mouse.up();
  await expect.poll(() => pinnedIds(page)).toEqual(["p-muehlenhof", "p-uferbogen", "p-sonnenhain"]);
  // ein nicht angeheftetes Projekt in die Gruppe ziehen heftet es an der Stelle an
  const loose = page.locator('.sidebar-list .sidebar-group:not([data-group="pinned"]) .project-row').first();
  const looseId = await loose.getAttribute("data-project");
  const lb = (await loose.boundingBox())!;
  const second = (await pinnedRows(page).nth(1).boundingBox())!;
  await page.mouse.move(lb.x + 40, lb.y + lb.height / 2);
  await page.mouse.down();
  await page.mouse.move(lb.x + 40, lb.y + lb.height / 2 - 12, { steps: 3 });
  await page.mouse.move(second.x + 40, second.y + 6, { steps: 8 });
  await expect(page.locator(".app-drop-pill")).toHaveText("Hier anheften");
  await page.mouse.up();
  await expect.poll(() => pinnedIds(page)).toEqual(["p-muehlenhof", looseId, "p-uferbogen", "p-sonnenhain"]);
});

test("Dateien: F2 markiert den Namen ohne Endung; geänderte Endung fragt „Endung ändern?“ – Nein lässt den Namen, Ja benennt um", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx-item").first().waitFor();
  await page.locator(".fx-tree-row").filter({ hasText: "04_Planung" }).first().click();
  await page.locator(".fx-item").filter({ hasText: "Lageplan" }).first().dblclick();
  const file = page.locator('.fx-item[data-kind="file"]').filter({ hasText: "Lageplan_Sonnenhain_Entwurf.pdf" });
  await file.click();
  await page.keyboard.press("F2");
  const input = page.locator(".fx-rename");
  await expect(input).toBeFocused();
  expect(await input.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!))).toBe("Lageplan_Sonnenhain_Entwurf");
  // nur der Name: keine Rückfrage
  await page.keyboard.type("Lageplan_Entwurf");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const renamed = page.locator('.fx-item[data-kind="file"]').filter({ hasText: "Lageplan_Entwurf.pdf" });
  await expect(renamed).toHaveCount(1);
  // Endung ändern → Nein (erst eine andere Datei wählen: ein zweiter Klick auf die gewählte benennt selbst um)
  const other = page.locator('.fx-item[data-kind="file"]').filter({ hasText: "Lageplan_Sonnenhain.dwg" });
  await other.click();
  await renamed.click();
  await page.keyboard.press("F2");
  await expect(input).toBeFocused();
  await input.fill("Lageplan_Entwurf.dwg");
  await input.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Endung ändern?" });
  await expect(dialog).toContainText("Lageplan_Entwurf.pdf → Lageplan_Entwurf.dwg");
  await dialog.getByRole("button", { name: "Nein" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(renamed).toHaveCount(1);
  // Endung ändern → Ja
  await other.click();
  await renamed.click();
  await page.keyboard.press("F2");
  await expect(input).toBeFocused();
  await input.fill("Lageplan_Entwurf.txt");
  await input.press("Enter");
  await page.getByRole("dialog", { name: "Endung ändern?" }).getByRole("button", { name: "Ja" }).click();
  await expect(page.locator('.fx-item[data-kind="file"]').filter({ hasText: "Lageplan_Entwurf.txt" })).toHaveCount(1);
  await expect(renamed).toHaveCount(0);
});

async function paletteOpen(page: Page, text: string) {
  await page.keyboard.press("Control+k");
  const input = page.getByRole("textbox", { name: "Suchbegriff" });
  await input.waitFor();
  await input.fill(text);
  return page.locator(".palette-item").first();
}

test("Strg K: eingefügter App-Pfad, lokaler Pfad, SharePoint- und Teams-Link – erster Treffer „Öffnen: …“", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  // App-Pfad wie aus der Adresszeile (Beispiel aus der Nice-to-have-Liste)
  let first = await paletteOpen(page, "Neubau Sonnenhain\\04_Planung\\Lageplan");
  await expect(first).toContainText("Öffnen: Neubau Sonnenhain\\04_Planung\\Lageplan");
  await expect(first.locator(".palette-sub")).toHaveText("Neubau Sonnenhain");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#\/project\/p-sonnenhain\/files/);
  await expect(page.locator(".fx-address")).toContainText("Lageplan");
  // lokaler Pfad im Sync-Ordner (wie „Pfad kopieren“ ihn liefert)
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  const local = await page.evaluate(async () => {
    const m = await window.__bergworkMod("features/files/copyPath");
    const ws = await window.__bergworkMod("domain/workspace");
    const s = (await window.__bergworkMod("store/store")).getState();
    const folder = s.files.find((f: { rootId: string; name: string; parentId: string | null }) => f.rootId === "root:p-uferbogen" && f.name === "04_Planung" && !f.parentId);
    return m.pathToCopy(s, folder, ws.currentDevice(s, false));
  });
  expect(local).toMatch(/^C:\\Users\\.*\\04_Planung$/);
  first = await paletteOpen(page, local);
  await expect(first).toContainText(`Öffnen: ${local}`);
  await expect(first.locator(".palette-sub")).toHaveText(/Uferbogen/);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#\/project\/p-uferbogen\/files/);
  // Teams-Kanal-Link
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  const channel = await page.evaluate(async () => {
    const s = (await window.__bergworkMod("store/store")).getState();
    const c = s.channels.find((x: { kind: string; projectId?: string }) => x.kind === "channel" && x.projectId);
    return { id: c.id, projectId: c.projectId, name: c.name };
  });
  first = await paletteOpen(page, `https://teams.microsoft.com/l/channel/${encodeURIComponent(`19:${channel.id}@thread.tacv2`)}/${encodeURIComponent(channel.name)}?groupId=x&tenantId=y`);
  await expect(first).toContainText("Öffnen: https://teams.microsoft.com/l/channel/");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`#/project/${channel.projectId}/chat`));
  // normaler Suchtext mit „/“ bleibt Suche (kein Ort)
  await paletteOpen(page, "26/014");
  await expect(page.locator(".palette-item").filter({ hasText: "Öffnen:" })).toHaveCount(0);
});
