// Rückmeldung 23.11.: den eigenen Bereich und das Unternehmen in einem eigenen Fenster öffnen und Dateien zwischen
// Fenstern ziehen, immer als Kopie (platform/fenster.ts, domain/drop-mode.ts, features/dnd/fenster-ziehen.ts).
//
// Die Ansicht der Bereichsfenster (`?bereich=personal|company`) und das Ablegen aus einem anderen Fenster. Zwei echte
// Desktop-Fenster gibt es nur in der App; hier kommt das Ziehen aus dem anderen Fenster genau so an wie dort: natives
// Ziehen mit dem Kennzeichen `application/x-bergwork-drag` und dem Inhalt aus dem Ereignis `bw-fenster:ziehen`
// (`setForeignDrag`), Zeiger-Ziehen über `bw-fenster:ablegen` (`foreignPointerDrop`).
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassisch, klassischVorab } from "./darstellung";
import { geladen } from "./laden";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1200, height: 800 } });

test("Bereichsfenster „Ich“: nur der eigene Bereich mit seinen Reitern, Projekte öffnet das Hauptfenster", async ({ page }) => {
  await page.goto("?bereich=personal#/personal/files");
  await geladen(page.locator(".app.is-project-window"));
  const me = await page.evaluate(async () => {
    const { getState } = await window.__bergworkMod("store/store");
    const s = getState();
    return s.people.find((p) => p.id === s.me)!.name;
  });
  await expect(page.locator(".titlebar-project-name")).toHaveText(me);
  await expect(page.locator(".sidebar-slot, .sidebar-list")).toHaveCount(0);
  await expect(page.locator("footer.timebar")).toHaveCount(0);
  await expect(page.locator(".tabs [role=tab][aria-selected=true]")).toHaveAttribute("data-tab", "files");
  await page.locator(".tabs [role=tab][data-tab=mail]").click();
  await expect(page).toHaveURL(/bereich=personal#\/personal\/mail/);
  // Unternehmen bzw. ein Projekt gehören ins Hauptfenster (ohne öffnendes Fenster: dieser Tab wird zur Hauptansicht)
  await page.evaluate(() => (location.hash = "#/project/p-sonnenhain/files"));
  await expect(page).toHaveURL(/\/projects\/#\/project\/p-sonnenhain\/files$/);
  await expect(page.locator(".sidebar-list")).toBeVisible();
});

test("Bereichsfenster Unternehmen: Firmenname, Projekte als Reiter, Projekt landet im Hauptfenster", async ({ page, context }) => {
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  const [popup] = await Promise.all([context.waitForEvent("page"), page.evaluate(() => void window.open(`${location.pathname}?bereich=company#/company/projects`, "_blank", "popup"))]);
  await geladen(popup.locator(".app.is-project-window"));
  const company = await popup.evaluate(async () => (await window.__bergworkMod("store/store")).getState().company.name);
  await expect(popup.locator(".titlebar-project-name")).toHaveText(company);
  await expect(popup.locator(".tabs [role=tab][data-tab=projects]")).toHaveAttribute("aria-selected", "true");
  await popup.evaluate(() => (location.hash = "#/project/p-sonnenhain/mail"));
  await expect(page).toHaveURL(/#\/project\/p-sonnenhain\/mail/);
  await expect(popup).toHaveURL(/bereich=company#\/company\/projects/);
});

test("Schmales Bereichsfenster: Name bleibt lesbar, Reiter unten", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 552 });
  await page.goto("?bereich=personal#/personal/files");
  expect((await page.locator(".titlebar-project-name").boundingBox())!.width).toBeGreaterThan(80);
  expect(await page.locator(".tabs [role=tab]").count()).toBeGreaterThan(2);
});

// ---------------------------------------------------------------- Ziehen aus einem anderen Fenster

/** Datei aus „Meine Dateien“ (Ablage der Person) und eine aus dem Projekt */
async function sources(page: Page) {
  return page.evaluate(async () => {
    const { getState } = await window.__bergworkMod("store/store");
    const s = getState();
    const kind = (rootId: string) => s.fileRoots.find((r) => r.id === rootId)?.kind;
    const live = s.files.filter((f) => f.kind === "file" && !f.trashedAt);
    const mine = live.find((f) => kind(f.rootId) === "personal" && !s.fileRoots.find((r) => r.id === f.rootId)?.extra)!;
    const project = live.find((f) => s.fileRoots.find((r) => r.id === f.rootId)?.projectId === "p-sonnenhain")!;
    return { mine: { id: mine.id, name: mine.name, rootId: mine.rootId }, project: { id: project.id, name: project.name } };
  });
}

/** Ziehen begann im anderen Fenster (Inhalt kam per Ereignis) */
const foreign = (page: Page, items: { id: string; name: string }[]) =>
  page.evaluate(async (list) => {
    const dnd = await window.__bergworkMod("ui/dnd");
    dnd.setForeignDrag({ kind: "file", items: list.map((i) => ({ kind: "file" as const, id: i.id, title: i.name })) });
  }, items);

/**
 * Natives Ziehereignis wie aus einem anderen Fenster dieser App (Kennzeichen, kein eigener Inhalt lesbar). Liefert, ob
 * die Ansicht es angenommen hat (`preventDefault`); den Zeiger (`dropEffect`) setzt Chromium bei erzeugten Ereignissen
 * nicht – die Wirkung zeigt der Hinweis am Zeiger.
 */
// Jedes Ereignis 12 px neben dem vorigen (abwechselnd): der Zeiger gilt als bewegt (> CALM_PX), der Ordner federt also
// nicht auf. Sonst öffnete er unter Last nach 1 s (SPRING_MS ab dem ersten dragover) und der Drop traf die ersetzte
// Zeile (0.1.42-Release-Lauf, #231: Kopie kam nie an, Hinweis „Nach … kopieren“ blieb stehen).
let nudge = 0;
const fire = (el: Locator, type: "dragenter" | "dragover" | "drop", keys: { shiftKey?: boolean; ctrlKey?: boolean; still?: boolean } = {}) =>
  el.evaluate(
    (node, { type, keys, dx }) => {
      const dt = new DataTransfer();
      dt.setData("application/x-bergwork-drag", "file");
      dt.effectAllowed = "copyMove";
      const r = node.getBoundingClientRect();
      return !node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.x + r.width / 2 + dx, clientY: r.y + r.height / 2, ...keys }));
    },
    { type, keys: { shiftKey: keys.shiftKey, ctrlKey: keys.ctrlKey }, dx: keys.still ? 0 : nudge++ % 2 ? 12 : -12 },
  );
