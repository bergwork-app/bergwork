// #412: Der Verlauf (Standard) kann, was die klassische Ansicht kann – Handy 390 px und Rechner. Neu-Knopf, Wischen,
// Mehrfachauswahl, leerer Posteingang, Warnzeichen an der Zeile; ein Treffer aus der Suche in älteren Mails öffnet in
// Outlook (Handy und Rechner, echter Modus gegen den Mock-Graph). Bilder hell und dunkel in den Testausgaben (Oracle
// holt out-e2e an den PC), mit BERGWORK_SHOTS auch in diesen Ordner. Namen erfunden.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { freePort } from "./free-port";
import { opened, recordOpens } from "./links-helfer";

const shots = process.env.BERGWORK_SHOTS;
/** Bild hell und dunkel (App-Design umgeschaltet; ohne Tipps, Toasts und Rundgang) */
async function bild(page: Page, name: string, el?: Locator) {
  const vorher = await page.evaluate(() => document.documentElement.className);
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.classList.toggle("hc-theme-light", !d);
      document.documentElement.classList.toggle("hc-theme-dark", d);
      for (const x of document.querySelectorAll<HTMLElement>(".app-toast, .tip-card, .tour-offer")) x.style.display = "none";
    }, dark);
    await page.waitForTimeout(150);
    const file = `${name}-${dark ? "dunkel" : "hell"}.png`;
    const path = shots ? `${shots}/${file}` : test.info().outputPath(file);
    if (el) await el.screenshot({ path });
    else await page.screenshot({ path });
  }
  await page.evaluate((c) => void (document.documentElement.className = c), vorher);
}

async function touch(page: Page) {
  return page.context().newCDPSession(page);
}

/** Zustand der App ändern (Beispieldaten) */
const aendern = (page: Page, fn: string) =>
  page.evaluate(async (fn) => {
    const store = await window.__bergworkMod("store/store");
    // eslint-disable-next-line no-new-func
    store.applyExternal((d: unknown) => void new Function("d", fn)(d));
  }, fn);

test.describe("Handy 390 px, Verlauf (Standard)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("Liste mit Neu-Knopf, Wischen, Mehrfachauswahl, leerer Posteingang", async ({ page }) => {
    await page.goto("#/personal/mail");
    const zeile = page.locator(".vl-row.is-m").first();
    await expect(zeile).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(".vl-view.is-mobile")).toHaveCount(1);
    const neu = page.locator(".ml-fab");
    await expect(neu).toBeVisible();
    await bild(page, "412-handy-liste");

    // Wischen: nach links halb gezogen zeigt „Projekt“, losgelassen unterhalb der Schwelle passiert nichts
    const b = (await zeile.boundingBox())!;
    const c = await touch(page);
    const y = b.y + b.height / 2;
    await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + b.width - 30, y }] });
    for (let i = 1; i <= 8; i++) {
      await c.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: b.x + b.width - 30 - i * 12, y }] });
      await page.waitForTimeout(20);
    }
    await expect(page.locator(".bw-swipe.is-moving").first()).toBeVisible();
    await bild(page, "412-handy-wischen");
    await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.locator(".bw-swipe.is-moving")).toHaveCount(0);

    // Mehrfachauswahl: langes Drücken wählt aus, Leiste statt Neu-Knopf
    const p = (await zeile.boundingBox())!;
    await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p.x + p.width / 2, y: p.y + p.height / 2 }] });
    await page.waitForTimeout(650);
    await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.getByText("1 ausgewählt")).toBeVisible();
    await expect(neu).toHaveCount(0);
    await page.locator(".vl-row.is-m").nth(1).locator('button[aria-label="Auswählen"]').tap();
    await expect(page.getByText("2 ausgewählt")).toBeVisible();
    await bild(page, "412-handy-auswahl");
    await page.getByRole("button", { name: "Auswahl beenden" }).tap();
    await expect(neu).toBeVisible();

    // leerer Posteingang: „Posteingang leer“ mit „Alle Mails“, nicht „Keine Nachrichten“
    await aendern(page, `const box = d.mailboxes.find((b) => b.kind === "personal" && b.ownerId === d.me).id; d.mails = d.mails.filter((m) => m.folderId !== box + ":inbox");`);
    await expect(page.getByText("Posteingang leer")).toBeVisible();
    await expect(page.getByRole("button", { name: "Alle Mails" })).toBeVisible();
    await bild(page, "412-handy-leer");
  });
});

