// #394: Am Handy gibt es keinen Haken mit Tooltip. Die Liste bleibt ruhig (kein Zeichen, auch nicht bei vielen alten
// Mails nach einem frischen Beginn); warum eine nicht abgehakte Mail nicht als offen zählt, steht in der geöffneten Mail
// im ⋯: „Trotzdem zählen“ mit dem Grund als zweite Zeile (vorhandener Text) und „Beginn mit berg:work ändern“;
// „Trotzdem zählen“ hebt die Zahl am Reiter, „aufheben“ an derselben Stelle senkt sie wieder. Bilder 390 px hell und
// dunkel in den Testausgaben (Oracle holt out-e2e an den PC), mit BERGWORK_SHOTS auch in diesen Ordner. #411: in der
// Standardansicht (Verlauf), kürzer auch klassisch.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassisch } from "./darstellung";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

type Draft = Record<string, unknown>;
type Api = { store: { mutate(label: string, fn: (d: { me: string; mails: Draft[]; mailboxes: { id: string; kind: string; ownerId?: string }[]; personalSetup?: Record<string, Draft> }) => void): void } };
const BASE = "?seed=gross&e2e=1";

const shots = process.env.BERGWORK_SHOTS;
/** Bild hell und dunkel (App-Design umgeschaltet, nicht das des Browsers; ohne Tipps und Toasts) */
async function shot(page: Page, name: string, el?: Locator) {
  const vorher = await page.evaluate(() => document.documentElement.className);
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.classList.toggle("hc-theme-light", !d);
      document.documentElement.classList.toggle("hc-theme-dark", d);
      for (const x of document.querySelectorAll<HTMLElement>(".app-toast, .tip-card")) x.style.display = "none";
    }, dark);
    await page.waitForTimeout(150);
    const file = `${name}-${dark ? "dunkel" : "hell"}.png`;
    const path = shots ? `${shots}/${file}` : test.info().outputPath(file);
    if (el) await el.screenshot({ path });
    else await page.screenshot({ path });
  }
  await page.evaluate((c) => void (document.documentElement.className = c), vorher);
}

/** Zahl am Reiter Mail (am Handy ggf. am „Mehr“-Reiter) */
const offen = (page: Page) => page.evaluate(() => document.querySelector<HTMLElement>('[data-tab="mail"] .tab-count, .tabs-more .tab-count')?.innerText.trim() || "0");

/** Frischer Beginn (in einer Stunde): `n` nicht abgehakte Mails der letzten 30 Tage liegen davor. Namen erfunden. */
async function frischerBeginn(page: Page, n: number) {
  await page.goto(`${BASE}#/personal/mail`);
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __bergworkTest?: Api }).__bergworkTest), { timeout: 90_000 }).toBe(true);
  await page.evaluate((n) => {
    const t = (window as unknown as { __bergworkTest: Api }).__bergworkTest;
    t.store.mutate("E2E frischer Beginn", (d) => {
      const box = d.mailboxes.find((b) => b.kind === "personal" && b.ownerId === d.me)!.id;
      d.personalSetup![d.me] = { ...d.personalSetup![d.me], since: new Date(Date.now() + 3_600_000).toISOString() };
      const wer = ["Bauamt Kreis", "Kunde Hofmann", "Statik Weber", "Elektro Krause", "Fliesen Yilmaz", "Architekturbüro Lenz"];
      for (let i = 0; i < n; i++)
        d.mails.push({ id: `m-e2e-frisch-${i}`, mailboxId: box, folderId: `${box}:inbox`, conversationId: `conv-e2e-frisch-${i}`, direction: "in", from: { name: wer[i % wer.length], email: `p${i}@extern.example` }, to: [], cc: [], subject: `Rückfrage Bauabschnitt ${i + 1}`, body: "Bitte kurz Rückmeldung", date: new Date(Date.now() - (i * 2.5 + 0.02) * 86_400_000).toISOString(), read: i % 3 !== 0, done: false, flagged: false, attachments: [] });
    });
  }, n);
  await expect(page.locator(".ml-row.is-m, .vl-row.is-m").filter({ hasText: "Rückfrage Bauabschnitt 1" }).first()).toBeVisible();
}

