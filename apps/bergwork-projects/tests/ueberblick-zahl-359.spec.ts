// #359 (Windows-Abnahme 0.1.83): Projektordner in Microsoft 365 gelöscht, der Abgleich pausiert ihn mit 404
// (`files:<Ablage>`). Der Überblick sagte „2 Sachen zu beheben“ mit „Microsoft 365 · Nicht lesbar“ und „Dateien · Nicht
// lesbar“, darunter stand eine Zeile. Jetzt: der Kopf nennt den gelöschten Projektordner, eine Zeile unter „Zu beheben“,
// Microsoft 365 verbunden, „Dateien“ lesbar. Modell: src/features/ueberblick/zahl-359.test.ts. Nur Beispieldaten.
// Bilder mit BERGWORK_SHOTS=<ordner>.
import { expect, test, type Page } from "@playwright/test";

test.describe.configure({ timeout: 180_000 });

const BASE = "?seed=gross&e2e=1";
const shots = process.env.BERGWORK_SHOTS;

type P = { id: string; number?: string; name: string; archived?: boolean; baseId?: string; folderOnly?: boolean; vanishedAt?: string; ordnerGeloeschtAt?: string; graph?: { id?: string; webUrl?: string; extra?: Record<string, string> } };
type S = { projects: P[]; fileRoots: { id: string; kind: string; projectId?: string; linked?: unknown; storage?: { kind: string } }[] };
type Api = { store: { getState(): S; applyExternal(fn: (d: S) => void): void } };
type Pause = { name: string; until: number; status: number; code?: string; fails: number };
type W = { __bergworkTest: Api; __bergworkMod(n: string): Promise<unknown> };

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

async function projekt(page: Page) {
  return page.evaluate(() => {
    const s = (window as unknown as W).__bergworkTest.store.getState();
    const p = s.projects.find((x) => !x.archived && !x.baseId && !x.folderOnly && s.fileRoots.some((r) => r.id === `root:${x.id}` && r.kind === "project" && !r.linked && r.storage && r.storage.kind !== "network"))!;
    return { id: p.id, name: p.name, rootId: `root:${p.id}` };
  });
}

/**
 * Wie der Abgleich nach dem Löschen in SharePoint: Projekt aktiv mit „in Microsoft 365 gelöscht“ (graph/map.ts), der
 * Projektordner mit 404 ausgelassen (graph/pull.ts `areaGuard`: Pause und Einschränkung `files:<Ablage>`)
 */
async function loeschen(page: Page, pid: string, rootId: string) {
  await page.evaluate(
    async ({ pid, rootId }) => {
      const w = window as unknown as W;
      const store = w.__bergworkTest.store;
      store.applyExternal((d) => {
        const p = d.projects.find((x) => x.id === pid)!;
        p.vanishedAt = new Date(Date.now() - 4 * 60_000).toISOString();
        p.ordnerGeloeschtAt = new Date(Date.now() - 3 * 60_000).toISOString();
        p.graph = { id: p.graph?.id ?? "", webUrl: p.graph?.webUrl ?? "https://contoso.sharepoint.com/sites/Projekte/Freigegebene%20Dokumente/Beispiel", extra: { ...(p.graph?.extra ?? {}), folderId: p.graph?.extra?.folderId ?? "fid-359", driveId: p.graph?.extra?.driveId ?? "drv-359" } };
      });
      const q = { ops: [] as unknown[], enqueue: () => 0, requeue: async () => undefined, wake: () => 0, discard: async () => [], kick: async () => undefined };
      const m = (await w.__bergworkMod("graph/auftrag-hinweis")) as { projektordnerAnbinden(a: unknown): void; projektordnerAbgleichen(s: unknown): void };
      m.projektordnerAnbinden({ queue: q, apply: (fn: (d: S) => void) => store.applyExternal(fn), state: () => store.getState() });
      m.projektordnerAbgleichen(store.getState());
      const pause: Pause = { name: `files:${rootId}`, until: Date.now() + 5 * 60_000, status: 404, code: "itemNotFound", fails: 1 };
      const sammeln = (await w.__bergworkMod("features/m365/sammeln")) as { abgleichFuerPruefung(x: { pauses: Pause[]; limited: string[] } | null): void };
      sammeln.abgleichFuerPruefung({ pauses: [pause], limited: [pause.name] });
    },
    { pid, rootId },
  );
}

for (const width of [1600, 754]) {
  test(`Projektordner in Microsoft 365 gelöscht, Abgleich pausiert ihn (404): Kopf zählt eine Sache, eine Zeile, Microsoft 365 verbunden (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: width > 1000 ? 1000 : 900 });
    await page.goto(`${BASE}#/company/projects`);
    await api(page);
    await ruhe(page);
    const p = await projekt(page);
    await page.goto(`${BASE}#/project/${p.id}/files`);
    await api(page);
    await ruhe(page);
    await loeschen(page, p.id, p.rootId);

    const hinweis = page.locator(`.hw-line[data-hinweis="projektordner:${p.id}"]`).first();
    await expect(hinweis).toBeVisible({ timeout: 30_000 });
    await hinweis.getByRole("button", { name: "Weitere Auswege" }).click();
    await page.getByRole("menuitem", { name: "Im Überblick zeigen" }).click();
    const dialog = page.getByRole("dialog", { name: "Überblick" });
    await expect(dialog).toBeVisible();

    // Kopf: der gelöschte Projektordner selbst, nicht „2 Sachen zu beheben“
    const satz = dialog.locator("[data-satz]");
    await expect(satz).toContainText("in Microsoft 365 gelöscht");
    await expect(satz).toContainText(p.name);
    await expect(satz).not.toContainText("Sachen");
    // genau eine Zeile, mit „Wiederherstellen“
    const zeilen = dialog.locator('[data-abschnitt="fix"] [data-problem]');
    await expect(zeilen).toHaveCount(1);
    await expect(zeilen.first()).toHaveAttribute("data-problem", `ablage:${p.rootId}`);
    await expect(zeilen.first().getByRole("button", { name: "Wiederherstellen" })).toBeVisible();
    // Microsoft 365 verbunden, „Dateien“ lesbar (die Pause gehört dem Projektordner)
    await expect(dialog.locator('.ueb-facet[data-bereich="m365"]')).toHaveAttribute("data-stufe", "ok");
    await expect(dialog.locator('.ueb-facet[data-bereich="m365"]')).toContainText("Verbunden");
    await expect(dialog.locator('[data-dienst="files"]')).toHaveAttribute("data-zustand", "ok");
    await expect(dialog.locator('[data-dienst="files"]')).not.toContainText("Nicht lesbar");
    await shot(page, `ueberblick-zahl-359-${width}`);

    await page.evaluate(async () => ((await (window as unknown as W).__bergworkMod("features/m365/sammeln")) as { abgleichFuerPruefung(x: null): void }).abgleichFuerPruefung(null));
  });
}
