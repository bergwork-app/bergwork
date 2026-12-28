// „Für Firmen“ (packages/ui-bergwork/schliff/enterprise, FINISH-FERNWORK Schritt 4): ruhiger Text-Knopf in der Titelleiste
// erst ab 1300 px und nie neben „Update bereit“ (#363/#325: die Mitte mit dem Suchfeld bleibt frei), sonst im Kontomenü;
// das Fenster nennt die kostenlosen Fälle, die Firmenlizenz und „Preis auf Anfrage“ und bereitet die Mail an
// info@bergwork.app vor. „Über berg:work Projects“ verlinkt Lizenz, Nutzungsbedingungen, Datenschutz und Impressum.
// Bilder mit BERGWORK_SHOTS=<ordner>.
import { expect, test, type Locator, type Page } from "@playwright/test";

const shots = process.env.BERGWORK_SHOTS;
type W = { __bergworkMod(n: string): Promise<unknown> };
type UpdateState = { setUpdateState(p: Record<string, unknown>): void };

async function ruhe(page: Page) {
  for (let i = 0; i < 3; i += 1) {
    const tip = page.getByRole("button", { name: "Verstanden" }).first();
    if (!(await tip.isVisible().catch(() => false))) return;
    await tip.click({ timeout: 3_000 }).catch(() => undefined);
  }
}

async function start(page: Page, width: number, update = false) {
  await page.setViewportSize({ width, height: 800 });
  await page.goto("#/personal/mail");
  await expect(page.locator(".titlebar-search")).toBeVisible();
  await ruhe(page);
  if (update)
    await page.evaluate(async () => {
      const u = (await (window as unknown as W).__bergworkMod("platform/update-state")) as UpdateState;
      u.setUpdateState({ loaded: true, supported: true, channel: "stable", currentVersion: "0.1.92", phase: "ready", info: { version: "0.1.93", currentVersion: "0.1.92", notes: { de: "-", en: "-" }, stateVersions: [2, 3] } });
    });
}

const box = async (l: Locator) => (await l.isVisible()) ? await l.boundingBox() : null;
const overlap = (a: { x: number; y: number; width: number; height: number } | null, b: typeof a) =>
  !!a && !!b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

for (const width of [1300, 1440, 1536, 1920]) {
  test(`Titelleiste ${width} px ohne Update: „Für Firmen“ sichtbar, überdeckt nichts`, async ({ page }) => {
    await start(page, width);
    const knopf = page.locator(".titlebar-enterprise");
    await expect(knopf).toBeVisible();
    await expect(knopf).toHaveText("Für Firmen");
    const b = await box(knopf);
    for (const other of [".titlebar-search", ".titlebar-account", ".titlebar .app-kbd"]) expect(overlap(b, await box(page.locator(other).first())), other).toBe(false);
    for (const name of ["Rückgängig", "Wiederholen"]) expect(overlap(b, await box(page.getByRole("button", { name }).first())), name).toBe(false);
    if (shots && width === 1440) await page.locator(".titlebar").screenshot({ path: `${shots}/projects-titelleiste-${width}.png` });
  });
}

for (const width of [1101, 1186, 1300, 1440, 1536]) {
  test(`Titelleiste ${width} px mit „Update bereit“: „Für Firmen“ verborgen, Suche frei`, async ({ page }) => {
    await start(page, width, true);
    await expect(page.locator("button.titlebar-update")).toBeVisible();
    await expect(page.locator(".titlebar-enterprise")).toBeHidden();
    expect(overlap(await box(page.locator("button.titlebar-update")), await box(page.locator(".titlebar-search")))).toBe(false);
  });
}

test("unter 1300 px: kein Knopf, „Für Firmen …“ im Kontomenü öffnet das Fenster; Esc schließt", async ({ page }) => {
  await start(page, 1180);
  await expect(page.locator(".titlebar-enterprise")).toBeHidden();
  await page.getByRole("button", { name: "Konto", exact: true }).click();
  await page.getByRole("menuitem", { name: "Für Firmen…" }).click();
  const fenster = page.getByRole("dialog", { name: "berg:work für Firmen" });
  await expect(fenster).toBeVisible();
  await expect(fenster).toContainText("Büros und Firmen mit höchstens 3 Personen");
  await expect(fenster).toContainText("90 Tage");
  await expect(fenster).toContainText("Preis auf Anfrage.");
  await expect(fenster).toContainText("info@bergwork.app");
  if (shots) await page.screenshot({ path: `${shots}/projects-fuer-firmen-1180.png` });
  await page.keyboard.press("Escape");
  await expect(fenster).toBeHidden();
});

test("„Anfrage per E-Mail“ öffnet mailto an info@bergwork.app mit Produkt Projects; „Über“ zeigt die Rechtslinks", async ({ page }) => {
  await start(page, 1440);
  // Öffnen mitschreiben: die Browser-Vorschau öffnet Mail über einen Link-Klick, Web über window.open (platform/web.ts)
  await page.evaluate(() => {
    const w = window as unknown as { __opened: string[] };
    w.__opened = [];
    window.open = ((url: string) => (w.__opened.push(String(url)), null)) as typeof window.open;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { w.__opened.push(this.href); };
  });
  await page.locator(".titlebar-enterprise").click();
  const fenster = page.getByRole("dialog", { name: "berg:work für Firmen" });
  await fenster.getByRole("button", { name: "Anfrage per E-Mail" }).click();
  const opened = await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);
  const mail = opened.find((u) => u.startsWith("mailto:")) ?? "";
  expect(mail.startsWith("mailto:info@bergwork.app?")).toBe(true);
  expect(decodeURIComponent(mail)).toContain("Produkt: berg:work Projects");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Konto", exact: true }).click();
  await page.getByRole("menuitem", { name: "Über berg:work Projects" }).click();
  const ueber = page.getByRole("dialog", { name: "Über berg:work Projects" });
  await expect(ueber).toContainText("Lizenz und Rechtliches");
  for (const name of ["Lizenz", "Nutzungsbedingungen", "Datenschutz", "Impressum"]) await expect(ueber.getByRole("button", { name, exact: true })).toBeVisible();
  if (shots) await ueber.screenshot({ path: `${shots}/projects-ueber.png` });
});