const pill = (page: Page) => page.locator(".app-drop-pill[data-at=cursor]");

const filesNamed = (page: Page, name: string) =>
  page.evaluate(async (n) => {
    const { getState } = await window.__bergworkMod("store/store");
    const s = getState();
    return s.files.filter((f) => f.name === n && !f.trashedAt).map((f) => ({ rootId: f.rootId, parentId: f.parentId, projectId: s.fileRoots.find((r) => r.id === f.rootId)?.projectId ?? null }));
  }, name);

test("Aus „Ich“ ins Projektfenster: Hinweis „kopieren“, Kopie im Ordner, Original bleibt, Rückgängig", async ({ page }) => {
  await page.goto("?fenster=p-sonnenhain#/project/p-sonnenhain/files");
  const folder = page.locator(".fx-item[data-kind=folder]").first();
  await expect(folder).toBeVisible({ timeout: 20_000 });
  const folderName = (await folder.locator(".fx-name").first().textContent())!.trim();
  const { mine } = await sources(page);
  await foreign(page, [mine]);
  await fire(folder, "dragenter");
  expect(await fire(folder, "dragover")).toBe(true);
  await expect(pill(page)).toHaveText(`Nach „${folderName}“ kopieren`);
  await fire(folder, "drop");
  await expect(pill(page)).toHaveCount(0);
  await expect.poll(async () => (await filesNamed(page, mine.name)).filter((f) => f.projectId === "p-sonnenhain").length).toBe(1);
  expect((await filesNamed(page, mine.name)).some((f) => f.rootId === mine.rootId)).toBe(true);
  const toast = page.locator(".app-toast").filter({ hasText: "kopiert" });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Rückgängig" }).click();
  await expect.poll(async () => (await filesNamed(page, mine.name)).filter((f) => f.projectId === "p-sonnenhain").length).toBe(0);
});

