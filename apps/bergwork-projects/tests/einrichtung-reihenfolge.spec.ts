// Nach der Anmeldung kommt die Einrichtung vor der App: Die Hülle (Seitenleiste) darf nie ohne die Einrichtung im DOM
// stehen, wenn danach die Einrichtung aufgeht. Büro-Tag 24./25.11.2026: in allen zehn roten Läufen (BT01/03/04/05/06)
// stand beim Kollegen zuerst die Seitenleiste, 20–150 ms später sprang „Du trittst … bei“ darüber
// (interne Notiz bt06-join-dialog-after-sidebar). Geprüft wird jedes Zeichnen (MutationObserver), nicht ein
// Zeitpunkt – auf dem alten Stand deterministisch rot.
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 180_000 });

const mocks: ChildProcess[] = [];
async function startMock(flags: string[]) {
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), ...flags], { stdio: "ignore", detached: true });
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

/** Beobachter vor dem ersten Skript der Seite: merkt jedes Zeichnen mit Seitenleiste ohne Einrichtung */
async function watchOrder(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __order: { shellAlone: number; setupAt: number | null } };
    w.__order = { shellAlone: 0, setupAt: null };
    const check = () => {
      const shell = !!document.querySelector(".sidebar");
      const setup = !!document.querySelector(".fr-root");
      if (setup && w.__order.setupAt === null) w.__order.setupAt = performance.now();
      if (shell && !setup && w.__order.setupAt === null) w.__order.shellAlone += 1;
    };
    new MutationObserver(check).observe(document, { childList: true, subtree: true });
  });
}

async function signIn(page: Page, mock: string, user: string) {
  await watchOrder(page);
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock)}&graphUser=${encodeURIComponent(user)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click({ timeout: 120_000 });
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
}

const order = (page: Page) => page.evaluate(() => (window as unknown as { __order: { shellAlone: number; setupAt: number | null } }).__order);

test("Kollege tritt bei: „Du trittst … bei“ kommt vor der App, nie danach", async ({ browser }) => {
  const mock = await startMock([]);
  const user = mock.users.find((u) => u.startsWith("tobias."))!;
  const ctx = await browser.newContext({ locale: "de-DE" });
  const page = await ctx.newPage();
  await signIn(page, mock.url, user);
  await expect(page.locator(".fr-root").getByRole("heading", { name: /Du trittst .* bei|berg:work für / }).first()).toBeVisible({ timeout: 90_000 });
  const o = await order(page);
  expect(o.setupAt, "Einrichtung offen").not.toBeNull();
  expect(o.shellAlone, "Zeichnungen mit Seitenleiste ohne Einrichtung vor dem Beitritt").toBe(0);
  await ctx.close();
});

test("Erster im Büro richtet ein: „noch nicht eingerichtet“ kommt vor der App, nie danach", async ({ browser }) => {
  const mock = await startMock(["--fresh"]);
  const user = mock.users.find((u) => u.startsWith("jana."))!;
  const ctx = await browser.newContext({ locale: "de-DE" });
  const page = await ctx.newPage();
  await signIn(page, mock.url, user);
  await expect(page.getByRole("heading", { name: "Für eure Firma ist berg:work noch nicht eingerichtet" })).toBeVisible({ timeout: 90_000 });
  const o = await order(page);
  expect(o.setupAt, "Einrichtung offen").not.toBeNull();
  expect(o.shellAlone, "Zeichnungen mit Seitenleiste ohne Einrichtung vor der Einrichtung").toBe(0);
  await ctx.close();
});
