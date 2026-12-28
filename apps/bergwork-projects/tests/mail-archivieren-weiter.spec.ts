// Rückmeldung 22.11.2026 (alle Punkte umsetzen, Nice-to-have #1): nach Archivieren – Taste E oder Knopf in der
// Leseleiste – öffnet sich die nächste Unterhaltung, wie schon bei Entf (Outlook, Gmail, Superhuman).
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const rows = (page: Page) => page.locator(".ml-list [data-conv], .ml-row[data-conv]");
const selected = (page: Page) => page.locator("[data-conv].is-selected").first();
const ids = async (page: Page) => (await rows(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-conv")))).filter((x, i, a) => x && a.indexOf(x) === i) as string[];

async function openFirst(page: Page) {
  await page.goto("#/personal/mail");
  await rows(page).first().waitFor();
  const list = await ids(page);
  expect(list.length).toBeGreaterThan(3);
  await rows(page).first().click();
  await expect(selected(page)).toHaveAttribute("data-conv", list[0]!);
  return list;
}

test("Taste E archiviert und öffnet die nächste Unterhaltung", { tag: "@critical" }, async ({ page }) => {
  const list = await openFirst(page);
  await page.keyboard.press("e");
  await expect(selected(page)).toHaveAttribute("data-conv", list[1]!);
  await expect(page.locator(`[data-conv="${list[0]}"]`)).toHaveCount(0);
  await expect(page.locator(".ml-reader-title")).toBeVisible();
  // noch einmal: wieder die nächste
  await page.keyboard.press("e");
  await expect(selected(page)).toHaveAttribute("data-conv", list[2]!);
});

test("Knopf „Archivieren“ in der Leseleiste öffnet die nächste Unterhaltung, „Löschen“ ebenso", async ({ page }) => {
  const list = await openFirst(page);
  await page.locator(".ml-reader-bar").getByRole("button", { name: "Archivieren", exact: true }).click();
  await expect(selected(page)).toHaveAttribute("data-conv", list[1]!);
  await page.locator(".ml-reader-bar").getByRole("button", { name: "Löschen", exact: true }).click();
  await expect(selected(page)).toHaveAttribute("data-conv", list[2]!);
});

test("letzte Unterhaltung archivieren öffnet die vorige", async ({ page }) => {
  const list = await openFirst(page);
  await rows(page).filter({ has: page.locator("*") }).last().click();
  const last = list.at(-1)!;
  await expect(selected(page)).toHaveAttribute("data-conv", last);
  await page.keyboard.press("e");
  await expect(selected(page)).toHaveAttribute("data-conv", list.at(-2)!);
});
