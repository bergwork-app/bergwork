// „In neuem Tab öffnen“ (Rückmeldung 23./24.11.2026, interne Notiz fenster-tabs-konzept, Variante A): Tab-Leiste
// ganz rechts, Tab-Fläche neben der Hauptansicht. Öffnen, Schließen mit Rückgängig, Leiste klappt beim
// Überfahren nicht auf (Rückmeldung 26.11. #212; nur F6, nimmt Platz nur von der Tab-Fläche), Neustart, Ordner-Tab, Dateien zwischen links und rechts (kopieren, Umschalt
// verschiebt), Umordnen, schmales Fenster. Herausziehen in ein eigenes Fenster gibt es nur in der Desktop-App
// (Windows-Prüfung mit echter Maus); hier: keine Fenster in der Web-Vorschau, Umordnen statt Herausziehen.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 60_000 });

const rail = (page: Page) => page.locator(".tabs-rail");
const railTabs = (page: Page) => page.locator(".tabs-rail-tab[data-tab-id]");
const pane = (page: Page) => page.locator(".tabs-pane");
const mainPane = (page: Page) => page.locator(".workspace > .main:not(.tabs-pane)");
const row = (page: Page, id: string) => page.locator(`.sidebar-list .project-row[data-project="${id}"]`);

async function openFromMenu(page: Page, target: Locator) {
  await target.click({ button: "right" });
  await page.getByRole("menuitem", { name: "In neuem Tab öffnen" }).click();
}

const projectName = (page: Page, id: string) =>
  page.evaluate(async (pid) => {
    const { getState } = await window.__bergworkMod("store/store");
    return getState().projects.find((p) => p.id === pid)!.name;
  }, id);

