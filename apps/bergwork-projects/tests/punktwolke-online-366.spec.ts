// #366 (Windows-Abnahme 0.1.88): Punktwolke, die nur online liegt und größer als 1 MB ist. Bis 0.1.88 kam nur die
// Ersatzkarte „LAZ-Punktwolke“ ohne Weg zur Draufsicht (Vorschau liest online nur bis 1 MB über Microsoft 365, Rust nie).
// Jetzt: bis 100 MB lädt die Vorschau beim Auswählen von selbst, darüber Knopf „Draufsicht laden“ mit Größe; Fortschritt,
// Abbrechen, „Erneut versuchen“. Zwei Wege (features/preview/punktwolke-holen.ts):
//  - Ablage ohne lokalen Ordner (hier: Web mit Mock-Graph, jede Ablage online): echte Download-Adresse aus dem Mock
//    (`/shares/…/driveItem` → `@microsoft.graph.downloadUrl`, Range-Stücke ohne Token) in den Zwischenspeicher.
//  - OneDrive-Platzhalter (Beispieldaten, Pfad wie vom Dateiabgleich): Stück für Stück lesen lässt OneDrive sie holen.
// Rust gibt es im Browser nicht: die Attrappe (`platform.files.preview`) lädt wie Rust (#366b) die Stücke von der
// Download-Adresse des Mocks und liefert die Draufsicht nur, wenn genau die Bytes der Testdatei ankamen – Steckbrief und Bild hat Rust aus ihr gerechnet
// (tests/fixtures/preview/punktwolke-366.json, src-tauri/src/preview/points.rs `fixture_366_*`). Synthetische LAZ,
// keine Bürodaten. Bilder bei 1600 und 754 px mit BERGWORK_SHOTS=<ordner>.
import { readFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";

test.describe.configure({ timeout: 240_000 });

const LAZ = new Uint8Array(readFileSync(new URL("./fixtures/preview/punktwolke-366.laz", import.meta.url)));
const INFO = JSON.parse(readFileSync(new URL("./fixtures/preview/punktwolke-366.json", import.meta.url), "utf8")) as { points: number; png: string };
const SUM = LAZ.reduce((a, b) => (a + b) % 4294967291, 0);
const SHOTS = process.env.BERGWORK_SHOTS;

type W = { __bergworkMod(n: string): Promise<any>; __rust: { hydrated: number[]; points: { path: string; hydrate?: boolean }[]; fetches: number } };

const mocks: ChildProcess[] = [];
async function startMock() {
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port)], { stdio: "ignore", detached: true });
  mocks.push(child);
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Mock-Graph auf ${port} beendet (Code ${child.exitCode})`);
    const info = await fetch(`http://127.0.0.1:${port}/v1.0/$bergwork-mock`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (info) return { url: `http://127.0.0.1:${port}`, users: (info as { users: string[] }).users };
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Mock-Graph auf ${port} startet nicht`);
}
test.afterAll(() => {
  for (const m of mocks) {
    try {
      process.kill(-m.pid!, "SIGTERM");
    } catch {
      m.kill();
    }
  }
});

async function signIn(page: Page, mock: string, user: string) {
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock)}&graphUser=${encodeURIComponent(user)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible({ timeout: 45_000 });
  for (let i = 0; i < 12 && (await page.locator(".fr-root").count()); i += 1) {
    const go = page.getByRole("button", { name: /Ohne Rundgang loslegen|Später einrichten/ }).first();
    if (await go.isVisible().catch(() => false)) {
      await go.click();
      continue;
    }
    const next = page.locator(".fr-foot").getByRole("button", { name: /Weiter|Überspringen/ }).first();
    if (await next.isVisible().catch(() => false)) await next.click();
    await page.waitForTimeout(400);
  }
  await expect(page.locator(".fr-root")).toHaveCount(0);
  const offer = page.locator(".tour-offer");
  if (await offer.isVisible().catch(() => false)) await offer.getByRole("button", { name: /Später|Nein|Schließen/ }).first().click().catch(() => undefined);
}

/**
 * Desktop-Hülle als Attrappe: Rust-Vorschau mit Zwischenspeicher und Platzhalter-Lesen. `pointCloud` antwortet nur mit
 * der Draufsicht der Testdatei, wenn genau ihre Bytes geladen bzw. der Platzhalter ganz gelesen wurde.
 */
async function desktop(page: Page, hydrateMs = 0) {
  await page.evaluate(
    async ({ info, size, sum, hydrateMs }) => {
      const w = window as unknown as W;
      const { platform } = await w.__bergworkMod("platform");
      w.__rust = { hydrated: [], points: [], fetches: 0 };
      const parts = new Map<string, Uint8Array>();
      const done = new Map<string, Uint8Array>();
      const read = new Map<string, number>();
      const id = (key: string) => key.replace(/[^\w]/g, "_");
      const check = (b: Uint8Array | undefined) => !!b && b.length === size && b[0] === 0x4c && b[1] === 0x41 && b[2] === 0x53 && b[3] === 0x46 && b.reduce((a, x) => (a + x) % 4294967291, 0) === sum;
      platform.files = {
        ...(platform.files ?? {}),
        preview: {
          dwgToDxf: async () => new Uint8Array(),
          shellImage: async () => null,
          tempFile: async (name: string) => `C:\\Temp\\${name}`,
          pointCloud: async (path: string, _px: number, hydrate?: boolean) => {
            w.__rust.points.push({ path, hydrate });
            const ok = path.startsWith("C:\\Cache\\") ? check(done.get(path)) : hydrate === true && read.get(path) === size;
            if (!ok) throw new Error("keine Punktwolke");
            return info;
          },
          hydrate: async (path: string, offset: number, length: number) => {
            await new Promise((r) => setTimeout(r, hydrateMs));
            w.__rust.hydrated.push(offset);
            const n = Math.max(0, Math.min(length, size - offset));
            read.set(path, Math.max(read.get(path) ?? 0, offset + n));
            return n;
          },
          cache: {
            status: async (key: string) => ({ path: done.has(`C:\\Cache\\${id(key)}.laz`) ? `C:\\Cache\\${id(key)}.laz` : null, part: parts.get(key)?.length ?? 0 }),
            // wie Rust (src-tauri/src/preview/fetch.rs): Range-Stücke von der Download-Adresse, ab dem gespeicherten Teil;
            // abgelaufen (401/403/404/410) → Seite holt eine neue Adresse
            fetch: async (key: string, _name: string, url: string, total: number, progress: (d: number, t: number) => void, signal: AbortSignal) => {
              w.__rust.fetches += 1;
              let part = parts.get(key) ?? new Uint8Array();
              while (part.length < total) {
                if (signal.aborted) return { canceled: true };
                const end = Math.min(part.length + 256 * 1024, total) - 1;
                let res: Response;
                try {
                  res = await fetch(url, { headers: { Range: `bytes=${part.length}-${end}` }, signal });
                } catch (e) {
                  if (signal.aborted) return { canceled: true };
                  throw e;
                }
                if ([401, 403, 404, 410].includes(res.status)) return { expired: res.status };
                if (res.status !== 206) throw new Error(`HTTP ${res.status}`);
                const b = new Uint8Array(await res.arrayBuffer());
                const next = new Uint8Array(part.length + b.length);
                next.set(part);
                next.set(b, part.length);
                part = next;
                parts.set(key, part);
                progress(part.length, total);
              }
              done.set(`C:\\Cache\\${id(key)}.laz`, part);
              parts.delete(key);
              return { path: `C:\\Cache\\${id(key)}.laz` };
            },
            discard: async (key: string) => void parts.delete(key),
          },
        },
      };
    },
    { info: INFO, size: LAZ.length, sum: SUM, hydrateMs },
  );
}

/** Testdatei über Microsoft 365 in den Projektordner legen (wie ein Kollege), dann abgleichen, bis die App sie listet */
async function onlineAblegen(page: Page, name: string) {
  const b64 = Buffer.from(LAZ).toString("base64");
  const project = await page.evaluate(
    async ({ name, b64 }) => {
      const w = window as unknown as W;
      const { graphSync } = await w.__bergworkMod("graph/boot");
      const s = (await w.__bergworkMod("store/store")).getState();
      const root = s.fileRoots.find((r: any) => r.kind === "project" && r.projectId && r.graph?.id && r.graph?.extra?.driveId && !r.linked);
      if (!root) throw new Error("keine Projektablage in Microsoft 365");
      const sync = graphSync();
      const res = await sync.transport.request({ method: "PUT", path: `/drives/${root.graph.extra.driveId}/items/${root.graph.id}:/${encodeURIComponent(name)}:/content`, bodyBase64: b64, contentType: "application/octet-stream" });
      if (res.status >= 300) throw new Error(`Ablegen: HTTP ${res.status}`);
      void sync.syncNow();
      return root.projectId as string;
    },
    { name, b64 },
  );
  await expect
    .poll(
      () =>
        page.evaluate(async (name) => {
          const s = (await (window as unknown as W).__bergworkMod("store/store")).getState();
          const f = s.files.find((x: any) => x.name === name && !x.trashedAt);
          if (!f) void (await (window as unknown as W).__bergworkMod("graph/boot")).graphSync()?.syncNow();
          return f ? { size: f.size, content: !!f.content, webUrl: !!f.graph?.webUrl } : null;
        }, name),
      { timeout: 90_000, intervals: [1000, 2000, 3000] },
    )
    .toEqual({ size: LAZ.length, content: false, webUrl: true });
  return project;
}

async function select(page: Page, name: string) {
  await page.keyboard.press("Escape");
  const item = page.locator(".fx-item .fx-name", { hasText: name }).first();
  await expect(item).toBeVisible({ timeout: 30_000 });
  await item.click({ position: { x: 4, y: 6 } });
  return page.locator(".fx-peek .pv").first();
}

async function shot(page: Page, name: string) {
  await page.evaluate(() => {
    for (const x of document.querySelectorAll<HTMLElement>(".app-toast, .tip-card")) x.style.display = "none";
  });
  await page.waitForTimeout(250);
  const path = SHOTS ? `${SHOTS}/${name}.png` : test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { path, contentType: "image/png" });
}

/** Schmales Fenster (754 px): die Vorschau rechts entfällt, die Leertaste öffnet die Vollansicht */
async function shotSchmal(page: Page, name: string, file: string) {
  await page.setViewportSize({ width: 754, height: 900 });
  await page.keyboard.press("Escape");
  await page.locator(".fx-item .fx-name", { hasText: file }).first().click({ position: { x: 4, y: 6 } });
  await page.keyboard.press(" ");
  await expect(page.locator(".fx-full .pv").first()).toBeVisible({ timeout: 15_000 });
  await shot(page, name);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1600, height: 1000 });
}

const downloads = (mock: string) => fetch(`${mock}/$bergwork-downloads`).then((r) => r.json() as Promise<{ path: string; range: string | null; status: number }[]>);

test("rein online, unter der Schwelle: beim Auswählen lädt die Draufsicht über die Download-Adresse von selbst", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const mock = await startMock();
  await signIn(page, mock.url, mock.users[0]!);
  await desktop(page);
  const pid = await onlineAblegen(page, "Gelaendemodell-Nord.laz");
  await page.evaluate((pid) => void (location.hash = `#/project/${pid}/files`), pid);
  const pv = await select(page, "Gelaendemodell-Nord.laz");
  await expect(pv).toHaveAttribute("data-kind", "pointcloud");
  // bis 0.1.88: Stufe „none“ bzw. die Karte des Dateien-Reiters ohne Aktion – nie die Draufsicht
  await expect(pv.locator("img.pv-topview")).toBeVisible({ timeout: 30_000 });
  await expect(pv).toHaveAttribute("data-stage", "own");
  await expect(pv.locator(".pv-info, dl").first()).toContainText(new Intl.NumberFormat("de-DE").format(INFO.points));
  const rust = await page.evaluate(() => (window as unknown as W).__rust);
  expect(rust.points).toEqual([{ path: expect.stringMatching(/^C:\\Cache\\/), hydrate: false }]);
  // Range-Stücke von der Download-Adresse, ohne Fehler; nichts im Projektordner geschrieben
  const got = await downloads(mock.url);
  expect(got.length).toBeGreaterThan(0);
  expect(got.every((d) => d.status === 206 && /^bytes=\d+-\d+$/.test(d.range ?? ""))).toBe(true);
  await shot(page, "366-online-auto-1600");
  await shotSchmal(page, "366-online-auto-754", "Gelaendemodell-Nord.laz");
  await expect(page.locator(".fx-full")).toHaveCount(0);
});

