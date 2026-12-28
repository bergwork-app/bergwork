// #356 (Folge von #353): Meldet der Hinweis „Projektordner fehlt: <Projekt>“, sagte der Überblick „Alles aktuell“. Jetzt ist
// der Projektordner dort „Fehlt in Microsoft 365“, der Kopf nennt ihn, unter „Zu beheben“ steht eine Zeile mit einem Knopf
// „Erneut versuchen“, und „Im Überblick zeigen“ aus dem Hinweis springt genau auf diese Zeile. Modell:
// src/features/ueberblick/fehlt-online-356.test.ts. Prüfmandant, nur Beispieldaten. Bilder mit BERGWORK_SHOTS=<ordner>.
import { expect, test, type Page } from "@playwright/test";

test.describe.configure({ timeout: 180_000 });

const BASE = "?seed=gross&e2e=1";
const shots = process.env.BERGWORK_SHOTS;

type S = { projects: { id: string; number?: string; name: string; archived?: boolean; baseId?: string; folderOnly?: boolean }[]; fileRoots: { id: string; kind: string; projectId?: string; linked?: unknown; storage?: { kind: string } }[] };
type Api = { store: { getState(): S } };

async function api(page: Page) {
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __bergworkTest?: Api }).__bergworkTest), { timeout: 90_000 }).toBe(true);
}

async function ruhe(page: Page) {
  for (let i = 0; i < 3; i += 1) {
    const tip = page.getByRole("button", { name: "Verstanden" }).first();
    if (!(await tip.isVisible().catch(() => false))) return;
    await tip.click({ timeout: 3_000 }).catch(() => undefined);
  }
}

async function shot(page: Page, name: string) {
  await page.evaluate(() => {
    for (const x of document.querySelectorAll<HTMLElement>(".app-toast, .tip-card")) x.style.display = "none";
  });
  await page.waitForTimeout(250);
  const path = shots ? `${shots}/${name}.png` : test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { path, contentType: "image/png" });
}

/** Projekt mit Projektablage in Microsoft 365 */
async function projekt(page: Page) {
  return page.evaluate(() => {
    const s = (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState();
    const p = s.projects.find((x) => !x.archived && !x.baseId && !x.folderOnly && s.fileRoots.some((r) => r.id === `root:${x.id}` && r.kind === "project" && !r.linked && r.storage && r.storage.kind !== "network"))!;
    return { id: p.id, name: p.name, number: p.number ?? "", rootId: `root:${p.id}` };
  });
}

/** Wie aus der Warteschlange (#353): projekt.json wartete länger als die Frist; die Schlange zählt „Erneut versuchen“ */
async function melden(page: Page, projectId: string) {
  await page.evaluate(async (pid) => {
    const w = window as unknown as { __bergworkTest: Api; __bergworkMod(n: string): Promise<unknown>; __erneut356: number };
    w.__erneut356 = 0;
    const m = (await w.__bergworkMod("graph/auftrag-hinweis")) as { meldeProjektordnerFehlt(s: unknown, pid: string, op: unknown, q: unknown): void };
    const op = { id: "op-356", key: `project.doc:${pid}`, kind: "project.doc", ref: pid, createdAt: Date.now(), attempts: 1, waits: 0, nextAt: Date.now() + 300_000, error: "Projektordner fehlt" };
    const q = {
      ops: [op],
      enqueue: () => 1,
      requeue: async () => undefined,
      wake: () => 0,
      discard: async () => [],
      kick: async () => {
        w.__erneut356 += 1;
      },
    };
    m.meldeProjektordnerFehlt(w.__bergworkTest.store.getState(), pid, op, q);
  }, projectId);
}

for (const width of [1600, 754]) {
  test(`Projektordner fehlt in Microsoft 365: Überblick nennt ihn, eine Zeile mit „Erneut versuchen“ (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: width > 1000 ? 1000 : 900 });
    await page.goto(`${BASE}#/company/projects`);
    await api(page);
    await ruhe(page);
    const p = await projekt(page);
    await page.goto(`${BASE}#/project/${p.id}/files`);
    await api(page);
    await ruhe(page);
    await melden(page, p.id);

    const hinweis = page.locator(`.hw-line[data-hinweis="projektordner:${p.id}"]`).first();
    await expect(hinweis).toBeVisible({ timeout: 30_000 });
    await hinweis.getByRole("button", { name: "Im Überblick zeigen" }).click();

    const dialog = page.getByRole("dialog", { name: "Überblick" });
    await expect(dialog).toBeVisible();
    // Kopf: nicht „Alles aktuell“, sondern der Projektordner
    const satz = dialog.locator("[data-satz]");
    await expect(satz).not.toHaveText("Alles aktuell");
    await expect(satz).toContainText("fehlt in Microsoft 365");
    await expect(satz).toContainText(p.name);
    await expect(dialog.locator('.ueb-facet[data-bereich="ablagen"]')).toHaveAttribute("data-stufe", "fehler");

    // „Zu beheben“: genau diese Zeile, Sprungziel, ein Knopf
    const zeile = dialog.locator(`[data-abschnitt="fix"] [data-problem="ablage:${p.rootId}"]`);
    await expect(zeile).toBeVisible();
    await expect(zeile).toHaveAttribute("data-lage", "fehltOnline");
    await expect(zeile).toHaveClass(/is-target/);
    await expect(zeile).toBeInViewport();
    await expect(zeile).toContainText("Fehlt in Microsoft 365");
    await expect(zeile).toContainText(p.name);
    await expect(zeile.locator("button").filter({ hasText: /\S/ })).toHaveCount(1);
    const knopf = zeile.getByRole("button", { name: "Erneut versuchen" });
    await expect(knopf).toBeVisible();
    // nicht „nicht lesbar“
    await expect(dialog.locator(`[data-abschnitt="fix"] [data-lage="nichtLesbar"]`)).toHaveCount(0);

    // Projektordner in der Ablagen-Liste mit derselben Lage
    const ordner = dialog.locator(`.ueb-ablagen [data-ablage="${p.rootId}"]`);
    await expect(ordner).toHaveAttribute("data-lage", "fehltOnline");
    await shot(page, `projektordner-fehlt-ueberblick-${width}`);

    // „Erneut versuchen“ wirkt wie im Hinweis: die Schlange wird angestoßen
    await knopf.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __erneut356: number }).__erneut356)).toBe(1);
  });
}
