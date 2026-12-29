// Rückmeldung 22.11.2026: jede Automation bekommt eine kurze Beschreibung, was sie tut – in der echten Oberfläche: ⚡ Automationen → „Alle Automationen …“ → „Mailanhänge ablegen“ →
// Abschnitt „Beschreibung“ aufklappen (gerenderte README); im Editor eigener Reiter „Beschreibung“; in der Vorlage der
// Info-Knopf neben der Automation. Die Liste zeigt weiter nur die Ein-Satz-Beschreibung.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

const KEY = "bergwork-projects:v3";
const SHOTS = process.env.README_SHOTS;

async function hasAttachments(page: Page): Promise<boolean> {
  await page.waitForFunction((k) => !!localStorage.getItem(k), KEY);
  return page.evaluate((k) => {
    const raw = JSON.parse(localStorage.getItem(k)!);
    const s = raw.state ?? raw;
    return !!s.setup?.automations?.some((a: { id: string }) => a.id === "bergwork.mail-attachments");
  }, KEY);
}

async function openAttachments(page: Page) {
  await page.goto("#/personal/mail");
  await page.locator(".tabbar").waitFor();
  // die mitgelieferte Automation übernimmt die Anhang-Regel kurz nach dem Start
  await expect.poll(() => hasAttachments(page), { timeout: 30_000 }).toBe(true);
  await page.getByRole("button", { name: "Automationen", exact: true }).first().click();
  await page.getByRole("button", { name: "Alle Automationen …" }).click();
  await page.locator(".auto-row-main").filter({ hasText: "Mailanhänge ablegen" }).click();
}

test.use({ viewport: { width: 1440, height: 900 } });

test("Automationen-Fenster: „Beschreibung“ aufklappen zeigt die README gerendert, die Liste nur den einen Satz", async ({ page }) => {
  test.setTimeout(90_000);
  await openAttachments(page);
  const row = page.locator(".auto-row").filter({ hasText: "Mailanhänge ablegen" });
  await expect(row).not.toContainText("Wann sie läuft");

  const section = page.locator("details.auto-readme");
  await expect(section).toHaveCount(1);
  await expect(section.locator(".auto-readme-body")).toHaveCount(0);
  await section.locator("summary", { hasText: "Beschreibung" }).click();
  const body = section.locator(".auto-readme-body");
  await expect(body.locator("h3", { hasText: "Wann sie läuft" })).toBeVisible();
  await expect(body.locator("h3", { hasText: "Was sie nicht tut" })).toBeVisible();
  await expect(body.locator("strong", { hasText: "Mail selbst als .eml mitablegen" })).toBeVisible();
  // Vorgabe seit 1.2.0: Muster `*Eingang*` (die README nannte bis 0.1.34 noch die Rolle `{Eingang}`)
  await expect(body.locator("code", { hasText: "*Eingang*/{Datum} - {Absender}" })).toBeVisible();
  // #195: gesendete Mails gehören dazu
  await expect(body).toContainText("Gesendete Elemente");
  if (SHOTS) await page.locator(".auto-dialog").screenshot({ path: `${SHOTS}/readme-dialog.png` });
});

test("Editor: Reiter „Beschreibung“ – geänderte README gespeichert und gerendert, Freigabe bleibt, Skripte werden entfernt", async ({ page }) => {
  test.setTimeout(90_000);
  await openAttachments(page);
  await page.getByRole("button", { name: "Code bearbeiten" }).click();
  await page.getByRole("radio").filter({ hasText: "Beschreibung" }).click();
  const area = page.getByRole("textbox", { name: "Beschreibung" });
  await expect(area).toHaveValue(/### Wann sie läuft/);
  await area.fill("## Bei uns\n\nPläne landen in `{Eingang}`.\n\n<script>window.__pwned = 1</script><img src=x onerror=\"window.__pwned = 2\">");
  await page.getByRole("button", { name: "Speichern und freigeben" }).click();
  await expect(page.getByRole("button", { name: "Code bearbeiten" })).toBeVisible();
  await expect(page.locator(".auto-notice")).toHaveCount(0);

  await page.locator("details.auto-readme summary").click();
  const body = page.locator(".auto-readme-body");
  await expect(body.locator("h2", { hasText: "Bei uns" })).toBeVisible();
  await expect(body.locator("script")).toHaveCount(0);
  await expect(body.locator("img[onerror]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
});

test("Vorlage: Info-Knopf neben der Automation zeigt die README im Popover", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("#/personal/mail");
  await page.locator(".tabbar").waitFor();
  await expect.poll(() => hasAttachments(page), { timeout: 30_000 }).toBe(true);
  await page.goto("#/company/templates?item=tpl-verm");
  const info = page.getByRole("button", { name: "Beschreibung von „Mailanhänge ablegen“" });
  await info.scrollIntoViewIfNeeded();
  await info.click();
  const pop = page.getByRole("dialog", { name: "Beschreibung von „Mailanhänge ablegen“" });
  await expect(pop.locator("h3", { hasText: "Gilt für" })).toBeVisible();
  await expect(pop).toContainText("„Wieder erben“");
  // Popover bleibt im Fenster
  const box = (await pop.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(900);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/readme-template.png` });
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
});
