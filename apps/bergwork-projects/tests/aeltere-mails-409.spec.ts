// #409: „Ältere Mails laden“ am Ende von „Alle Mails“ am Handy (390 px): lädt portionsweise, sortiert ein, verschwindet am
// Ende; ohne Zugriff steht der Grund am Knopf. Echter Modus gegen den Mock-Graph. #411: in der Standardansicht (Verlauf)
// und kürzer in der klassischen; auch in Projektmails bei leerer Liste. Bilder hell und dunkel in den Testausgaben (Oracle
// holt out-e2e an den PC), mit BERGWORK_SHOTS auch in diesen Ordner; ohne Rundgang-Hinweis davor.
import { expect, test, type Page } from "@playwright/test";
import { klassisch } from "./darstellung";
import { spawn, type ChildProcess } from "node:child_process";
import { freePort } from "./free-port";
import { LADEN_MS } from "./laden";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
test.describe.configure({ timeout: 240_000 });

// Jeder Test startet seinen eigenen Mock: alle merken, sonst bliebe bis auf den letzten jeder stehen (27.12.2026)
const mocks: ChildProcess[] = [];
async function startMock() {
  const port = await freePort();
  const mock = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), "--fresh"], { stdio: "ignore", detached: true });
  mocks.push(mock);
  const url = `http://127.0.0.1:${port}`;
  await expect.poll(() => fetch(`${url}/v1.0/$bergwork-mock`).then((r) => r.ok, () => false), { timeout: 60_000 }).toBe(true);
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
  // „Kurzer Rundgang?“ liegt sonst im Bild über dem Listenende
  const rundgang = page.locator(".tour-offer");
  if (await rundgang.isVisible({ timeout: 3_000 }).catch(() => false)) await rundgang.getByRole("button", { name: "Später" }).click();
  await expect(rundgang).toHaveCount(0);
}
const shots = process.env.BERGWORK_SHOTS;
/** Bild hell und dunkel (App-Design umgeschaltet; ohne Tipps und Toasts), auch am Bericht */
async function bild(page: Page, name: string) {
  const vorher = await page.evaluate(() => document.documentElement.className);
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.classList.toggle("hc-theme-light", !d);
      document.documentElement.classList.toggle("hc-theme-dark", d);
      for (const x of document.querySelectorAll<HTMLElement>(".app-toast, .tip-card, .tour-offer")) x.style.display = "none";
    }, dark);
    await page.waitForTimeout(150);
    const file = `${name}-${dark ? "dunkel" : "hell"}.png`;
    const body = await page.screenshot({ path: shots ? `${shots}/${file}` : test.info().outputPath(file) });
    await test.info().attach(file, { body, contentType: "image/png" });
  }
  await page.evaluate((c) => void (document.documentElement.className = c), vorher);
}
const altMails = async (url: string, n: number, prefix: string) => {
  // vor dem Abgleichsfenster der Web-Vorschau (120 Tage); Absender erfunden
  for (let i = 0; i < n; i += 1) {
    const r = await fetch(`${url}/$bergwork-mail`, { method: "POST", body: JSON.stringify({ subject: `${prefix} ${String(i).padStart(2, "0")}`, from: "amt@extern.example", html: "<p>alt</p>", date: new Date(Date.now() - (200 + i) * 86_400_000).toISOString() }) });
    expect(r.ok).toBe(true);
  }
};
const geladen = (page: Page, prefix: string) => page.evaluate(async (p) => (await window.__bergworkMod("store/store")).getState().mails.filter((m: { subject: string }) => m.subject.startsWith(p)).length, prefix) as Promise<number>;
/** Zahl am Reiter Mail (am Handy ggf. am „Mehr“-Reiter) */
const zahl = (page: Page) => page.evaluate(() => Number(document.querySelector<HTMLElement>('[data-tab="mail"] .tab-count, .tabs-more .tab-count')?.innerText.trim() || "0"));
/** Beginn mit berg:work jetzt (wie nach dem zweiten Abgleich nach „Später einrichten“): ältere Mails gelten als erledigt */
const beginJetzt = (page: Page) =>
  page.evaluate(async () => {
    const store = await window.__bergworkMod("store/store");
    store.mutate("Beginn", (d: { me: string; personalSetup: Record<string, Record<string, unknown>> }) => void (d.personalSetup[d.me] = { ...d.personalSetup[d.me], since: new Date().toISOString() }));
  });
const abgeglichen = (page: Page) => expect.poll(() => page.evaluate(async () => !!(await window.__bergworkMod("store/store")).getState().graph?.lastSync), { timeout: 60_000 }).toBe(true);

