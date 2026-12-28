// Onboarding (Phase F): „Chef ohne Florian“ gegen den Mock-Graph – frischer Mandant ohne Bergwork-Einrichtung und ohne
// Admin-Zustimmung → Onboarding komplett → Rundgang ansehen/überspringen → fehlende Berechtigungen erkannt →
// Anleitung für die IT (PDF + Mail-Entwurf) → IT öffnet den Freigabe-Link (Mock-Zustimmung) → „Neu prüfen“ → voller
// Umfang. Dazu „Mitarbeiter tritt bei“ (Einrichtung vorhanden), „Später einrichten“, Rundgang über das Kontomenü,
// Kontext-Tipps, Mobil.
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 120_000 });

const mocks: ChildProcess[] = [];
async function startMock(_wished: number, flags: string[]) {
  // freier Port je Start (tests/free-port.ts) – nie ein übrig gebliebener Mock mit fremdem Zustand
  const port = await freePort();
  // eigene Prozessgruppe: beim Aufräumen npx und den Node-Prozess dahinter beenden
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

async function signIn(page: Page, url: string) {
  await page.goto(url);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible({ timeout: 45_000 });
}
const next = (page: Page) => page.locator(".fr-foot").getByRole("button", { name: "Weiter" }).click();

test("Chef ohne Florian: frischer Mandant → Onboarding → Rundgang → Anleitung für die IT → Mock-Zustimmung → voller Umfang", async ({ page, request }) => {
  const mock = await startMock(4593, ["--fresh", "--no-consent"]);
  await signIn(page, `?seed=neu&graphMock=${encodeURIComponent(mock)}`);
  // Rolle erkannt: noch keine Einrichtungsdatei → selbst einrichten (daneben: Firmenordner wählen, Persönliches schon)
  await expect(page.getByRole("heading", { name: "Für eure Firma ist berg:work noch nicht eingerichtet" })).toBeVisible();
  await expect(page.getByRole("radio", { name: /Ich richte berg:work für die Firma ein/ })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radio", { name: /Ich richte berg:work für die Firma ein/ })).toContainText("Erkannt");
  await shot(page, "chef-01-rolle");
  await next(page);
  // Ablage (Baustein mit drei Wegen), Projekte übernehmen, Firmenpostfach – hier übersprungen (eigener Test)
  await expect(page.getByRole("heading", { name: "Wo liegen eure Projekte?" })).toBeVisible();
  await next(page);
  await expect(page.getByRole("heading", { name: "Projekte übernehmen" })).toBeVisible();
  await next(page);
  await expect(page.getByRole("heading", { name: "Firmenpostfach" })).toBeVisible();
  await next(page);
  // Team: ohne Admin-Zustimmung keine Rollen aus Teams → Hinweis mit „Vollen Umfang freischalten“
  await expect(page.locator(".fr-callout")).toContainText("Rollen aus Teams");
  await shot(page, "chef-02-team");
  await next(page);
  // Unternehmensvorlage mit Vorschau
  await page.getByRole("radio", { name: /Allgemein/ }).click();
  await expect(page.locator(".fr-preview")).toContainText("Status-Ablauf");
  await next(page);
  await expect(page.locator(".app-toast").first()).toContainText("übernommen");
  // Hinweise verdecken die Aktionsleiste nicht
  const toastBox = (await page.locator(".app-toast").first().boundingBox())!;
  expect(toastBox.y + toastBox.height).toBeLessThanOrEqual((await page.locator(".fr-foot").boundingBox())!.y);
  await expect(page.getByRole("switch").first()).toBeVisible();
  await next(page);
  // Persönlich auf einem Bildschirm, dann dieser PC
  await expect(page.getByRole("heading", { name: "Persönlich" })).toBeVisible();
  await next(page);
  await expect(page.getByRole("heading", { name: "Dieser PC" })).toBeVisible();
  await next(page);
  await expect(page.locator(".fr-summary")).toContainText("3 Funktionen warten auf die IT");
  await shot(page, "chef-03-ueberblick");
  // Rundgang ansehen, ein Kapitel weiter, dann überspringen
  await page.getByRole("button", { name: "Rundgang starten" }).click();
  const tour = page.locator(".tour-dialog");
  await expect(tour.locator(".tour-title")).toHaveText("Projekt ist die Hauptebene");
  await tour.getByRole("button", { name: "Weiter" }).click();
  await expect(tour.locator(".tour-title")).toHaveText("Eingang auf 0");
  await tour.getByRole("button", { name: "Überspringen" }).click();
  await expect(tour).toHaveCount(0);
  await expect(page.locator(".fr-root")).toHaveCount(0);

  // Vollen Umfang freischalten (Kontomenü)
  const openAccess = async () => {
    await page.locator(".titlebar-account").click();
    // einheitlich „Vollen Umfang freischalten“ (Menüpunkt = Titel, #373)
    await page.getByRole("menuitem", { name: "Vollen Umfang freischalten" }).click();
    await expect(page.locator(".fa-dialog")).toBeVisible();
  };
  await openAccess();
  const dlg = page.locator(".fa-dialog");
  await expect(dlg.locator(".fa-hero")).toContainText("3 Funktionen warten auf eure IT");
  await expect(dlg.locator(".fa-item.is-admin")).toHaveCount(3);
  const link = await dlg.getByRole("textbox", { name: "Freigabe-Link für die IT" }).inputValue();
  expect(link).toContain("/v2.0/adminconsent?client_id=");
  await shot(page, "chef-04-vollen-umfang");
  // PDF
  await dlg.getByRole("textbox", { name: "E-Mail der IT" }).fill("support@it-dienst.example");
  const [download] = await Promise.all([page.waitForEvent("download"), dlg.getByRole("button", { name: "PDF speichern" }).click()]);
  const pdf = fs.readFileSync((await download.path())!);
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  expect(pdf.toString("latin1")).toContain("/URI (" + link.slice(0, 30));
  expect(download.suggestedFilename()).toMatch(/^Bergwork Freigabe .*\.pdf$/);
  // Mail-Entwurf an die IT
  await dlg.getByRole("button", { name: "Mail-Entwurf an die IT" }).click();
  const toastMsg = page.locator(".app-toast", { hasText: "Entwurf an die IT" });
  await expect(toastMsg).toBeVisible();
  await toastMsg.getByRole("button", { name: "Öffnen" }).click();
  await expect(page.locator(".fa-dialog")).toHaveCount(0);
  await expect(page.getByText("Bitte freigeben: berg:work Projects").first()).toBeVisible();
  await shot(page, "chef-05-mail-entwurf");

  // Die IT öffnet den Link (Mock-Zustimmung), danach „Neu prüfen“
  const res = await request.get(link, { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  expect(res.headers().location).toContain("admin_consent=True");
  await openAccess();
  await dlg.getByRole("button", { name: "Neu prüfen" }).click();
  await expect(dlg.locator(".fa-hero")).toContainText("Voller Umfang aktiv", { timeout: 30_000 });
  await expect(dlg.locator(".fa-item.is-admin")).toHaveCount(0);
  await shot(page, "chef-06-voller-umfang");
});

test("Microsoft-Standardrichtlinie: ohne Freigabe „Ein Schritt fehlt noch“ → IT öffnet den einen Link → „Erneut prüfen“ → alles da", async ({ page, request }) => {
  const mock = await startMock(4595, ["--fresh", "--no-consent", "--nur-konto"]);
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  // kein Fehler, sondern ein fehlender Schritt – mit Konto und dem einen Link
  await expect(page.getByRole("heading", { name: "Ein Schritt fehlt noch: die Freigabe deiner IT" })).toBeVisible({ timeout: 45_000 });
  await expect(page.locator(".cn-trust")).toContainText("berg:work hat keinen eigenen Server");
  await expect(page.locator(".fr-root")).toHaveCount(0);
  await shot(page, "strikt-01-ein-schritt-fehlt");
  const link = (await page.locator(".cn-link code").textContent())!;
  expect(link).toContain("/v2.0/adminconsent?");
  // die IT öffnet den Link
  const res = await request.get(link.replace("https://login.microsoftonline.com", mock), { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  await page.getByRole("button", { name: "Erneut prüfen" }).click();
  // danach geht es von selbst in die Einrichtung (nicht an ihr vorbei in die App), ohne weitere Zustimmung
  await expect(page.getByRole("heading", { name: "Für eure Firma ist berg:work noch nicht eingerichtet" })).toBeVisible({ timeout: 30_000 });
  await shot(page, "strikt-02-weiter-ins-onboarding");
});

test("Kleine Firma, Globaler Administrator: Anmeldung und Zustimmung für alle in einem Schritt, danach voller Umfang", async ({ page }) => {
  const mock = await startMock(4596, ["--fresh", "--no-consent", "--nur-konto", "--admin"]);
  await signIn(page, `?seed=neu&graphMock=${encodeURIComponent(mock)}`);
  // keine IT-Seite: gleich ins Onboarding
  await expect(page.getByRole("heading", { name: "Ein Schritt fehlt noch: die Freigabe deiner IT" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Für eure Firma ist berg:work noch nicht eingerichtet" })).toBeVisible();
  const scopes = await fetch(`${mock}/mock/login`, { method: "POST", body: "{}" }).then((r) => r.json() as Promise<{ account: { scopes: string[] } }>);
  for (const sc of ["TeamMember.ReadWrite.All", "Channel.Delete.All", "Sites.Manage.All", "Mail.ReadWrite"]) expect(scopes.account.scopes).toContain(sc);
});

test("Mitarbeiter tritt bei: Einrichtung vorhanden → kurzer persönlicher Pfad", async ({ page, context }) => {
  await context.grantPermissions(["notifications"]);
  // Büro mit voller Freigabe der einen Liste (ohne `--alles` fehlen die früheren Stufen: „3 Funktionen warten“)
  const mock = await startMock(4594, ["--alles"]);
  await signIn(page, `?seed=neu&graphMock=${encodeURIComponent(mock)}`);
  // Einrichtung gefunden (älterer Stand ohne Verwalter – jeder darf sie noch übernehmen): Mitarbeiter-Pfad mit Wahl
  await expect(page.getByRole("heading", { name: /berg:work für / })).toBeVisible();
  await expect(page.getByRole("radio", { name: /Einem Unternehmen beitreten/ })).toHaveAttribute("aria-checked", "true");
  await expect(page.locator(".fr-step")).toHaveText(["1Start", "2Persönlich", "3Dieser PC", "4Überblick"]);
  await next(page);
  await expect(page.getByRole("heading", { name: "Persönlich" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Postfächer" })).toBeVisible();
  await page.getByRole("switch", { name: "Neue Mail im Posteingang" }).click();
  await expect(page.getByRole("switch", { name: "Neue Mail im Posteingang" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("radio", { name: "Alles Offene" }).click();
  await next(page);
  await expect(page.getByRole("heading", { name: "Dieser PC" })).toBeVisible();
  await next(page);
  const sum = page.locator(".fr-summary");
  await expect(sum).toContainText("Neue Mail im Posteingang");
  await expect(sum).toContainText("Alles Offene");
  await expect(sum).toContainText("Voller Umfang");
  await shot(page, "mitarbeiter-ueberblick");
  await page.getByRole("button", { name: "Ohne Rundgang loslegen" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  await expect(page.locator(".tour-offer")).toHaveCount(0);
});

test("Altbüro (Freigabe von vor 0.1.93): „neue Funktionen“, nichts klingt nach Verlust, Knöpfe beim Namen, kein Beispielmandant (#373)", async ({ page }) => {
  // Standard-Mock = Büro mit der früheren Freigabe: TeamMember.ReadWrite.All, Channel.Delete.All, Sites.Manage.All fehlen
  const mock = await startMock(4597, []);
  await signIn(page, `?seed=neu&graphMock=${encodeURIComponent(mock)}`);
  await expect(page.getByRole("radio", { name: /Einem Unternehmen beitreten/ })).toHaveAttribute("aria-checked", "true");
  for (let i = 0; i < 3; i += 1) await next(page);
  await expect(page.locator(".fr-summary")).toContainText("3 neue Funktionen brauchen einmal eure Freigabe");
  await page.getByRole("button", { name: "Ohne Rundgang loslegen" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  await page.locator(".titlebar-account").click();
  await page.getByRole("menuitem", { name: "Vollen Umfang freischalten" }).click();
  const dlg = page.locator(".fa-dialog");
  await expect(dlg.locator(".fa-hero")).toContainText("3 neue Funktionen brauchen einmal eure Freigabe");
  await expect(dlg.locator(".fa-hero")).toContainText("Alles Bisherige geht weiter.");
  await expect(dlg.locator(".fa-item", { hasText: "Firmenpostfach, Kollegen, Team" })).toContainText("Neu: Kollegen ins Firmenteam aufnehmen");
  await expect(dlg.locator(".fa-item", { hasText: "Teams: Projektkanäle und Chats" })).toContainText("Neu: Teams-Kanal beim Projekt-Löschen mitlöschen");
  await expect(dlg.locator(".fa-item", { hasText: "Dateien und Projektablage" })).toContainText("Neu: Bibliothek „berg:work-Daten“ selbst anlegen");
  await expect(dlg).not.toContainText("Einzelne Knöpfe");
  await expect(dlg).not.toContainText("wartet auf die IT");
  await expect(dlg).not.toContainText(/contoso/i);
  await shot(page, "altbuero-vollen-umfang");
});

test("Später einrichten, Rundgang über Konto › Rundgang, Fortschritt und Kontext-Tipps", async ({ page }) => {
  await page.goto("?seed=neu");
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible();
  // Schritt überspringen wird im Überblick als offen gezeigt; „Später einrichten“ beendet sofort
  await next(page);
  await page.locator(".fr-foot").getByRole("button", { name: "Überspringen" }).click();
  await expect(page.locator(".fr-step.is-skipped")).toHaveCount(1);
  await page.getByRole("button", { name: "Später einrichten" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  // Angebot „Kurzer Rundgang?“ → Ansehen, Kapitel 3 wählen, schließen, wieder öffnen → dort geht es weiter
  await expect(page.locator(".tour-offer")).toBeVisible();
  await page.locator(".tour-offer").getByRole("button", { name: "Ansehen" }).click();
  const tour = page.locator(".tour-dialog");
  await tour.locator(".tour-nav-btn").nth(2).click();
  await expect(tour.locator(".tour-title")).toHaveText("Projekt abarbeiten");
  await expect(tour.locator(".tour-text")).toContainText("→");
  // Standbild des Kapitels in der Sprache: als Poster des Videos – oder als Ersatzbild, wenn der Clip fehlt (TourMedia
  // tauscht bei einem Ladefehler auf <img>; auf dem Testplatz ohne Clips kam das je nach Zeitpunkt vor oder nach der
  // Prüfung und machte den Test wackelig)
  await expect(tour.locator('.tour-media video[poster$="tour/de/work.jpg"], .tour-media img[src$="tour/de/work.jpg"]')).toHaveCount(1);
  await tour.getByRole("button", { name: "Schließen" }).click();
  await page.locator(".titlebar-account").click();
  await page.getByRole("menuitem", { name: /^Rundgang/ }).click();
  await expect(tour.locator(".tour-title")).toHaveText("Projekt abarbeiten");
  await tour.getByRole("button", { name: "Überspringen" }).click();
  // Kontext-Tipp an der Zahl am eigenen Namen, einmalig; „Keine Tipps mehr“ schaltet alle ab
  const tip = page.locator(".tip-card");
  await expect(tip).toBeVisible({ timeout: 10_000 });
  await expect(tip).toContainText("Die Zahl an deinem Namen");
  await tip.getByRole("button", { name: "Keine Tipps mehr" }).click();
  await expect(tip).toHaveCount(0);
  await page.locator('.tab[data-tab="files"]').click();
  await page.waitForTimeout(1600);
  await expect(tip).toHaveCount(0);
});

test("Beispieldaten: kein Onboarding, Rundgang trotzdem über das Kontomenü", async ({ page }) => {
  await page.goto("#/personal/mail");
  await expect(page.locator(".titlebar-account")).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(page.locator(".fr-root, .tour-offer, .tip-card")).toHaveCount(0);
  await page.locator(".titlebar-account").click();
  await page.getByRole("menuitem", { name: /^Rundgang/ }).click();
  await expect(page.locator(".tour-dialog .tour-nav-btn").first()).toBeVisible();
  expect(await page.locator(".tour-dialog .tour-nav-btn").count()).toBeGreaterThanOrEqual(7);
  await page.locator(".tour-dialog").getByRole("button", { name: "Überspringen" }).click();
  // Rundgang über das Menü schaltet keine Tipps ein
  await page.waitForTimeout(1600);
  await expect(page.locator(".tip-card")).toHaveCount(0);
});

test.describe("mobil", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("Beitritt auf dem Telefon: alle Schritte erreichbar, Knöpfe ≥ 40 px", async ({ page }) => {
    await page.goto("?seed=beitritt");
    await page.getByRole("button", { name: "Los geht’s" }).click();
    await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
    await expect(page.locator(".fr-root.is-mobile")).toBeVisible();
    // Hinweise erscheinen oben, nicht über den Knöpfen unten
    expect((await page.locator(".app-toasts").boundingBox())!.y).toBeLessThan(80);
    for (let i = 0; i < 3; i += 1) {
      const box = (await page.locator(".fr-foot").getByRole("button", { name: "Weiter" }).boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(40);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      await next(page);
    }
    await expect(page.locator(".fr-summary")).toBeVisible();
    await shot(page, "mobil-ueberblick");
    await page.getByRole("button", { name: "Rundgang starten" }).click();
    await expect(page.locator(".tour-dialog .tour-dots")).toBeVisible();
  });
});
