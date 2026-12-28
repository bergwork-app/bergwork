// Beitreten mit eigener Einrichtung (team-staende-offen.md: bisher nur im Vertragstest belegt). Mock mit zwei
// Einrichtungen (mock-graph/zweite-einrichtung.ts): Tobias hat selbst eingerichtet, Jana vorher auf der SharePoint-Seite
// „Verwaltung“. Tobias sieht das Banner mit Herkunft (Microsoft-Suche), vergleicht (Einstellung, deine, Firma), wählt je
// Punkt und tritt bei; danach gilt Janas Einrichtung, das Banner ist weg. Bilder mit BERGWORK_SHOTS=<ordner>, hell und
// dunkel.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 240_000 });

const mocks: ChildProcess[] = [];
async function startMock(flags: string[]) {
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), ...flags], { stdio: "ignore", detached: true });
  mocks.push(child);
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Mock-Graph auf ${port} beendet (Code ${child.exitCode})`);
    const info = await fetch(`http://127.0.0.1:${port}/v1.0/$bergwork-mock`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (info) return { url: `http://127.0.0.1:${port}`, users: (info as { users: string[] }).users };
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
/** Bild hell und dunkel (App-Design umgeschaltet; ohne Tipps und Toasts) */
async function shot(page: Page, name: string, el?: Locator) {
  if (!shots) return;
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.classList.toggle("hc-theme-light", !d);
      document.documentElement.classList.toggle("hc-theme-dark", d);
      for (const x of document.querySelectorAll<HTMLElement>(".app-toast, .tip-card")) x.style.display = "none";
    }, dark);
    await page.waitForTimeout(150);
    const path = `${shots}/${name}-${dark ? "dunkel" : "hell"}.png`;
    if (el) await el.screenshot({ path });
    else await page.screenshot({ path });
  }
  await page.evaluate(() => {
    document.documentElement.classList.remove("hc-theme-light", "hc-theme-dark");
    for (const x of document.querySelectorAll<HTMLElement>(".app-toast")) x.style.display = "";
  });
}

/** Anmelden und den ersten Start durchlaufen (welcher Pfad auch kommt) */
async function signIn(page: Page, mock: string, user: string) {
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock)}&graphUser=${encodeURIComponent(user)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible({ timeout: 45_000 });
  for (let i = 0; i < 12 && (await page.locator(".fr-root").count()); i += 1) {
    const go = page.getByRole("button", { name: /Ohne Rundgang loslegen|Später einrichten/ }).first();
    if (await go.isVisible().catch(() => false)) {
      await go.click();
      continue;
    }
    const next = page.locator(".fr-foot").getByRole("button", { name: /Weiter|Überspringen/ }).first();
    if (await next.isVisible().catch(() => false)) await next.click();
    await page.waitForTimeout(400);
  }
  await expect(page.locator(".fr-root")).toHaveCount(0);
  const offer = page.locator(".tour-offer");
  if (await offer.isVisible().catch(() => false)) await offer.getByRole("button", { name: /Später|Nein|Schließen/ }).first().click().catch(() => undefined);
}

test("Beitreten: zweite Einrichtung mit Herkunft, Vergleich je Punkt, Beitritt mit Sicherung", async ({ browser }) => {
  const mock = await startMock(["--zweite-einrichtung"]);
  const tobias = mock.users.find((u) => u.startsWith("tobias."))!;
  const ctx = await browser.newContext({ locale: "de-DE" });
  const page = await ctx.newPage();
  await signIn(page, mock.url, tobias);

  // Banner: zweite Einrichtung, wer, und wo gefunden (nie still)
  const banner = page.locator(".ei-banner", { hasText: "zweite berg:work-Einrichtung" });
  await expect(banner).toBeVisible({ timeout: 90_000 });
  await expect(banner).toContainText("Gefunden über die Microsoft-Suche in „Verwaltung“");
  await expect(banner.getByRole("button", { name: "Eigene behalten" })).toBeVisible();
  await shot(page, "beitreten-01-banner", banner);

  // Vergleichen: eigene abweichende Werte (Einstellung, deine, Firma), Wahl je Punkt
  await banner.getByRole("button", { name: "Vergleichen" }).click();
  const dialog = page.getByRole("dialog", { name: /beitreten$/ });
  await expect(dialog).toBeVisible();
  const numbers = dialog.locator(".sj-row", { hasText: "Projektnummern" });
  await expect(numbers).toContainText("P-{NNN}");
  await expect(dialog.getByRole("radiogroup", { name: "Projektnummern" })).toBeVisible();
  const folders = dialog.getByRole("radiogroup", { name: /Ordner/ }).first();
  await expect(folders.getByRole("radio", { name: "Firma" })).toHaveAttribute("aria-checked", "true");
  // eine andere Wahl als „Firma“ (je nach Rolle „Deine“ oder „Vorschlagen“) für einen Punkt
  const other = folders.getByRole("radio").nth(1);
  await other.click();
  await expect(other).toHaveAttribute("aria-checked", "true");
  await shot(page, "beitreten-02-vergleich", dialog);

  // Beitreten: Sicherung, Ort, Abgleich – danach gilt Janas Einrichtung, das Banner ist weg
  await dialog.getByRole("button", { name: "Beitreten" }).click();
  await expect(page.locator(".app-toast", { hasText: /beigetreten, deine bisherige Einrichtung ist gesichert/ })).toBeVisible({ timeout: 90_000 });
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".ei-banner", { hasText: "zweite berg:work-Einrichtung" })).toHaveCount(0);
  await expect(page.locator(".app-toast").getByRole("button", { name: "Wiederherstellen" })).toBeVisible();
  await ctx.close();
});
