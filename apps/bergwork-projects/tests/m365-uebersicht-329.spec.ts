// #329 (Rückmeldung 17.12.2026: eine grafische Übersicht der Struktur in Microsoft 365: welche Ordner wie
// synchronisiert sind, welche die App liest und welche Anfragen sie gestellt hat): seit #343 Kontomenü › Überblick,
// Abschnitt Microsoft 365 (Dienste mit 24-h-Linie) und das Fachblatt mit den Reitern „Anfragen“ und „Struktur“. Echter Modus gegen den Mock-Graph (Büro-Profil, nur Beispieldaten): nach
// dem Abgleich Zähler über 0, eine erzwungene 429 erscheint als gedrosselt, Klick auf einen Knoten filtert die Anfragen.
// Bilder für die Abnahme mit BERGWORK_SHOTS=<ordner> (754 und 1600 px).
import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { freePort } from "./free-port";
import { oeffneUeberblick } from "./laden";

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

/** Kontomenü › Überblick (nachgeladen, tests/laden.ts) */
const openOverview = oeffneUeberblick;

/** Fachblatt auf einem Reiter */
async function reiter(dialog: ReturnType<Page["getByRole"]>, name: "Anfragen" | "Struktur") {
  const blatt = dialog.locator("[data-fachblatt]");
  if (!(await blatt.count())) await dialog.locator(".ueb-foot").getByRole("button", { name: "Anfragen" }).click();
  await blatt.getByRole("radio", { name }).click();
  await expect(blatt).toHaveAttribute("data-fachblatt", name === "Anfragen" ? "anfragen" : "struktur");
  return blatt;
}

const tileValue = async (page: Page, label: string) => {
  const text = await page.locator(".m365-tile", { hasText: label }).locator(".m365-tile-value").textContent();
  return Number((text ?? "0").replace(/\D/g, ""));
};

async function shot(page: Page, name: string) {
  if (!shots) return;
  await page.evaluate(() => {
    for (const x of document.querySelectorAll<HTMLElement>(".app-toast, .tip-card")) x.style.display = "none";
  });
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

for (const width of [1600, 754]) {
  test(`Microsoft 365: Struktur, Anfragen, 429 als gedrosselt, Klick filtert (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: width > 1000 ? 1000 : 900 });
    const mock = await startMock(["--buero"]);
    const user = mock.users.find((u) => u.startsWith("tobias.")) ?? mock.users[0]!;
    await signIn(page, mock.url, user);

    const dialog = await openOverview(page);
    // Überblick: sechs Dienste, nach dem Abgleich eine 24-h-Linie und Anfragen im Fuß
    await expect(dialog.locator("[data-dienst]")).toHaveCount(6);
    await expect(dialog.locator('[data-dienst="mail"] .ueb-spark')).toBeVisible({ timeout: 90_000 });
    await expect.poll(async () => Number(((await dialog.locator(".ueb-foot b").first().textContent()) ?? "0").replace(/\D/g, "")), { timeout: 90_000 }).toBeGreaterThan(0);

    // Struktur: Konto mit den Bereichen bis zur Hauptablage
    await reiter(dialog, "Struktur");
    for (const id of ["account", "mailboxes", "calendars", "teams", "planner", "onenote", "storages"]) await expect(dialog.locator(`[data-knoten="${id}"]`).first()).toBeVisible();
    await expect(dialog.locator('[data-knoten="mainStorage"]')).toBeVisible({ timeout: 60_000 });
    await expect(dialog.locator(".m365-legend-item").first()).toBeVisible();

    // nach dem Abgleich: Zähler über 0, Tabelle gefüllt
    await reiter(dialog, "Anfragen");
    await expect.poll(() => tileValue(page, "24 h"), { timeout: 90_000 }).toBeGreaterThan(0);
    await expect(dialog.locator(".m365-table tbody tr").first()).toBeVisible();
    expect(await dialog.locator(".m365-area").count()).toBeGreaterThan(0);
    // Schablonen ohne IDs und Adressen
    const tpls = await dialog.locator(".m365-tpl").allTextContents();
    expect(tpls.length).toBeGreaterThan(0);
    for (const tpl of tpls) expect(tpl).not.toMatch(/@|\?|[0-9a-f]{8}-[0-9a-f]{4}-/i);

    // erzwungene 429 (Puls bzw. Abgleich lesen das Delta der Hauptablage alle paar Sekunden)
    const inj = await fetch(`${mock.url}/$bergwork-inject`, { method: "POST", body: JSON.stringify({ method: "GET", path: "delta", status: 429, times: 2, retryAfter: 1 }) });
    expect(inj.ok).toBe(true);
    await expect.poll(() => tileValue(page, "Gedrosselt"), { timeout: 90_000 }).toBeGreaterThan(0);
    await dialog.getByRole("radio", { name: "429" }).click();
    await expect(dialog.locator('.m365-table tbody tr[data-klasse="429"]').first()).toBeVisible();
    expect(await dialog.locator('.m365-table tbody tr:not([data-klasse="429"]):not([data-klasse="skip"])').count()).toBe(0);
    await expect(dialog.locator(".m365-area-thr.is-on").first()).toBeVisible();
    await dialog.getByRole("radio", { name: "Alle" }).click();

    // Microsoft 365 drosselt gerade: im Überblick ein Hinweis mit Endzeit, kein „Zu beheben“
    await dialog.locator("[data-fachblatt]").getByRole("button", { name: "Schließen" }).click();
    await expect(dialog.locator("[data-fachblatt]")).toHaveCount(0);
    await expect(dialog.locator('[data-bereich="m365"]')).toHaveAttribute("data-stufe", "hinweis", { timeout: 30_000 });
    await expect(dialog.locator('[data-problem^="dienst:"]')).toHaveCount(0);

    // Klick auf einen Knoten der Struktur filtert die Anfragen auf diesen Bereich (Reiter wechselt zu „Anfragen“)
    await reiter(dialog, "Struktur");
    await dialog.locator('[data-knoten="mailboxes"] > .m365-row .m365-pick').click();
    await expect(dialog.locator("[data-fachblatt]")).toHaveAttribute("data-fachblatt", "anfragen");
    await expect(dialog.locator(".m365-chip")).toBeVisible();
    await reiter(dialog, "Struktur");
    await expect(dialog.locator('[data-knoten="mailboxes"] > .m365-row')).toHaveClass(/is-picked/);
    await reiter(dialog, "Anfragen");
    await expect.poll(async () => dialog.locator(".m365-table tbody tr").count(), { timeout: 30_000 }).toBeGreaterThan(0);
    const areas = await dialog.locator(".m365-table tbody tr").evaluateAll((rows) => [...new Set(rows.map((r) => r.getAttribute("data-area")))]);
    expect(areas).toEqual(["mail"]);
    await shot(page, `m365-${width}-filter`);
    await dialog.getByRole("button", { name: "Filter aufheben" }).click();
    await expect(dialog.locator(".m365-chip")).toHaveCount(0);
    expect((await dialog.locator(".m365-table tbody tr").evaluateAll((rows) => [...new Set(rows.map((r) => r.getAttribute("data-area")))])).length).toBeGreaterThan(1);

    // Desktop bleibt Desktop (kein Blatt von unten), nichts ragt seitlich hinaus
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await dialog.locator(".app-dialog-body").evaluate((el) => el.scrollTo(0, 0));
    await shot(page, `m365-${width}`);
  });
}
