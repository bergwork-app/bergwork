// Mail-Körper lädt (Rückmeldung 24.11.2026: das Anzeigen dauerte Sekunden, währenddessen soll ein Ladezeichen stehen). Echter Modus gegen den Mock-Graph mit langsamem Microsoft 365:
// - Mail ohne Abgleichstext: Platzhalter-Zeilen statt leerer Fläche, danach die HTML-Fassung
// - Mail mit Text: der Text steht sofort, kleiner Kreisel in der Ecke; HTML ersetzt ihn, Bilder kommen ins stehende
//   Dokument (kein Neuladen)
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1280, height: 800 } });
test.describe.configure({ timeout: 150_000 });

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

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const shots = process.env.BERGWORK_SHOTS;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};

test("Mail-Körper: Ladeanzeige statt leerer Fläche, Inhalt vor den eingebetteten Bildern", async ({ page }) => {
  const mock = await startMock();
  const add = (m: object) => fetch(`${mock}/$bergwork-mail`, { method: "POST", body: JSON.stringify(m) }).then((r) => expect(r.ok).toBe(true));
  await add({
    subject: "Ihnen wurde eine Aufgabe zugewiesen",
    from: "noreply@planner.example",
    html: `<html><body><p>Martin hat Ihnen die Aufgabe „Pläne prüfen“ zugewiesen. Bitte bis Freitag erledigen.</p><img src="cid:logo@planner" width="40" height="40" alt=""><p>Plan: Projekte 2026, Bucket: Offen, Fällig: Freitag</p></body></html>`,
    inline: [{ name: "logo.png", contentId: "logo@planner", contentType: "image/png", contentBytes: PNG }],
  });
  // acht neuere Mails dazwischen: die Aufgaben-Mail liegt außerhalb dessen, was die Liste vorab holt (obere 8, Nachbarn)
  for (let i = 1; i <= 8; i++) await add({ subject: `Rundschreiben ${i}`, from: "info@extern.example", html: `<html><body><p>Rundschreiben ${i}</p></body></html>` });
  // nur ein Bild: der Abgleich hat keinen Text dazu
  await add({ subject: "Nur ein Bild", from: "foto@extern.example", html: `<html><body><img src="cid:foto@x" width="320" height="200" alt=""></body></html>`, inline: [{ name: "foto.png", contentId: "foto@x", contentType: "image/png", contentBytes: PNG }] });

  // Microsoft 365 liefert Mail-Inhalte und eingebettete Bilder langsam – von Anfang an: nach der Anmeldung steht gleich
  // die Mail-Liste, und das Vorab-Holen beginnt sofort. 8 s statt 2,5 s: das Vorab-Holen von „Nur ein Bild“ beginnt
  // schon beim Anmelden; unter Last lagen bis zum Klick 3,3 s, der Inhalt war da und die Platzhalter weg, bevor der
  // Test sie sah (Trace #361). Die Wartezeiten danach (Rahmen, Bilder: 15 s) decken 8 s ab.
  await fetch(`${mock}/$bergwork-slow?match=${encodeURIComponent("select=body,hasAttachments|/attachments/AAMkAD-att")}&ms=8000`, { method: "POST" });
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "Später einrichten" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  const offer = page.locator(".tour-offer");
  if (await offer.isVisible().catch(() => false)) await offer.getByRole("button", { name: /Später|Nein|Schließen/ }).first().click().catch(() => undefined);
  await page.evaluate(() => (location.hash = "#/personal/mail"));
  await expect(page.locator(".ml-row", { hasText: "Nur ein Bild" })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(".ml-row", { hasText: "Ihnen wurde eine Aufgabe zugewiesen" })).toBeVisible();

  // 1) ohne Text: Platzhalter-Zeilen, nach 300 ms sichtbar, danach das HTML mit Bild
  await page.locator(".ml-row", { hasText: "Nur ein Bild" }).click();
  const body = page.locator(".ml-msg:not(.is-collapsed) .ml-msg-body").last();
  const lines = body.locator(".app-loading.is-lines");
  await expect(lines).toBeVisible();
  await expect(lines).toHaveAttribute("aria-label", "Wird geladen …");
  await expect.poll(() => lines.evaluate((el) => getComputedStyle(el).opacity), { timeout: 2000 }).toBe("1");
  await shot(page, "mail-ohne-text-laedt");
  const frame = body.locator("iframe.ml-html-frame");
  await expect(frame).toBeVisible({ timeout: 15_000 });
  await expect(lines).toHaveCount(0);
  await expect.poll(() => frame.evaluate((f: HTMLIFrameElement) => f.contentDocument?.querySelector("img")?.getAttribute("src")?.slice(0, 22) ?? ""), { timeout: 15_000 }).toBe("data:image/png;base64,");

  // 2) mit Text: sofort lesbar, Kreisel in der Ecke; HTML danach, Bild ins stehende Dokument. Die Aufgaben-Mail holt
  // erst der Klick (außerhalb des Vorab-Holens): wieder 2,5 s, sonst stauten sich ihre Abrufe hinter denen aus Teil 1
  await fetch(`${mock}/$bergwork-slow?match=${encodeURIComponent("select=body,hasAttachments|/attachments/AAMkAD-att")}&ms=2500`, { method: "POST" });
  await page.locator(".ml-row", { hasText: "Ihnen wurde eine Aufgabe zugewiesen" }).click();
  const body2 = page.locator(".ml-msg:not(.is-collapsed) .ml-msg-body").last();
  await expect(body2.getByText(/Martin hat Ihnen die Aufgabe/)).toBeVisible({ timeout: 1000 });
  await expect(body2.locator(".ml-body-spin")).toBeVisible();
  await shot(page, "mail-text-laedt");
  const frame2 = body2.locator("iframe.ml-html-frame");
  await expect(frame2).toBeVisible({ timeout: 15_000 });
  const doc = await frame2.evaluate((f: HTMLIFrameElement) => ((f.contentDocument as unknown as { __mark?: number }).__mark = 1));
  expect(doc).toBe(1);
  await expect.poll(() => frame2.evaluate((f: HTMLIFrameElement) => f.contentDocument?.querySelector("img")?.getAttribute("src")?.slice(0, 22) ?? ""), { timeout: 15_000 }).toBe("data:image/png;base64,");
  // dasselbe Dokument (nicht neu geladen), Kreisel weg
  expect(await frame2.evaluate((f: HTMLIFrameElement) => (f.contentDocument as unknown as { __mark?: number }).__mark)).toBe(1);
  await expect(body2.locator(".app-loading")).toHaveCount(0);
  await shot(page, "mail-text-fertig");
});
