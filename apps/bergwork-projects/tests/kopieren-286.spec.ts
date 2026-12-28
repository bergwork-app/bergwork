// Markierten Text kopieren (#286, Rückmeldung 30.11.2026: markierter Text muss sich überall kopieren lassen): eigene Kontextmenüs zeigen bei Markierung an der Klickstelle oben „Kopieren“ (Text und HTML), Strg C
// kopiert die Markierung statt des gewählten Objekts – Mail-Karte (Shadow-Root), klassische Mail (iframe), Chat.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { klassisch } from "./darstellung";
import { freePort } from "./free-port";
import { geladen } from "./laden";

test.use({ permissions: ["clipboard-read", "clipboard-write"], viewport: { width: 1440, height: 900 } });
// Beispieldaten „Verlauf“: „Heute“ endet um 09:30 (domain/dates.ts pastBase)
const festeUhr = (page: Page) => page.clock.setFixedTime(new Date("2026-11-27T10:00:00+01:00"));

const SATZ = "Passt Ihnen dann Donnerstag um 8 Uhr?";

/** Markiert `text` im Element (auch im Shadow-Root) mit der Maus und liefert die Mitte der Markierung */
async function markiere(page: Page, loc: Locator, text: string): Promise<{ x: number; y: number }> {
  const box = await loc.evaluate((el, text) => {
    const walker = document.createTreeWalker(el.shadowRoot ?? el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent!.indexOf(text);
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + text.length);
      const b = r.getBoundingClientRect();
      return { left: b.left, right: b.right, y: b.top + b.height / 2 };
    }
    throw new Error(`nicht gefunden: ${text}`);
  }, text);
  // alte Markierung weg: ein Ziehen in ihr verschöbe sie, statt neu zu markieren
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await page.mouse.move(box.left + 1, box.y);
  await page.mouse.down();
  await page.mouse.move((box.left + box.right) / 2, box.y, { steps: 4 });
  await page.mouse.move(box.right - 0.5, box.y, { steps: 4 });
  await page.mouse.up();
  return { x: (box.left + box.right) / 2, y: box.y };
}

const BETREFF = "Statik Halle 3 – Unterlagen";
const IM_RAHMEN = "anbei die geprüften Pläne für Halle 3.";
const HTML = `<html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"></head><body><p>Hallo,</p><p>${IM_RAHMEN}</p><p>Gruß Jonas Ruf</p></body></html>`;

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

const leereAblage = (page: Page) => page.evaluate(() => navigator.clipboard.writeText(""));
const ablageText = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const ablageHtml = (page: Page) =>
  page.evaluate(async () => {
    for (const item of await navigator.clipboard.read()) if (item.types.includes("text/html")) return (await item.getType("text/html")).text();
    return "";
  });

test("Mail-Karte: Rechtsklick auf markierten Text zeigt oben „Kopieren“, kopiert genau die Markierung (Text und HTML)", { tag: "@critical" }, async ({ page }) => {
  await festeUhr(page);
  await page.goto(`?seed=verlauf#/personal/mail?item=conv-v-halle`);
  const card = page.locator('.vl-card[data-mail="m-v-h5"]');
  const body = card.locator(".vl-html.vl-own");
  await geladen(body);
  await expect.poll(() => body.evaluate((h) => h.shadowRoot?.textContent ?? "")).toContain(SATZ);
  await leereAblage(page);

  // ohne Markierung: Menü der Nachricht ohne „Kopieren“
  await card.locator(".vl-card-head").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /^Antworten/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Kopieren/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  const at = await markiere(page, body, "Donnerstag um 8 Uhr");
  await page.mouse.click(at.x, at.y, { button: "right" });
  const items = page.getByRole("menuitem");
  await expect(items.first()).toContainText("Kopieren");
  await expect(items.first()).toContainText("Strg C");
  // die Einträge der Nachricht folgen
  await expect(page.getByRole("menuitem", { name: /^Antworten/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Weiterleiten/ })).toBeVisible();
  await items.first().click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect.poll(() => ablageText(page)).toBe("Donnerstag um 8 Uhr");
  expect(await ablageHtml(page)).toContain("Donnerstag um 8 Uhr");

  // Rechtsklick neben die Markierung (Kopf der Karte): kein „Kopieren“
  await markiere(page, body, "Donnerstag");
  await card.locator(".vl-card-head").click({ button: "right", position: { x: 40, y: 10 } });
  await expect(page.getByRole("menuitem", { name: /^Antworten/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Kopieren/ })).toHaveCount(0);
});