test.describe("Rechner, Verlauf (Standard)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("Warnzeichen an der Zeile (Microsoft 365 hat abgelehnt)", async ({ page }) => {
    await page.goto("#/personal/mail");
    const zeile = page.locator(".vl-row").first();
    await expect(zeile).toBeVisible({ timeout: 60_000 });
    const conv = await zeile.getAttribute("data-conv");
    await aendern(page, `for (const m of d.mails) if (m.conversationId === ${JSON.stringify(conv)}) { m.graph = { ...(m.graph || {}), id: m.graph?.id || ("g-" + m.id), conflict: { at: new Date().toISOString(), text: "Microsoft 365 hat die Änderung nicht übernommen" } }; break; }`);
    const mark = page.locator(`.vl-row[data-conv="${conv}"] .hw-mark`);
    await expect(mark).toBeVisible();
    await expect(mark).toHaveAttribute("aria-label", /nicht übernommen/);
    await bild(page, "412-rechner-warnzeichen", page.locator(".vl-list"));
  });
});

// ------------------------------------------------------------ Suche in älteren Mails (echter Modus, Mock-Graph)

// Jeder Test startet seinen eigenen Mock: alle merken, sonst bliebe bis auf den letzten jeder stehen (27.12.2026)
const mocks: ChildProcess[] = [];
async function startMock() {
  const port = await freePort();
  const mock = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), "--fresh"], { stdio: "ignore", detached: true });
  mocks.push(mock);
  const url = `http://127.0.0.1:${port}`;
  await expect.poll(() => fetch(`${url}/v1.0/$bergwork-mock`).then((r) => r.ok, () => false), { timeout: 60_000 }).toBe(true);
  // vor dem Abgleichsfenster (120 Tage): nur über die Suche in Microsoft 365 zu finden
  const r = await fetch(`${url}/$bergwork-mail`, { method: "POST", body: JSON.stringify({ subject: "Altakte Grenzstein 412", from: "amt@extern.example", html: "<p>alt</p>", date: new Date(Date.now() - 300 * 86_400_000).toISOString() }) });
  expect(r.ok).toBe(true);
  return url;
}
test.afterAll(() => {
  for (const m of mocks.splice(0)) if (m.pid) process.kill(-m.pid, "SIGTERM");
});
async function anmelden(page: Page, url: string) {
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(url)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "Später einrichten" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  const rundgang = page.locator(".tour-offer");
  if (await rundgang.isVisible({ timeout: 3_000 }).catch(() => false)) await rundgang.getByRole("button", { name: "Später" }).click();
  await expect.poll(() => page.evaluate(async () => !!(await window.__bergworkMod("store/store")).getState().graph?.lastSync), { timeout: 60_000 }).toBe(true);
}

for (const geraet of ["Handy", "Rechner"] as const)
  test.describe(`Suche in älteren Mails, Verlauf (${geraet})`, () => {
    test.use(geraet === "Handy" ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 800 } });
    test.describe.configure({ timeout: 240_000 });

    test("Treffer aus der Suche in älteren Mails öffnet in Outlook", async ({ page }) => {
      const url = await startMock();
      await recordOpens(page);
      await anmelden(page, url);
      await page.evaluate(() => void (location.hash = "#/personal/mail"));
      await expect(page.locator(".vl-view")).toHaveCount(1, { timeout: 60_000 });
      // Suche öffnen (Handy: Lupe; Rechner je nach Breite Feld oder Lupe)
      const feld = page.getByRole("textbox", { name: "Mails durchsuchen" });
      // die Lupe der Mail-Leiste, nicht die Suche oben in der App (Strg K)
      if (!(await feld.isVisible().catch(() => false))) await page.locator(".ml-toolbar").getByRole("button", { name: "Suchen", exact: true }).click();
      await feld.fill("Grenzstein");
      const suche = page.locator(".ml-older");
      await expect(suche).toBeVisible();
      await suche.getByRole("button", { name: "Auch ältere in Microsoft 365 suchen" }).click();
      const treffer = suche.locator(".ml-older-hit", { hasText: "Altakte Grenzstein 412" });
      await expect(treffer).toBeVisible();
      await treffer.click();
      await expect.poll(() => opened(page)).toContainEqual(expect.stringMatching(/outlook/i));
    });
  });
