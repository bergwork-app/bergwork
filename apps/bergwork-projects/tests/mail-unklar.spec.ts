// Senden nach unklarem Ausgang über die Oberfläche (Rückmeldung 27.11.2026, Pflicht vor 0.1.47 – Mail geht an Kunden):
// - Verlauf: Antwort senden, Antwort von Exchange geht verloren → „Wird geprüft …“ → die gesendete Kopie taucht auf →
//   gesendet, genau eine Zustellung
// - Klassisch: Senden aus dem Composer, nicht ausgeführt und keine Kopie; der Nutzer arbeitet woanders weiter → nach
//   etwa 2 min „Nicht sicher, ob gesendet“, nichts von selbst gesendet, fällt an der Glocke auf (Klick führt zum Entwurf)
//   → erst „Trotzdem senden“ mit Rückfrage → genau eine Zustellung
// Echter Modus gegen den Mock-Graph; Zeitsprünge über die Uhr der Seite (Prüffenster), Zustellungen zählt der Mock.
import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { freePort } from "./free-port";
import { klassisch } from "./darstellung";

test.use({ viewport: { width: 1360, height: 860 } });
test.describe.configure({ timeout: 300_000 });

const mocks: ChildProcess[] = [];
async function startMock() {
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), "--fresh"], { stdio: "ignore", detached: true });
  mocks.push(child);
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Mock-Graph auf ${port} beendet (Code ${child.exitCode})`);
    if (await fetch(`http://127.0.0.1:${port}/v1.0/$bergwork-mock`).then((r) => r.ok).catch(() => false)) return `http://127.0.0.1:${port}`;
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