test("Ohne Tab keine Leiste; Rechtsklick „In neuem Tab öffnen“: Leiste ganz rechts, Tab neben der unveränderten Hauptansicht", async ({ page }) => {
  await page.goto("#/personal/mail");
  await row(page, "p-sonnenhain").waitFor();
  await expect(rail(page)).toHaveCount(0);
  // kein „In eigenem Fenster öffnen“ mehr im Menü
  await row(page, "p-sonnenhain").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "In eigenem Fenster öffnen" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const before = (await mainPane(page).boundingBox())!;
  await openFromMenu(page, row(page, "p-sonnenhain"));
  await expect(railTabs(page)).toHaveCount(1);
  await expect(pane(page)).toBeVisible();
  const name = await projectName(page, "p-sonnenhain");
  await expect(pane(page).locator(".tabs-place")).toContainText(name);
  // links bleibt der Ort, rechts hat der Tab seine eigenen Reiter
  await expect(page).toHaveURL(/#\/personal\/mail/);
  await expect(mainPane(page).locator(".tab[aria-selected=true]")).toHaveAttribute("data-tab", "mail");
  expect(await pane(page).locator(".tabs [role=tab]").count()).toBeGreaterThan(4);
  // Leiste ganz rechts am Fensterrand, Rahmenfarbe ohne Schatten
  const r = (await rail(page).boundingBox())!;
  expect(Math.round(r.x + r.width)).toBe(1440);
  expect(Math.round(r.width)).toBe(48);
  expect(await rail(page).evaluate((el) => getComputedStyle(el).boxShadow)).toBe("none");
  const chrome = await page.evaluate(() => getComputedStyle(document.querySelector(".workspace")!).backgroundColor);
  expect(await rail(page).evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(chrome);
  // Hauptansicht und Tab teilen sich das Feld: links schmaler, rechts der Tab, dazwischen der Teiler
  const after = (await mainPane(page).boundingBox())!;
  expect(after.x).toBe(before.x);
  expect(after.width).toBeLessThan(before.width);
  await expect(page.locator(".tabs-gutter [role=separator]")).toBeVisible();
  // Reiter im Tab wechseln: nur rechts
  await pane(page).locator(".tab[data-tab=tasks]").click();
  await expect(pane(page).locator(".tab[aria-selected=true]")).toHaveAttribute("data-tab", "tasks");
  await expect(mainPane(page).locator(".tab[aria-selected=true]")).toHaveAttribute("data-tab", "mail");
  await expect(page).toHaveURL(/#\/personal\/mail/);
});

test("Mittelklick öffnet im Hintergrund; Leiste klappt beim Überfahren nicht auf, voller Name als Tooltip, × an der Kachel schließt", async ({ page }) => {
  await page.goto("#/personal/files");
  await row(page, "p-sonnenhain").waitFor();
  await openFromMenu(page, row(page, "p-sonnenhain"));
  await expect(railTabs(page)).toHaveCount(1);
  const first = await railTabs(page).first().getAttribute("data-tab-id");
  await row(page, "p-uferbogen").click({ button: "middle" });
  await expect(railTabs(page)).toHaveCount(2);
  // der aktive Tab bleibt (Hintergrund-Tab wie im Browser)
  await expect(page.locator(".tabs-rail-tab.is-on")).toHaveAttribute("data-tab-id", first!);

  // Rückmeldung 26.11.: die Tab-Leiste nicht beim Darüberfahren aufklappen, der volle Name steht im Tooltip
  const left = (await mainPane(page).boundingBox())!;
  const right = (await pane(page).boundingBox())!;
  const second = railTabs(page).nth(1);
  const b = (await second.boundingBox())!;
  await page.mouse.move(b.x + 18, b.y + 18);
  await page.waitForTimeout(900);
  await expect(rail(page)).not.toHaveClass(/is-open/);
  expect(Math.round((await rail(page).boundingBox())!.width)).toBe(48);
  expect(await mainPane(page).boundingBox()).toEqual(left);
  expect(await pane(page).boundingBox()).toEqual(right);
  const uferbogen = await projectName(page, "p-uferbogen");
  expect((await second.getAttribute("data-tip"))!.startsWith(uferbogen)).toBe(true);
  // auch ein passiver Tab lässt sich schließen und öffnen: × beim Überfahren, Klick auf die
  // Kachel öffnet, Klick auf das × schließt
  const close = second.getByRole("button", { name: "Tab schließen" });
  await expect(close).toBeVisible();
  await second.click({ position: { x: 14, y: 26 } });
  await expect(second).toHaveClass(/is-on/);
  await expect(railTabs(page)).toHaveCount(2);
  await second.hover();
  await close.click();
  await expect(railTabs(page)).toHaveCount(1);
  await expect(rail(page)).not.toHaveClass(/is-open/);
  // nicht überfahren: kein × zu sehen
  await page.mouse.move(left.x + 200, left.y + 200);
  await expect(railTabs(page).first().getByRole("button", { name: "Tab schließen" })).toBeHidden();
  // Mittelklick auf die Kachel schließt ebenfalls
  await railTabs(page).first().click({ button: "middle" });
  await expect(railTabs(page)).toHaveCount(0);
});

test("Schließen mit Rückgängig, Strg W und Strg Umschalt T; nach dem Neustart sind die Tabs wieder da", async ({ page }) => {
  await page.goto("#/personal/mail");
  await row(page, "p-sonnenhain").waitFor();
  const full = (await mainPane(page).boundingBox())!;
  await openFromMenu(page, row(page, "p-sonnenhain"));
  await openFromMenu(page, page.locator(".sidebar-areas .area-row").nth(1));
  await expect(railTabs(page)).toHaveCount(2);
  await pane(page).getByRole("button", { name: "Tab schließen" }).click();
  await expect(railTabs(page)).toHaveCount(1);
  const toast = page.locator(".app-toast").filter({ hasText: "geschlossen" });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Rückgängig" }).click();
  await expect(railTabs(page)).toHaveCount(2);
  // Strg W schließt den aktiven Tab, Strg Umschalt T holt ihn zurück
  await pane(page).locator(".tabbar").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+w");
  await expect(railTabs(page)).toHaveCount(1);
  await page.keyboard.press("Control+Shift+T");
  await expect(railTabs(page)).toHaveCount(2);
  // Reiter im Tab und aktiver Tab bleiben nach dem Neustart
  await pane(page).locator(".tab[data-tab=calendar]").click();
  const active = await page.locator(".tabs-rail-tab.is-on").getAttribute("data-tab-id");
  await page.waitForTimeout(400);
  await page.reload();
  // Tab-Fläche lädt nach dem Start nach
  await expect(railTabs(page)).toHaveCount(2, { timeout: 20_000 });
  await expect(page.locator(".tabs-rail-tab.is-on")).toHaveAttribute("data-tab-id", active!);
  await expect(pane(page).locator(".tab[aria-selected=true]")).toHaveAttribute("data-tab", "calendar");
  // letzter Tab zu: Leiste und Teilung verschwinden, links wieder volle Breite
  await pane(page).getByRole("button", { name: "Tab schließen" }).click();
  await pane(page).getByRole("button", { name: "Tab schließen" }).click();
  await expect(rail(page)).toHaveCount(0);
  await expect(pane(page)).toHaveCount(0);
  // Rückmeldung 26.11.: nach dem Schließen des letzten Tabs rückt die linke Seite nicht zurück
  await expect(page.locator(".workspace")).not.toHaveClass(/has-tabs|tabs-collapsed|tabs-narrow/);
  await expect.poll(async () => Math.round((await mainPane(page).boundingBox())!.width)).toBe(Math.round(full.width));
  // auch ohne Neustart: ein Tab auf, wieder zu
  await openFromMenu(page, row(page, "p-sonnenhain"));
  await expect(railTabs(page)).toHaveCount(1);
  await pane(page).getByRole("button", { name: "Tab schließen" }).click();
  await expect(pane(page)).toHaveCount(0);
  await expect.poll(async () => Math.round((await mainPane(page).boundingBox())!.width)).toBe(Math.round(full.width));
});

test("Tabs in der Leiste umordnen; Rechtsklick auf einen Tab", async ({ page }) => {
  await page.goto("#/personal/mail");
  await row(page, "p-sonnenhain").waitFor();
  await openFromMenu(page, row(page, "p-sonnenhain"));
  await openFromMenu(page, page.locator(".sidebar-areas .area-row").nth(1));
  // der allererste Tab lädt das Tab-Modul nach (Vorladen im Leerlauf kann unter Last noch laufen): erst beide da
  await expect(railTabs(page)).toHaveCount(2);
  const ids = await railTabs(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.tabId));
  const order = () => railTabs(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.tabId));
  // natives Ziehen wie ein Browser-Tab (#215): mitschreiben, dass es wirklich über dragstart/drop läuft
  await page.evaluate(() => {
    const log: string[] = [];
    (window as unknown as { __tabDnd: string[] }).__tabDnd = log;
    // nach den Handlern der App (Blasenphase): erst dann trägt dragstart das Kennzeichen
    for (const t of ["dragstart", "drop", "dragend"]) window.addEventListener(t, (e) => log.push(`${t}:${[...((e as DragEvent).dataTransfer?.types ?? [])].join(",")}`));
  });
  const a = (await railTabs(page).nth(0).boundingBox())!;
  const b = (await railTabs(page).nth(1).boundingBox())!;
  await page.mouse.move(a.x + 18, a.y + 18);
  await page.mouse.down();
  await page.mouse.move(a.x + 18, a.y + 30, { steps: 3 });
  await page.mouse.move(b.x + 18, b.y + b.height - 4, { steps: 6 });
  // während des Ziehens: der gezogene Tab ist angehoben, die Einfügemarke steht am Ende der Leiste
  await expect(railTabs(page).first()).toHaveClass(/is-lifted/);
  await expect(page.locator(".tabs-rail-list")).toHaveClass(/is-insert-end/);
  await page.mouse.up();
  await expect.poll(order).toEqual([ids[1], ids[0]]);
  const dnd = await page.evaluate(() => (window as unknown as { __tabDnd: string[] }).__tabDnd);
  const starts = dnd.filter((x) => x.startsWith("dragstart:"));
  expect(starts.length).toBeGreaterThan(0);
  expect(starts.every((x) => x.includes("application/x-bergwork-tab"))).toBe(true);
  expect(dnd.some((x) => x.startsWith("drop:"))).toBe(true);
  // links neben der Leiste losgelassen: in der Web-Vorschau gibt es kein eigenes Fenster – nichts geht verloren
  const c = (await railTabs(page).nth(0).boundingBox())!;
  await page.mouse.move(c.x + 18, c.y + 18);
  await page.mouse.down();
  await page.mouse.move(c.x - 60, c.y + 30, { steps: 4 });
  await page.mouse.move(c.x - 400, c.y + 200, { steps: 6 });
  await page.mouse.up();
  await expect(railTabs(page)).toHaveCount(2);
  expect(await order()).toEqual([ids[1], ids[0]]);
  await expect(railTabs(page).first()).not.toHaveClass(/is-lifted/);
  // Web-Vorschau: kein eigenes Fenster (nur Desktop), aber Links zeigen, Link kopieren, Schließen
  await railTabs(page).first().click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "In eigenem Fenster öffnen" })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Links zeigen" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Andere Tabs schließen" }).click();
  await expect(railTabs(page)).toHaveCount(1);
});

