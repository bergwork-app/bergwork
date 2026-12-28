// #357: Projektordner eines bestehenden Projekts in Microsoft 365 gelöscht. Bis 0.1.82 still archiviert, wartende
// Aufträge verworfen. Jetzt: Projekt bleibt aktiv, Hinweis „Projektordner fehlt: <Projekt> · in Microsoft 365 gelöscht“
// mit „Wiederherstellen“, „Neu anlegen“, „Archivieren“; im Überblick eine Zeile unter „Zu beheben“ (Lage wie #356) mit
// „Wiederherstellen“. „Neu anlegen“ legt den Ordner an und weckt die wartenden Aufträge. Vertrag:
// src/graph/projektordner-geloescht-357.contract.test.ts. Prüfmandant, nur Beispieldaten. Bilder mit BERGWORK_SHOTS=<ordner>.
import { expect, test, type Page } from "@playwright/test";

test.describe.configure({ timeout: 180_000 });

const BASE = "?seed=gross&e2e=1";
const shots = process.env.BERGWORK_SHOTS;

type P = { id: string; number?: string; name: string; archived?: boolean; baseId?: string; folderOnly?: boolean; vanishedAt?: string; ordnerGeloeschtAt?: string; graph?: { id?: string; webUrl?: string; extra?: Record<string, string> } };
type S = { projects: P[]; fileRoots: { id: string; kind: string; projectId?: string; linked?: unknown; storage?: { kind: string } }[] };
type Api = { store: { getState(): S; applyExternal(fn: (d: S) => void): void } };
type W = { __bergworkTest: Api; __bergworkMod(n: string): Promise<unknown>; __q357: { enqueued: string[]; kicks: number } };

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
    const s = (window as unknown as W).__bergworkTest.store.getState();
    const p = s.projects.find((x) => !x.archived && !x.baseId && !x.folderOnly && s.fileRoots.some((r) => r.id === `root:${x.id}` && r.kind === "project" && !r.linked && r.storage && r.storage.kind !== "network"))!;
    return { id: p.id, name: p.name, rootId: `root:${p.id}` };
  });
}

/**
 * Wie der Abgleich nach dem Löschen in SharePoint (graph/map.ts `folderVanished`, aktiv gelassen) und die Warteschlange mit
 * zwei Aufträgen, die auf den Ordner warten (graph/exec.ts `projektordnerGeloescht`)
 */
async function loeschen(page: Page, pid: string) {
  await page.evaluate(async (pid) => {
    const w = window as unknown as W;
    const store = w.__bergworkTest.store;
    store.applyExternal((d) => {
      const p = d.projects.find((x) => x.id === pid)!;
      p.vanishedAt = new Date(Date.now() - 4 * 60_000).toISOString();
      p.ordnerGeloeschtAt = new Date(Date.now() - 3 * 60_000).toISOString();
      p.graph = { id: p.graph?.id ?? "", webUrl: p.graph?.webUrl ?? "https://contoso.sharepoint.com/sites/Projekte/Freigegebene%20Dokumente/Beispiel", extra: { ...(p.graph?.extra ?? {}), folderId: p.graph?.extra?.folderId ?? "fid-357", driveId: p.graph?.extra?.driveId ?? "drv-357" } };
    });
    w.__q357 = { enqueued: [], kicks: 0 };
    const op = (key: string, kind: string) => ({ id: key, key, kind, ref: pid, createdAt: Date.now(), attempts: 1, waits: 0, nextAt: Date.now() + 300_000, error: "Projektordner in Microsoft 365 gelöscht", stillTrying: true, data: { ordnerFehlt: pid } });
    const q = {
      ops: [op(`project.doc:${pid}`, "project.doc"), op(`mailShare.put:${pid}`, "mailShare.put")],
      enqueue: (ops: { key: string }[]) => (ops.forEach((o) => w.__q357.enqueued.push(o.key)), ops.length),
      requeue: async () => undefined,
      wake: () => 0,
      discard: async (keys: Set<string>) => {
        const weg = q.ops.filter((o) => keys.has(o.key));
        q.ops = q.ops.filter((o) => !keys.has(o.key));
        return weg;
      },
      kick: async () => {
        w.__q357.kicks += 1;
      },
    };
    const m = (await w.__bergworkMod("graph/auftrag-hinweis")) as { projektordnerAnbinden(a: unknown): void; projektordnerAbgleichen(s: unknown): void };
    m.projektordnerAnbinden({ queue: q, apply: (fn: (d: S) => void) => store.applyExternal(fn), state: () => store.getState() });
    m.projektordnerAbgleichen(store.getState());
  }, pid);
}

