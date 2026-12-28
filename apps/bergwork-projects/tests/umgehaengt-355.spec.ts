// #355 (Rückmeldung 18.12.2026): OneDrive neu eingehängt – was der Überblick zeigt. Desktop-Vorschau mit simulierter Platte
// (Prüfmandant `?seed=gross`), Sync-Einträge des OneDrive-Clients über die Test-Schnittstelle der Platte
// (demo/gross-disk.ts `__bwSyncEintraege`), nur Beispieldaten.
// - (a) gleiche Bibliothek, neuer Ordner: Hauptablage folgt von selbst, „Automatisch · seit …“, nichts zu beheben
// - (b) vorher „Ordner selbst wählen“: die Wahl folgt dem neuen Eintrag, wieder „Automatisch“
// - (d) Verknüpfung statt Sync: eine Zeile unter „Zu beheben“ mit „In OneDrive synchronisieren“
// 1600 und 754 px. Bilder mit BERGWORK_SHOTS=<ordner>, sonst als Anhang im Bericht.
import { expect, test, type Page } from "@playwright/test";
import { oeffneUeberblick } from "./laden";

test.describe.configure({ timeout: 180_000 });

const BASE = "?seed=gross&e2e=1&haupt=1";
const shots = process.env.BERGWORK_SHOTS;

type Mod = (n: string) => Promise<unknown>;
type Main = { url: string; site: string; library: string };
type Api = {
  store: { getState(): { setup?: { projectsStorage: Main } }; applyExternal(fn: (d: unknown) => void): void };
  sync: { settled(): Promise<void> };
};
type Eintrag = { kind: "sharepoint" | "onedrive"; label: string; path: string; url: string };

async function api(page: Page) {
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __bergworkTest?: Api }).__bergworkTest), { timeout: 90_000 }).toBe(true);
}

async function angemeldet(page: Page) {
  await expect
    .poll(() => page.evaluate(async () => ((await (window as unknown as { __bergworkMod: Mod }).__bergworkMod("platform/applog")) as { recentLog(): string[] }).recentLog().some((l) => l.includes("[ablage] Projektordner beim Start:"))), { timeout: 90_000 })
    .toBe(true);
}

/** Ort der Hauptablage (Bibliothek) aus dem Zustand */
const hauptablage = (page: Page) => page.evaluate(() => (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState().setup!.projectsStorage);

/** OneDrive-Client führt jetzt diese Einträge; berg:work liest sie (wie der Takt bzw. das sofortige Lesen) und ordnet zu */
async function eintraege(page: Page, list: Eintrag[]) {
  await page.evaluate(async (list) => {
    const w = window as unknown as { __bwSyncEintraege?: unknown; __bergworkMod: Mod; __bergworkTest: Api };
    w.__bwSyncEintraege = list;
    const fs = (await w.__bergworkMod("platform/filesync")) as { recheckSyncEntries(): Promise<void> };
    await fs.recheckSyncEntries();
  }, list);
  // neu zuordnen läuft nach einer kurzen Pause (platform/filesync.ts `reScope`)
  await page.waitForTimeout(2_600);
  await page.evaluate(() => (window as unknown as { __bergworkTest: Api }).__bergworkTest.sync.settled());
}

const log = (page: Page) => page.evaluate(async () => ((await (window as unknown as { __bergworkMod: Mod }).__bergworkMod("platform/applog")) as { recentLog(): string[] }).recentLog());

/** Kontomenü › Überblick (nachgeladen, tests/laden.ts) */
const oeffnen = oeffneUeberblick;

/** Abnahmebild: ganzes Fenster und der ganze Überblick */
async function shot(page: Page, name: string) {
  const ablegen = async (datei: string, buf: Buffer) => {
    if (shots) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(`${shots}/${datei}`, buf);
    } else await test.info().attach(datei, { body: buf, contentType: "image/png" });
  };
  await page.evaluate(() => {
    for (const x of document.querySelectorAll<HTMLElement>(".app-toast, .tip-card")) x.style.display = "none";
  });
  await page.waitForTimeout(250);
  await ablegen(`${name}-fenster.png`, await page.screenshot());
  const vp = page.viewportSize()!;
  await page.addStyleTag({ content: ".ueb-dialog{height:auto!important;max-height:none!important}.ueb-dialog .app-dialog-body{overflow:visible!important}.app-dialog-backdrop:has(>.ueb-dialog){position:absolute!important;padding-top:40px!important}" });
  const h = await page.locator(".ueb-dialog").evaluate((el) => el.getBoundingClientRect().height);
  await page.setViewportSize({ width: vp.width, height: Math.ceil(h) + 80 });
  await page.waitForTimeout(250);
  await ablegen(`${name}.png`, await page.screenshot({ fullPage: true }));
  await page.setViewportSize(vp);
  await page.evaluate(() => document.querySelectorAll("style").forEach((s) => s.textContent?.startsWith(".ueb-dialog{height:auto") && s.remove()));
}

