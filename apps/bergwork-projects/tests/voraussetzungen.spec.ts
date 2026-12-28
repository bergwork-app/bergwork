// Voraussetzungen kommuniziert die App selbst (Rückmeldung 23.11.2026: die App muss es selbst mitteilen, eine Erklärung
// außerhalb der App hilft niemandem). Mock wie Florians Büro (mock-graph/buero.ts): Einrichtung in einer
// Bibliothek ohne Team, Firmenteam gewählt, Alex (Martin) verbunden, aber nicht im Firmenteam.
// Martin sieht es und fragt an → Florian sieht „Aufnehmen“ → nach der Aufnahme verschwindet alles bei beiden.
// Im Normalfall steht nichts davon da (Rückmeldung: ohne die Oberfläche zu überladen). Bilder mit BERGWORK_SHOTS=<ordner>, hell und dunkel.
import { expect, test, type Page } from "@playwright/test";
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
/** Bild hell und dunkel (App-Design umgeschaltet, nicht das des Browsers; ohne Tipps und Toasts) */
async function shot(page: Page, name: string, el?: ReturnType<Page["locator"]>) {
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

const activity = (page: Page) => page.locator(".titlebar-transfers");
/** Zeile in der Aktivitätsanzeige */
const vorZeile = (page: Page, text: RegExp) => page.locator(".tr-popover").locator('.hw-line[data-hinweis^="vor:"]', { hasText: text });

/** Tipp-Karte „Verstanden“ (liegt sonst über Knöpfen der Titelleiste) */
async function ruhe(page: Page) {
  for (let i = 0; i < 3; i += 1) {
    const tip = page.getByRole("dialog", { name: "Verstanden" }).getByRole("button", { name: "Verstanden" });
    if (!(await tip.isVisible().catch(() => false))) return;
    await tip.click({ timeout: 3_000 }).catch(() => undefined);
  }
}

async function openActivity(page: Page) {
  await ruhe(page);
  await expect(activity(page)).toBeVisible({ timeout: 90_000 });
  if ((await activity(page).getAttribute("aria-expanded")) !== "true") await activity(page).click();
  await expect(page.locator(".tr-popover")).toBeVisible();
}

test("Martin nicht im Firmenteam: beide sehen es, Florian nimmt auf, danach ist alles weg", async ({ browser }) => {
  const mock = await startMock(["--buero"]);
  const florian = mock.users.find((u) => u.startsWith("tobias."))!;
  const martin = mock.users.find((u) => u.startsWith("alex."))!;

  // Martin: Aktivitätsanzeige „Nicht im Firmenteam“ mit „Aufnahme anfragen“
  const ctxM = await browser.newContext({ locale: "de-DE" });
  const pm = await ctxM.newPage();
  await signIn(pm, mock.url, martin);
  await openActivity(pm);
  const mine = vorZeile(pm, /Nicht im Firmenteam/);
  await expect(mine).toBeVisible({ timeout: 60_000 });
  await shot(pm, "martin-aktivitaet", pm.locator(".tr-popover"));
  // Aufgaben: Chip an der Stelle, an der es klemmt
  await pm.keyboard.press("Escape");
  await pm.goto(`${pm.url().split("#")[0]}#/company/tasks`);
  const chip = pm.locator(".tk-gap");
  await expect(chip).toContainText("Nicht im Firmenteam", { timeout: 30_000 });
  await shot(pm, "martin-aufgaben-chip");
  await ruhe(pm);
  await chip.locator("button").click({ timeout: 15_000 });
  await expect(pm.getByRole("menuitem", { name: "Aufnahme anfragen" })).toBeVisible();
  await shot(pm, "martin-aufgaben-chip-menue");
  await pm.keyboard.press("Escape");
  // Projekt-Chat ohne Kanal: Anfragen statt „Kanal anlegen“ (scheiterte mit 403)
  await pm.goto(`${pm.url().split("#")[0]}#/company/projects`);
  await ruhe(pm);
  await pm.getByRole("radio", { name: "Alle" }).first().click({ timeout: 5_000 }).catch(() => undefined);
  const row = pm.locator(".project-row, .main tbody tr").first();
  if (shots && !(await row.isVisible({ timeout: 15_000 }).catch(() => false))) await pm.screenshot({ path: `${shots}/debug-martin-projekte.png` });
  if (await row.isVisible({ timeout: 1_000 }).catch(() => false)) {
    await row.click();
    const id = /#\/project\/([^/]+)/.exec(pm.url())?.[1];
    if (id) {
      await pm.evaluate((p) => (location.hash = `/project/${p}/chat`), id);
      const empty = pm.locator(".vor-list");
      await expect(empty).toBeVisible({ timeout: 15_000 });
      await shot(pm, "martin-chat-ohne-kanal");
    }
  }
  // anfragen (einmal)
  await openActivity(pm);
  // Außenwirkung: der Knopf nennt, wer die Teams-Nachricht bekommt (Teambesitzer Florian = Tobias im Mock)
  await expect(mine.getByRole("button", { name: "Aufnahme anfragen" })).toHaveAttribute("data-tip", /^Teams-Nachricht an .*Tobias/);
  await mine.getByRole("button", { name: "Aufnahme anfragen" }).click();
  await expect(pm.locator(".app-toast").first()).toContainText(/Anfrage an|Teams geöffnet/, { timeout: 15_000 });
  await expect(vorZeile(pm, /Nicht im Firmenteam/).getByRole("button", { name: "Erneut prüfen" })).toBeVisible({ timeout: 15_000 });

  // Florian: sieht es ohne Zutun, mit „Aufnehmen“
  const ctxF = await browser.newContext({ locale: "de-DE" });
  const pf = await ctxF.newPage();
  await signIn(pf, mock.url, florian);
  await openActivity(pf);
  const his = vorZeile(pf, /Firmenteam/);
  await expect(his).toBeVisible({ timeout: 90_000 });
  await expect(his.getByRole("button", { name: "Aufnehmen" })).toBeVisible();
  await shot(pf, "florian-aufnehmen", pf.locator(".tr-popover"));
  // Einrichtung › Team: eine Zeile (zugeklappt), aufgeklappt nur die Abweichungen
  await pf.keyboard.press("Escape");
  await pf.getByRole("button", { name: "Konto" }).click();
  await pf.getByRole("menuitem", { name: "Unternehmenseinstellungen" }).click();
  const dialog = pf.getByRole("dialog", { name: "Unternehmenseinstellungen" });
  await dialog.locator(".ob-nav-btn", { hasText: "Team" }).first().click();
  const summary = dialog.locator(".vor-summary");
  await expect(summary).toBeVisible({ timeout: 15_000 });
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await shot(pf, "einrichtung-team-zu", dialog);
  await summary.click();
  await expect(dialog.locator(".vor-team .hw-line").first()).toBeVisible();
  await shot(pf, "einrichtung-team-abweichungen", dialog);
  await pf.keyboard.press("Escape");

  // Florian nimmt in Teams auf → beide Seiten: weg (nächster Abgleich)
  await fetch(`${mock.url}/$bergwork-team?add=${encodeURIComponent(martin)}`, { method: "POST" });
  await pm.reload();
  await pf.reload();
  await expect(pm.locator('.hw-line[data-hinweis^="vor:notInTeam"]')).toHaveCount(0, { timeout: 90_000 });
  await openActivity(pf).catch(() => undefined);
  await expect(pf.locator('.hw-line[data-hinweis^="vor:memberMissing"]')).toHaveCount(0, { timeout: 90_000 });
  // Normalfall: nichts mehr von den Voraussetzungen (keine Zeile, kein roter Punkt deswegen)
  await expect(pm.locator('.hw-line[data-hinweis^="vor:"]')).toHaveCount(0);
  await ctxM.close();
  await ctxF.close();
});

test("Einrichtung ohne Firmenteam: neues Projekt wartet sichtbar mit „Team wählen“", async ({ browser }) => {
  const mock = await startMock(["--buero", "--ohne-team"]);
  const florian = mock.users.find((u) => u.startsWith("tobias."))!;
  const ctx = await browser.newContext({ locale: "de-DE" });
  const page = await ctx.newPage();
  await signIn(page, mock.url, florian);
  await page.locator(".new-project").click();
  await page.getByRole("button", { name: "Projekt anlegen" }).click();
  await openActivity(page);
  const row = vorZeile(page, /wartet auf ein Firmenteam|warten auf ein Firmenteam/);
  await expect(row).toBeVisible({ timeout: 90_000 });
  await shot(page, "ohne-team-aktivitaet", page.locator(".tr-popover"));
  await row.getByRole("button", { name: "Team wählen" }).click();
  const dialog = page.getByRole("dialog", { name: "Unternehmenseinstellungen" });
  await expect(dialog.getByText("Ohne Team").first()).toBeVisible({ timeout: 15_000 });
  await dialog.getByRole("button", { name: "ändern" }).first().click().catch(() => undefined);
  await shot(page, "ohne-team-team-waehlen", dialog);
  await ctx.close();
});
