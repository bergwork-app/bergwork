// #301 (Rückmeldung 03.12.2026: Mailadressen aus einem Entwurf lassen sich weder zu den Kontakten ziehen noch kopieren; 30.11.: markierter Text muss sich überall kopieren lassen): Empfänger-Chips
// im Entwurf wie in Outlook –
//   - Chip anklicken (Umschalt/Strg für mehrere), Strg C: `Name <adresse>`, mehrere durch „; “
//   - Strg X / Strg V zwischen den Feldern; eingefügter Text wird wieder zu Chips
//   - Rechtsklick: „Adresse kopieren“ und „Zu Kontakten hinzufügen“ (legt an bzw. öffnet den Kontakt vorausgefüllt)
//   - Ziehen auf den Reiter Kontakte legt den Kontakt an; Ziehen zwischen An und Cc verschiebt; nach außen `text/plain`
//   - gelesene Mail: Empfänger mit Rechtsklick kopieren und zu Kontakten
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
import { KEY } from "./links-helfer";

test.beforeEach(klassischVorab);
test.use({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
test.describe.configure({ timeout: 120_000 });
test.beforeEach(({ page }) => page.setDefaultTimeout(45_000));

const ERIKA = "Erika Mustermann <erika.mustermann@example.org>";
const MAX = "Max Beispiel <max.beispiel@example.org>";

const composer = (page: Page) => page.locator("[data-composer]").first();
const field = (page: Page, label: string) => composer(page).locator(`.ml-field:has(input[aria-label="${label}"])`);
const chips = (page: Page, label: string) => field(page, label).locator(".ml-chip");
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

async function newMailWith(page: Page, text: string) {
  await page.goto("#/personal/mail");
  await page.locator(".tabbar").waitFor();
  await page.getByRole("button", { name: "Neu", exact: true }).first().click();
  const to = composer(page).getByRole("textbox", { name: "An", exact: true });
  await expect(to).toBeFocused();
  await to.evaluate((el, t) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", t);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
  await expect(chips(page, "An")).toHaveCount(text.split(";").length);
}

async function showCc(page: Page) {
  await composer(page).getByRole("button", { name: "Cc/Bcc" }).click();
  await expect(field(page, "Cc")).toBeVisible();
}

const contactEmails = (page: Page) =>
  page.evaluate((k) => {
    const raw = JSON.parse(localStorage.getItem(k) ?? "null");
    const s = raw?.state ?? raw;
    return (s?.contacts ?? []).flatMap((c: { emails: string[] }) => c.emails.map((e) => e.toLowerCase()));
  }, KEY);

test("Chip anklicken, Strg C: „Name <adresse>“; zwei Chips mit „; “", async ({ page }) => {
  await newMailWith(page, `${ERIKA}; ${MAX}`);
  await chips(page, "An").first().click();
  await page.keyboard.press("Control+c");
  await expect.poll(() => clipboard(page)).toBe(ERIKA);
  await chips(page, "An").nth(1).click({ modifiers: ["Shift"] });
  await page.keyboard.press("Control+c");
  await expect.poll(() => clipboard(page)).toBe(`${ERIKA}; ${MAX}`);
});

test("Strg X im An-Feld, Strg V im Cc-Feld: der Empfänger wandert", async ({ page }) => {
  await newMailWith(page, `${ERIKA}; ${MAX}`);
  await showCc(page);
  await chips(page, "An").first().click();
  await page.keyboard.press("Control+x");
  await expect(chips(page, "An")).toHaveCount(1);
  await expect.poll(() => clipboard(page)).toBe(ERIKA);
  await field(page, "Cc").locator("input").click();
  await page.keyboard.press("Control+v");
  await expect(chips(page, "Cc")).toHaveCount(1);
  await expect(chips(page, "Cc").first()).toHaveAttribute("data-tip", "erika.mustermann@example.org");
});

test("Rechtsklick auf einen Chip: Adresse kopieren und Zu Kontakten hinzufügen (legt an und öffnet)", async ({ page }) => {
  await newMailWith(page, ERIKA);
  await chips(page, "An").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Adresse kopieren" }).click();
  await expect.poll(() => clipboard(page)).toBe(ERIKA);
  await chips(page, "An").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Zu Kontakten hinzufügen" }).click();
  await expect.poll(() => contactEmails(page)).toContain("erika.mustermann@example.org");
  await expect(page).toHaveURL(/\/contacts\?item=/);
  await expect(page.getByText("Erika Mustermann").first()).toBeVisible();
});

test("Chip auf den Reiter Kontakte ziehen legt den Kontakt an", async ({ page }) => {
  await newMailWith(page, MAX);
  const before = await contactEmails(page);
  expect(before).not.toContain("max.beispiel@example.org");
  await chips(page, "An").first().dragTo(page.locator(".tabs").getByRole("tab", { name: "Kontakte", exact: true }));
  await expect.poll(() => contactEmails(page)).toContain("max.beispiel@example.org");
});

test("Chip von An nach Cc ziehen verschiebt; nach außen geht `Name <adresse>` als Text", async ({ page }) => {
  await newMailWith(page, `${ERIKA}; ${MAX}`);
  const out = await chips(page, "An").first().evaluate((el) => {
    const dt = new DataTransfer();
    el.dispatchEvent(new DragEvent("dragstart", { dataTransfer: dt, bubbles: true, cancelable: true }));
    el.dispatchEvent(new DragEvent("dragend", { dataTransfer: dt, bubbles: true }));
    return dt.getData("text/plain");
  });
  expect(out).toBe(ERIKA);
  await showCc(page);
  await chips(page, "An").nth(1).dragTo(field(page, "Cc"));
  await expect(chips(page, "Cc")).toHaveCount(1);
  await expect(chips(page, "Cc").first()).toHaveAttribute("data-tip", "max.beispiel@example.org");
  await expect(chips(page, "An")).toHaveCount(1);
});

test("Gelesene Mail: Rechtsklick auf den Absender – Adresse kopieren und Zu Kontakten hinzufügen oben, darunter das Menü der Nachricht", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".ml-row").first().click();
  const from = page.locator("[data-address]").first();
  await expect(from).toBeVisible();
  const address = (await from.getAttribute("data-address"))!;
  await from.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Zu Kontakten hinzufügen" })).toBeVisible();
  await expect(page.getByRole("menuitem").first()).toHaveText(/Adresse kopieren/);
  // die Einträge der Nachricht bleiben (#286)
  await expect(page.getByRole("menuitem", { name: /^Antworten/ })).toBeVisible();
  await page.getByRole("menuitem", { name: "Adresse kopieren" }).click();
  await expect.poll(() => clipboard(page)).toContain(`<${address}>`);
});