async function seitlich(page: Page, dialog: ReturnType<Page["getByRole"]>, width: number) {
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

/** Start: Hauptablage als ganze Bibliothek synchronisiert, unter dem alten Ordner */
async function start(page: Page, width: number) {
  await page.setViewportSize({ width, height: width > 1000 ? 1000 : 900 });
  await page.goto(`${BASE}#/company/projects`);
  await api(page);
  await angemeldet(page);
  const main = await hauptablage(page);
  const name = `${main.site} - ${main.library}`;
  const alt = `/Firma/${name}`;
  await eintraege(page, [{ kind: "sharepoint", label: name, path: alt, url: main.url }]);
  return { main, name, alt };
}

test.beforeEach(({ page }) => {
  page.on("pageerror", (e) => console.log(`[pageerror] ${e.message}`));
  page.on("console", (m) => m.type() === "error" && console.log(`[console] ${m.text().slice(0, 300)}`));
});

for (const width of [1600, 754]) {
  test(`(a) neu eingehängt: Hauptablage folgt von selbst, „Automatisch“, nichts zu beheben (${width} px)`, async ({ page }) => {
    const { main, name } = await start(page, width);
    const neu = `/Firma neu/${name}`;
    await eintraege(page, [{ kind: "sharepoint", label: name, path: neu, url: main.url }]);
    // auf die Zeile warten: der Abgleich verarbeitet die Einträge unter Last erst nach dieser Stelle (#391)
    await expect.poll(() => log(page), { timeout: 30_000 }).toContainEqual(expect.stringMatching(/\[ablage\] Sync-Einträge geändert: \+1 −1, 1 umgehängt \(gleiche Adresse, anderer Ordner, Hauptablage\)/));
    const dialog = await oeffnen(page);
    await expect(dialog.locator('[data-problem="ablage:main"]')).toHaveCount(0);
    const zeile = dialog.locator('.ueb-ablagen [data-ablage="main"]');
    await zeile.locator(".ueb-row").click();
    const pc = zeile.locator('[data-ort="pc"]');
    await expect(pc).toContainText(neu);
    await expect(pc).toContainText("Synchronisiert");
    await expect(pc).toContainText("Automatisch · seit");
    await seitlich(page, dialog, width);
    await dialog.locator(".app-dialog-body").evaluate((el) => el.scrollTo(0, 0));
    await shot(page, `umgehaengt-a-${width}`);
  });

  test(`(b) vorher selbst gewählt: die Wahl folgt dem neuen Eintrag (${width} px)`, async ({ page }) => {
    const { main, name, alt } = await start(page, width);
    await page.evaluate(async (alt) => {
      const w = window as unknown as { __bergworkMod: Mod; __bergworkTest: Api };
      const m = (await w.__bergworkMod("platform/sync-scopes")) as { chooseMainFolder(d: unknown, deviceId: string, path: string): boolean };
      w.__bergworkTest.store.applyExternal((d) => void m.chooseMainFolder(d, "web", alt));
    }, alt);
    await page.waitForTimeout(500);
    const neu = `/Firma neu/${name}`;
    await eintraege(page, [{ kind: "sharepoint", label: name, path: neu, url: main.url }]);
    // auf die Zeile warten: der Abgleich verarbeitet die Einträge unter Last erst nach dieser Stelle (#391)
    await expect.poll(() => log(page), { timeout: 30_000 }).toContainEqual(expect.stringMatching(/\[ablage\] Zuordnung folgt OneDrive: selbst gewählter Ordner lag im früheren Sync-Ordner, jetzt aus dem Sync-Eintrag \(Hauptablage ja/));
    const dialog = await oeffnen(page);
    await expect(dialog.locator('[data-problem="ablage:main"]')).toHaveCount(0);
    const zeile = dialog.locator('.ueb-ablagen [data-ablage="main"]');
    await zeile.locator(".ueb-row").click();
    const pc = zeile.locator('[data-ort="pc"]');
    await expect(pc).toContainText(neu);
    await expect(pc).toContainText("Automatisch · seit");
    await seitlich(page, dialog, width);
    await dialog.locator(".app-dialog-body").evaluate((el) => el.scrollTo(0, 0));
    await shot(page, `umgehaengt-b-${width}`);
  });

  test(`(d) Verknüpfung statt Sync: eine Zeile „Zu beheben“ mit „In OneDrive synchronisieren“ (${width} px)`, async ({ page }) => {
    const { main, name } = await start(page, width);
    const own = "/OneDrive - Firma";
    await eintraege(page, [
      { kind: "onedrive", label: "OneDrive - Firma", path: own, url: "https://firma-my.sharepoint.com/personal/m_firma_de/Documents" },
      { kind: "sharepoint", label: name, path: `${own}/${name}`, url: main.url },
    ]);
    const dialog = await oeffnen(page);
    const problem = dialog.locator('[data-problem="ablage:main"]');
    await expect(problem).toBeVisible();
    await expect(problem).toHaveAttribute("data-lage", "verknuepft");
    await expect(problem.locator(".app-btn.is-primary")).toHaveCount(1);
    await expect(problem.locator(".app-btn.is-primary")).toHaveText("In OneDrive synchronisieren");
    const zeile = dialog.locator('.ueb-ablagen [data-ablage="main"]');
    await zeile.locator(".ueb-row").click();
    await expect(zeile.locator('[data-ort="pc"]')).toContainText("Nur Verknüpfung");
    await seitlich(page, dialog, width);
    await dialog.locator(".app-dialog-body").evaluate((el) => el.scrollTo(0, 0));
    await shot(page, `umgehaengt-d-${width}`);
  });
}
