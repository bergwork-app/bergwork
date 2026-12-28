// Neue Einrichtung (ABLAUF.md 20.11.2026) gegen den Mock-Graph, echter Modus im Browser:
// Jana (ohne Chef-Rolle) findet keine Einrichtung → richtet ein: Hauptablage per Link mit Bestätigung (Brotkrumen,
// echte Unterordner), jeder Ordner ein Projekt (ohne Ankreuzen, „Kein Projekt“ möglich), Firmenpostfach mit Sofortprobe
// (lesbar / kein Postfach → Verteiler wählen), Team wählen, Persönlich, Überblick. Danach meldet sich Tobias
// (Chef-Rolle) an: „Du trittst … bei, eingerichtet von Jana“ + „Einrichtung übernehmen“.
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 180_000 });

const mocks: ChildProcess[] = [];
async function startMock(_wished: number, flags: string[]) {
  // freier Port je Start (tests/free-port.ts) – nie ein übrig gebliebener Mock mit fremdem Zustand
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), ...flags], { stdio: "ignore", detached: true });
  mocks.push(child);
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Mock-Graph auf ${port} beendet (Code ${child.exitCode})`);
    const info = await fetch(`http://127.0.0.1:${port}/v1.0/$bergwork-mock`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (info) return { url: `http://127.0.0.1:${port}`, info: info as { projectsLibrary: string; users: string[] } };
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
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
};
const next = (page: Page) => page.locator(".fr-foot").getByRole("button", { name: "Weiter" }).click();

async function signIn(page: Page, url: string) {
  await page.goto(url);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible({ timeout: 45_000 });
}