test("rein online, über der Schwelle: Knopf mit Größe, Fortschritt, Abbrechen, Fehler mit „Erneut versuchen“, dann Draufsicht", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const mock = await startMock();
  await signIn(page, mock.url, mock.users[0]!);
  await desktop(page);
  // Schwelle 0 (jede Datei gilt als groß), langsame Leitung: der Fortschritt bleibt sichtbar (Stücke à 256 KiB)
  await page.evaluate(async () => {
    const m = await (window as unknown as W).__bergworkMod("features/preview/punktwolke-holen");
    m.tuning.autoMax = 0;
  });
  const pid = await onlineAblegen(page, "Befliegung-Gesamt.laz");
  await page.evaluate((pid) => void (location.hash = `#/project/${pid}/files`), pid);
  const pv = await select(page, "Befliegung-Gesamt.laz");
  const card = pv.locator(".pv-fetch");
  const load = card.getByRole("button", { name: /Draufsicht laden/ });
  await expect(load).toBeVisible({ timeout: 30_000 });
  await expect(load).toContainText(/1,\d MB/);
  // ohne Klick lädt nichts
  await page.waitForTimeout(800);
  expect(await downloads(mock.url)).toEqual([]);
  await shot(page, "366-online-knopf-1600");
  await shotSchmal(page, "366-online-knopf-754", "Befliegung-Gesamt.laz");
  await select(page, "Befliegung-Gesamt.laz");

  await fetch(`${mock.url}/$bergwork-slow?match=${encodeURIComponent("mock-download")}&ms=700`, { method: "POST" });
  await load.click();
  await expect(card).toHaveAttribute("data-phase", "loading");
  await expect(card.getByRole("progressbar")).toBeVisible();
  await expect(card.locator(".pv-fetch-count")).toContainText(/ von 1,\d MB/);
  await expect.poll(async () => (await downloads(mock.url)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
  await shot(page, "366-online-laedt-1600");
  // Abbrechen: wieder der Knopf, keine Draufsicht
  await card.getByRole("button", { name: "Abbrechen" }).click();
  await expect(load).toBeVisible();
  await expect(pv.locator("img.pv-topview")).toHaveCount(0);
  // das abgebrochene Stück hängt noch in der langsamen Mock-Leitung (700 ms) und käme sonst den eingeschleusten
  // Fehlern zuvor (Oracle 19.12.): erst weiter, wenn der Mock nichts mehr beantwortet
  await fetch(`${mock.url}/$bergwork-slow`, { method: "POST" });
  let nachAbbruch = -1;
  await expect
    .poll(async () => {
      const before = (await downloads(mock.url)).length;
      await new Promise((r) => setTimeout(r, 1500));
      nachAbbruch = (await downloads(mock.url)).length;
      return nachAbbruch === before;
    }, { timeout: 20_000 })
    .toBe(true);

  // Download-Adresse antwortet nicht mehr (auch nach dem Erneuern): Fehlerkarte mit „Erneut versuchen“
  await fetch(`${mock.url}/$bergwork-inject`, { method: "POST", body: JSON.stringify({ path: "^/mock-download/", status: 404, times: 2 }) });
  await load.click();
  const retry = card.getByRole("button", { name: "Erneut versuchen" });
  await expect(retry).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText("Draufsicht konnte nicht geladen werden");
  await shot(page, "366-online-fehler-1600");

  // erneut: setzt nach dem Abbruch fort (erstes Stück ab dem gespeicherten Teil) und zeigt die Draufsicht
  await retry.click();
  await expect(pv.locator("img.pv-topview")).toBeVisible({ timeout: 30_000 });
  const got = await downloads(mock.url);
  const weiter = got.slice(nachAbbruch).filter((d) => d.status === 206);
  expect(Number(/^bytes=(\d+)-/.exec(weiter[0]!.range!)![1])).toBeGreaterThan(0);
  await shot(page, "366-online-fertig-1600");
});

test("OneDrive-Platzhalter: Lesen holt die Datei Stück für Stück, dann die Draufsicht wie lokal", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx-body").waitFor();
  await desktop(page, 250);
  const pfad = "C:\\Users\\Buero\\OneDrive - Firma\\Projekte\\Sonnenhain\\Standpunkte-Sued.laz";
  await page.evaluate(
    async ({ size, pfad }) => {
      const w = window as unknown as W;
      // kleine Stücke, damit der Fortschritt sichtbar bleibt (fehlt das Modul – Stand vor #366 –, zählt die Karte)
      const m = await w.__bergworkMod("features/preview/punktwolke-holen").catch(() => null);
      if (m) m.tuning.step = 256 * 1024;
      const store = await w.__bergworkMod("store/store");
      const s = store.getState();
      const any = s.files.find((f: any) => f.rootId && s.fileRoots.some((r: any) => r.id === f.rootId && r.projectId === "p-sonnenhain") && !f.trashedAt);
      const now = new Date().toISOString();
      store.applyExternal((d: any) => void d.files.push({ id: "f-366-platz", rootId: any.rootId, parentId: null, name: "Standpunkte-Sued.laz", kind: "file", size, cloud: "online", content: { type: "blob", key: "local:f-366-platz" }, createdAt: now, modifiedAt: now, modifiedBy: s.me }));
      // Pfad wie vom Dateiabgleich (Sync-Ordner des OneDrive-Clients); nur für diese Datei
      const here = await w.__bergworkMod("platform/filesync-here");
      here.registerHere({ onlineHere: () => new Set(), syncedHere: () => null, localPathOf: (n: any) => (n.id === "f-366-platz" ? pfad : null), opensLocally: () => false });
    },
    { size: LAZ.length, pfad },
  );
  const pv = await select(page, "Standpunkte-Sued.laz");
  const card = pv.locator(".pv-fetch");
  // unter der Schwelle: lädt von selbst, mit Fortschritt
  await expect(card).toHaveAttribute("data-phase", "loading", { timeout: 15_000 });
  await expect(card.locator(".pv-fetch-count")).toContainText(/ von 1,\d MB/);
  await shot(page, "366-platzhalter-laedt-1600");
  await expect(pv.locator("img.pv-topview")).toBeVisible({ timeout: 30_000 });
  const rust = await page.evaluate(() => (window as unknown as W).__rust);
  // jedes Stück einmal, bis zum Ende; die Draufsicht liest den Platzhalter ausdrücklich (hydrate)
  expect(rust.hydrated.slice(0, 3)).toEqual([0, 256 * 1024, 512 * 1024]);
  expect(rust.hydrated.at(-1)).toBe(LAZ.length);
  expect(rust.points).toEqual([{ path: pfad, hydrate: true }]);
  expect(rust.fetches).toBe(0);
  await shot(page, "366-platzhalter-fertig-1600");
  await shotSchmal(page, "366-platzhalter-fertig-754", "Standpunkte-Sued.laz");
});
