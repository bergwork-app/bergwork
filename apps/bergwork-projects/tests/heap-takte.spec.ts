// Messlauf #331 (nur ausdrücklich: HEAP_TAKTE=1 npx playwright test tests/heap-takte.spec.ts, über heavy): ganze
// Web-App gegen den Mock-Graph, viele Abgleiche hintereinander (Puls läuft mit), JS-Heap nach erzwungener
// Speicherbereinigung (CDP). Vor dem Fix (domain/indexes.ts) +0,92 MB je Abgleich, danach flach
// (interne Notiz heap-331). Optional: TAKTE, PAUSE_MS, MAILS, SNAP=1 (Heap-Schnappschüsse nach SNAPDIR).
import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream } from "node:fs";
import { freePort } from "./free-port";

const N = Number(process.env.TAKTE ?? 120);
const PAUSE = Number(process.env.PAUSE_MS ?? 1500);
const MAILS = Number(process.env.MAILS ?? 300);
const OUT = process.env.SNAPDIR ?? "/tmp";
test.describe.configure({ timeout: 3_600_000 });
test.skip(!process.env.HEAP_TAKTE, "Messlauf nur mit HEAP_TAKTE=1");
test.use({ viewport: { width: 1280, height: 800 } });

const mocks: ChildProcess[] = [];
async function startMock(flags: string[]) {
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), ...flags], { stdio: "ignore", detached: true });
  mocks.push(child);
  const until = Date.now() + 90_000;
  while (Date.now() < until) {
    const info = await fetch(`http://127.0.0.1:${port}/v1.0/$bergwork-mock`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (info) return { url: `http://127.0.0.1:${port}`, info: info as { projectsLibrary: string; users: string[] } };
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("mock startet nicht");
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
}

test("JS-Heap über viele Abgleiche", async ({ page }) => {
  const mock = await startMock([]);
  const user = mock.info.users[0]!;
  for (let i = 0; i < MAILS; i += 1) await fetch(`${mock.url}/$bergwork-receive?to=${encodeURIComponent(user)}`, { method: "POST", body: JSON.stringify({ subject: `Probe ${i}`, from: `absender${i % 40}@extern.example`, body: "x".repeat(1500) }) });
  await signIn(page, mock.url, user);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("HeapProfiler.enable");
  const heap = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    await cdp.send("HeapProfiler.collectGarbage");
    const u = (await cdp.send("Runtime.getHeapUsage")) as { usedSize: number };
    return u.usedSize / 1048576;
  };
  const snap = async (name: string) => {
    if (!process.env.SNAP) return;
    const file = createWriteStream(`${OUT}/${name}.heapsnapshot`);
    const onChunk = (p: { chunk: string }) => void file.write(p.chunk);
    cdp.on("HeapProfiler.addHeapSnapshotChunk", onChunk);
    await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
    cdp.off("HeapProfiler.addHeapSnapshotChunk", onChunk);
    await new Promise((r) => file.end(r));
  };
  const sync = () =>
    page.evaluate(async () => {
      const { graphSync } = await (window as unknown as { __bergworkMod(m: string): Promise<any> }).__bergworkMod("graph/boot");
      await graphSync()!.syncNow();
      const { getState } = await (window as unknown as { __bergworkMod(m: string): Promise<any> }).__bergworkMod("store/store");
      const s = getState();
      return `${s.projects.length}P ${s.mails.length}M ${s.events.length}T ${s.tasks.length}A`;
    });
  console.log(`Stand ${await sync()}`);
  await page.waitForTimeout(5000);
  for (let k = 0; k < 10; k += 1) {
    await sync();
    await page.waitForTimeout(PAUSE);
  }
  await page.waitForTimeout(4000);
  const base = await heap();
  await snap("app-a");
  const pts: string[] = [];
  for (let k = 1; k <= N; k += 1) {
    await sync();
    await page.waitForTimeout(PAUSE);
    if (k % 20 === 0) {
      pts.push(`${k}:${((await heap()) - base).toFixed(1)}`);
      console.log(`HEAP ${pts.at(-1)}`);
    }
  }
  await page.waitForTimeout(4000);
  pts.push(`ruhig:${((await heap()) - base).toFixed(1)}`);
  await snap("app-b");
  console.log(`HEAP Basis ${base.toFixed(0)} MB, Zuwachs ${pts.join(" ")}`);
  // großzügig: vor dem Fix +90 MB nach 100 Abgleichen
  expect(Number(pts.at(-1)!.split(":")[1])).toBeLessThan(Math.max(20, N * 0.2));
});
