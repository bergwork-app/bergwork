// Außenwirkung über den echten Weg (domain/aussen.ts, Leitstand/Wache 24.11.2026): „Aufgabe erstellen“ im Menü einer Mail,
// Aufgaben-Popup (ui/projectPick.tsx `createTask`) – die Wahl der Person ist die Freigabe. Bedienung des Popups prüft
// tests/aufgabe-aus-mail.spec.ts. Ohne Rückfrage geht genau eine
// Planner-Benachrichtigung an die gewählte Person. Hört das Popup auf freizugeben, hält der Abgleich die Zuweisung
// zurück und fragt – dann scheitert dieser Test. Gezählt im Mock (`/$bergwork-post`, nur Nachbildung der Microsoft-Doku).
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";
import { klassisch, klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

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
/** Bild hell und dunkel (App-Design umgeschaltet, nicht das des Browsers; ohne Tipps und Toasts) */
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

/** Anmelden und den ersten Start durchlaufen (welcher Pfad auch kommt) */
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

const activity = (page: Page) => page.locator(".titlebar-transfers");
/** Zeile in der Aktivitätsanzeige */
const vorZeile = (page: Page, text: RegExp) => page.locator(".tr-popover").locator('.hw-line[data-hinweis^="vor:"]', { hasText: text });

/** Tipp-Karte „Verstanden“ (liegt sonst über Knöpfen der Titelleiste) */
async function ruhe(page: Page) {
  for (let i = 0; i < 3; i += 1) {
    const tip = page.getByRole("dialog", { name: "Verstanden" }).getByRole("button", { name: "Verstanden" });
    if (!(await tip.isVisible().catch(() => false))) return;
    await tip.click({ timeout: 3_000 }).catch(() => undefined);
  }
}

async function openActivity(page: Page) {
  await ruhe(page);
  await expect(activity(page)).toBeVisible({ timeout: 90_000 });
  if ((await activity(page).getAttribute("aria-expanded")) !== "true") await activity(page).click();
  await expect(page.locator(".tr-popover")).toBeVisible();
}

type Post = { post: { art: string; an: string; via: string }[] };
const outbox = (mock: string): Promise<Post> => fetch(`${mock}/$bergwork-post`).then((r) => r.json() as Promise<Post>);

test("Außenwirkung: Aufgabe aus Mail für eine Person – genau eine Planner-Mail an sie, keine Rückfrage", async ({ browser }) => {
  const mock = await startMock(["--buero"]);
  const tobias = mock.users.find((u) => u.startsWith("tobias."))!;
  const jana = mock.users.find((u) => u.startsWith("jana."))!;
  await fetch(`${mock.url}/$bergwork-receive?to=${encodeURIComponent(tobias)}`, {
    method: "POST",
    body: JSON.stringify({ subject: "Absteckung Halle Nord", from: "georg@maier.example", to: [tobias], cc: ["chef@kunde.example"] }),
  });
  const ctx = await browser.newContext({ locale: "de-DE" });
  await klassisch(ctx);
  const page = await ctx.newPage();
  await signIn(page, mock.url, tobias);
  await ruhe(page);
  await page.evaluate(() => (location.hash = "#/personal/mail"));
  const row = page.locator(".ml-row[data-conv]", { hasText: "Absteckung Halle Nord" }).first();
  await expect(row).toBeVisible({ timeout: 60_000 });
  await fetch(`${mock.url}/$bergwork-post`, { method: "DELETE" });

  // Menü der Mail › „Aufgabe erstellen“ › Popup: Projekt, Zuständige Jana Hoffmann (im Firmenteam) › Anlegen
  await row.click({ button: "right" });
  await page.locator("[role='menuitem']").filter({ hasText: "Aufgabe erstellen" }).last().click();
  const pick = page.locator(".pp-dialog");
  await expect(pick).toBeVisible();
  await pick.locator(".pp-row", { hasText: "Neubau Meier" }).first().click();
  const people = pick.locator(".tp-chip[data-tp='people']");
  await people.click();
  await pick.locator(".tp-pop .tp-opt", { hasText: "Jana Hoffmann" }).click();
  await page.keyboard.press("Escape");
  await expect(people).toContainText("Jana Hoffmann");
  // angekündigt: der Zuständigen-Chip nennt die Planner-Mail
  await expect(people).toHaveAttribute("data-tip", /Planner schickt .*Jana Hoffmann.* eine Mail/);
  await pick.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.locator(".app-toast").filter({ hasText: "Aufgabe für Jana Hoffmann" })).toBeVisible({ timeout: 30_000 });

  // Planner bekommt die Aufgabe mit Jana als Zuständiger – ohne Rückfrage „Planner-Mail … senden?“
  await expect.poll(async () => (await outbox(mock.url)).post.filter((p) => p.art === "assign").length, { timeout: 90_000, intervals: [1000] }).toBe(1);
  await expect(page.locator("[role=dialog]").filter({ hasText: "Planner-Mail" })).toHaveCount(0);
  const box = await outbox(mock.url);
  expect(box.post.filter((p) => p.art === "assign")).toEqual([expect.objectContaining({ an: jana.toLowerCase() })]);
  // sonst nichts an andere (keine Einladung, keine Mail an die CC der Mail)
  expect(box.post.filter((p) => p.art !== "assign" && p.art !== "channel")).toEqual([]);
  await ctx.close();
});