test("Ordner „In neuem Tab öffnen“ (Dateien): eigener Tab in diesem Ordner, Titel = Ordner", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  const folder = mainPane(page).locator(".fx-item[data-kind=folder]").first();
  await expect(folder).toBeVisible({ timeout: 20_000 });
  const name = (await folder.locator(".fx-name").first().textContent())!.trim();
  await openFromMenu(page, folder);
  await expect(railTabs(page)).toHaveCount(1);
  await expect(railTabs(page).first()).toHaveAttribute("aria-label", name);
  await expect(pane(page).locator(".fx-crumb.is-last")).toContainText(name);
  // links bleibt der Projektordner
  await expect(mainPane(page).locator(".fx-crumb.is-last")).not.toContainText(name);
  // Mittelklick auf einen Ordner: noch ein Tab, auch wenn derselbe Ordner schon offen ist
  await folder.click({ button: "middle" });
  await expect(railTabs(page)).toHaveCount(2);
});

/** Natives Ziehen einer Datei von einer Seite auf einen Ordner der anderen (gleiche Übergabe wie im Browser) */
async function dragFile(page: Page, from: Locator, to: Locator, keys: { shiftKey?: boolean } = {}) {
  await from.click();
  const dt = await page.evaluateHandle(() => new DataTransfer());
  await from.dispatchEvent("dragstart", { dataTransfer: dt });
  await to.dispatchEvent("dragenter", { dataTransfer: dt, ...keys });
  await to.dispatchEvent("dragover", { dataTransfer: dt, ...keys });
  const hint = (await page.locator(".app-drop-pill[data-at=cursor]").textContent().catch(() => "")) ?? "";
  await to.dispatchEvent("drop", { dataTransfer: dt, ...keys });
  await from.dispatchEvent("dragend", { dataTransfer: dt }).catch(() => undefined);
  return hint;
}

