// #287 (Rückmeldung 30.11.2026: ohne sichtbare Signatur ist unklar, was beim Empfänger ankommt): Im Antwortfeld steht die Signatur wie bei Outlook unter dem eigenen Text, und genau das kommt beim Empfänger
// an – einmal. Im Editor gelöscht = beim Empfänger keine Signatur. Echter Modus gegen den Mock-Graph, geprüft im Postfach
// des Empfängers (`$bergwork-inbox`).
import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { freePort } from "./free-port";

test.use({ viewport: { width: 1360, height: 860 } });
test.describe.configure({ timeout: 240_000 });

const mocks: ChildProcess[] = [];
async function startMock(): Promise<{ url: string; users: string[] }> {
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), "--fresh"], { stdio: "ignore", detached: true });
  mocks.push(child);
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Mock-Graph auf ${port} beendet (Code ${child.exitCode})`);
    const info = await fetch(`http://127.0.0.1:${port}/v1.0/$bergwork-mock`).then((r) => (r.ok ? (r.json() as Promise<{ users: string[] }>) : null)).catch(() => null);
    if (info) return { url: `http://127.0.0.1:${port}`, users: info.users };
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

type Received = { subject: string; body: { contentType: string; content: string }; attachments: { isInline: boolean }[] };
const received = async (mock: string, address: string, subject: string) => {
  const all = (await (await fetch(`${mock}/$bergwork-inbox?address=${encodeURIComponent(address)}`)).json()) as Received[];
  return all.filter((m) => m.subject.includes(subject) && /^(AW|RE):/i.test(m.subject));
};
const count = (text: string, part: string) => text.split(part).length - 1;
/** Signaturblock (`<div id="Signature">` samt verschachtelter <div>) als Text */
function signatureText(html: string): string | null {
  const open = /<div\b[^>]*\bid\s*=\s*["']?Signature["'\s>]/i.exec(html);
  if (!open) return null;
  const tag = /<(\/?)div\b[^>]*>/gi;
  tag.lastIndex = open.index;
  let depth = 0;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return plain(html.slice(open.index, m.index + m[0].length));
  }
  return null;
}
const plain = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

async function openReply(page: Page, mock: { url: string; users: string[] }, subject: string) {
  const jana = mock.users.find((u) => u.startsWith("jana."))!;
  const r = await fetch(`${mock.url}/$bergwork-mail`, { method: "POST", body: JSON.stringify({ subject, from: jana, html: "<p>Passt Ihnen Donnerstag?</p><p>Jana</p>" }) });
  expect(r.ok).toBe(true);
  await signIn(page, mock.url);
  await page.evaluate(() => (location.hash = "#/personal/mail"));
  await page.locator(".vl-row", { hasText: subject }).click({ timeout: 60_000 });
  return jana;
}

test("Antworten: Signatur im Editor sichtbar, nach dem Senden beim Empfänger genau einmal und gleich", { tag: "@critical" }, async ({ page }) => {
  const mock = await startMock();
  const subject = "Absteckung Halle Nord";
  const jana = await openReply(page, mock, subject);
  const reply = page.locator(".vl-reply");
  const editor = reply.locator(".vl-reply-input");
  // sichtbar, bevor etwas geschrieben ist
  const sig = editor.locator("#Signature");
  await expect(sig).toBeVisible();
  const shown = (await sig.innerText()).replace(/\s+/g, " ").trim();
  expect(shown.length).toBeGreaterThan(3);
  // Klick ins Feld: geschrieben wird über der Signatur
  await editor.click();
  await page.keyboard.type("Donnerstag passt.");
  await expect(editor.locator("> div").first()).toHaveText("Donnerstag passt.");
  await expect(sig).toHaveCount(1);
  await reply.getByRole("button", { name: "Senden" }).click();

  await expect.poll(async () => (await received(mock.url, jana, subject)).length, { timeout: 60_000, intervals: [1000] }).toBe(1);
  const [got] = await received(mock.url, jana, subject);
  const html = got!.body.content;
  expect(count(html, 'id="Signature"')).toBe(1);
  // innerText des Editors trennt Zeilen ohne Leerzeichen – verglichen wird ohne Leerraum
  expect(signatureText(html)!.replace(/\s+/g, "")).toBe(shown.replace(/\s+/g, ""));
  expect(html.indexOf("Donnerstag passt.")).toBeLessThan(html.indexOf('id="Signature"'));
  expect(html.indexOf('id="Signature"')).toBeLessThan(html.indexOf("Passt Ihnen Donnerstag?"));
});

test("Signatur im Editor gelöscht: beim Empfänger keine Signatur", async ({ page }) => {
  const mock = await startMock();
  const subject = "Grenzpunkte Flurstück 12";
  const jana = await openReply(page, mock, subject);
  const reply = page.locator(".vl-reply");
  const editor = reply.locator(".vl-reply-input");
  const sig = editor.locator("#Signature");
  await expect(sig).toBeVisible();
  const shown = (await sig.innerText()).replace(/\s+/g, " ").trim();
  await editor.click();
  await page.keyboard.type("Ohne Signatur.");
  // vom Ende der eigenen Zeile bis ganz unten markieren und löschen
  await page.keyboard.press("Control+Shift+End");
  await page.keyboard.press("Delete");
  await expect(sig).toHaveCount(0);
  await expect(editor).toHaveText("Ohne Signatur.");
  await reply.getByRole("button", { name: "Senden" }).click();

  await expect.poll(async () => (await received(mock.url, jana, subject)).length, { timeout: 60_000, intervals: [1000] }).toBe(1);
  const [got] = await received(mock.url, jana, subject);
  const html = got!.body.content;
  expect(html).toContain("Ohne Signatur.");
  expect(html).not.toContain('id="Signature"');
  const firstLine = shown.split(" ").slice(0, 3).join(" ");
  expect(plain(html)).not.toContain(firstLine);
});