for (const width of [1600, 754]) {
  test(`Projektordner in Microsoft 365 gelöscht: aktiv, Hinweis mit Wiederherstellen und Menü, Überblick eine Zeile; „Neu anlegen“ weckt die Aufträge (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: width > 1000 ? 1000 : 900 });
    await page.goto(`${BASE}#/company/projects`);
    await api(page);
    await ruhe(page);
    const p = await projekt(page);
    await page.goto(`${BASE}#/project/${p.id}/files`);
    await api(page);
    await ruhe(page);
    await loeschen(page, p.id);

    // nicht still archiviert
    expect(await page.evaluate((pid) => (window as unknown as W).__bergworkTest.store.getState().projects.find((x) => x.id === pid)!.archived ?? false, p.id)).toBe(false);

    const hinweis = page.locator(`.hw-line[data-hinweis="projektordner:${p.id}"]`).first();
    await expect(hinweis).toBeVisible({ timeout: 30_000 });
    await expect(hinweis).toContainText("in Microsoft 365 gelöscht");
    // ein Knopf (der Ausweg ohne Verlust), der Rest im Menü – kein „Erneut versuchen“
    await expect(hinweis.getByRole("button", { name: "Wiederherstellen" })).toBeVisible();
    await expect(hinweis.getByRole("button", { name: "Erneut versuchen" })).toHaveCount(0);
    await shot(page, `projektordner-geloescht-hinweis-${width}`);
    await hinweis.getByRole("button", { name: "Weitere Auswege" }).click();
    for (const name of ["Neu anlegen", "Archivieren", "Im Überblick zeigen"]) await expect(page.getByRole("menuitem", { name })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Erneut versuchen" })).toHaveCount(0);
    await shot(page, `projektordner-geloescht-hinweis-menue-${width}`);
    await page.getByRole("menuitem", { name: "Im Überblick zeigen" }).click();
    const dialog = page.getByRole("dialog", { name: "Überblick" });
    await expect(dialog).toBeVisible();
    const satz = dialog.locator("[data-satz]");
    await expect(satz).toContainText("in Microsoft 365 gelöscht");
    await expect(satz).toContainText(p.name);
    const zeile = dialog.locator(`[data-abschnitt="fix"] [data-problem="ablage:${p.rootId}"]`);
    await expect(zeile).toBeVisible();
    await expect(zeile).toHaveAttribute("data-lage", "fehltOnline");
    await expect(zeile).toContainText("gelöscht");
    await expect(zeile).toBeInViewport();
    await expect(zeile.locator("button").filter({ hasText: /\S/ })).toHaveCount(1);
    await expect(zeile.getByRole("button", { name: "Wiederherstellen" })).toBeVisible();
    // genau eine Zeile für den Projektordner (nicht zusätzlich „Ordner fehlt auf diesem PC“)
    await expect(dialog.locator(`[data-abschnitt="fix"] [data-problem*="${p.rootId}"]`)).toHaveCount(1);
    await shot(page, `projektordner-geloescht-ueberblick-${width}`);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // „Neu anlegen“: Ordner wird angelegt (project.folder), die wartenden Aufträge laufen; Hinweis weg, Projekt aktiv
    await hinweis.getByRole("button", { name: "Weitere Auswege" }).click();
    await page.getByRole("menuitem", { name: "Neu anlegen" }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as W).__q357)).toMatchObject({ enqueued: [`project.folder:${p.id}`], kicks: 1 });
    await expect(page.locator(`.hw-line[data-hinweis="projektordner:${p.id}"]`)).toHaveCount(0);
    const nachher = await page.evaluate((pid) => (window as unknown as W).__bergworkTest.store.getState().projects.find((x) => x.id === pid)!, p.id);
    expect(nachher.archived ?? false).toBe(false);
    expect(nachher.vanishedAt).toBeUndefined();
  });
}