const filesNamed = (page: Page, n: string) =>
  page.evaluate(async (name) => {
    const { getState } = await window.__bergworkMod("store/store");
    return getState().files.filter((f) => f.name === name && !f.trashedAt).map((f) => f.parentId);
  }, n);

test("Datei von links nach rechts: kopiert wie zwischen Fenstern (auch in derselben Ablage), Umschalt verschiebt", async ({ page }) => {
  // links: ein Ordner mit Dateien; rechts: dasselbe Projekt als Tab (derselbe Ort links und rechts ist erlaubt)
  await page.goto("#/project/p-sonnenhain/files");
  const folders = mainPane(page).locator(".fx-item[data-kind=folder]");
  await expect(folders.first()).toBeVisible({ timeout: 20_000 });
  const targetName = (await folders.nth(1).locator(".fx-name").first().textContent())!.trim();
  await openFromMenu(page, row(page, "p-sonnenhain"));
  await expect(pane(page)).toBeVisible();
  await pane(page).locator(".tab[data-tab=files]").click();
  // links in einen Ordner mit Dateien wechseln
  const withFiles = await page.evaluate(async () => {
    const { getState } = await window.__bergworkMod("store/store");
    const s = getState();
    const root = s.fileRoots.find((r) => r.projectId === "p-sonnenhain" && !r.linked)!;
    const top = s.files.filter((f) => f.rootId === root.id && f.parentId === null && f.kind === "folder" && !f.trashedAt);
    const holder = top.find((f) => s.files.filter((c) => c.parentId === f.id && c.kind === "file" && !c.trashedAt).length >= 2)!;
    return holder.name;
  });
  await mainPane(page).locator(".fx-item[data-kind=folder]", { hasText: withFiles }).dblclick();
  const file = mainPane(page).locator(".fx-item[data-kind=file]").first();
  await expect(file).toBeVisible();
  const fileName = (await file.locator(".fx-name").first().textContent())!.trim();
  const target = pane(page).locator(".fx-item[data-kind=folder]", { hasText: targetName }).first();
  await expect(target).toBeVisible();
  const before = (await filesNamed(page, fileName)).length;
  // ohne Taste: kopieren (innerhalb einer Seite wäre es in derselben Ablage verschieben)
  expect(await dragFile(page, file, target)).toContain("kopieren");
  await expect.poll(async () => (await filesNamed(page, fileName)).length).toBe(before + 1);
  // mit Umschalt: verschieben (eine andere Datei – die erste liegt jetzt schon im Ziel, das gäbe eine Rückfrage)
  const file2 = mainPane(page).locator(".fx-item[data-kind=file]").nth(1);
  const name2 = (await file2.locator(".fx-name").first().textContent())!.trim();
  const count2 = (await filesNamed(page, name2)).length;
  expect(await dragFile(page, file2, target, { shiftKey: true })).toContain("verschieben");
  await expect.poll(async () => (await filesNamed(page, name2)).length).toBe(count2);
  await expect(mainPane(page).locator(".fx-item[data-kind=file]", { hasText: name2 })).toHaveCount(0);
});