test("Aus einem anderen Fenster wird immer kopiert, auch in derselben Ablage; Umschalt verschiebt", async ({ page }) => {
  await page.goto("?fenster=p-sonnenhain#/project/p-sonnenhain/files");
  const folder = page.locator(".fx-item[data-kind=folder]").first();
  await expect(folder).toBeVisible({ timeout: 20_000 });
  const { mine, project } = await sources(page);
  const before = (await filesNamed(page, project.name)).length;
  // dieselbe Ablage (Projektdatei aus einem anderen Projektfenster): kopieren, Original bleibt
  await foreign(page, [project]);
  await fire(folder, "dragover");
  await expect(pill(page)).toContainText("kopieren");
  await fire(folder, "dragover", { shiftKey: true });
  await expect(pill(page)).toContainText("verschieben");
  await fire(folder, "dragover");
  await fire(folder, "drop");
  await expect.poll(async () => (await filesNamed(page, project.name)).length).toBe(before + 1);
  // andere Ablage mit Umschalt: verschieben – aus „Meine Dateien“ verschwunden
  await foreign(page, [mine]);
  await fire(folder, "dragover", { shiftKey: true });
  await expect(pill(page)).toContainText("verschieben");
  await fire(folder, "drop", { shiftKey: true });
  await expect.poll(async () => (await filesNamed(page, mine.name)).map((f) => f.projectId)).toEqual(["p-sonnenhain"]);
});

// #231: unter Last lagen im Release-Lauf 1,4 s zwischen erstem dragover und drop. Hier nachgestellt (je 700 ms, jede
// Pause unter SPRING_MS): bewegt sich der Zeiger, federt nichts auf und die Kopie kommt im Ordner an. Die Zeit gibt die
// Test-Uhr vor (page.clock): angehalten, je Schritt genau 700 ms vorgerückt – die Wanduhr (Last) zählt nicht.
test("Langsames Ziehen aus einem anderen Fenster: kein Aufspringen des Ziels, Kopie kommt an", async ({ page }) => {
  await page.clock.install();
  await page.goto("?fenster=p-sonnenhain#/project/p-sonnenhain/files");
  const folder = page.locator(".fx-item[data-kind=folder]").first();
  await expect(folder).toBeVisible({ timeout: 20_000 });
  const folderName = (await folder.locator(".fx-name").first().textContent())!.trim();
  const folderId = await page.evaluate(async (n) => {
    const { getState } = await window.__bergworkMod("store/store");
    const s = getState();
    const root = s.fileRoots.find((r) => r.projectId === "p-sonnenhain")!;
    return s.files.find((f) => f.rootId === root.id && f.parentId === null && f.name === n)!.id;
  }, folderName);
  const { project } = await sources(page);
  const before = (await filesNamed(page, project.name)).length;
  const inFolder = async () => (await filesNamed(page, project.name)).filter((f) => f.parentId === folderId).length;
  const already = await inFolder();
  await foreign(page, [project]);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  for (let i = 0; i < 3; i += 1) {
    await fire(folder, "dragover");
    await page.clock.runFor(700);
  }
  await expect(page.locator(".fx-address").first()).not.toContainText(folderName);
  await expect(pill(page)).toHaveText(`Nach „${folderName}“ kopieren`);
  await fire(folder, "drop");
  await page.clock.resume();
  // im Zielordner (nicht irgendwo): genau eine Kopie mehr dort, insgesamt eine mehr
  await expect.poll(inFolder).toBe(already + 1);
  expect((await filesNamed(page, project.name)).length).toBe(before + 1);
  await expect(page.locator(".fx-address").first()).not.toContainText(folderName);
});

