// Verallgemeinerung Pakete 5 + 6 in der Oberfläche: Mail-Arbeitsweise (Unternehmen + persönlich), Kontaktvorschläge,
// Landesprofil, Währung, Abwesenheit, eigene Sollzeit, „Beendet laufende Zeit“ am Status; Agentur-Mandant mit
// anderen Werten. Zustand über localStorage.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

const KEY = "bergwork-projects:v3";
type Snap = {
  setup?: { region?: { country: string; breaks?: unknown[] }; holidays?: { region?: string; halfDays?: boolean }; currency?: string; behavior?: Record<string, { enabled: boolean }>; contactSuggestions?: { enabled: boolean; excludeDomains: string[] } };
  personalSetup?: Record<string, { weekHours?: number; workDays?: number[]; behavior?: Record<string, { enabled: boolean }> }>;
  events: { id: string; title: string; showAs?: string }[];
  buckets: { id: string; name: string; stopsTimer?: boolean }[];
};
async function state(page: Page): Promise<Snap> {
  await page.waitForFunction((k) => !!localStorage.getItem(k), KEY);
  await page.waitForTimeout(400);
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).state ?? JSON.parse(localStorage.getItem(k)!), KEY);
}
const item = (page: Page, text: string | RegExp) => page.locator("[role='menuitem'], [role='menuitemradio'], [role='menuitemcheckbox']").filter({ hasText: text }).last();
async function open(page: Page, hash: string) {
  await page.goto(hash);
  await page.locator(".tabbar").waitFor();
  await page.waitForTimeout(300);
}
async function palette(page: Page, text: string) {
  await page.keyboard.press("Control+k");
  await page.locator("input:focus").waitFor();
  await page.keyboard.type(text);
  await page.waitForTimeout(200);
  await page.keyboard.press("Enter");
}
const row = (page: Page, label: string) => page.locator(".ob-row").filter({ hasText: label }).first();

test.describe("Desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Unternehmen › Arbeitsweise: Inbox Zero, Kontaktvorschläge, Pausenregel, Währung", async ({ page }) => {
    // Mitte des Monats: am Ersten hat die Auswertung noch keine Stunden und damit keinen Betrag
    await page.clock.install({ time: new Date("2026-11-18T10:00:00+01:00") });
    await open(page, "#/company/projects");
    await palette(page, "Unternehmenseinstellungen");
    await page.getByRole("button", { name: /Arbeitsweise/ }).first().click();
    // Erklärung nur als Tooltip auf der Beschriftung (AI-Slop-Regel 21.11.2026), nicht als Zeile darunter
    await expect(row(page, "Zugeordnete Mails im Posteingang ausblenden").locator(".ob-row-label")).toHaveAttribute("data-tip", /nur noch im Projekt/);
    await page.getByRole("switch", { name: "Zugeordnete Mails im Posteingang ausblenden" }).click();
    await page.getByRole("textbox", { name: "Nie vorschlagen" }).fill("news.example, @Mailing.Example");
    await page.getByRole("textbox", { name: "Nie vorschlagen" }).press("Enter");
    await row(page, "Pausenregel").getByRole("button").click();
    await item(page, "Schweiz").click();
    await expect(row(page, "Pausenregel")).toContainText("über 5,5 h: 15 min");
    await row(page, "Währung").getByRole("button").click();
    await item(page, /CHF/).click();
    const s = await state(page);
    expect(s.setup?.behavior?.["pref.inbox.hide-assigned"]).toEqual({ enabled: false });
    expect(s.setup?.contactSuggestions).toEqual({ enabled: true, excludeDomains: ["news.example", "mailing.example"] });
    expect(s.setup?.region).toEqual({ country: "CH" });
    expect(s.setup?.currency).toBe("CHF");
    await page.locator(".app-dialog").getByRole("button", { name: "Fertig" }).click();
    // Inbox Zero aus: der Posteingang zeigt auch zugeordnete Konversationen (mit Projektmarke)
    await open(page, "#/personal/mail");
    await expect(page.locator(".ml-row").filter({ hasText: "Neubau Sonnenhain" }).first()).toBeVisible();
    // Beträge der Auswertung in der Unternehmenswährung
    await open(page, "#/personal/insights");
    await expect(page.locator(".ins-stat").filter({ hasText: "Abrechenbar" })).toContainText("CHF");
  });

  test("Unternehmen › Gesetzliche Feiertage: erkannt aus der Firmenadresse, wählbar, halbe Tage", async ({ page }) => {
    await open(page, "#/company/projects");
    await palette(page, "Unternehmenseinstellungen");
    await page.getByRole("button", { name: /Arbeitsweise/ }).first().click();
    const holidays = row(page, "Gesetzliche Feiertage");
    await expect(holidays).toContainText("Baden-Württemberg");
    await expect(holidays).toContainText("erkannt aus der Firmenadresse (88212 Talheim)");
    await expect(holidays.getByRole("button", { name: "Aus Firmenadresse" })).toHaveCount(0);
    await holidays.getByRole("button", { name: "Gesetzliche Feiertage" }).click();
    await item(page, "Nordrhein-Westfalen").click();
    await expect(holidays).toContainText("selbst gewählt");
    expect((await state(page)).setup?.holidays).toEqual({ region: "NW" });
    await holidays.getByRole("button", { name: "Aus Firmenadresse" }).click();
    await expect(holidays).toContainText("erkannt aus der Firmenadresse");
    await page.getByRole("switch", { name: "24. und 31.12. halbe Arbeitstage" }).click();
    expect((await state(page)).setup?.holidays).toEqual({ halfDays: true });
  });

  test("Meine Einstellungen: Mails zählen nicht als offen → kein Erledigt-Haken; eigene Sollzeit", async ({ page }) => {
    await open(page, "#/personal/mail");
    await expect(page.locator(".ml-row .ml-row-check").first()).toBeVisible();
    await palette(page, "Meine Einstellungen");
    await page.getByRole("button", { name: /Postfächer/ }).first().click();
    await row(page, "Mails zählen als offene Arbeit").getByRole("button").click();
    await item(page, /^Aus$/).click();
    await page.getByRole("button", { name: /Arbeitszeit/ }).first().click();
    await expect(row(page, "40 h je Woche")).toContainText("Outlook-Arbeitszeit 08:00–16:30");
    await page.getByRole("radio", { name: "Eigene" }).click();
    await page.getByRole("spinbutton", { name: "Stunden je Woche" }).fill("30");
    await page.getByRole("spinbutton", { name: "Stunden je Woche" }).press("Enter");
    await page.getByRole("button", { name: "Fr", exact: true }).click();
    const s = await state(page);
    const mine = s.personalSetup?.["u-alex"];
    expect(mine?.behavior?.["pref.mail.counts-as-open"]).toEqual({ enabled: false });
    expect(mine?.weekHours).toBe(30);
    expect(mine?.workDays).toEqual([1, 2, 3, 4]);
    await page.locator(".app-dialog").getByRole("button", { name: "Fertig" }).click();
    await expect(page.locator(".ml-row .ml-row-check")).toHaveCount(0);
  });

  test("Status-Eigenschaft „Beendet laufende Zeit“ im Projekt", async ({ page }) => {
    await open(page, "#/project/p-sonnenhain/tasks");
    await page.locator(".project-row").filter({ hasText: "Sonnenhain" }).first().click({ button: "right" });
    await item(page, "Variablen").click();
    await page.getByRole("radio", { name: "Status" }).click();
    const waiting = page.locator(".ps-dialog .st-row").filter({ has: page.locator('input[value="Bearbeitung Extern"]') });
    await waiting.getByRole("button", { name: "Eigenschaften" }).click();
    const sw = page.getByRole("switch", { name: "Beendet laufende Zeit" });
    await expect(sw).toHaveAttribute("aria-checked", "true");
    await sw.click();
    const s = await state(page);
    expect(s.buckets.find((b) => b.name === "Bearbeitung Extern")?.stopsTimer).toBe(false);
  });
});

