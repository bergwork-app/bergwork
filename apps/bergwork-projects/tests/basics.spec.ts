// Basics wie Explorer/Outlook, die mit 0.1.20 dazukamen (interne Notiz basics-0121).
import { expect, test, type Page } from "@playwright/test";

async function photos(page: Page) {
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx-tree-row").filter({ hasText: "07_Bilder" }).first().click();
  const rows = page.locator('.fx-item[data-kind="file"]');
  await rows.nth(2).waitFor();
  return rows;
}
const selectedIds = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.fx-item[aria-selected="true"]')].map((e) => (e as HTMLElement).dataset.id));

test("Dateien: Entf wählt danach den nächsten Eintrag", async ({ page }) => {
  const rows = await photos(page);
  const next = await rows.nth(1).getAttribute("data-id");
  await rows.nth(0).click();
  await page.keyboard.press("Delete");
  await expect.poll(() => selectedIds(page)).toEqual([next]);
});

test("Dateien: Umschalt+F10 öffnet das Menü der Auswahl und behält sie", async ({ page }) => {
  const rows = await photos(page);
  await rows.nth(0).click();
  await rows.nth(1).click({ modifiers: ["Shift"] });
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: /^Löschen/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Öffnen/ })).toBeDisabled();
  await page.keyboard.press("Escape");
  expect((await selectedIds(page)).length).toBe(2);
});

test("Aufgaben: Entf und F2 auf der fokussierten Karte", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const cards = page.locator(".tk-card[data-task-id]");
  await cards.nth(2).waitFor();
  const n = await cards.count();
  await cards.nth(0).focus();
  await page.keyboard.press("F2");
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest(".tk-card-title"))).toBe(true);
  await page.keyboard.press("Escape");
  await cards.nth(0).focus();
  await page.keyboard.press("Delete");
  await expect(cards).toHaveCount(n - 1);
});

test("Projekte: Sortierung bleibt nach dem Neuladen", async ({ page }) => {
  await page.goto("#/company/projects");
  const names = () => page.evaluate(() => [...document.querySelectorAll(".pv-table tbody .pv-name")].map((e) => e.textContent).join("|"));
  await page.locator(".pv-table tbody .pv-name").nth(2).waitFor();
  await page.locator(".pv-table th .th-sort").filter({ hasText: /Name|Projekt/ }).first().click();
  await page.locator(".pv-table th .th-sort").filter({ hasText: /Name|Projekt/ }).first().click();
  const before = await names();
  await page.reload();
  await page.locator(".pv-table tbody .pv-name").nth(2).waitFor();
  expect(await names()).toBe(before);
});

// #413: Der schnelle Fall – klicken, sobald die ersten Zeilen stehen (noch ladend „…“ oder frisch aus dem Index),
// gleich weit scrollen und Umschalt-Klick, ohne auf geladene Zeilen zu warten. Vorher holte das Drücken die Zeile in
// den Zustand, React baute sie neu auf, und der Klick ging ins Leere (Bereich dann nur eine Datei).
const grosserOrdner = async (page: Page) => {
  test.setTimeout(180_000);
  await page.goto("?seed=gross#/project/p-g299/files");
  await page.locator(".fx-item").first().waitFor({ timeout: 150_000 });
  await page.locator('.fx-item[data-kind="folder"]', { hasText: "Punktwolke Export" }).first().dblclick();
  // erste Zeile aus dem Index (ladend oder Vorschau), nicht mehr die des Ordners darüber
  await page.locator('.fx-item[data-id^="@ix"]').first().waitFor({ timeout: 60_000 });
};
const indexAuswahl = (page: Page) => async () => Number((await page.locator(".fx-peek-name").innerText()).replace(/\D/g, ""));
const weitScrollen = (page: Page) =>
  page.evaluate(() => {
    const body = document.querySelector<HTMLElement>(".fx-body")!;
    body.scrollTop = (document.querySelector<HTMLElement>(".fx-body .fx-item")?.offsetHeight ?? 34) * 3000;
  });