// #231 (Rückmeldung 27.11.): wer über einem Ordner hält, bis er aufspringt, und dann ohne Bewegung loslässt, legt in
// diesem Ordner ab – nicht in der Zeile, die nach dem Aufspringen zufällig unter dem Zeiger liegt (die hat er nie
// gesehen). Erst eine Bewegung (≥ 4 px) macht die neue Zeile zum Ziel.
test("Halten bis zum Aufspringen, ruhig loslassen: Ablage im aufgesprungenen Ordner, nicht im Unterordner darunter", async ({ page }) => {
  await page.goto("?fenster=p-sonnenhain#/project/p-sonnenhain/files");
  const folder = page.locator(".fx-item[data-kind=folder]").first();
  await expect(folder).toBeVisible({ timeout: 20_000 });
  const folderName = (await folder.locator(".fx-name").first().textContent())!.trim();
  const opened = await page.evaluate(async (n) => {
    const { getState } = await window.__bergworkMod("store/store");
    const s = getState();
    const root = s.fileRoots.find((r) => r.projectId === "p-sonnenhain")!;
    return s.files.find((f) => f.rootId === root.id && f.parentId === null && f.name === n)!.id;
  }, folderName);
  const { project } = await sources(page);
  await foreign(page, [project]);
  // ruhig halten, bis der Ordner aufspringt (SPRING_MS = 1 s)
  await fire(folder, "dragover", { still: true });
  await expect(page.locator(".fx-address").first()).toContainText(folderName, { timeout: 5_000 });
  // neue Zeile liegt jetzt unter dem ruhenden Zeiger: Ziel bleibt der aufgesprungene Ordner
  await expect(folder.locator(".fx-name").first()).not.toHaveText(folderName);
  await fire(folder, "dragover", { still: true });
  await expect(pill(page)).toHaveText(`Nach „${folderName}“ kopieren`);
  await fire(folder, "drop", { still: true });
  await expect.poll(async () => (await filesNamed(page, project.name)).filter((f) => f.parentId === opened).length).toBe(1);
});

test("Im selben Fenster bleibt die Explorer-Regel: dieselbe Ablage verschiebt ohne Taste", async ({ page }) => {
  await page.goto("?fenster=p-sonnenhain#/project/p-sonnenhain/files");
  const folders = page.locator(".fx-item[data-kind=folder]");
  await expect(folders.nth(1)).toBeVisible({ timeout: 20_000 });
  // Ziehen beginnt in diesem Fenster (natives Ziehen der Zeile), Ziel ist ein anderer Ordner desselben Projekts
  const shared = await page.evaluateHandle(() => new DataTransfer());
  const ev = (el: Locator, type: string) =>
    el.evaluate(
      (node, { type, dt }) => {
        const r = node.getBoundingClientRect();
        return !node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt as DataTransfer, clientX: r.x + 30, clientY: r.y + r.height / 2 }));
      },
      { type, dt: shared },
    );
  await ev(folders.nth(0), "dragstart");
  expect(await ev(folders.nth(1), "dragover")).toBe(true);
  await expect(pill(page)).toContainText("verschieben");
  await ev(folders.nth(0), "dragend");
});

test("Gleicher Name im Ziel: Rückfrage statt stillem Überschreiben", async ({ page }) => {
  await page.goto("?fenster=p-sonnenhain#/project/p-sonnenhain/files");
  const folder = page.locator(".fx-item[data-kind=folder]").first();
  await expect(folder).toBeVisible({ timeout: 20_000 });
  const { mine } = await sources(page);
  for (let i = 0; i < 2; i += 1) {
    await foreign(page, [mine]);
    await fire(folder, "dragover");
    await fire(folder, "drop");
  }
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(mine.name);
  await expect(dialog.locator(".fx-choice")).toHaveCount(3);
  await dialog.locator(".fx-choice").filter({ hasText: "Überspringen" }).click();
  await expect.poll(async () => (await filesNamed(page, mine.name)).filter((f) => f.projectId === "p-sonnenhain").length).toBe(1);
});