test("Schmales Fenster: eine Seite zur Zeit, oben in der Leiste die Hauptansicht", async ({ page }) => {
  // halbes Büro-Fenster (#320): Desktop mit Symbolleiste; bei 1000 px reicht der Platz seit der Symbolleiste für zwei
  // Seiten nebeneinander. Das Projekt kommt aus der eingeblendeten Projektleiste, danach Klick daneben.
  await page.setViewportSize({ width: 754, height: 760 });
  await page.goto("#/personal/mail");
  await page.locator(".app-rail-toggle").click();
  await row(page, "p-sonnenhain").waitFor();
  await openFromMenu(page, row(page, "p-sonnenhain"));
  await page.locator(".app-rail-sep").click({ force: true });
  await expect(page.locator(".app-rail-flyout")).toHaveCount(0);
  await expect(pane(page)).toBeVisible();
  await expect(mainPane(page)).toBeHidden();
  await expect(page.locator(".tabs-gutter")).toBeHidden();
  const mainEntry = rail(page).getByRole("tab", { name: "Hauptansicht" });
  await expect(mainEntry).toBeVisible();
  await mainEntry.click();
  await expect(mainPane(page)).toBeVisible();
  await expect(pane(page)).toBeHidden();
  await railTabs(page).first().click();
  await expect(pane(page)).toBeVisible();
  // breiter: beide nebeneinander
  await page.setViewportSize({ width: 1440, height: 760 });
  await expect(mainPane(page)).toBeVisible();
  await expect(pane(page)).toBeVisible();
  await expect(rail(page).getByRole("tab", { name: "Hauptansicht" })).toHaveCount(0);
});

test("Handy: kein Menüeintrag, keine Leiste", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("#/personal/mail");
  await page.waitForTimeout(500);
  await expect(rail(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "In neuem Tab öffnen" })).toHaveCount(0);
});