/** Mitte der Liste, sobald dort eine Zeile gezeichnet ist (das Zeilenfenster ist nachgerückt); ihre ID */
async function zeileInDerMitte(page: Page) {
  const b = (await page.locator(".fx-body").boundingBox())!;
  const p = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const id = () => page.evaluate(({ x, y }) => (document.elementFromPoint(x, y)?.closest(".fx-item") as HTMLElement | null)?.dataset.id ?? null, p);
  return { ...p, id };
}
/** Zeile oben bzw. unten in der Liste (unter dem Kopf), sobald das Zeilenfenster dort steht: ausgewählt? */
async function amRand(page: Page, wo: "oben" | "unten") {
  await page.evaluate((w) => {
    const body = document.querySelector<HTMLElement>(".fx-body")!;
    body.scrollTop = w === "oben" ? 0 : body.scrollHeight;
  }, wo);
  const b = (await page.locator(".fx-body").boundingBox())!;
  const head = (await page.locator(".fx-head").boundingBox())?.height ?? 36;
  // unten liegt unter der letzten Zeile noch Rand (~45 px)
  const p = { x: b.x + b.width / 2, y: wo === "oben" ? b.y + head + 10 : b.y + b.height - 70 };
  return () => page.evaluate(({ x, y }) => (document.elementFromPoint(x, y)?.closest(".fx-item") as HTMLElement | null)?.getAttribute("aria-selected") ?? null, p);
}
async function umschaltKlick(page: Page, p: { x: number; y: number }) {
  await page.keyboard.down("Shift");
  await page.mouse.click(p.x, p.y);
  await page.keyboard.up("Shift");
}

test("Sehr großer Ordner (Index): Strg A wählt alle, Umschalt-Klick über nicht geladene Zeilen", async ({ page }) => {
  await grosserOrdner(page);
  // sofort, ohne auf geladene Zeilen zu warten
  await page.locator(".fx-body .fx-item").first().click();
  await weitScrollen(page);
  const mitte = await zeileInDerMitte(page);
  // nur bis die Zeile gezeichnet ist – geladen oder noch „…“
  await expect.poll(mitte.id).not.toBeNull();
  await umschaltKlick(page, mitte);
  // weit über die geladenen Zeilen (Seite ± 250) hinaus: der Bereich kommt aus dem Index. Die Vorschau (mit der Zahl)
  // bleibt nach einem Umschalt-Klick zu, solange sie es war – also an den Zeilen prüfen: die angeklickte, die über ihr
  // im Bild und ganz oben die erste (der erste Klick) sind ausgewählt
  const getroffen = () => page.evaluate(({ x, y }) => (document.elementFromPoint(x, y)?.closest(".fx-item") as HTMLElement | null)?.getAttribute("aria-selected") ?? null, { x: mitte.x, y: mitte.y });
  await expect.poll(getroffen, { timeout: 30_000 }).toBe("true");
  await expect(page.locator(".fx-body .fx-item").first()).toHaveAttribute("aria-selected", "true");
  await expect.poll(await amRand(page, "oben"), { timeout: 30_000 }).toBe("true");
  // die fokussierte Zeile ist beim Scrollen aus dem Zeilenfenster gefallen: Fokus wieder in die Liste (wie mit Tab)
  await page.locator(".fx-body").focus();
  await page.keyboard.press("Control+a");
  // alle aus dem Index, auch ganz unten (nie geladen)
  await expect.poll(await amRand(page, "unten"), { timeout: 60_000 }).toBe("true");
});

test("Sehr großer Ordner (Index): geladene Zeilen – Klick wählt eine, Umschalt-Klick weit unten den Bereich", async ({ page }) => {
  await grosserOrdner(page);
  const count = indexAuswahl(page);
  await page.locator('.fx-item[data-id^="@ix:"]').nth(10).waitFor({ timeout: 60_000 });
  const erste = page.locator(".fx-body .fx-item").first();
  const name = await erste.locator(".fx-name").textContent();
  await erste.click();
  await expect(page.locator('.fx-item[aria-selected="true"] .fx-name')).toHaveText([name!]);
  // Vorschau offen (erst nach der Doppelklick-Zeit): sie bleibt beim Umschalt-Klick und zeigt die Zahl
  await expect(page.locator(".fx-peek-name")).toHaveText(name!);
  await weitScrollen(page);
  const mitte = await zeileInDerMitte(page);
  // Zeile dort geladen (keine „…“ mehr)
  await expect.poll(mitte.id, { timeout: 30_000 }).toMatch(/^(@ix:|f-)/);
  await umschaltKlick(page, mitte);
  await expect.poll(count, { timeout: 30_000 }).toBeGreaterThan(1000);
});

