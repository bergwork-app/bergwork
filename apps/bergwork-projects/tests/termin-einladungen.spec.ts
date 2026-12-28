// Außenwirkung (domain/aussen.ts) im echten Modus gegen den Mock-Graph. Rückmeldung 24.11.2026 mit 0.1.22: Termin aus
// einer Mail angelegt → CC als Teilnehmer übernommen, schon beim Erstellen nach Outlook (Einladungen), beim
// Rauslöschen bekamen alle eine Absage. `GET /$bergwork-post` zählt, was Exchange an andere verschickt hätte (nur
// Nachbildung nach der Microsoft-Doku, kein echtes Microsoft 365), und alle schreibenden Kalender-Aufrufe.
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 150_000 });

const mocks: ChildProcess[] = [];
async function startMock(flags: string[]) {
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), ...flags], { stdio: "ignore", detached: true });
  mocks.push(child);
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Mock-Graph auf ${port} beendet (Code ${child.exitCode})`);
    const info = await fetch(`http://127.0.0.1:${port}/v1.0/$bergwork-mock`).then((r) => (r.ok ? (r.json() as Promise<{ users: string[] }>) : null)).catch(() => null);
    if (info) return { url: `http://127.0.0.1:${port}`, user: info.users[0]! };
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

type Post = { post: { art: string; an: string }[]; writes: { method: string; path: string; attendees: string[] }[] };
const outbox = (mock: string): Promise<Post> => fetch(`${mock}/$bergwork-post`).then((r) => r.json() as Promise<Post>);
const shots = process.env.BERGWORK_SHOTS;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};

test("Termin aus Mail mit CC: Entwurf ohne Teilnehmer, nichts an Graph bis „Speichern“; danach Absage nur nach Rückfrage", async ({ page }) => {
  const mock = await startMock(["--fresh"]);
  await fetch(`${mock.url}/$bergwork-receive?to=${encodeURIComponent(mock.user)}`, {
    method: "POST",
    body: JSON.stringify({ subject: "Absteckung Halle Nord", from: "georg@maier.example", to: [mock.user, "bauleiter@kunde.example"], cc: ["chef@kunde.example", "statik@buero.example"] }),
  });
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock.url)}&graphUser=${encodeURIComponent(mock.user)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "Später einrichten" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  const offer = page.locator(".tour-offer");
  if (await offer.isVisible().catch(() => false)) await offer.getByRole("button", { name: /Später|Nein|Schließen/ }).first().click().catch(() => undefined);

  await page.evaluate(() => (location.hash = "#/personal/mail"));
  const row = page.locator(".ml-row[data-conv]", { hasText: "Absteckung Halle Nord" }).first();
  await expect(row).toBeVisible({ timeout: 45_000 });
  const before = (await outbox(mock.url)).writes.length;

  // Senden an › Kalender: Als Termin eintragen (dieselbe Wirkung wie Ziehen auf den Kalender)
  await row.click({ button: "right" });
  await page.locator(".ui-menu [role=menuitem]", { hasText: "Senden an" }).hover();
  await page.locator(".ui-menu [role=menuitem]", { hasText: "Kalender: Als Termin eintragen" }).click();
  const detail = page.locator(".cal-detail");
  await expect(detail.locator(".cal-draft-hint")).toHaveText("Entwurf · noch nicht in Outlook");
  // keine Teilnehmer, die Leute aus der Mail nur als Vorschlag
  await expect(detail.locator(".cal-attendee")).toHaveCount(0);
  await expect(detail.locator(".cal-suggest-chip")).toHaveCount(4);
  await expect(detail.getByRole("button", { name: "Speichern", exact: true })).toBeVisible();
  await shot(page, "termin-entwurf");

  // Vorschlag übernehmen und wieder entfernen: alles nur im Entwurf
  await detail.locator(".cal-suggest-chip", { hasText: "chef@kunde.example" }).click();
  await expect(detail.locator(".cal-attendee")).toHaveCount(1);
  await expect(detail.getByRole("button", { name: "Einladung senden" })).toBeVisible();
  await expect(detail.locator(".cal-invite-to")).toContainText("chef@kunde.example");
  await detail.getByRole("button", { name: /entfernen/i }).first().click();
  await expect(detail.locator(".cal-attendee")).toHaveCount(0);
  await page.waitForTimeout(2500);
  let box = await outbox(mock.url);
  expect(box.writes.length).toBe(before);
  expect(box.post).toEqual([]);

  // „Speichern“: eigener Termin ohne Teilnehmer
  await detail.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect.poll(async () => (await outbox(mock.url)).writes.filter((w) => w.method === "POST").length, { timeout: 30_000 }).toBe(1);
  box = await outbox(mock.url);
  expect(box.writes.find((w) => w.method === "POST")!.attendees).toEqual([]);
  expect(box.post).toEqual([]);
  await expect(detail.locator(".cal-draft-hint")).toHaveCount(0);

  // jetzt ein Teilnehmer an den gesendeten Termin: Rückfrage „Einladung … senden?“ → Senden
  await detail.getByRole("button", { name: "Hinzufügen" }).click();
  await page.getByRole("textbox", { name: "Kollegen, Kontakte oder Mailadresse" }).fill("chef@kunde.example");
  await page.locator(".cal-att-pick [role=option]").first().click();
  const ask = page.locator("[role=dialog]").filter({ hasText: "Einladung an 1 Teilnehmer senden?" });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Senden", exact: true }).click();
  await expect.poll(async () => (await outbox(mock.url)).post.length, { timeout: 30_000 }).toBe(1);
  expect((await outbox(mock.url)).post[0]).toMatchObject({ art: "invite", an: "chef@kunde.example" });

  // Teilnehmer nach dem Senden entfernen: Rückfrage „Absage … senden?“ → Nicht senden = keine Absage, Teilnehmer bleibt
  await detail.getByRole("button", { name: /entfernen/i }).first().click();
  const cancel = page.locator("[role=dialog]").filter({ hasText: "Absage an 1 Teilnehmer senden?" });
  await expect(cancel).toBeVisible();
  await expect(cancel).toContainText("chef@kunde.example");
  await shot(page, "termin-absage-rueckfrage");
  await cancel.getByRole("button", { name: "Nicht senden" }).click();
  await expect(detail.locator(".cal-attendee")).toHaveCount(1);
  await expect(page.locator(".app-toast").filter({ hasText: "Nicht gesendet" })).toBeVisible();
  // Schließen (Esc) wirkt wie „Nicht senden“
  await detail.getByRole("button", { name: /entfernen/i }).first().click();
  await expect(cancel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(cancel).toHaveCount(0);
  await expect(detail.locator(".cal-attendee")).toHaveCount(1);
  await page.waitForTimeout(2500);
  box = await outbox(mock.url);
  expect(box.post.filter((p) => p.art === "cancel")).toEqual([]);
  expect(box.writes.filter((w) => w.method === "DELETE")).toEqual([]);
});
