// #178 (Rückmeldung 26.11.2026): der Kalender ist nur mit Frei/Gebucht freigegeben; mindestens das soll auch die App lesen. Mock wie das Büro: Jana hat ihren Kalender nur
// als Frei/Gebucht freigegeben → Termine › Kalenderleiste „nur Frei/Gebucht freigegeben“, im Raster schraffierte Blöcke
// „Gebucht“/„Mit Vorbehalt“ ohne Inhalt; Klicken öffnet nichts, Ziehen verschiebt nichts, nichts geht an Outlook.
// #203 (Rückmeldung: der Block unter den anderen Mailkonten überlädt die Oberfläche): Stand als Zeichen am Namen,
// „Neu prüfen“/„Um Freigabe bitten“ im Menü, Konten ohne Exchange-Postfach nicht in der Liste.
// Bilder mit BERGWORK_SHOTS=<ordner>, hell und dunkel.
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 240_000 });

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

const shots = process.env.BERGWORK_SHOTS;
async function shot(page: Page, name: string, el?: ReturnType<Page["locator"]>) {
  if (!shots) return;
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.classList.toggle("hc-theme-light", !d);
      document.documentElement.classList.toggle("hc-theme-dark", d);
      for (const x of document.querySelectorAll<HTMLElement>(".app-toast, .tip-card")) x.style.display = "none";
    }, dark);
    await page.waitForTimeout(150);
    const path = `${shots}/${name}-${dark ? "dunkel" : "hell"}.png`;
    if (el) await el.screenshot({ path });
    else await page.screenshot({ path });
  }
}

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

async function ruhe(page: Page) {
  for (let i = 0; i < 3; i += 1) {
    const tip = page.getByRole("dialog", { name: "Verstanden" }).getByRole("button", { name: "Verstanden" });
    if (!(await tip.isVisible().catch(() => false))) return;
    await tip.click({ timeout: 3_000 }).catch(() => undefined);
  }
}

const setAccess = (mock: string, owner: string, access: string) => fetch(`${mock}/$bergwork-calendar?owner=${encodeURIComponent(owner)}&access=${access}`, { method: "POST" });
const addEvent = (mock: string, owner: string, e: { subject: string; start: Date; end: Date; showAs: string }) =>
  fetch(`${mock}/$bergwork-event?owner=${encodeURIComponent(owner)}`, { method: "POST", body: JSON.stringify({ ...e, start: e.start.toISOString(), end: e.end.toISOString() }) });
const at = (h: number, m = 0) => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d;
};