test("Mail-Karte: Strg C kopiert den markierten Text, nicht die Unterhaltung", async ({ page }) => {
  await festeUhr(page);
  await page.goto(`?seed=verlauf#/personal/mail?item=conv-v-halle`);
  const body = page.locator('.vl-card[data-mail="m-v-h5"] .vl-html.vl-own');
  await geladen(body);
  await expect.poll(() => body.evaluate((h) => h.shadowRoot?.textContent ?? "")).toContain(SATZ);
  await leereAblage(page);
  // Unterhaltung in der Liste gewählt: ohne Markierung kopierte Strg C sie als Objekt
  await expect(page.locator('.vl-row[aria-selected="true"]')).toHaveCount(1);
  await body.getByText(SATZ).click({ clickCount: 3 });
  await page.keyboard.press("Control+c");
  await expect.poll(() => ablageText(page)).toContain(SATZ);
  expect(await ablageText(page)).not.toContain("bergwork://");

  // Kopfzeilen: Adresse markieren und kopieren (lag im ziehbaren Kopf der Karte)
  const card = page.locator('.vl-card[data-mail="m-v-h5"]');
  await card.locator(".vl-card-head").click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Kopfzeilen anzeigen/ }).click();
  const details = card.locator(".vl-card-details");
  await expect(details).toContainText("maier.muehlenhof@landpost.example");
  await leereAblage(page);
  await markiere(page, details, "maier.muehlenhof@landpost.example");
  await page.keyboard.press("Control+c");
  await expect.poll(() => ablageText(page)).toBe("maier.muehlenhof@landpost.example");
});

test("klassische Mail (iframe, echter Modus gegen den Mock-Graph): Strg C kopiert den markierten Text", async ({ page, context }) => {
  test.setTimeout(180_000);
  await klassisch(context);
  const mock = await startMock();
  const r = await fetch(`${mock}/$bergwork-mail`, { method: "POST", body: JSON.stringify({ subject: BETREFF, from: "jonas.ruf@statik-ruf.example", html: HTML }) });
  expect(r.ok).toBe(true);
  // Kontext-Tipp nach dem Anmelden („Die Zahl an deinem Namen …“) kann über dem Mailtext erscheinen und den Klick
  // abfangen (Oracle 18.12.2026, auch auf Zweigen ohne #346): wegklicken, sobald er da ist
  await page.addLocatorHandler(page.locator(".tip-card"), async (tip) => {
    await tip.getByRole("button", { name: "Verstanden" }).click();
  });
  await signIn(page, mock);
  await page.evaluate(() => (location.hash = "#/personal/mail"));
  await page.locator(".ml-row", { hasText: BETREFF }).click({ timeout: 60_000 });
  const frame = page.frameLocator(".ml-msg:not(.is-collapsed) iframe.ml-html-frame").last();
  await expect(frame.getByText(IM_RAHMEN)).toBeVisible({ timeout: 20_000 });
  await leereAblage(page);
  await frame.getByText(IM_RAHMEN).click({ clickCount: 3 });
  await page.keyboard.press("Control+c");
  await expect.poll(() => ablageText(page)).toContain(IM_RAHMEN);
  expect(await ablageText(page)).not.toContain("bergwork://");
});

test("Chat: Strg C kopiert markierten Text statt der Nachricht; Rechtsklick zeigt „Kopieren“ über den Aktionen", async ({ page }) => {
  await page.goto("#/personal/chat?item=chat-jana");
  const msg = page.locator(".cht-conv .cht-msg", { hasText: "Böschung" });
  const text = msg.locator(".cht-msg-text");
  await expect(text).toBeVisible();
  await leereAblage(page);
  await text.click({ clickCount: 3 });
  await page.keyboard.press("Control+c");
  await expect.poll(() => ablageText(page)).toContain("Hast du kurz Zeit für die Böschung in Sonnenhain?");
  expect(await ablageText(page)).not.toContain("bergwork://");
  await expect(page.getByText("Nachricht kopiert")).toHaveCount(0);

  await leereAblage(page);
  const at = await markiere(page, text, "Böschung");
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(page.getByRole("menuitem").first()).toContainText("Kopieren");
  await expect(page.getByRole("menuitem", { name: /Antworten/ }).first()).toBeVisible();
  await page.getByRole("menuitem").first().click();
  await expect.poll(() => ablageText(page)).toBe("Böschung");
});
