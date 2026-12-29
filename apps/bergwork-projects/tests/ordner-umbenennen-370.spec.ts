// #370 (Rückmeldung 21.12.2026: nach dem Anlegen und Umbenennen eines Ordners steht zusätzlich noch ein Ordner ‚Neuer Ordner‘ da):
// Neuer Ordner in der Dateiablage, gleich umbenannt – auch während das Anlegen in Microsoft 365 noch läuft (Antwort des
// Mocks erst nach 3 s). Ziel: online genau ein Ordner mit dem neuen Namen, in der Ansicht genau einer, kein „Neuer
// Ordner“. Web mit Mock-Graph: jede Ablage wird online geführt („liest online“); der Weg „liest lokal“ (OneDrive-Sync)
// steht im Vertrag src/graph/ordner-umbenennen-370.contract.test.ts und in src/platform/ordner-umbenennen-370.test.ts.
// Prüfmandant, Namen erfunden.
import { spawn, type ChildProcess } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";

test.describe.configure({ timeout: 240_000 });

type W = { __bergworkMod(n: string): Promise<any> };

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

/** Projektablage mit Ordner in Microsoft 365 (nach dem ersten Abgleich) */
async function projektablage(page: Page): Promise<{ pid: string; driveId: string; folderId: string }> {
  let found: { pid: string; driveId: string; folderId: string } | null = null;
  await expect
    .poll(
      async () =>
        (found = await page.evaluate(async () => {
          const s = (await (window as unknown as W).__bergworkMod("store/store")).getState();
          const root = s.fileRoots.find((r: any) => r.kind === "project" && r.projectId && r.graph?.id && r.graph?.extra?.driveId && !r.linked);
          return root ? { pid: root.projectId, driveId: root.graph.extra.driveId, folderId: root.graph.id } : null;
        })),
      { timeout: 90_000, intervals: [1000, 2000, 3000] },
    )
    .not.toBeNull();
  return found!;
}

/** Ordnernamen direkt im Projektordner, so wie Microsoft 365 sie führt */
const online = (page: Page, a: { driveId: string; folderId: string }) =>
  page.evaluate(async (a) => {
    const sync = (await (window as unknown as W).__bergworkMod("graph/boot")).graphSync();
    const res = await sync.transport.request({ method: "GET", path: `/drives/${a.driveId}/items/${a.folderId}/children?$select=name,folder` });
    return ((res.body?.value ?? []) as { name: string; folder?: unknown }[]).filter((i) => i.folder && !i.name.startsWith(".")).map((i) => i.name).sort();
  }, a);

const imZustand = (page: Page, pid: string) =>
  page.evaluate(async (pid) => {
    const s = (await (window as unknown as W).__bergworkMod("store/store")).getState();
    return s.files.filter((f: any) => f.rootId === `root:${pid}` && !f.parentId && f.kind === "folder" && !f.trashedAt).map((f: any) => f.name).sort();
  }, pid);

async function neuUndUmbenennen(page: Page, name: string) {
  // wie Rückmeldung: „Neu“ → „Ordner“
  await page.getByRole("button", { name: "Neu", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Ordner/ }).click();
  const input = page.locator("input.fx-rename");
  await expect(input).toBeVisible({ timeout: 10_000 });
  await expect(input).toHaveValue("Neuer Ordner");
  await input.fill(name);
  await input.press("Enter");
  await expect(input).toHaveCount(0);
}

for (const verzoegert of [false, true]) {
  test(`neuer Ordner, gleich umbenannt${verzoegert ? ", während Microsoft 365 noch anlegt (3 s)" : ""}: online und in der Ansicht genau ein Ordner mit dem neuen Namen`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const mock = await startMock();
    await signIn(page, mock.url, mock.users[0]!);
    const a = await projektablage(page);
    await page.evaluate((pid) => void (location.hash = `#/project/${pid}/files`), a.pid);
    await expect(page.getByRole("region", { name: "Inhalt" }).getByRole("grid")).toBeVisible({ timeout: 30_000 });
    const vorher = await online(page, a);
    const ansichtVorher = await imZustand(page, a.pid);
    expect(vorher).not.toContain("Neuer Ordner");
    // Anlegen in Microsoft 365 dauert: jede Anfrage mit „Neuer Ordner“ antwortet erst nach 3 s
    if (verzoegert) await fetch(`${mock.url}/$bergwork-slow?match=${encodeURIComponent("Neuer Ordner")}&ms=3000`, { method: "POST" });
    await neuUndUmbenennen(page, "Messung Nord");
    const ziel = [...vorher, "Messung Nord"].sort();
    await expect
      .poll(
        async () => {
          void page.evaluate(async () => (await (window as unknown as W).__bergworkMod("graph/boot")).graphSync()?.syncNow());
          return online(page, a);
        },
        { timeout: 60_000, intervals: [1000, 2000, 3000] },
      )
      .toEqual(ziel);
    // nichts kommt nach: kein zweites Anlegen, kein „Neuer Ordner“ (auch nicht nach einem Abgleich)
    await page.waitForTimeout(verzoegert ? 4000 : 1500);
    expect(await online(page, a)).toEqual(ziel);
    await expect.poll(() => imZustand(page, a.pid), { timeout: 30_000 }).toEqual([...ansichtVorher, "Messung Nord"].sort());
    await expect(page.locator(".fx-item .fx-name", { hasText: "Messung Nord" })).toHaveCount(1);
    await expect(page.locator(".fx-item .fx-name", { hasText: /^Neuer Ordner$/ })).toHaveCount(0);
    await fetch(`${mock.url}/$bergwork-slow`, { method: "POST" });
  });
}