// Ursache von basics:58 (Trace 27.11. 23:44): der Index wuchs noch, die Zeilen rückten zwischen Drücken und Loslassen
// eine weiter – der Klick landete auf der Liste statt auf der Zeile und hob die Auswahl auf (kein Anker für den
// folgenden Umschalt-Klick). Wie im Explorer zählt die Zeile, auf der gedrückt wurde.
test("Dateien: Klick zählt für die gedrückte Zeile, auch wenn die Liste beim Loslassen nachrückt", async ({ page }) => {
  const rows = await photos(page);
  const target = rows.nth(1);
  const id = await target.getAttribute("data-id");
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  // Nachladen während des Klicks: eine neue Datei, nach Namen ganz oben – alle Zeilen rücken eine Position nach unten
  await page.evaluate(async (folderRow) => {
    const store = await window.__bergworkMod("store/store");
    type F = { id: string; rootId: string; parentId: string | null; name: string; kind: string };
    const s = store.getState() as { files: F[]; me: string };
    const sib = s.files.find((f) => f.id === folderRow)!;
    const at = new Date().toISOString();
    store.applyExternal((d: { files: unknown[] }) => void d.files.push({ id: "f-nachgeladen", rootId: sib.rootId, parentId: sib.parentId, name: "000 nachgeladen.jpg", kind: "file", size: 1, mime: "image/jpeg", createdAt: at, modifiedAt: at, modifiedBy: s.me }));
  }, id);
  await expect(page.locator('.fx-item[data-id="f-nachgeladen"]')).toBeVisible();
  // Zeile unter dem Zeiger ist jetzt eine andere
  expect(await page.evaluate(([x, y]) => (document.elementFromPoint(x!, y!)?.closest(".fx-item") as HTMLElement | null)?.dataset.id, [box.x + box.width / 2, box.y + box.height / 2])).not.toBe(id);
  await page.mouse.up();
  await expect.poll(() => selectedIds(page)).toEqual([id]);
});

test("Dateien: Spaltenbreite am Kopfrand ziehen, bleibt nach dem Neuladen, Doppelklick passt zum Inhalt, sortiert dabei nicht", async ({ page }) => {
  await photos(page);
  const head = page.locator(".fx-head .fx-th").filter({ hasText: "Typ" }).first();
  const order = () => page.evaluate(() => [...document.querySelectorAll(".fx-item .fx-name")].map((e) => e.textContent).join("|"));
  const before = await order();
  const w0 = (await head.boundingBox())!.width;
  const grip = head.locator(".app-col-grip");
  const g = (await grip.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + 90, g.y + g.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await head.boundingBox())!.width)).toBeGreaterThan(w0 + 60);
  expect(await order()).toBe(before);
  const wide = Math.round((await head.boundingBox())!.width);
  await page.reload();
  await page.locator(".fx-tree-row").filter({ hasText: "07_Bilder" }).first().click();
  await page.locator('.fx-item[data-kind="file"]').nth(2).waitFor();
  await expect.poll(async () => Math.round((await head.boundingBox())!.width)).toBe(wide);
  await head.locator(".app-col-grip").dblclick();
  await expect.poll(async () => Math.round((await head.boundingBox())!.width)).toBeLessThan(wide);
  expect(await order()).toBe(before);
});

