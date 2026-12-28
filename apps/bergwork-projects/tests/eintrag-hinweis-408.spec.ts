// #408: Warnzeichen am Eintrag (Microsoft 365 hat eine Änderung abgelehnt, `graph.conflict`) auch an Datei, Kontakt und
// Notiz. Mit langem Namen bleibt das Zeichen in der Zeile, neben SyncMark steht genau ein Warnzeichen. Bilder hell und
// dunkel in den Testausgaben (Oracle holt out-e2e an den PC), mit BERGWORK_SHOTS auch in diesen Ordner; Dateizeile auch
// am Handy (390 px).
import { expect, test, type Locator, type Page } from "@playwright/test";

const LANG = "Bemusterung Bad und WC Obergeschoss – Fliesenspiegel, Armaturen, Sanitärobjekte, Stand nach Baubesprechung vom Dienstag";
const ABGELEHNT = { at: "2026-12-23T10:00:00.000Z", text: "Microsoft 365 hat die Änderung nicht übernommen" };

const shots = process.env.BERGWORK_SHOTS;
/** Bild hell und dunkel (App-Design umgeschaltet; ohne Tipps und Toasts) */
async function shot(page: Page, name: string, el: Locator) {
  const vorher = await page.evaluate(() => document.documentElement.className);
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.classList.toggle("hc-theme-light", !d);
      document.documentElement.classList.toggle("hc-theme-dark", d);
      for (const x of document.querySelectorAll<HTMLElement>(".app-toast, .tip-card")) x.style.display = "none";
    }, dark);
    await page.waitForTimeout(150);
    const file = `${name}-${dark ? "dunkel" : "hell"}.png`;
    await el.screenshot({ path: shots ? `${shots}/${file}` : test.info().outputPath(file) });
  }
  await page.evaluate((c) => void (document.documentElement.className = c), vorher);
}

/** Eintrag umbenennen und als „abgelehnt“ markieren (wie graph/queue.ts `mark`), im laufenden Zustand */
async function abgelehnt(page: Page, liste: "files" | "contacts" | "pages", id: string, feld: "name" | "title") {
  await page.evaluate(
    async ({ liste, id, feld, name, conflict }) => {
      const st = (await window.__bergworkMod("store/store")) as { applyExternal(fn: (d: Record<string, { id: string; graph?: unknown }[]>) => void): void };
      st.applyExternal((d) => {
        const x = d[liste]!.find((y) => y.id === id)! as Record<string, unknown>;
        x[feld] = name;
        x.graph = { ...((x.graph as object) ?? {}), id: `g-${id}`, conflict };
      });
    },
    { liste, id, feld, name: LANG, conflict: ABGELEHNT },
  );
}

/** Zeichen genau einmal, sichtbar und ganz innerhalb der Zeile */
async function zeichenInZeile(row: Locator) {
  const mark = row.locator(".hw-mark");
  await expect(mark).toHaveCount(1);
  await expect(mark).toBeVisible();
  await expect(mark).toHaveAttribute("aria-label", /nicht übernommen/);
  const r = (await row.boundingBox())!;
  const m = (await mark.boundingBox())!;
  expect(m.x).toBeGreaterThanOrEqual(r.x);
  expect(m.x + m.width).toBeLessThanOrEqual(r.x + r.width + 0.5);
  expect(m.width).toBeGreaterThan(4);
}

const state = <T,>(page: Page, fn: string) => page.evaluate(async (fn) => new Function("s", fn)((await window.__bergworkMod("store/store")).getState()), fn) as Promise<T>;

test.describe("Warnzeichen am Eintrag (#408)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("Dateizeile", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/files");
    await page.locator(".fx-item").first().waitFor();
    const id = await state<string>(page, `return s.files.find((f) => f.rootId === "root:p-sonnenhain" && f.parentId === null && f.kind === "file" && !f.trashedAt)?.id ?? s.files.find((f) => f.rootId === "root:p-sonnenhain" && f.parentId === null && !f.trashedAt).id;`);
    await abgelehnt(page, "files", id, "name");
    const row = page.locator(".fx-item", { hasText: LANG.slice(0, 30) }).first();
    await zeichenInZeile(row);
    await shot(page, "408-datei", row);
  });

  test("Kontaktzeile", async ({ page }) => {
    await page.goto("#/personal/contacts");
    await page.locator(".ct-row").first().waitFor();
    const id = await state<string>(page, `return s.contacts.find((c) => !c.ownerId)?.id ?? s.contacts[0].id;`);
    await abgelehnt(page, "contacts", id, "name");
    const row = page.locator(".ct-row", { hasText: LANG.slice(0, 30) }).first();
    await zeichenInZeile(row);
    await shot(page, "408-kontakt", row);
  });

  test("Notizzeile und Seitenkopf", async ({ page }) => {
    // Die Beispieldaten kommen nach dem Start (store.ts `withSeed`): direkt nach `goto` ist der Zustand noch leer – daher
    // „keine Projekt-Notizseite“ (#411). Warten, bis eine Projekt-Notizseite im Zustand steht (wie die anderen Fälle auf eine Zeile).
    await page.goto("#/personal/notes");
    const finde = () => state<{ id: string; projectId: string } | null>(page, `for (const pg of s.pages) { const sec = s.sections.find((x) => x.id === pg.sectionId); const nb = sec && s.notebooks.find((x) => x.id === sec.notebookId); const pr = nb && s.projects.find((x) => x.notebookId === nb.id); if (pr) return { id: pg.id, projectId: pr.id }; } return null;`);
    await expect.poll(finde, { timeout: 30_000, message: "keine Projekt-Notizseite" }).not.toBeNull();
    const where = (await finde())!;
    // genau ein Sprung zur Projekt-Notizseite: die noch gezeigte persönliche Ansicht darf ihn mit ihrer ersten Seite nicht
    // überschreiben (#411, store/nav.ts) – kein erneutes Springen, das würde den Fehler verdecken
    const titel = await state<string>(page, `return s.pages.find((p) => p.id === ${JSON.stringify(where.id)}).title;`);
    await page.evaluate((h) => void (location.hash = h), `#/project/${where.projectId}/notes?item=${where.id}`);
    await expect(page.locator("article.nt-page h1.nt-title")).toContainText(titel, { timeout: 15_000 });
    await expect(page).toHaveURL(new RegExp(`#/project/${where.projectId}/notes\\?item=${where.id}$`));
    await abgelehnt(page, "pages", where.id, "title");
    const row = page.locator(".nt-row", { hasText: LANG.slice(0, 30) }).first();
    await zeichenInZeile(row);
    await shot(page, "408-notiz-zeile", row);
    const kopf = page.locator("article.nt-page h1.nt-title");
    await zeichenInZeile(kopf);
    await shot(page, "408-notiz-kopf", kopf);
  });
});

test.describe("Warnzeichen am Handy (#408)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("Dateizeile 390 px", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/files");
    await page.locator(".fx-item").first().waitFor();
    const id = await state<string>(page, `return s.files.find((f) => f.rootId === "root:p-sonnenhain" && f.parentId === null && f.kind === "file" && !f.trashedAt)?.id ?? s.files.find((f) => f.rootId === "root:p-sonnenhain" && f.parentId === null && !f.trashedAt).id;`);
    await abgelehnt(page, "files", id, "name");
    const row = page.locator(".fx-item", { hasText: LANG.slice(0, 20) }).first();
    await zeichenInZeile(row);
    await shot(page, "408-datei-handy", row);
  });
});
