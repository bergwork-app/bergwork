// #297 mit echten Mails (Mock-Graph): so kommen Florians Mails an – klassisch im abgeschotteten iframe (`MailFrame`),
// im Verlauf im Shadow-DOM. Klick auf https/OneNote erreicht die Öffnen-Stelle byte-gleich; `ms-word:` eines fremden
// Absenders ist kein Link (Rückmeldung 03.12.2026). Beispieldaten (lokale HTML-Mails) zeigt die klassische Ansicht
// dagegen direkt im Lesebereich – das deckt tests/links-oeffnen-297.spec.ts ab.
import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { freePort } from "./free-port";
import { opened, recordOpens } from "./links-helfer";
import { ONENOTE_APP, ONENOTE_WEB } from "../src/testing/onenote-links";

test.use({ viewport: { width: 1360, height: 860 } });
test.describe.configure({ timeout: 240_000 });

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

async function darstellung(page: Page, name: "Klassisch" | "Verlauf") {
  await page.locator(".ml-toolbar").getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "Darstellung" }).hover();
  await page.getByRole("menuitemradio", { name }).click();
}

const SUBJECT = "Ortstermin – Unterlagen und Notizen";
const attr = (u: string) => u.replace(/&/g, "&amp;");
const HTML = `<html><head><style>p{margin:0}</style></head><body><p>Hallo,</p><p>Plan: <a href="${attr(ONENOTE_WEB)}">Seite im Web</a></p><p>Notizen: <a href="${attr(ONENOTE_APP)}">In OneNote öffnen</a></p><p>Anlage: <a href="ms-word:ofe|u|https://fremd.example/Rechnung.docm">Rechnung</a></p></body></html>`;

test("echte Mail: Links im iframe (klassisch) und im Verlauf öffnen byte-gleich, ms-word: ist kein Link", async ({ page }) => {
  const mock = await startMock();
  const r = await fetch(`${mock}/$bergwork-mail`, { method: "POST", body: JSON.stringify({ subject: SUBJECT, from: "jonas.ruf@statik-ruf.example", html: HTML }) });
  expect(r.ok).toBe(true);
  await recordOpens(page);
  await signIn(page, mock);
  await page.evaluate(() => (location.hash = "#/personal/mail"));
  await darstellung(page, "Klassisch");

  // ---------------------------------------------------------------- klassisch: abgeschottetes iframe
  await page.locator(".ml-row", { hasText: SUBJECT }).click({ timeout: 60_000 });
  const frame = page.locator(".ml-msg:not(.is-collapsed) iframe.ml-html-frame").last();
  await expect(frame).toBeVisible({ timeout: 20_000 });
  const doc = page.frameLocator(".ml-msg:not(.is-collapsed) iframe.ml-html-frame").last();
  await expect(doc.locator("a[href]", { hasText: "Rechnung" })).toHaveCount(0);
  await doc.locator("a", { hasText: "Seite im Web" }).click();
  await expect.poll(() => opened(page)).toEqual([ONENOTE_WEB]);
  await doc.locator("a", { hasText: "In OneNote öffnen" }).click();
  await expect.poll(() => opened(page)).toEqual([ONENOTE_WEB, ONENOTE_APP]);
  await doc.getByText("Rechnung").click();
  expect(page.url()).toContain("/projects/");

  // ---------------------------------------------------------------- Verlauf: Shadow-DOM
  await darstellung(page, "Verlauf");
  await page.locator(".vl-row", { hasText: SUBJECT }).click();
  const card = page.locator(".vl-card.is-open").last();
  await expect(card.locator("a[href]", { hasText: "Rechnung" })).toHaveCount(0);
  await card.locator("a", { hasText: "Seite im Web" }).click();
  await card.locator("a", { hasText: "In OneNote öffnen" }).click();
  await expect.poll(() => opened(page)).toEqual([ONENOTE_WEB, ONENOTE_APP, ONENOTE_WEB, ONENOTE_APP]);
});