test("„Alle Mails“ (Verlauf, Standard): kein Zugriff nennt den Grund, danach zwei Portionen, dann ist der Knopf weg", async ({ page }) => {
  const url = await startMock();
  await altMails(url, 60, "Alt-409");
  await anmelden(page, url);
  const alte = () => geladen(page, "Alt-409");
  await abgeglichen(page);
  await page.evaluate(() => void (location.hash = "#/personal/mail"));
  await page.getByRole("button", { name: "Ordner", exact: true }).click({ timeout: LADEN_MS });
  await page.getByRole("menuitemradio", { name: "Alle Mails" }).click();
  const knopf = page.getByRole("button", { name: "Ältere Mails laden" });
  const zeile = page.locator(".ml-older-more");
  await knopf.scrollIntoViewIfNeeded();
  expect(await alte()).toBe(0);

  const gesperrt = /\/me\/messages\?/;
  await page.route(gesperrt, (r) => r.fulfill({ status: 403, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ error: { code: "ErrorAccessDenied", message: "Access is denied." } }) }));
  await knopf.click();
  await expect(zeile).toContainText("kein Zugriff");
  await bild(page, "409-kein-zugriff");
  await page.unroute(gesperrt);

  // mit gesetztem Beginn bleibt die Zahl am Reiter gleich: die geladenen alten Mails liegen davor
  await beginJetzt(page);
  const vorher = await zahl(page);
  await knopf.click();
  await expect.poll(alte).toBe(50);
  await expect.poll(() => zahl(page)).toBe(vorher);
  await expect(zeile).not.toContainText("kein Zugriff");
  await knopf.scrollIntoViewIfNeeded();
  await expect(page.locator(".vl-list")).toHaveCount(1);
  await bild(page, "409-verlauf-ende");
  const kasten = (await knopf.boundingBox())!;
  expect(kasten.x).toBeGreaterThanOrEqual(0);
  expect(kasten.x + kasten.width).toBeLessThanOrEqual(390);
  await knopf.click();
  await expect.poll(alte).toBe(60);
  await expect(knopf).toHaveCount(0);
});

test("klassische Ansicht: Knopf am Ende von „Alle Mails“, eine Portion", async ({ page, context }) => {
  await klassisch(context);
  const url = await startMock();
  await altMails(url, 20, "Alt-409k");
  await anmelden(page, url);
  await abgeglichen(page);
  await page.evaluate(() => void (location.hash = "#/personal/mail"));
  await page.getByRole("button", { name: "Ordner", exact: true }).click({ timeout: LADEN_MS });
  await page.getByRole("menuitemradio", { name: "Alle Mails" }).click();
  await expect(page.locator(".ml-list")).toHaveCount(1);
  const knopf = page.getByRole("button", { name: "Ältere Mails laden" });
  await knopf.scrollIntoViewIfNeeded();
  await beginJetzt(page);
  const vorher = await zahl(page);
  await knopf.click();
  await expect.poll(() => geladen(page, "Alt-409k")).toBe(20);
  await expect.poll(() => zahl(page)).toBe(vorher);
});

for (const ansicht of ["verlauf", "klassisch"] as const)
  test(`Projektmails ohne Mail in 30 Tagen: leere Liste mit Knopf (${ansicht})`, async ({ page, context }) => {
    if (ansicht === "klassisch") await klassisch(context);
    const url = await startMock();
    await anmelden(page, url);
    await abgeglichen(page);
    // ein neues Projekt (ohne Einrichtung hat der Mock keins): keine Mail in den letzten 30 Tagen. Name erfunden.
    const pid = await page.evaluate(async () => {
      const store = await window.__bergworkMod("store/store");
      const { instantiate } = await window.__bergworkMod("domain/templates");
      let id = "";
      store.mutate("Testprojekt", (d: { me: string }) => void (id = instantiate(d, { templateId: null, number: "26-411", name: "Zzleer Talweg", ownerId: d.me })));
      return id;
    });
    expect(pid, "Projekt angelegt").toBeTruthy();
    await page.evaluate((id) => void (location.hash = `#/project/${id}/mail`), pid);
    await expect(page.locator(ansicht === "verlauf" ? ".vl-list" : ".ml-list")).toHaveCount(1, { timeout: LADEN_MS });
    const knopf = page.getByRole("button", { name: "Ältere Mails laden" });
    await expect(knopf).toBeVisible();
    // nicht unter „Nach oben“ bzw. dem Neu-Knopf
    const k = (await knopf.boundingBox())!;
    for (const sel of [".ml-fab", ".bw-jump"]) {
      // `boundingBox` wartet sonst bis zum Test-Ende auf ein Element, das es hier nicht gibt
      const el = page.locator(sel).first();
      const o = (await el.count()) && (await el.isVisible()) ? await el.boundingBox() : null;
      if (o) expect(k.y + k.height <= o.y || k.y >= o.y + o.height || k.x + k.width <= o.x || k.x >= o.x + o.width, `${sel} über dem Knopf`).toBe(true);
    }
    if (ansicht === "verlauf") await bild(page, "409-projekt-leer");
  });