test("Dateien: F2 auf einer Auswahl benennt alle um (Name (1), (2) …), ein Rückgängig stellt alle wieder her", async ({ page }) => {
  const rows = await photos(page);
  const names = () => page.evaluate(() => [...document.querySelectorAll('.fx-item[data-kind="file"] .fx-name')].map((e) => e.textContent ?? ""));
  const before = await names();
  await rows.nth(0).click();
  // Vorschau offen wie im Büro (normaler Klick öffnet sie, Umschalt-Klick lässt sie seit #211 nur offen)
  await page.locator(".fx-peek-pane").waitFor({ timeout: 3_000 });
  await rows.nth(2).click({ modifiers: ["Shift"] });
  await page.keyboard.press("F2");
  const input = page.locator(".fx-rename input, input.fx-rename").first();
  await input.waitFor();
  await input.fill("Baustelle");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await names()).filter((n) => /^Baustelle \(\d\)/.test(n)).length).toBe(3);
  expect((await page.locator('.fx-item[aria-selected="true"]').count())).toBe(3);
  await page.getByRole("button", { name: "Rückgängig" }).first().click();
  await expect.poll(async () => (await names()).sort().join("|")).toBe([...before].sort().join("|"));
});

test("Dateien: getippter Name überlebt den Neuaufbau der Zeile (Vorschau/Fensterbreite wechselt die Darstellung)", async ({ page }) => {
  // Ursache des Wacklers in basics:103 (Trace 26.11.): die Vorschau öffnete während der Eingabe, die Liste wurde
  // zweizeilig, das Feld entstand neu mit dem alten Namen – Enter benannte alle nach dem alten Namen um
  const rows = await photos(page);
  const names = () => page.evaluate(() => [...document.querySelectorAll('.fx-item[data-kind="file"] .fx-name')].map((e) => e.textContent ?? ""));
  await rows.nth(0).click();
  // Vorschau offen wie im Büro (normaler Klick öffnet sie, Umschalt-Klick lässt sie seit #211 nur offen)
  await page.locator(".fx-peek-pane").waitFor({ timeout: 3_000 });
  await rows.nth(2).click({ modifiers: ["Shift"] });
  await page.keyboard.press("F2");
  const input = page.locator(".fx-rename input, input.fx-rename").first();
  await input.waitFor();
  await input.fill("Baustelle");
  // Darstellung wechseln, während das Feld offen ist (Spalten → zweizeilig → Spalten). Seit #214 bricht die Liste neben
  // der Vorschau nicht mehr um; den Neuaufbau darum über die gemessene Listenbreite erzwingen (ResizeObserver auf
  // .fx-main-inner) – fest, ohne Fensterbreiten zu raten und ohne Zwischenbilder abzupassen
  await expect(page.locator(".fx-details.is-compact")).toHaveCount(0);
  const squeeze = await page.addStyleTag({ content: ".fx-main-inner { width: 380px !important; max-width: 380px !important; flex: none !important; }" });
  await expect(page.locator(".fx-details.is-compact")).toHaveCount(1);
  await expect(input).toHaveValue("Baustelle");
  await squeeze.evaluate((el) => el.remove());
  await expect(page.locator(".fx-details.is-compact")).toHaveCount(0);
  await expect(input).toHaveValue("Baustelle");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await names()).filter((n) => /^Baustelle \(\d\)/.test(n)).length).toBe(3);
});

test("Aufgaben-Board: Pfeiltasten bewegen den Fokus zwischen Karten und Spalten, Umschalt+↓ erweitert die Auswahl", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const cols = page.locator("[data-col-id]");
  await page.locator(".tk-card[data-task-id]").nth(3).waitFor();
  let ci = 0;
  while (ci < (await cols.count()) && (await cols.nth(ci).locator(".tk-card[data-task-id]").count()) < 2) ci += 1;
  const first = cols.nth(ci).locator(".tk-card[data-task-id]");
  expect(await first.count(), "eine Spalte mit mindestens zwei Karten").toBeGreaterThanOrEqual(2);
  await first.nth(0).focus();
  const focusedId = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.taskId ?? null);
  await page.keyboard.press("ArrowDown");
  expect(await focusedId()).toBe(await first.nth(1).getAttribute("data-task-id"));
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(page.locator('.tk-card[aria-selected="true"]')).toHaveCount(2);
  // zur Nachbarspalte mit Karten (links, wenn die Spalte weiter hinten steht)
  await page.keyboard.press(ci > 0 ? "ArrowLeft" : "ArrowRight");
  const col = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-col-id]")?.dataset.colId);
  expect(col).not.toBe(await cols.nth(ci).getAttribute("data-col-id"));
});