test("Tab-Seite einklappen (Rückmeldung 24.11.): Klick auf den aktiven Tab, links volle Breite, Tabs bleiben; gemerkt", async ({ page }) => {
  await page.goto("#/personal/mail");
  await row(page, "p-sonnenhain").waitFor();
  const full = (await mainPane(page).boundingBox())!.width;
  await openFromMenu(page, row(page, "p-sonnenhain"));
  await openFromMenu(page, page.locator(".sidebar-areas .area-row").nth(1));
  await expect(railTabs(page)).toHaveCount(2);
  const split = (await mainPane(page).boundingBox())!.width;
  expect(split).toBeLessThan(full - 200);
  // Klick auf den aktiven Tab: eingeklappt
  await page.locator(".tabs-rail-tab.is-on").click();
  await expect(pane(page)).toBeHidden();
  await expect(railTabs(page)).toHaveCount(2);
  await expect(page.locator(".tabs-rail-tab.is-on")).toHaveCount(0);
  expect((await mainPane(page).boundingBox())!.width).toBeGreaterThan(split + 200);
  // nach dem Neustart weiter eingeklappt
  await page.waitForTimeout(400);
  await page.reload();
  // Tab-Fläche lädt nach dem Start nach
  await expect(railTabs(page)).toHaveCount(2, { timeout: 20_000 });
  await expect(pane(page)).toBeHidden();
  // Klick auf einen Tab: mit ihm wieder aufgeklappt
  const first = await railTabs(page).first().getAttribute("data-tab-id");
  await railTabs(page).first().click();
  await expect(pane(page)).toBeVisible();
  await expect(page.locator(".tabs-rail-tab.is-on")).toHaveAttribute("data-tab-id", first!);
  // Strg Alt B klappt ein und auf
  await page.keyboard.press("Control+Alt+b");
  await expect(pane(page)).toBeHidden();
  await page.keyboard.press("Control+Alt+b");
  await expect(pane(page)).toBeVisible();
  // Rechtsklick auf eine freie Stelle der Leiste
  const r = (await rail(page).boundingBox())!;
  await page.mouse.click(r.x + r.width / 2, r.y + r.height - 40, { button: "right" });
  await page.getByRole("menuitem", { name: "Tab-Seite einklappen" }).click();
  await expect(pane(page)).toBeHidden();
});

test("Suche: Strg Enter öffnet den Treffer als Tab, die Hauptansicht bleibt", async ({ page }) => {
  await page.goto("#/personal/mail");
  await row(page, "p-sonnenhain").waitFor();
  const name = await projectName(page, "p-sonnenhain");
  await page.keyboard.press("Control+k");
  await page.locator(".palette-input input").fill(name.split(" ").pop()!);
  await expect(page.locator(".palette-item").first()).toBeVisible();
  await page.keyboard.press("Control+Enter");
  await expect(railTabs(page)).toHaveCount(1);
  await expect(pane(page).locator(".tabs-place")).toContainText(name);
  await expect(page).toHaveURL(/#\/personal\/mail/);
});

test("Aufgeklappte Leiste (Tastatur): rechts nur enger, kein Umbau (Spalten, Reiterbeschriftung bleiben)", async ({ page }) => {
  await page.goto("#/personal/mail");
  await row(page, "p-sonnenhain").waitFor();
  await openFromMenu(page, row(page, "p-sonnenhain"));
  await pane(page).locator(".tab[data-tab=files]").click();
  await expect(pane(page).locator(".fx-head")).toBeVisible();
  const shape = () =>
    pane(page).evaluate((el) => ({
      cols: el.querySelectorAll(".fx-head [role=columnheader]").length,
      labels: [...el.querySelectorAll(".tab .tab-label")].filter((l) => getComputedStyle(l).display !== "none").length,
    }));
  const before = await shape();
  // aufgeklappt nur noch mit der Tastatur (F6: Tab, dann Leiste); Überfahren klappt nicht auf (#212)
  // F6 reihum: Hauptansicht → Tab → Leiste
  for (let i = 0; i < 3 && !(await rail(page).evaluate((el) => el.contains(document.activeElement))); i += 1) await page.keyboard.press("F6");
  await expect(rail(page)).toHaveClass(/is-open/);
  expect(await pane(page).evaluate((el) => getComputedStyle(el.querySelector(".tabs-pane-ref")!).getPropertyValue("--tabs-slack").trim())).toBe("184px");
  expect(await shape()).toEqual(before);
});

test("Eigenschaften im Tab: öffnen sich in der Tab-Fläche, nicht in der Hauptansicht (Konzept 3.12)", async ({ page }) => {
  await page.goto("#/project/p-uferbogen/mail");
  await row(page, "p-sonnenhain").waitFor();
  await openFromMenu(page, row(page, "p-sonnenhain"));
  await pane(page).getByRole("button", { name: "Eigenschaften" }).click();
  await expect(pane(page).locator(".peek-slot")).toBeVisible();
  await expect(mainPane(page).locator(".peek-slot")).toHaveCount(0);
  // Schließen im Panel schließt nur das Panel des Tabs
  await pane(page).locator(".peek-slot").getByRole("button", { name: "Schließen" }).click();
  await expect(pane(page).locator(".peek-slot")).toHaveCount(0);
});