/** Teile der beiden Darstellungen am Handy */
const ANSICHT = {
  verlauf: { zeile: ".vl-row.is-m", liste: ".vl-list", mehr: ".vl-thread.is-m .vl-head-actions", erledigt: ".vl-thread.is-m .vl-head-actions .ml-done-btn" },
  klassisch: { zeile: ".ml-row.is-m", liste: ".ml-list", mehr: ".bw-navbar-actions", erledigt: ".ml-mbar .ml-mbar-btn:has-text('Erledigt')" },
} as const;

test("Handy (Verlauf, Standard): Liste ohne Zeichen; im ⋯ der geöffneten Unterhaltung Grund und „Trotzdem zählen“, aufheben an derselben Stelle", async ({ page }) => {
  test.setTimeout(180_000);
  const v = ANSICHT.verlauf;
  await frischerBeginn(page, 12);
  // die Liste bleibt ruhig: kein Zeichen, kein gestrichelter Haken
  await expect(page.locator(`${v.liste} ${v.zeile}`).first()).toBeVisible();
  await expect(page.locator(".ml-row-settled, .ml-row-check.is-settled")).toHaveCount(0);
  await shot(page, "394-liste");
  const vorher = Number(await offen(page));

  // geöffnete Unterhaltung: ⋯ mit dem Grund unter „Trotzdem zählen“ und dem Beginn
  await page.locator(v.zeile, { hasText: "Rückfrage Bauabschnitt 1" }).first().tap();
  const mehr = page.locator(v.mehr).getByRole("button", { name: "Weitere Aktionen" });
  await expect(mehr).toBeVisible();
  await mehr.tap();
  const sheet = page.locator(".bw-asheet");
  await expect(sheet).toBeVisible();
  const anyway = sheet.getByRole("menuitem", { name: /^Trotzdem zählen/ });
  await expect(anyway).toContainText(/Zählt nicht als offen: vor deinem Beginn mit berg:work/);
  await expect(sheet.getByRole("menuitem", { name: /Beginn mit berg:work ändern/ })).toHaveCount(1);
  await shot(page, "394-menue");
  await anyway.tap();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => offen(page).then(Number)).toBe(vorher + 1);

  // aufheben an derselben Stelle (ohne Grund: die Mail zählt jetzt)
  await mehr.tap();
  const off = sheet.getByRole("menuitem", { name: /„Trotzdem zählen“ aufheben/ });
  await expect(off).toHaveCount(1);
  await expect(off).not.toContainText(/Zählt nicht als offen/);
  await expect(sheet.getByRole("menuitem", { name: /Beginn mit berg:work ändern/ })).toHaveCount(0);
  await shot(page, "394-menue-aufheben");
  await off.tap();
  await expect.poll(() => offen(page).then(Number)).toBe(vorher);

  // abgehakt: kein Eintrag mehr im ⋯
  await page.locator(v.erledigt).tap();
  await mehr.tap();
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("menuitem", { name: /Trotzdem zählen/ })).toHaveCount(0);
});

test("Handy (klassisch): Liste ohne Zeichen, ⋯ der geöffneten Mail mit Grund, „Trotzdem zählen“ zählt", async ({ page, context }) => {
  test.setTimeout(180_000);
  await klassisch(context);
  const v = ANSICHT.klassisch;
  await frischerBeginn(page, 3);
  await expect(page.locator(`${v.liste} ${v.zeile}`).first()).toBeVisible();
  await expect(page.locator(".ml-row-settled, .ml-row-check.is-settled")).toHaveCount(0);
  const vorher = Number(await offen(page));
  await page.locator(v.zeile, { hasText: "Rückfrage Bauabschnitt 1" }).first().tap();
  await expect(page.locator(".ml-reader.is-m")).toBeVisible();
  await page.locator(v.mehr).getByRole("button", { name: "Weitere Aktionen" }).tap();
  const anyway = page.locator(".bw-asheet").getByRole("menuitem", { name: /^Trotzdem zählen/ });
  await expect(anyway).toContainText(/Zählt nicht als offen: vor deinem Beginn mit berg:work/);
  await anyway.tap();
  await expect.poll(() => offen(page).then(Number)).toBe(vorher + 1);
});
