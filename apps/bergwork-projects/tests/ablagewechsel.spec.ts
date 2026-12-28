// Rückmeldung 23.11.2026 (live mit Martin): falsch zugeordnete Ordner bleiben nach Wechsel der Hauptablage. In der
// Oberfläche: Hinweis an der Projektliste, „Nicht mehr als Projekt führen“ mit Rückfrage (Inhalt genannt),
// Rückgängig, Rechtsklick in der Projektleiste (interne Notiz projekte-nach-ablagewechsel).
import { expect, test, type Page } from "@playwright/test";
import { startRuhig } from "./laden";

test.use({ viewport: { width: 1440, height: 900 } });

type S = { projects: { id: string; name: string; archived?: boolean; baseId?: string }[]; tasks: { projectId?: string; deleted?: boolean }[]; fileRoots: { id: string; storage?: { path: string; url: string } }[]; personalSetup?: Record<string, { releasedFolders?: string[] }>; me: string };
type Api = { store: { getState(): S; applyExternal(fn: (d: S) => void): void } };
// Prüfmandant mit Test-Schnittstelle (wie tests/ort-einmal.spec.ts)
const BASE = "?seed=gross&e2e=1";

// Testzugang da und Start ruhig: `?seed=gross` rechnet nach dem Testzugang noch Sekunden auf dem Hauptfaden; unter Last
// kam der Hinweis nach `applyExternal` sonst erst nach > 5 s (#361)
const api = startRuhig;
const has = (page: Page, id: string) => page.evaluate((x) => (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState().projects.some((p) => p.id === x), id);

test("Projekt außerhalb der Hauptablage: Hinweis, Rückfrage nennt den Inhalt, lösen, Rückgängig; Rechtsklick", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`${BASE}#/company/projects`);
  await api(page);
  // ein aktives Projekt mit Aufgaben (Inhalt, den die Rückfrage nennen muss)
  const P = await page.evaluate(() => {
    const s = (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState();
    return s.projects.find((p) => !p.archived && !p.baseId && s.tasks.some((t) => t.projectId === p.id && !t.deleted))!.id;
  });
  const outside = page.getByTestId("projects-outside");
  await expect(outside).toHaveCount(0);
  // wie nach dem Wechsel: der Ordner dieses Projekts liegt nicht mehr in der Hauptablage
  await page.evaluate((id) => {
    (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.applyExternal((d) => {
      const r = d.fileRoots.find((x) => x.id === `root:${id}`)!;
      // andere Bibliothek (die Hauptablage des Prüfmandanten ist eine ganze Bibliothek)
      r.storage!.url = `${r.storage!.url.replace(/\/+$/, "")}-alt`;
      r.storage!.path = `Alt/${r.storage!.path.split("/").pop()}`;
    });
  }, P);
  await expect(outside).toBeVisible();
  await expect(outside).toContainText("1 Projekt liegt außerhalb der Hauptablage");
  await page.screenshot({ path: test.info().outputPath("hinweis.png") });
  await test.info().attach("hinweis", { path: test.info().outputPath("hinweis.png"), contentType: "image/png" });

  await outside.getByRole("button", { name: "Nicht mehr als Projekt führen" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("nicht mehr als Projekt führen?");
  await expect(dialog).toContainText("Bleibt in Microsoft 365:");
  await expect(dialog.locator("li").first()).toContainText(/Aufgabe/);
  await page.screenshot({ path: test.info().outputPath("rueckfrage.png") });
  await test.info().attach("rueckfrage", { path: test.info().outputPath("rueckfrage.png"), contentType: "image/png" });
  await dialog.getByRole("button", { name: "Nicht mehr führen" }).click();

  await expect(outside).toHaveCount(0);
  await expect.poll(() => has(page, P)).toBe(false);
  const released = () => page.evaluate(() => { const s = (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState(); return s.personalSetup?.[s.me]?.releasedFolders?.length ?? 0; });
  expect(await released()).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Rückgängig" }).last().click();
  await expect.poll(() => has(page, P)).toBe(true);
  expect(await released()).toBe(0);
  await expect(outside).toBeVisible();

  // jederzeit: Rechtsklick in der Projektleiste
  const row = page.locator(".project-row").first();
  await row.waitFor();
  await row.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Nicht mehr als Projekt führen" })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("Projektordner fehlt: Hinweis nennt Projekt und was in Microsoft 365 bleibt, Ausblenden schließt ihn", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`${BASE}#/company/projects`);
  await api(page);
  const vanished = page.getByTestId("projects-vanished");
  await expect(vanished).toHaveCount(0);
  // wie nach dem Abgleich, wenn der Ordner im Explorer gelöscht wurde (domain/folder-projects.ts folderVanished)
  const name = await page.evaluate(() => {
    const api = (window as unknown as { __bergworkTest: Api }).__bergworkTest;
    const s = api.store.getState();
    const p = s.projects.find((x) => !x.archived && !x.baseId && s.tasks.some((t) => t.projectId === x.id && !t.deleted))!;
    api.store.applyExternal((d) => {
      const q = d.projects.find((x) => x.id === p.id)! as { archived?: boolean; vanishedAt?: string };
      q.archived = true;
      q.vanishedAt = new Date().toISOString();
    });
    return p.name;
  });
  await expect(vanished).toBeVisible();
  await expect(vanished).toContainText("1 Projektordner fehlt");
  await expect(vanished).toContainText(name);
  await expect(vanished).toContainText(/Aufgabe/);
  await page.screenshot({ path: test.info().outputPath("ordner-fehlt.png") });
  await test.info().attach("ordner-fehlt", { path: test.info().outputPath("ordner-fehlt.png"), contentType: "image/png" });
  await vanished.getByRole("button", { name: "Ausblenden" }).click();
  await expect(vanished).toHaveCount(0);
});
