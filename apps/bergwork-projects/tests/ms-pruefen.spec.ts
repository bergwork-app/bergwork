// „Neu prüfen“ an den „nicht freigegeben“-Stellen (Rückmeldung 24.11.2026: in der App steht „nicht freigegeben“, in
// Outlook ist der Kalender freigegeben – fehlt eine Freigabe, prüft ein Knopf sie noch einmal und zeigt das Ergebnis). Mock wie Florians Büro: Jana (an Martin’ Stelle) hat seinen Kalender nur als Frei/Gebucht
// freigegeben → Grund statt „nicht freigegeben“; er gibt „Kann alle Details anzeigen“ frei → „Neu prüfen“ → grün.
// Bilder mit BERGWORK_SHOTS=<ordner>, hell und dunkel.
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

async function ruhe(page: Page) {
  for (let i = 0; i < 3; i += 1) {
    const tip = page.getByRole("dialog", { name: "Verstanden" }).getByRole("button", { name: "Verstanden" });
    if (!(await tip.isVisible().catch(() => false))) return;
    await tip.click({ timeout: 3_000 }).catch(() => undefined);
  }
}

const setAccess = (mock: string, owner: string, access: string) => fetch(`${mock}/$bergwork-calendar?owner=${encodeURIComponent(owner)}&access=${access}`, { method: "POST" });

test("Kalender nur Frei/Gebucht: Grund an Ort und Stelle, Freigabe in Outlook → „Neu prüfen“ → jetzt freigegeben", async ({ page }) => {
  const mock = await startMock(["--buero"]);
  const florian = mock.users.find((u) => u.startsWith("tobias."))!;
  const martin = mock.users.find((u) => u.startsWith("jana."))!;
  await setAccess(mock.url, martin, "denied");
  await signIn(page, mock.url, florian);
  await ruhe(page);

  // Termine: Martin' Kalender einblenden → der Abgleich liest ihn, Microsoft lehnt ab
  await page.goto(`${page.url().split("#")[0]}#/personal/calendar`);
  await ruhe(page);
  // Tipp-Karte kann über dem Knopf der Kalenderliste liegen
  const tip = page.locator(".tip-card").getByRole("button", { name: "Verstanden" });
  if (await tip.isVisible({ timeout: 5_000 }).catch(() => false)) await tip.click();
  // Kalenderliste einblenden (eingeklappt je nach Breite bzw. gemerkter Wahl)
  const show = page.getByRole("button", { name: "Kalenderliste einblenden" });
  const side = page.locator(".cal-side");
  await expect(show.or(side).first()).toBeVisible({ timeout: 30_000 });
  if (!(await side.isVisible().catch(() => false))) await show.click();
  await expect(side).toBeVisible({ timeout: 15_000 });
  const person = page.locator(".cal-cal-person").filter({ hasText: /Jana/ }).first();
  await person.locator("label").click();
  // #203: keine Textzeile unter dem Namen, der Stand ist ein Zeichen am Namen (Tooltip mit Grund und Microsoft-Meldung)
  const status = person.locator(".cal-cal-state");
  await expect(status).toHaveAttribute("data-tip", /nicht freigegeben|Frei\/Gebucht|wird geprüft|nächsten Abgleich/, { timeout: 60_000 });
  // still nachgeprüft beim Öffnen (Grund statt „nicht freigegeben“) bzw. per Kontextmenü „Neu prüfen“
  if (!(await person.locator(".cal-cal-state.is-freebusy").count())) {
    await person.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Neu prüfen" }).click();
  }
  await expect(person.locator(".cal-cal-state.is-freebusy")).toHaveAttribute("data-tip", /Kann alle Details anzeigen/, { timeout: 30_000 });
  await expect(person).not.toContainText("freigegeben");
  await shot(page, "termine-kalender-nur-frei-gebucht", page.locator(".cal-side"));

  // Meine Einstellungen › Postfächer und Kalender: derselbe Grund, Schalter nicht gesperrt
  // (a5b70e198: hier stürzte der Dialog ab – calendarIds fehlte, seit die Probe den Eintrag nicht mehr nebenbei anlegt)
  await ruhe(page);
  await page.keyboard.press("Control+k");
  await page.locator("input:focus").waitFor();
  await page.keyboard.type("Meine Einstellungen");
  await page.waitForTimeout(200);
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /Postfächer/ }).first().click();
  const row = page.locator(".ei-row").filter({ hasText: /Jana/ }).first();
  await expect(row.locator(".ei-state")).toContainText("nur Frei/Gebucht freigegeben", { timeout: 30_000 });
  await expect(row.getByRole("switch").or(row.locator("[role=switch], input[type=checkbox]")).first()).toBeEnabled();
  await shot(page, "einstellungen-kalender-nur-frei-gebucht", page.locator(".ob-dialog"));

  // Martin gibt in Outlook „Kann alle Details anzeigen“ frei → Neu prüfen → grün
  await setAccess(mock.url, martin, "read");
  await row.getByRole("button", { name: "Neu prüfen" }).click();
  await expect(row).toContainText("jetzt freigegeben ✓", { timeout: 30_000 });
  await shot(page, "einstellungen-kalender-jetzt-freigegeben", page.locator(".ob-dialog"));
  await expect(row.locator(".ei-state")).toHaveText(/^freigegeben$/, { timeout: 15_000 });
  await page.keyboard.press("Escape");
  // Kalenderleiste: der Abgleich (nach „Neu prüfen“ sofort angestoßen) liest den Kalender; „Kann alle Details
  // anzeigen“ = lesen ohne Bearbeiten – genau dieser Endstand, kein „wird beim nächsten Abgleich geladen“
  await expect(person.locator(".cal-cal-state.is-read")).toHaveAttribute("data-tip", "nur lesen (freigegeben ohne Bearbeiten)", { timeout: 60_000 });
});