test.describe("Agentur", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Agentur: Inbox Zero aus, kein Erledigt-Haken, Vorschlag „Als abwesend zählen“", async ({ page }) => {
    await open(page, "?seed=agentur#/personal/mail");
    await expect(page.locator(".ml-row").filter({ hasText: "Herbstkampagne Alpenmilch" }).first()).toBeVisible();
    await expect(page.locator(".ml-row .ml-row-check")).toHaveCount(0);
    await palette(page, "Meine Einstellungen");
    await page.getByRole("button", { name: /Arbeitszeit/ }).first().click();
    await expect(row(page, "Zählt als abwesend")).toContainText("„Auszeit“");
    const suggestion = row(page, "Urlaub Ostsee");
    await suggestion.getByRole("button", { name: "Als abwesend zählen" }).click();
    await expect(page.locator(".ob-row").filter({ hasText: "Urlaub Ostsee" })).toHaveCount(0);
    const s = await state(page);
    expect(s.events.find((e) => e.title === "Urlaub Ostsee")?.showAs).toBe("oof");
    // persönlich Inbox Zero an → Zugeordnetes verschwindet aus dem Posteingang
    await page.getByRole("button", { name: /Postfächer/ }).first().click();
    await row(page, "Zugeordnete Mails im Posteingang ausblenden").getByRole("button").click();
    await item(page, /^An$/).click();
    await page.locator(".app-dialog").getByRole("button", { name: "Fertig" }).click();
    await expect(page.locator(".ml-row").filter({ hasText: "Herbstkampagne Alpenmilch" })).toHaveCount(0);
  });

  test("Agentur: Unternehmen zeigt „Keine Pausenprüfung“ und die Kategorie „Auszeit“ gewählt", async ({ page }) => {
    await open(page, "?seed=agentur#/company/projects");
    await palette(page, "Unternehmenseinstellungen");
    await page.getByRole("button", { name: /Arbeitsweise/ }).first().click();
    await expect(row(page, "Pausenregel")).toContainText("Keine Pausenprüfung");
    await expect(page.getByRole("button", { name: "Auszeit" })).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("Mobil", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("Arbeitsweise und Arbeitszeit: nichts läuft seitlich über", async ({ page }) => {
    await open(page, "#/company/projects");
    await palette(page, "Unternehmenseinstellungen");
    await page.getByRole("button", { name: /Arbeitsweise/ }).first().click();
    const overflow = () => page.locator(".ob-content").evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(await overflow()).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    await palette(page, "Meine Einstellungen");
    await page.getByRole("button", { name: /Arbeitszeit/ }).first().click();
    await page.getByRole("radio", { name: "Eigene" }).click();
    expect(await overflow()).toBeLessThanOrEqual(1);
    const day = await page.getByRole("button", { name: "Mo", exact: true }).boundingBox();
    expect(day!.height).toBeGreaterThanOrEqual(40);
  });
});
