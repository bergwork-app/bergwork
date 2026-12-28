// Teams wie Microsoft Teams im echten Modus (Mock-Graph, frischer Mandant: Team heißt anders als die Firma, keine
// Einrichtung): Chats und „Teams und Kanäle“ in beiden Bereichen, Firmenteam offen → per ID wählen → „von dir gewählt“.
// Rückmeldung 20.11.2026 mit 0.1.11: Teams-Kanäle werden nicht erkannt.
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 120_000 });

const mocks: ChildProcess[] = [];
async function startMock(_wished: number, flags: string[]) {
  // freier Port je Start (tests/free-port.ts) – nie ein übrig gebliebener Mock mit fremdem Zustand
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), ...flags], { stdio: "ignore", detached: true });
  mocks.push(child);
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Mock-Graph auf ${port} beendet (Code ${child.exitCode})`);
    const ok = await fetch(`http://127.0.0.1:${port}/v1.0/$bergwork-mock`).then((r) => r.ok).catch(() => false);
    if (ok) return `http://127.0.0.1:${port}`;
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
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};

test("Firmenteam nicht geraten: Kanäle und Chats sichtbar, Team per ID wählen", async ({ page }) => {
  const mock = await startMock(4597, ["--fresh"]);
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "Später einrichten" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  const offer = page.locator(".tour-offer");
  if (await offer.isVisible().catch(() => false)) await offer.getByRole("button", { name: /Später|Nein|Schließen/ }).first().click().catch(() => undefined);

  await page.goto(`#/company/chat`);
  const list = page.locator(".cht-list");
  await expect(list.getByText("Teams und Kanäle")).toBeVisible({ timeout: 30_000 });
  // Team des Mocks heißt „berg:work Projects“, die Firma „Kerbler Vermessung“: kein Firmenteam über den Namen
  await expect(list.locator(".cht-section.is-team .cht-section-head").first()).toContainText("berg:work Projects");
  // Standardkanal wie in Teams in der Sprache der Oberfläche
  await expect(list.locator(".cht-section.is-team .cht-row-title").first()).toHaveText("Allgemein");
  await expect(list.getByText("Firmenteam für Projektkanäle noch nicht festgelegt")).toBeVisible();
  // Chats wie in Teams auch im Unternehmensbereich
  await expect(list.locator(".cht-section-head").first()).toContainText("Chats");
  expect(await list.locator(".cht-section").first().locator(".cht-row").count()).toBeGreaterThan(0);
  await shot(page, "teams-offen");

  // Wahl an EINER Stelle: der Team-Baustein der Firmen-Einrichtung (mit Rechteprüfung), über die ID
  await list.getByRole("button", { name: "Firmenteam wählen" }).click();
  await page.getByRole("radio", { name: /berg:work Projects/ }).click();
  await page.keyboard.press("Escape");
  await expect(list.locator(".cht-team-line")).toContainText("Firmenteam: berg:work Projects");
  await expect(list.locator(".cht-team-line")).toContainText("selbst gewählt");
  await shot(page, "teams-gewaehlt");

  // Persönlicher Bereich: dieselbe Ordnung
  await page.goto(`#/personal/chat`);
  await expect(page.locator(".cht-list").getByText("Teams und Kanäle")).toBeVisible();
  await expect(page.locator(".cht-list .cht-section.is-team .cht-row-title").first()).toHaveText("Allgemein");
});

test("Inhalte wie in Teams: Datei, Link-Vorschau, App-Karte, Besprechung mit Teilnehmen", async ({ page }) => {
  await page.goto("#/personal/chat?item=chat-jana");
  const composer = page.locator(".cht-conv .cht-composer textarea");
  await composer.fill("Start");
  await composer.press("Enter");
  await page.waitForFunction(() => !!localStorage.getItem("bergwork-projects:v3"));
  await page.evaluate(() => {
    const key = "bergwork-projects:v3";
    const s = JSON.parse(localStorage.getItem(key)!);
    const at = new Date().toISOString();
    const base = { channelId: "chat-jana", authorId: "u-jana", at, reactions: [] };
    s.chat.push(
      { ...base, id: "pv-1", text: "Plan liegt hier https://www.geoportal.de/karte", attachments: [{ id: "pv-att", name: "Lageplan.pdf", mime: "application/pdf", size: 0, graph: { id: "r1", webUrl: "https://x.sharepoint.com/sites/A/Plan.pdf", extra: { share: "1" } } }], cards: [{ kind: "link", title: "geoportal.de", text: "https://www.geoportal.de/karte", url: "https://www.geoportal.de/karte" }] },
      { ...base, id: "pv-2", text: "", cards: [{ kind: "card", title: "Freigabe Lageplan", text: "Projekt: 26-014", actions: [{ title: "Ansehen", url: "https://example.org/a" }] }] },
      { ...base, id: "pv-3", authorId: "", text: "Besprechung gestartet", system: "callStarted", cards: [{ kind: "meeting", url: "https://teams.microsoft.com/l/meetup-join/x" }] },
    );
    localStorage.setItem(key, JSON.stringify(s));
  });
  await page.reload();
  const conv = page.locator(".cht-conv");
  await expect(conv.locator(".cht-file").filter({ hasText: "Lageplan.pdf" })).toBeVisible();
  await expect(conv.locator(".cht-card.is-link")).toContainText("geoportal.de");
  await expect(conv.locator(".cht-card.is-app")).toContainText("Freigabe Lageplan");
  await expect(conv.locator(".cht-card.is-app").getByRole("button", { name: "Ansehen" })).toBeVisible();
  await expect(conv.locator(".cht-system")).toContainText("Besprechung gestartet");
  await expect(conv.locator(".cht-system").getByRole("button", { name: /Teilnehmen/ })).toBeVisible();
  // Datei aus SharePoint: im Browser öffnen
  await conv.locator(".cht-file").filter({ hasText: "Lageplan.pdf" }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Im Browser öffnen" })).toBeVisible();
  await page.keyboard.press("Escape");
  await shot(page, "teams-inhalte");
});