test("Projekte: Zeilen per Tab erreichbar, ↑/↓ bewegen, Umschalt+↓ wählt, Enter öffnet", async ({ page }) => {
  await page.goto("#/company/projects");
  const rows = page.locator(".pv-table tbody tr[data-project-row]");
  await rows.nth(3).waitFor();
  await rows.nth(0).focus();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press("Shift+ArrowDown");
  await expect(page.locator('.pv-table tbody tr[aria-selected="true"]')).toHaveCount(2);
  const id = await rows.nth(2).getAttribute("data-project-row");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`project/${id}`));
});

test("Projekte: Umschalt+↓ und sofort Enter öffnet die fokussierte Zeile, auch wenn das nächste Bild spät kommt", async ({ page }) => {
  // ausgelasteter Rechner (Kandidat 0.1.54 auf Oracle): der Browser zeichnet das nächste Bild spät. Enter darf trotzdem
  // nicht die vorige Zeile öffnen – der Fokus muss mit der Taste wandern, nicht erst im nächsten Bild.
  await page.addInitScript(() => {
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => (setTimeout(() => raf(cb), 500), 0);
  });
  await page.goto("#/company/projects");
  const rows = page.locator(".pv-table tbody tr[data-project-row]");
  await rows.nth(3).waitFor();
  await rows.nth(0).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  const id = await rows.nth(2).getAttribute("data-project-row");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`project/${id}`));
});

test("Dateien: Alt+Enter auf mehreren zeigt Anzahl, Gesamtgröße und Inhalt", async ({ page }) => {
  const rows = await photos(page);
  await rows.nth(0).click();
  await rows.nth(2).click({ modifiers: ["Shift"] });
  await page.keyboard.press("Alt+Enter");
  const dialog = page.locator(".app-dialog");
  await expect(dialog).toContainText("3 Elemente ausgewählt");
  await expect(dialog).toContainText("Größe");
});

test("Tippen springt zum Namen: Kontakte und Projekte", async ({ page }) => {
  await page.goto("#/personal/contacts");
  const rows = page.locator(".ct-row[role=option]");
  await rows.nth(3).waitFor();
  await rows.nth(0).click();
  const target = (await rows.nth(3).locator(".ct-row-name").innerText()).trim();
  await rows.nth(0).focus();
  await page.keyboard.type(target.slice(0, 4));
  await expect(page.locator(".ct-row.is-selected .ct-row-name").first()).toHaveText(new RegExp(`^${target.slice(0, 4)}`, "i"));
  await page.goto("#/company/projects");
  const prow = page.locator(".pv-table tbody tr[data-project-row]");
  await prow.nth(3).waitFor();
  const name = (await prow.nth(3).locator(".pv-name .app-ellipsis").innerText()).trim();
  await prow.nth(0).focus();
  await page.keyboard.type(name.slice(0, 6));
  await expect(page.locator(".pv-table tbody tr:focus .pv-name")).toContainText(name);
});

test("Projekte: Spaltenbreite ziehen (auch schmaler), bleibt nach dem Neuladen, sortiert dabei nicht", async ({ page }) => {
  await page.goto("#/company/projects");
  await page.locator(".pv-table tbody tr[data-project-row]").nth(2).waitFor();
  const head = page.locator(".pv-table th").filter({ has: page.locator(".th-sort", { hasText: "Projekt" }) }).first();
  const order = () => page.evaluate(() => [...document.querySelectorAll(".pv-table tbody .pv-name")].map((e) => e.textContent).join("|"));
  const before = await order();
  const w0 = (await head.boundingBox())!.width;
  const g = (await head.locator(".app-col-grip").boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x - 80, g.y + g.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await head.boundingBox())!.width)).toBeLessThan(w0 - 50);
  expect(await order()).toBe(before);
  const narrow = Math.round((await head.boundingBox())!.width);
  await page.reload();
  await page.locator(".pv-table tbody tr[data-project-row]").nth(2).waitFor();
  await expect.poll(async () => Math.round((await head.boundingBox())!.width)).toBe(narrow);
});