test("Kalender nur Frei/Gebucht: Zeiten als Frei/Gebucht-Blöcke, nie als Termine", async ({ page }) => {
  const mock = await startMock(["--buero"]);
  const me = mock.users.find((u) => u.startsWith("tobias."))!;
  const jana = mock.users.find((u) => u.startsWith("jana."))!;
  // Konto ohne Exchange-Postfach (wie der Cloud-Admin im Büro, #203): gar nicht als Kalender angeboten
  const admin = mock.users.find((u) => u !== me && u !== jana)!;
  await setAccess(mock.url, jana, "denied");
  await setAccess(mock.url, admin, "ohneExchange");
  // heute (die Woche zeigt den heutigen Tag immer), Betreffe dürfen nirgends auftauchen
  // krumme Minuten: der Büro-Mock hat für Jana Termine zu vollen Stunden an wechselnden Wochentagen (montags 9 Uhr in
  // derselben Woche → zwei „Gebucht 9:00“, rot an mehreren Tagen seit 26.11.)
  await addEvent(mock.url, jana, { subject: "Vertrauliche Besprechung", start: at(10, 35), end: at(11, 50), showAs: "busy" });
  await addEvent(mock.url, jana, { subject: "Vielleicht Baustelle", start: at(14, 35), end: at(16, 5), showAs: "tentative" });
  await signIn(page, mock.url, me);
  await ruhe(page);

  await page.goto(`${page.url().split("#")[0]}#/personal/calendar`);
  await ruhe(page);
  const tip = page.locator(".tip-card").getByRole("button", { name: "Verstanden" });
  if (await tip.isVisible({ timeout: 5_000 }).catch(() => false)) await tip.click();
  const show = page.getByRole("button", { name: "Kalenderliste einblenden" });
  const side = page.locator(".cal-side");
  await expect(show.or(side).first()).toBeVisible({ timeout: 30_000 });
  if (!(await side.isVisible().catch(() => false))) await show.click();
  await expect(side).toBeVisible({ timeout: 15_000 });
  await page.locator(".cal-grid").waitFor();
  await page.keyboard.press("w");

  // Jana einblenden → der Abgleich liest Frei/Gebucht (calendarView 403, getSchedule liefert Zeiten)
  const person = page.locator(".cal-cal-person").filter({ hasText: /Jana/ }).first();
  await person.locator("label").click();
  // #203: Stand als Zeichen am Namen mit Tooltip, keine Textzeile darunter
  await expect(person.locator(".cal-cal-state.is-freebusy")).toHaveAttribute("data-tip", /nur als Frei\/Gebucht freigegeben/, { timeout: 90_000 });
  await expect(person).not.toContainText("·");
  await expect(person).not.toContainText("freigegeben");
  await expect(side).not.toContainText("Neu prüfen");
  await expect(side).not.toContainText("um Freigabe bitten");
  // Konto ohne Postfach verschwindet nach der stillen Prüfung aus der Liste
  const adminName = admin.split("@")[0]!.split(".")[0]!;
  await expect(page.locator(".cal-cal-person").filter({ hasText: new RegExp(adminName, "i") })).toHaveCount(0, { timeout: 30_000 });
  // „…“ erst beim Überfahren; Menü mit „Neu prüfen“ und „Um Freigabe bitten“, ebenso per Rechtsklick
  const more = person.locator(".cal-cal-more");
  await page.mouse.move(0, 0);
  await expect(more).toHaveCSS("opacity", "0");
  await person.hover();
  await expect(more).toHaveCSS("opacity", "1");
  await more.click();
  await expect(page.getByRole("menuitem", { name: "Neu prüfen" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /Um Freigabe bitten/ })).toBeVisible();
  await shot(page, "termine-kollegen-menue", page.locator(".cal-side"));
  await page.keyboard.press("Escape");
  await person.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Neu prüfen" }).click();
  await expect(person.locator(".cal-cal-state.is-freebusy")).toBeVisible({ timeout: 30_000 });

  // Janas weitere Termine der Woche (Büro-Mock) kommen ebenso als Frei/Gebucht; geprüft werden die beiden von heute
  const blocks = page.locator(".cal-block.is-freebusy");
  const busyToday = blocks.filter({ hasText: "Gebucht" }).filter({ hasText: /10:35/ });
  const tentativeToday = blocks.filter({ hasText: "Mit Vorbehalt" }).filter({ hasText: /14:35/ });
  await expect(busyToday).toHaveCount(1, { timeout: 90_000 });
  await expect(tentativeToday).toHaveCount(1);
  await expect(page.locator(".cal-block.is-event").filter({ hasText: /Vertraulich|Vielleicht/ })).toHaveCount(0);
  await expect(blocks.first()).toHaveAttribute("data-tip", /Frei\/Gebucht von Jana/);
  await expect(page.locator(".cal-grid")).not.toContainText("Vertrauliche Besprechung");
  await expect(page.locator(".cal-grid")).not.toContainText("Vielleicht Baustelle");
  await shot(page, "termine-frei-gebucht", page.locator(".cal-grid"));

  // nur anzeigen: Klick öffnet nichts, Ziehen verschiebt nichts, kein Neu-Entwurf
  const busy = busyToday.first();
  await busy.click();
  await page.waitForTimeout(400);
  await expect(page.locator(".cal-detail")).toHaveCount(0);
  const box = (await busy.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 6);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 80, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  await expect(page.locator(".cal-detail")).toHaveCount(0);
  await expect(page.locator(".cal-block.is-draft")).toHaveCount(0);
  expect(await busy.boundingBox()).toEqual(box);
  // keine Schreibanfrage an Kalender, nichts an Dritte
  const out = (await fetch(`${mock.url}/$bergwork-post`).then((r) => r.json())) as { post: unknown[]; writes: unknown[] };
  expect(out.writes).toEqual([]);
  expect(out.post).toEqual([]);

  // Monat und Agenda: dieselben Zeiten, ebenfalls nur Status
  await page.keyboard.press("m");
  await expect(page.locator(".cal-mchip.is-freebusy").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".cal-month")).not.toContainText("Vertrauliche Besprechung");
});
