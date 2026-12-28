// Immer sichtbar, was berg:work im Hintergrund macht (Rückmeldung 23.11.2026: dauert das Einlesen der Projekte länger,
// ist nicht zu sehen, dass die App arbeitet). Mock-Graph mit langsamer Ablage:
// Hauptablage wählen → oben erscheint das Symbol mit Ring, die Liste zeigt „Projekte werden eingelesen · n von m“, die
// Projektliste sagt „Projekte werden eingelesen …“ statt „keine Projekte“; danach verschwindet alles von selbst.
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";

test.use({ viewport: { width: 1280, height: 800 } });
test.describe.configure({ timeout: 150_000 });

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
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};

test("Projekte aus der Hauptablage einlesen: Symbol mit Ring oben, Liste mit n von m, Hinweis in der Projektliste", async ({ page }) => {
  const mock = await startMock(["--fresh"]);
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock.url)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "Später einrichten" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  const offer = page.locator(".tour-offer");
  if (await offer.isVisible().catch(() => false)) await offer.getByRole("button", { name: /Später|Nein|Schließen/ }).first().click().catch(() => undefined);
  // nur den Hash wechseln: page.goto("#/…") lüde ohne ?graphMock= neu (dann ohne Anmeldung)
  await page.evaluate(() => (location.hash = "#/company/projects"));
  const button = page.locator(".titlebar-transfers");
  // ruhig = kein Ring (#217: nach Anmeldung und Einrichtung lief eben ein Abgleich, der Knopf bleibt danach 90 s stehen;
  // sein Verschwinden deckt shell/transfers-button.test.ts ab)
  await expect(page.locator(".titlebar-transfers .tr-ring")).toHaveCount(0, { timeout: 30_000 });

  // Ablage wird langsam: jede Suche nach projekt.json braucht 8 s (wie ein großes Büro-SharePoint)
  await fetch(`${mock.url}/$bergwork-slow?match=${encodeURIComponent("projekt\\.json")}&ms=8000`, { method: "POST" });
  // Hauptablage festlegen wie nach dem Einfügen des Links in der Einrichtung (deren Oberfläche prüft einrichtung.spec.ts)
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

  // oben: Symbol mit Ring (nach 1,5 s), in der Projektliste der Hinweis statt „keine Projekte“
  await expect(button).toBeVisible({ timeout: 10_000 });
  await expect(button.locator(".tr-ring")).toBeVisible();
  await expect(button).toHaveAttribute("aria-label", "Aktivitäten");
  await expect(page.locator(".app-empty").filter({ hasText: "Projekte werden eingelesen" })).toBeVisible();
  await expect(page.getByText(/Noch keine Projekte|Keine Projekte|Keine Ordner in/)).toHaveCount(0);
  if (shots) {
    // Bild ohne Tipp und Hinweise; Design wie gewählt (App-Design, nicht das des Browsers)
    await page.getByRole("button", { name: "Verstanden" }).click().catch(() => undefined);
    await page.evaluate((dark) => {
      document.documentElement.classList.toggle("hc-theme-light", !dark);
      document.documentElement.classList.toggle("hc-theme-dark", dark);
      for (const x of document.querySelectorAll<HTMLElement>(".app-toast, [class*='toast']")) x.style.display = "none";
    }, !!process.env.BERGWORK_DARK);
  }
  await button.click();
  const row = page.locator('.tr-row[data-activity="projects"]');
  await expect(row).toContainText("Projekte werden eingelesen");
  await expect(row).toContainText(/0 von \d+/);
  await expect(row.locator(".tr-bar")).toBeVisible();
  // erledigte Läufe bleiben wie bei Downloads in der Liste: ein früherer Abgleich kann als „Fertig“ daneben stehen
  await expect(page.locator('.tr-row[data-activity="sync"]').first()).toContainText("Abgleich mit Microsoft 365");
  await shot(page, process.env.BERGWORK_DARK ? "hintergrund-dunkel" : "hintergrund-hell");

  // fertig: Eintrag „Fertig“, Projekte da, Ring weg; „Liste leeren“ → Knopf sofort weg (ohne die 90 s abzuwarten)
  await expect(row).toContainText("Fertig", { timeout: 60_000 });
  // Ruhe vor „Liste leeren“ (#367): ein Abgleich, der danach beginnt, liest die langsame Ablage wieder > 1,5 s, wird
  // sichtbar und lässt den Knopf zu Recht 90 s stehen. Darum warten, bis kein Abgleich und keine Nachlese mehr läuft,
  // und im selben Schritt Minutentakt und Pulse anhalten (unter Last kam sonst der nächste Abgleich vor dem Klick)
  await page.evaluate(async () => {
    const sync = (await window.__bergworkMod("graph/boot")).graphSync()!;
    for (;;) {
      await sync.nachleseFertig?.();
      if (!sync.status().syncing) return sync.stop();
      await new Promise((r) => setTimeout(r, 100));
    }
  });
  await expect(button.locator(".tr-ring")).toHaveCount(0, { timeout: 30_000 });
  await page.locator(".tr-panel").getByRole("button", { name: "Liste leeren" }).click();
  await expect(button).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByText("Projekte werden eingelesen")).toHaveCount(0);
});