test("Einrichtung: Jana richtet ein (Link, Bestätigung, Übernahme, Firmenpostfach), Tobias tritt bei und übernimmt", async ({ browser }) => {
  const mock = await startMock(4611, ["--fresh"]);
  const jana = mock.info.users.find((u) => u.startsWith("jana."))!;
  // Tobias: Globaler Admin + Team-Besitzer, noch nie angemeldet (Alex hat im Mock schon ein anderes Gerät eingerichtet)
  const tobias = mock.info.users.find((u) => u.startsWith("tobias."))!;
  const domain = jana.split("@")[1]!;
  const ctxA = await browser.newContext({ locale: "de-DE" });
  const page = await ctxA.newPage();
  await signIn(page, `?seed=neu&graphMock=${encodeURIComponent(mock.url)}&graphUser=${encodeURIComponent(jana)}`);

  // Start: keine Einrichtung gefunden → drei Wege, „selbst einrichten“ erkannt
  await expect(page.getByRole("heading", { name: "Für eure Firma ist berg:work noch nicht eingerichtet" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("radio", { name: /Ich richte berg:work für die Firma ein/ })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radio", { name: /Firmenordner wählen oder Link einfügen/ })).toBeVisible();
  await expect(page.getByRole("radio", { name: /Persönliches schon einrichten/ })).toBeVisible();
  await expect(page.locator(".fr-step")).toHaveText(["1Start", "2Ablage", "3Projekte", "4Firmenpostfach", "5Team", "6Unternehmen", "7Programme", "8Persönlich", "9Dieser PC", "10Überblick"]);
  await shot(page, "einr-01-start");
  await next(page);

  // Hauptablage per Link → Bestätigung mit Brotkrumen und echten Unterordnern
  await expect(page.getByRole("heading", { name: "Wo liegen eure Projekte?" })).toBeVisible();
  await expect(page.locator(".ab-way")).toHaveCount(2); // Liste + Link (Explorer nur am Desktop)
  await page.getByRole("textbox", { name: "Link einfügen" }).fill(mock.info.projectsLibrary);
  await page.getByRole("button", { name: "Öffnen", exact: true }).click();
  await expect(page.getByText("Ist das der richtige Ordner?")).toBeVisible();
  // Zähler der Bestätigung (<p>), nicht der Live-Vorschau (<span class="ab-count">), die je nach Tempo schon daneben steht
  await expect(page.locator("p.ab-count")).toContainText("Unterordner");
  // Unterordner der Bestätigung – nicht die Live-Vorschau „Projekte N Ebenen tiefer“, die ebenfalls `.ab-child` nutzt und
  // erst nach dem Einlesen des Ordnerbaums erscheint (vorher wackelte der Zähler zwischen 12 und 14)
  const subfolders = page.getByRole("list", { name: /Liegen die Projekte eine Ebene tiefer/ }).locator(".ab-child");
  await expect(subfolders.first()).toBeVisible();
  const children = await subfolders.count();
  expect(children).toBeGreaterThan(2);
  await shot(page, "einr-02-bestaetigung");
  // eine Ebene tiefer und zurück
  await subfolders.first().click();
  await expect(page.getByRole("button", { name: "Eine Ebene höher" })).toBeVisible();
  await page.getByRole("button", { name: "Eine Ebene höher" }).click();
  await expect(subfolders).toHaveCount(Math.min(children, 12));
  await page.getByRole("button", { name: "Diesen Ordner verwenden" }).click();

  // Projekte: jeder Ordner der Hauptablage ist ein Projekt (Bezeichnung = Ordnername), kein Ankreuzen
  await expect(page.getByRole("heading", { name: "Projekte übernehmen" })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".fr-page")).toContainText("Ordner sind Projekte", { timeout: 30_000 });
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByRole("listitem").filter({ hasText: "Angebote 2026" })).toBeVisible();
  // ein unberührter Ordner lässt sich ausblenden
  await page.getByRole("listitem").filter({ hasText: "Angebote 2026" }).getByRole("button", { name: "Kein Projekt" }).click();
  await expect(page.getByRole("button", { name: "Wieder als Projekt" })).toBeVisible();
  await shot(page, "einr-03-projekte");
  await next(page);

  // Firmenpostfach: kein Postfach → Verteiler wählen; dann info@ lesbar
  await expect(page.getByRole("heading", { name: "Firmenpostfach" })).toBeVisible();
  const box = page.getByRole("textbox", { name: "Adresse des Firmenpostfachs" });
  await box.fill(`verteiler@${domain}`);
  await page.getByRole("button", { name: "Prüfen" }).click();
  await expect(page.locator(".ei-state")).toContainText("Kein eigener Posteingang");
  await expect(page.getByRole("radio", { name: /Weiterleitung oder Verteiler/ })).toContainText("erkannt");
  await expect(page.getByRole("radio", { name: /Microsoft-365-Gruppe/ })).toBeDisabled();
  await page.getByRole("radio", { name: /Weiterleitung oder Verteiler/ }).click();
  await expect(page.locator(".app-toast").first()).toContainText("als Verteiler gemerkt");
  await shot(page, "einr-04-postfach-verteiler");
  await box.fill(`info@${domain}`);
  await page.getByRole("button", { name: "Prüfen" }).click();
  await expect(page.locator(".ei-state")).toContainText("Lesbar");
  await next(page);

  // Team & Rechte: Bibliothek gehört zu keinem Team → Team wählen; Verwalter = Jana
  await expect(page.getByRole("heading", { name: "Team & Rechte" })).toBeVisible();
  await page.getByRole("radio", { name: /berg:work Projects/ }).click();
  await expect(page.locator(".fr-page")).toContainText("verwaltet die Einrichtung");
  await shot(page, "einr-05-team");
  await next(page); // Unternehmen
  await next(page); // Programme
  await next(page);
  // Persönlich auf einem Bildschirm
  await expect(page.getByRole("heading", { name: "Persönlich" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Kalender" })).toBeVisible();
  // info@ war im Firmenpostfach-Schritt lesbar → gleich einbezogen
  await expect(page.getByRole("switch", { name: "Firmenpostfach" })).toHaveAttribute("aria-checked", "true");
  await shot(page, "einr-06-persoenlich");
  await next(page);
  await expect(page.getByRole("heading", { name: "Dieser PC" })).toBeVisible();
  await next(page);
  const sum = page.locator(".fr-summary");
  await expect(sum).toContainText("Hauptablage");
  await expect(sum).toContainText(`info@${domain}`);
  await shot(page, "einr-07-ueberblick");
  await page.getByRole("button", { name: "Ohne Rundgang loslegen" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  // Abgleich schreibt die Einrichtung an die Hauptablage
  await page.waitForTimeout(4000);

  // Tobias (Chef-Rolle) meldet sich an: tritt bei, „eingerichtet von Jana“, kann übernehmen
  const ctxB = await browser.newContext({ locale: "de-DE" });
  const pageB = await ctxB.newPage();
  await signIn(pageB, `?seed=neu&graphMock=${encodeURIComponent(mock.url)}&graphUser=${encodeURIComponent(tobias)}`);
  await expect(pageB.getByRole("heading", { name: /Du trittst .* bei/ })).toBeVisible({ timeout: 30_000 });
  await expect(pageB.locator(".fr-page")).toContainText("Eingerichtet von Jana");
  await expect(pageB.locator(".fr-step")).toHaveText(["1Start", "2Persönlich", "3Dieser PC", "4Überblick"]);
  await shot(pageB, "einr-08-beitritt-chef");
  await pageB.getByRole("button", { name: "Einrichtung übernehmen" }).click();
  // Rückfrage mit erkannter Rolle und Folge für die bisherige Verwalterin (Prüfung Übernahme 21.11.2026)
  const confirm = pageB.getByRole("dialog", { name: "Einrichtung übernehmen?" });
  await expect(confirm).toContainText("Erkannt:");
  await expect(confirm).toContainText("Jana");
  await confirm.getByRole("button", { name: "Einrichtung übernehmen" }).click();
  await expect(pageB.locator(".app-toast").first()).toContainText("Einrichtung übernommen");
  await ctxA.close();
  await ctxB.close();
});