const post = (mock: string, path: string, body?: unknown) => fetch(`${mock}/${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => expect(r.ok).toBe(true));
/** Zustellungen an andere (Mock: was Exchange verschickt hätte) für diesen Betreff */
const zugestellt = async (mock: string, betreff: string) => {
  const r = (await (await fetch(`${mock}/$bergwork-post`)).json()) as { post: { art: string; betreff: string }[] };
  return r.post.filter((p) => p.art === "mail" && p.betreff.includes(betreff)).length;
};

async function signIn(page: Page, mock: string) {
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "Später einrichten" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  const offer = page.locator(".tour-offer");
  if (await offer.isVisible().catch(() => false)) await offer.getByRole("button", { name: /Später|Nein|Schließen/ }).first().click().catch(() => undefined);
}

test("Verlauf: Antwort verloren → „Wird geprüft …“ → Kopie taucht auf → gesendet, genau eine Zustellung", { tag: "@critical" }, async ({ page }) => {
  const mock = await startMock();
  const betreff = "Termin Halle Nord";
  await post(mock, "$bergwork-mail", { subject: betreff, from: "kunde@extern.example", html: "<p>Passt Ihnen Donnerstag?</p>" });
  await page.clock.install();
  await signIn(page, mock);
  await page.evaluate(() => (location.hash = "#/personal/mail"));
  await page.locator(".vl-row", { hasText: betreff }).click({ timeout: 60_000 });
  // Exchange sendet, die Antwort geht verloren; die gesendete Kopie ist erst nach 8 s auffindbar
  await post(mock, "$bergwork-inject", { method: "POST", path: "/send$", status: 504, after: true });
  await post(mock, "$bergwork-gesendet?ms=8000");
  await page.locator(".vl-reply-input").click();
  await page.keyboard.type("Donnerstag passt.");
  await page.locator(".vl-reply").getByRole("button", { name: "Senden" }).click();
  const pruefung = page.locator(".vl-failed.is-checking");
  await expect(pruefung).toContainText("Wird geprüft …", { timeout: 20_000 });
  await expect.poll(() => zugestellt(mock, betreff), { timeout: 10_000 }).toBe(1);
  await page.waitForTimeout(9_000);
  await page.clock.fastForward("00:35");
  await expect(pruefung).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator(".vl-failed.is-unsure")).toHaveCount(0);
  await expect(page.locator(".vl-card.is-own", { hasText: "Donnerstag passt." })).toBeVisible();
  expect(await zugestellt(mock, betreff)).toBe(1);
});

test("Klassisch: Senden aus dem Composer, keine Kopie → „Nicht sicher, ob gesendet“ (auch an der Glocke), nichts von selbst – erst „Trotzdem senden“ mit Rückfrage, genau eine Zustellung", { tag: "@critical" }, async ({ page, context }) => {
  await klassisch(context);
  const mock = await startMock();
  const betreff = "Abstecken Lager Süd";
  await post(mock, "$bergwork-mail", { subject: betreff, from: "kunde@extern.example", html: "<p>Wann kommen Sie?</p>" });
  await page.clock.install();
  await signIn(page, mock);
  await page.evaluate(() => (location.hash = "#/personal/mail"));
  await page.locator(".ml-row", { hasText: betreff }).click({ timeout: 60_000 });
  await expect(page.locator(".ml-reader .ml-thread")).toBeVisible();
  // Sendeaufruf läuft in eine Zeitüberschreitung, Exchange hat nicht gesendet (keine Kopie)
  await post(mock, "$bergwork-inject", { method: "POST", path: "/send$", status: 504 });
  await page.keyboard.press("r");
  const composer = page.locator("[data-composer]").first();
  const text = composer.getByRole("textbox", { name: "Nachricht", exact: true });
  await text.press("Control+Home");
  await text.pressSequentially("Dienstag um 8 Uhr.");
  await page.keyboard.press("Control+Enter");
  await expect(page.locator(".ml-reader").getByText("Wird geprüft …")).toBeVisible({ timeout: 20_000 });
  // der Nutzer arbeitet woanders weiter; das Prüffenster (etwa 2 min) vergeht, nichts gefunden → kein automatisches Senden
  await page.evaluate(() => (location.hash = "#/personal/tasks"));
  await expect(page.locator(".ml-reader")).toHaveCount(0);
  for (let i = 0; i < 6; i += 1) await page.clock.fastForward("00:30");
  // fällt außerhalb der Mail auf: Zahl an der Glocke, Eintrag „Nicht sicher, ob gesendet“ mit dem Betreff
  const glocke = page.locator(".titlebar-notices");
  await expect(glocke).toHaveClass(/has-count/, { timeout: 30_000 });
  await page.clock.fastForward("02:00");
  await page.waitForTimeout(1_500);
  expect(await zugestellt(mock, betreff)).toBe(0);
  await glocke.click();
  const eintrag = page.locator(".bell-row", { hasText: "Nicht sicher, ob gesendet" });
  await expect(eintrag).toContainText(betreff);
  // Klick führt zum Entwurf: Konversation mit „Nicht sicher, ob gesendet“ und beiden Knöpfen
  await eintrag.locator(".bell-main").click();
  const unsicher = page.locator(".ml-send-error.is-unsure");
  await expect(unsicher).toContainText("Nicht sicher, ob gesendet", { timeout: 10_000 });
  await expect(unsicher.getByRole("button", { name: "In Gesendete Elemente nachsehen" })).toBeVisible();
  // erst nach „Trotzdem senden“ und Rückfrage
  await unsicher.getByRole("button", { name: "Trotzdem senden" }).click();
  const frage = page.getByRole("dialog");
  await expect(frage).toContainText("Trotzdem senden?");
  // ein Satz zur Folge, kein Erklärtext (Rückmeldung 27.11.2026)
  await expect(frage).toContainText("Kam die erste doch an, hat der Empfänger die Mail zweimal.");
  await frage.getByRole("button", { name: "Trotzdem senden" }).click();
  await expect.poll(() => zugestellt(mock, betreff), { timeout: 20_000 }).toBe(1);
  await page.clock.fastForward("00:30");
  await page.waitForTimeout(1_500);
  expect(await zugestellt(mock, betreff)).toBe(1);
});

test("Verlauf: keine Kopie → „Nicht sicher, ob gesendet“ im Thread, „Trotzdem senden“ fragt mit einem Satz zur Folge – erst danach genau eine Zustellung", { tag: "@critical" }, async ({ page }) => {
  const mock = await startMock();
  const betreff = "Grenzstein Flur 7";
  await post(mock, "$bergwork-mail", { subject: betreff, from: "kunde@extern.example", html: "<p>Wann messen Sie?</p>" });
  await page.clock.install();
  await signIn(page, mock);
  await page.evaluate(() => (location.hash = "#/personal/mail"));
  await page.locator(".vl-row", { hasText: betreff }).click({ timeout: 60_000 });
  // Sendeaufruf läuft in eine Zeitüberschreitung, Exchange hat nicht gesendet (keine Kopie)
  await post(mock, "$bergwork-inject", { method: "POST", path: "/send$", status: 504 });
  await page.locator(".vl-reply-input").click();
  await page.keyboard.type("Montag früh.");
  await page.locator(".vl-reply").getByRole("button", { name: "Senden" }).click();
  await expect(page.locator(".vl-failed.is-checking")).toContainText("Wird geprüft …", { timeout: 20_000 });
  for (let i = 0; i < 6; i += 1) await page.clock.fastForward("00:30");
  const unsicher = page.locator(".vl-failed.is-unsure");
  await expect(unsicher).toContainText("Nicht sicher, ob gesendet", { timeout: 30_000 });
  expect(await zugestellt(mock, betreff)).toBe(0);
  await unsicher.getByRole("button", { name: "Trotzdem senden" }).click();
  const frage = page.getByRole("dialog");
  await expect(frage).toContainText("Trotzdem senden?");
  await expect(frage).toContainText("Kam die erste doch an, hat der Empfänger die Mail zweimal.");
  // Abbrechen sendet nicht
  await frage.getByRole("button", { name: "Abbrechen" }).click();
  await expect(frage).toHaveCount(0);
  await page.clock.fastForward("00:30");
  await page.waitForTimeout(1_000);
  expect(await zugestellt(mock, betreff)).toBe(0);
  await unsicher.getByRole("button", { name: "Trotzdem senden" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Trotzdem senden" }).click();
  await expect.poll(() => zugestellt(mock, betreff), { timeout: 20_000 }).toBe(1);
  await page.clock.fastForward("00:30");
  await page.waitForTimeout(1_500);
  expect(await zugestellt(mock, betreff)).toBe(1);
});
