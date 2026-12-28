// Aktivitäten ausklappbar (Rückmeldung 24.11.2026: die Aktivitäten ausklappbar machen und dort genauer zeigen, was
// gerade läuft). Mock-Graph mit langsamer Ablage: Zugeklappt sieht die Liste aus wie bisher. Ein Klick auf die
// Zeile zeigt Schritt, Fortschritt in Ordnern und seit wann; beim Abgleich den Bereich. Danach wird eine Änderung
// langsam übertragen, und die aufgeklappte Warteschlange zeigt die Aufträge an Microsoft 365 mit Namen statt IDs.
// Bilder hell/dunkel als Anhang im Bericht, mit BERGWORK_SHOTS=<ordner> auch als Dateien.
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";

test.use({ viewport: { width: 1280, height: 800 } });
test.describe.configure({ timeout: 180_000 });

const mocks: ChildProcess[] = [];
async function startMock(flags: string[]) {
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), ...flags], { stdio: "ignore", detached: true });
  mocks.push(child);
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Mock-Graph auf ${port} beendet (Code ${child.exitCode})`);
    const info = await fetch(`http://127.0.0.1:${port}/v1.0/$bergwork-mock`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (info) return { url: `http://127.0.0.1:${port}`, info: info as { projectsLibrary: string } };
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
/**
 * Bild des Klappfensters samt Titelleiste (≤ 1000 px breit), hell und dunkel: als Anhang im Bericht (auch auf Oracle)
 * und mit BERGWORK_SHOTS=<ordner> zusätzlich als Datei
 */
const shot = async (page: Page, name: string) => {
  const pop = await page.locator(".tr-popover").boundingBox();
  const clip = pop ? { x: Math.max(0, pop.x - 560), y: 0, width: Math.min(1000, pop.width + 600), height: Math.min(800, pop.y + pop.height + 16) } : undefined;
  const before = await page.evaluate(() => document.documentElement.className);
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.classList.toggle("hc-theme-light", !d);
      document.documentElement.classList.toggle("hc-theme-dark", d);
    }, dark);
    await page.waitForTimeout(150);
    const file = `${name}-${dark ? "dunkel" : "hell"}.png`;
    const body = await page.screenshot({ ...(shots ? { path: `${shots}/${file}` } : {}), ...(clip ? { clip } : {}) });
    await test.info().attach(file, { body, contentType: "image/png" });
  }
  await page.evaluate((c) => (document.documentElement.className = c), before);
};

