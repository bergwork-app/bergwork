// Rückmeldung 22.11.2026 (ebenfalls umsetzen, Nice-to-have M5): Chat-Kanalliste mit „Ungelesen“ und „Meine Projekte“
// (gemerkt), Ungelesene stehen in jedem Abschnitt oben (Teams, Slack). Der geöffnete Kanal bleibt an seinem Platz.
// Die Logik der Liste: src/features/chat/listFilter.test.ts.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

const toggle = (page: Page, name: string) => page.locator(".cht-list-filters").getByRole("button", { name, exact: true });
const sections = (page: Page) => page.locator(".cht-list-body .cht-section:not(:has(.cht-section))");

/** je Abschnitt: [ungelesen?, ausgewählt?] in Listenreihenfolge */
async function order(page: Page) {
  return sections(page).evaluateAll((els) => els.map((el) => [...el.querySelectorAll(".cht-row")].map((r) => [r.classList.contains("is-unread"), r.classList.contains("is-selected")] as const)));
}

test("Ungelesene oben; „Ungelesen“ zeigt nur sie und bleibt nach dem Neuladen an", { tag: "@critical" }, async ({ page }) => {
  await page.goto("#/personal/chat");
  await page.locator(".cht-row").first().waitFor();
  const before = await order(page);
  expect(before.flat().some(([u]) => u)).toBe(true);
  // kein ungelesener Kanal unter einem gelesenen (der geöffnete zählt nicht)
  for (const rows of before) {
    const rest = rows.filter(([, sel]) => !sel).map(([u]) => u);
    expect(rest).toEqual([...rest].sort((a, b) => Number(b) - Number(a)));
  }
  const total = await page.locator(".cht-row").count();

  await toggle(page, "Ungelesen").click();
  await expect(toggle(page, "Ungelesen")).toHaveAttribute("aria-pressed", "true");
  const shown = await order(page);
  expect(shown.flat().length).toBeLessThan(total);
  for (const rows of shown) for (const [u, sel] of rows) expect(u || sel).toBe(true);

  // gemerkt
  await page.reload();
  await page.locator(".cht-list-filters").waitFor();
  await expect(toggle(page, "Ungelesen")).toHaveAttribute("aria-pressed", "true");
  await toggle(page, "Ungelesen").click();
  await expect(page.locator(".cht-row")).toHaveCount(total);
});

test("geöffneter ungelesener Kanal springt nicht weg, wenn er gelesen ist", async ({ page }) => {
  await page.goto("#/personal/chat");
  await toggle(page, "Ungelesen").click();
  const unread = page.locator(".cht-row.is-unread:not(.is-selected)").first();
  const title = (await unread.locator(".cht-row-title").textContent())!;
  await unread.locator(".cht-row-btn").click();
  const row = page.locator(".cht-row.is-selected");
  await expect(row.locator(".cht-row-title")).toHaveText(title);
  // gelesen (kein Fettdruck mehr), aber noch da
  await expect(row).not.toHaveClass(/is-unread/);
  await expect(page.locator(".cht-row", { hasText: title })).toHaveCount(1);
  await toggle(page, "Ungelesen").click();
});

test("„Meine Projekte“ (wie „Meine“ in der Projektleiste) ist gemerkt; eigene Projektkanäle bleiben", async ({ page }) => {
  // in den Beispieldaten hat Alex in jedem Projekt Arbeit: die Liste bleibt gleich (Ausblenden: listFilter.test.ts)
  await page.goto("#/personal/chat");
  await page.locator(".cht-row").first().waitFor();
  const channels = page.locator(".cht-section.is-team .cht-row");
  const all = await channels.count();
  await toggle(page, "Meine Projekte").click();
  await expect(toggle(page, "Meine Projekte")).toHaveAttribute("aria-pressed", "true");
  await expect(channels).toHaveCount(all);
  await page.reload();
  await page.locator(".cht-list-filters").waitFor();
  await expect(toggle(page, "Meine Projekte")).toHaveAttribute("aria-pressed", "true");
  await toggle(page, "Meine Projekte").click();
  await expect(toggle(page, "Meine Projekte")).toHaveAttribute("aria-pressed", "false");
});
