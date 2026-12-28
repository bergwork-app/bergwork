// #298 (Rückmeldung 03.12.2026, Windows-Abnahme 0.1.65): nach jedem Ziehen einer Mail in den Explorer ging das
// Aktivitäten-Fenster von selbst auf. Ein Nutzer lässt es stehen und zieht die nächste Mail hinaus – aus der Liste und
// aus dem Nachrichtenkopf. Beides muss gehen, ohne dass etwas verdeckt ist.
// Echter Weg der App bis zur Übergabe an Windows: Anmeldung am Mock-Graph, Original der Mail über `…/$value`, die
// Windows-Brücke (`platform.files.dragOut`, `tempFile`) ist im Browser ein Stub, der die übergebenen Pfade mitschreibt.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";

test.describe.configure({ timeout: 240_000 });
test.use({ viewport: { width: 1440, height: 900 } });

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

const handed = (page: Page) => page.evaluate(() => (window as unknown as { __out: string[][] }).__out.length);

/** Hinausziehen mit der Maus wie unter Windows: drücken, ziehen, warten bis die Dateien an Windows gehen, loslassen */
async function dragOut(page: Page, source: Locator, what: string) {
  await source.scrollIntoViewIfNeeded();
  const b = (await source.boundingBox())!;
  const x = b.x + Math.min(80, b.width / 2);
  const y = b.y + b.height / 2;
  // nichts verdeckt die Quelle: am Griffpunkt liegt sie selbst (nicht das Aktivitäten-Fenster)
  const hit = await source.evaluate((el, [px, py]) => {
    const top = document.elementFromPoint(px!, py!);
    return el.contains(top) ? "frei" : (top?.closest("[class]")?.className.toString().split(" ")[0] ?? "nichts");
  }, [x, y]);
  expect(hit, `${what}: am Griffpunkt liegt etwas anderes`).toBe("frei");
  const before = await handed(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 12, y + 8, { steps: 3 });
  await page.mouse.move(x + 160, y + 40, { steps: 8 });
  try {
    await expect.poll(() => handed(page), { message: `${what}: Mail ging nicht an Windows`, timeout: 30_000 }).toBe(before + 1);
  } catch (error) {
    // Befund für den Bericht: begann das Ziehen (mail-drag prepare), wie stand die Übertragung, was lag am Griffpunkt
    const why = await page.evaluate(async ([px, py]) => {
      const { recentLog } = await window.__bergworkMod("platform/applog");
      const { getTransfers } = await window.__bergworkMod("platform/transfers");
      const top = document.elementFromPoint(px!, py!);
      return {
        log: (recentLog() as string[]).filter((l) => /mail-drag|hinaus|drag/i.test(l)).slice(-8),
        transfers: (getTransfers() as { name: string; state: string; error?: string }[]).slice(0, 3).map((t) => `${t.name} ${t.state} ${t.error ?? ""}`),
        dragging: document.body.className,
        top: top ? `${top.tagName}.${top.className}` : "nichts",
      };
    }, [x, y]);
    await page.mouse.up();
    throw new Error(`${(error as Error).message}\nBefund: ${JSON.stringify(why)}`);
  }
  await page.mouse.up();
}

test("Hinausziehen: Aktivitäten bleiben stehen, nächstes Hinausziehen aus Liste und Nachrichtenkopf geht, nichts verdeckt", async ({ page }) => {
  const mock = await startMock();
  await signIn(page, mock.url, mock.users[0]!);
  // Windows-Desktop: Mails gehen über die Brücke hinaus (features/files/drag-bridge.ts nativeDragOut). Vor dem Öffnen der
  // Mailansicht umstellen: Zeilen und Nachrichtenkopf setzen `draggable` beim Zeichnen; blieb es `true`, startete
  // Chromium ein eigenes HTML5-Ziehen und brach den Zeigerstrom ab – das Ziehen der App begann nie (Oracle-Dev 03.12.,
  // grün nur, wenn der Abgleich die Zeilen zufällig danach neu zeichnete). In der App steht die Plattform ab dem Start fest.
  await page.evaluate(async () => {
    const { platform } = await window.__bergworkMod("platform");
    const w = window as unknown as { __out: string[][] };
    w.__out = [];
    platform.kind = "tauri";
    platform.info.platform = "win32";
    platform.files = {
      ...(platform.files ?? {}),
      dragOut: async (paths: string[]) => (w.__out.push(paths), "copy"),
      preview: { ...(platform.files?.preview ?? {}), tempFile: async (name: string) => `C:\\Temp\\${name}` },
    };
  });
  await page.evaluate(() => void (location.hash = "#/personal/mail"));
  const rows = page.locator(".vl-row");
  await expect(rows.nth(1)).toBeVisible({ timeout: 90_000 });
  // ruhige Liste: erster Abgleich fertig, keine Mails kommen mehr hinzu (der Nutzer zieht, was er sieht)
  await expect.poll(() => page.evaluate(async () => !!(await window.__bergworkMod("store/store")).getState().graph?.lastSync), { timeout: 90_000 }).toBe(true);
  await expect.poll(async () => {
    const before = await rows.allTextContents();
    await page.waitForTimeout(800);
    return JSON.stringify(before) === JSON.stringify(await rows.allTextContents());
  }, { timeout: 60_000 }).toBe(true);
  await rows.first().click();
  const head = page.locator(".vl-card-head").first();
  await expect(head).toBeVisible();
  // Windows-Weg aktiv: kein HTML5-Ziehen an Zeile und Kopf (sonst bräche Chromium das Zeiger-Ziehen ab, siehe oben)
  await expect(rows.first()).toHaveAttribute("draggable", "false");
  await expect(head).toHaveAttribute("draggable", "false");

  await dragOut(page, rows.first(), "1. aus der Liste");
  expect((await page.evaluate(() => (window as unknown as { __out: string[][] }).__out[0]))[0]).toMatch(/\.eml$/);
  // der Nutzer lässt stehen, was sich gezeigt hat – nichts schließen
  await page.waitForTimeout(800);
  await dragOut(page, rows.nth(1), "2. aus der Liste");
  await dragOut(page, head, "3. aus dem Nachrichtenkopf");
  // der Vorgang zeigt sich am Knopf (Punkt „neu fertig“), ein Fenster hat sich nicht von selbst geöffnet, und unten liegt
  // kein Download-Hinweis über der Liste (Hinausziehen ist kein Download)
  await expect(page.locator(".titlebar-transfers .tr-new")).toBeVisible();
  await expect(page.locator(".tr-popover")).toHaveCount(0);
  await expect(page.locator(".app-toast", { hasText: ".eml" })).toHaveCount(0);
});