test("Aktivitäten klappen auf: Schritt, Fortschritt, seit wann, Abgleichsbereich, Aufträge an Microsoft 365", async ({ page }) => {
  const mock = await startMock(["--fresh"]);
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock.url)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "Später einrichten" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  const offer = page.locator(".tour-offer");
  if (await offer.isVisible().catch(() => false)) await offer.getByRole("button", { name: /Später|Nein|Schließen/ }).first().click().catch(() => undefined);
  await page.evaluate(() => (location.hash = "#/company/projects"));
  // Bilder ohne Tipp und Toasts
  await page.getByRole("button", { name: "Verstanden" }).click({ timeout: 2000 }).catch(() => undefined);
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = ".app-toast, [class*='toast'] { display: none !important; }";
    document.head.append(style);
  });

  // langsame Ablage: jede Suche nach projekt.json braucht 8 s
  await fetch(`${mock.url}/$bergwork-slow?match=${encodeURIComponent("projekt\\.json")}&ms=8000`, { method: "POST" });
  await page.evaluate(async (link) => {
    const { graphSync } = await window.__bergworkMod("graph/boot");
    const { folderFromLink } = await window.__bergworkMod("graph/ablage");
    const { mutate } = await window.__bergworkMod("store/store");
    const { chooseAnchor } = await window.__bergworkMod("domain/einrichtung");
    const sync = graphSync()!;
    const found = await folderFromLink(sync.transport, link);
    if (!found.ok) throw new Error(found.reason);
    mutate("Test", (d) => chooseAnchor(d, found.view.location, null));
    void sync.syncNow();
  }, mock.info.projectsLibrary);

  const button = page.locator(".titlebar-transfers");
  await expect(button).toBeVisible({ timeout: 10_000 });
  // Kein Tipp verdeckt einen Knopf der oberen Leiste (Rückmeldung 27.11.2026: mit der Glocke der Benachrichtigungen lag
  // der Tipp „Befehlspalette“ über „Aktivitäten“) – Bounding-Boxen aller Knöpfe gegen den Tipp
  const card = page.locator(".tip-card");
  await expect(card).toBeVisible({ timeout: 10_000 });
  const tipBox = (await card.boundingBox())!;
  const bar = await page.locator(".titlebar button, .titlebar a, .titlebar input").evaluateAll((els) => els.map((el) => ({ name: el.getAttribute("aria-label") ?? el.textContent ?? "", ...el.getBoundingClientRect().toJSON() })).filter((b) => b.width > 0 && b.height > 0));
  expect(bar.length).toBeGreaterThan(3);
  const covered = bar.filter((b) => tipBox.x < b.right && tipBox.x + tipBox.width > b.left && tipBox.y < b.bottom && tipBox.y + tipBox.height > b.top).map((b) => b.name);
  expect(covered, "Tipp verdeckt Knöpfe der oberen Leiste").toEqual([]);
  await button.click();
  const row = page.locator('.tr-row[data-activity="projects"]');
  await expect(row).toContainText(/0 von \d+/);

  // zugeklappt: eine Zeile wie bisher, keine Details, Pfeil unsichtbar
  await page.mouse.move(0, 0);
  await expect(page.locator(".tr-popover .ad")).toHaveCount(0);
  await expect(row.locator(".tr-chev")).toHaveCSS("opacity", "0");
  const toggle = row.getByRole("button", { name: /Projekte werden eingelesen/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  // aufklappen (Klick auf die Statuszeile): Schritt, Fortschritt in Ordnern, seit wann
  await row.locator(".tr-status").click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const facts = row.locator(".ad-facts");
  await expect(facts).toBeVisible();
  // Angabe nach exakter Beschriftung („Schritt“ steckt auch in „Fortschritt“)
  const fact = (label: string) => facts.locator(".ad-fact").filter({ has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }) }).locator("dd");
  await expect(fact("Schritt")).toHaveText(/Projekte aus .+ einlesen|Ordner suchen/);
  await expect(fact("Fortschritt")).toContainText(/\d+\/\d+ Ordner/);
  await expect(fact("Seit")).toContainText(/\d\d:\d\d · \d+ (s|min)/);
  // keine IDs, keine Technik
  await expect(row.locator(".ad")).not.toContainText(/Graph|drive|[0-9a-f]{8}-[0-9a-f]{4}|![A-Za-z0-9_-]{20}/);

  // Abgleich: aufgeklappt mit Bereich „Abgleich: …“
  const sync = page.locator('.tr-row[data-activity="sync"]').first();
  if (await sync.isVisible().catch(() => false)) {
    await sync.locator(".tr-disclose").click();
    await expect(sync.locator(".ad-facts")).toContainText("Seit");
  }
  await shot(page, "aktivitaet-projekte-einlesen");

  // per Tastatur wieder zu
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(row.locator(".ad")).toHaveCount(0);
  await expect(row).toContainText("Fertig", { timeout: 90_000 });

  // Änderungen langsam übertragen (projekt.json schreiben braucht 8 s): aufgeklappt stehen ALLE Aufträge, gruppiert,
  // je Auftrag was, von wo nach wo, Stand und seit wann (Rückmeldung: welche Änderung von wo nach wo läuft)
  await page.keyboard.press("Escape");
  // Umbenannt werden Projekte MIT Microsoft-365-Verknüpfung (nur deren Änderung wird ein Auftrag). „Fertig“ heißt:
  // alle Ordner gelesen – übernommen ist der Stand womöglich erst einen Augenblick später. Ohne dieses Warten fand der
  // Test kein verknüpftes Projekt, benannte nichts um und wartete vergeblich auf die Aufträge (Oracle 26.11.: 2 von 11)
  const linked = () =>
    page.evaluate(async () => {
      const { getState } = await window.__bergworkMod("store/store");
      return getState().projects.filter((p) => p.graph && !p.archived).length;
    });
  await expect.poll(linked, { timeout: 60_000 }).toBeGreaterThanOrEqual(3);
  const renamed = await page.evaluate(async () => {
    const { mutate, getState } = await window.__bergworkMod("store/store");
    const ids = getState().projects.filter((p) => p.graph && !p.archived).slice(0, 3).map((p) => p.id);
    mutate("Test", (d) => {
      for (const p of d.projects) if (ids.includes(p.id)) p.name = `${p.name} neu`;
    });
    return ids.length;
  });
  expect(renamed).toBe(3);
  await expect(button).toBeVisible({ timeout: 15_000 });
  await button.click();
  const queue = page.locator('.tr-row[data-activity="queue"]');
  await expect(queue).toBeVisible({ timeout: 15_000 });
  await queue.locator(".tr-disclose").click();
  const list = queue.locator(".ad-queue");
  await expect(list.locator(".ad-group").first()).toHaveText(/Läuft gerade|Wartet/, { timeout: 10_000 });
  await expect(list.locator(".ad-op.is-running")).toHaveCount(1, { timeout: 10_000 });
  // mehr als fünf Aufträge sichtbar (drei Projekte umbenannt: je Projektordner, Plan, projekt.json …)
  await expect.poll(() => list.locator(".ad-op").count(), { timeout: 10_000 }).toBeGreaterThan(5);
  await expect(list).toContainText("→ projekt.json");
  await expect(list).toContainText(/Projektdaten .+ neu/);
  await expect(list).not.toContainText(/[0-9a-f]{8}-[0-9a-f]{4}|\bp-\d|op-|Graph/);
  await shot(page, "aktivitaet-auftraege");

  // Klick auf einen Auftrag springt zum Objekt (hier: das Projekt) und schließt die Liste
  await list.locator(".ad-op-jump").filter({ hasText: "Projektdaten" }).first().click();
  await expect(page.locator(".tr-popover")).toHaveCount(0);
  await expect(page).toHaveURL(/#\/project\//);
});
