// #353: Antwortet der Projektordner mit 404, warteten projekt.json und die übrigen Schreibwege für immer auf „Projektordner
// wird noch angelegt“. Jetzt nach der Frist der Hinweis „Projektordner fehlt: <Projekt>“ (graph/auftrag-hinweis.ts
// `meldeProjektordnerFehlt`, Ablauf im Abgleich: src/graph/projektordner-fehlt-353.contract.test.ts). Hier die Oberfläche:
// der Hinweis steht in der Projektablage und in den Aktivitäten, „Im Überblick zeigen“ springt zur Ablage des Projekts,
// „Erneut versuchen“ ist da. Prüfmandant, nur Beispieldaten. Bilder für die Abnahme mit BERGWORK_SHOTS=<ordner>.
import { expect, test, type Page } from "@playwright/test";
import { LADEN_MS } from "./laden";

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
    return { id: p.id, name: p.name, rootId: `root:${p.id}` };
  });
}

/** Wie aus der Warteschlange: projekt.json wartete länger als die Frist auf den Projektordner */
async function melden(page: Page, projectId: string) {
  await page.evaluate(async (pid) => {
    const w = window as unknown as { __bergworkTest: Api; __bergworkMod(n: string): Promise<unknown> };
    const m = (await w.__bergworkMod("graph/auftrag-hinweis")) as { meldeProjektordnerFehlt(s: unknown, pid: string, op: unknown, q: unknown): void };
    const op = { id: "op-353", key: `project.doc:${pid}`, kind: "project.doc", ref: pid, createdAt: Date.now(), attempts: 1, waits: 0, nextAt: Date.now() + 300_000, error: "Projektordner fehlt" };
    const q = { ops: [op], enqueue: () => 1, requeue: async () => undefined, wake: () => 0, discard: async () => [], kick: async () => undefined };
    m.meldeProjektordnerFehlt(w.__bergworkTest.store.getState(), pid, op, q);
  }, projectId);
}

for (const width of [1600, 754]) {
  test(`Projektordner fehlt: Hinweis in der Projektablage und in den Aktivitäten, Sprung in den Überblick (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: width > 1000 ? 1000 : 900 });
    await page.goto(`${BASE}#/company/projects`);
    await api(page);
    await ruhe(page);
    const p = await projekt(page);
    await page.goto(`${BASE}#/project/${p.id}/files`);
    await api(page);
    await ruhe(page);
    await melden(page, p.id);

    // in der Projektablage: Satz mit Projektname, Auswege
    const zeile = page.locator(`.hw-line[data-hinweis="projektordner:${p.id}"]`).first();
    await expect(zeile).toBeVisible({ timeout: 30_000 });
    await expect(zeile).toContainText("Projektordner fehlt");
    await expect(zeile).toContainText(p.name);
    await expect(zeile).toContainText("nicht gefunden");
    await expect(zeile.getByRole("button", { name: "Im Überblick zeigen" })).toBeVisible();
    await shot(page, `projektordner-fehlt-ablage-${width}`);
    // „Erneut versuchen“ im Menü der weiteren Auswege
    await zeile.getByRole("button", { name: "Weitere Auswege" }).click();
    await expect(page.getByRole("menuitem", { name: "Erneut versuchen" })).toBeVisible();
    await page.keyboard.press("Escape");

    // in den Aktivitäten
    const aktivitaet = page.locator(".titlebar-transfers");
    if (await aktivitaet.isVisible().catch(() => false)) {
      if ((await aktivitaet.getAttribute("aria-expanded")) !== "true") await aktivitaet.click();
      const imPopover = page.locator(`.tr-popover .hw-line[data-hinweis="projektordner:${p.id}"]`);
      await expect(imPopover).toBeVisible();
      await shot(page, `projektordner-fehlt-aktivitaeten-${width}`);
      await page.keyboard.press("Escape");
    }

    // „Im Überblick zeigen“: Ablage des Projekts im Überblick; seit #356 springt er auf ihre Zeile unter „Zu beheben“
    await zeile.getByRole("button", { name: "Im Überblick zeigen" }).click();
    const dialog = page.getByRole("dialog", { name: "Überblick" });
    // erstes Öffnen des nachgeladenen Überblicks (#361)
    await expect(dialog).toBeVisible({ timeout: LADEN_MS });
    const ziel = dialog.locator(`.ueb-ablagen [data-ablage="${p.rootId}"]`);
    await expect(ziel).toHaveClass(/is-target/);
    const fix = dialog.locator(`[data-abschnitt="fix"] [data-problem="ablage:${p.rootId}"]`);
    await expect(fix).toHaveClass(/is-target/);
    await expect(fix).toBeInViewport();
    await shot(page, `projektordner-fehlt-ueberblick-${width}`);
  });
}