test("Anhang per Zeiger aus einem anderen Fenster auf einen Ordner: abgelegt", async ({ page }) => {
  await page.goto("?bereich=personal#/personal/files");
  await page.locator(".fx").waitFor();
  const att = await page.evaluate(async () => {
    const { getState } = await window.__bergworkMod("store/store");
    const m = getState().mails.find((x) => x.attachments.length && x.attachments[0]!.name);
    return m ? { id: m.attachments[0]!.id, mailId: m.id, name: m.attachments[0]!.name } : null;
  });
  test.skip(!att, "Beispieldaten ohne Anhang");
  const folder = page.locator(".fx-item[data-kind=folder]").first();
  await expect(folder).toBeVisible({ timeout: 20_000 });
  const box = (await folder.boundingBox())!;
  const done = await page.evaluate(
    async ({ att, at }) => {
      const dnd = await window.__bergworkMod("ui/dnd");
      const p = { kind: "attachment" as const, items: [{ kind: "attachment" as const, id: att!.id, mailId: att!.mailId, title: att!.name }] };
      dnd.foreignPointer(p, at);
      const lit = !!document.querySelector("[data-drop-over]");
      return { lit, dropped: dnd.foreignPointerDrop(p, at) };
    },
    { att, at: { x: box.x + box.width / 2, y: box.y + box.height / 2 } },
  );
  expect(done).toEqual({ lit: true, dropped: true });
  await expect(page.locator(".app-toast").filter({ hasText: "abgelegt" })).toBeVisible();
});

// Abnahmebilder (hell/dunkel, Deutsch/Englisch, 1000 px): FENSTER_SHOTS=<Ordner> npx playwright test tests/fenster-bereich.spec.ts -g Abnahmebilder
// Ohne Umgebung (Oracle: run-queued.sh <ref> projects-e2e tests/fenster-bereich.spec.ts -g Abnahmebilder): ausdrücklich
// gewählt → Bilder in den Ausgabeordner des Tests (kommt mit out-e2e zurück). Der Hauptprozess liest die Auswahl beim
// Laden der Datei, die Worker erben die Umgebung.
if (!process.env.FENSTER_SHOTS && process.argv.includes("Abnahmebilder")) process.env.FENSTER_SHOTS_OUT = "1";
test("Abnahmebilder", async ({ page, browser }) => {
  const SHOTS = process.env.FENSTER_SHOTS ?? (process.env.FENSTER_SHOTS_OUT ? test.info().outputPath("bilder") : undefined);
  test.skip(!SHOTS, "nur mit FENSTER_SHOTS oder -g Abnahmebilder");
  (await import("node:fs")).mkdirSync(SHOTS!, { recursive: true });
  test.setTimeout(600_000);
  await page.goto("#/personal/mail");
  // FENSTER_SHOTS_LANG=en: nur eine Sprache (Nachholen auf ausgelastetem Rechner)
  const only = process.env.FENSTER_SHOTS_LANG;
  for (const [theme, locale] of ([["light", "de-DE"], ["dark", "de-DE"], ["light", "en-US"], ["dark", "en-US"]] as const).filter(([, l]) => !only || l.startsWith(only))) {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 680 }, locale, colorScheme: theme });
    await klassisch(ctx);
    await ctx.addInitScript((t) => {
      try {
        localStorage.setItem("bergwork-projects:theme", t);
      } catch {
        // ohne Speicher: Standard
      }
    }, theme);
    const p = await ctx.newPage();
    const shot = (name: string) => p.screenshot({ path: `${SHOTS}/${locale.slice(0, 2)}-${theme}-${name}.png` });
    await p.goto(new URL("?bereich=personal#/personal/files", page.url()).href);
    await p.locator(".fx-body").waitFor({ timeout: 20_000 });
    await p.waitForTimeout(600);
    await shot("ich-fenster");
    await p.goto(new URL("?bereich=company#/company/projects", page.url()).href);
    await p.locator(".app.is-project-window").waitFor();
    await p.waitForTimeout(800);
    await shot("unternehmen-fenster");
    for (const [name, keys] of [["ziehen-kopieren", {}], ["ziehen-verschieben", { shiftKey: true }]] as const) {
      await p.goto(new URL("?fenster=p-sonnenhain#/project/p-sonnenhain/files", page.url()).href);
      const folder = p.locator(".fx-item[data-kind=folder]").nth(1);
      await folder.waitFor({ timeout: 20_000 });
      await foreign(p, [(await sources(p)).mine]);
      await fire(folder, "dragenter");
      await fire(folder, "dragover", keys);
      await p.waitForTimeout(250);
      await shot(name);
    }
    await ctx.close();
  }
});
