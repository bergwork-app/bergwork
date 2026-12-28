// #252 (Rückmeldung 27.11.2026: zugeklappte Ordner links werden nicht gemerkt und klappen wieder auf. Wie im Explorer: was man zuklappt, bleibt zu – nach Neuladen, Projektwechsel,
// Vorschau und Hineingehen in der Liste. Aufgeklappt wird nur beim ausdrücklichen Springen (Pfadleiste, Suche, Link).
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

const row = (page: Page, name: string) => page.locator(".fx-tree-row").filter({ has: page.locator(".fx-tree-label", { hasText: new RegExp(`^${name}$`) }) }).first();

test("zugeklappter Ordner bleibt zu: Neuladen, Projekt wechseln und zurück, Vorschau, Hineingehen in der Liste", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  const parent = row(page, "03_Messung");
  await parent.waitFor();
  // aufklappen, in einen Unterordner gehen (Ort liegt jetzt unter 03_Messung)
  if ((await parent.getAttribute("aria-expanded")) !== "true") await parent.locator(".fx-twisty").click();
  await expect(parent).toHaveAttribute("aria-expanded", "true");
  // erste Zeile direkt darunter (Unterordner)
  const childName = await page.locator(".fx-tree-row").evaluateAll((els) => {
    const i = els.findIndex((e) => e.querySelector(".fx-tree-label")?.textContent?.trim() === "03_Messung");
    return els[i + 1]?.querySelector(".fx-tree-label")?.textContent?.trim() ?? "";
  });
  expect(childName).not.toBe("");
  const child = row(page, childName);
  await child.click();
  await expect(page.locator(".fx-crumb.is-last, .fx-crumb").last()).toContainText(childName);
  // zuklappen
  await parent.locator(".fx-twisty").click();
  await expect(parent).toHaveAttribute("aria-expanded", "false");

  // Neuladen (Ort steht in der Adresse): bleibt zu
  await page.reload();
  await row(page, "03_Messung").waitFor();
  await expect(row(page, "03_Messung")).toHaveAttribute("aria-expanded", "false");

  // anderes Projekt und zurück: bleibt zu
  await page.goto("#/project/p-uferbogen/files");
  await page.locator(".fx-tree-row").nth(3).waitFor();
  await page.goto("#/project/p-sonnenhain/files");
  await row(page, "03_Messung").waitFor();
  await expect(row(page, "03_Messung")).toHaveAttribute("aria-expanded", "false");

  // Vorschau einer Datei in einem anderen Ordner: bleibt zu
  await row(page, "07_Bilder").click();
  const file = page.locator('.fx-item[data-kind="file"]').first();
  await file.waitFor();
  await file.click();
  await page.locator(".fx-peek-pane").waitFor({ timeout: 3_000 }).catch(() => undefined);
  await expect(row(page, "03_Messung")).toHaveAttribute("aria-expanded", "false");

  // in der Liste hineingehen (03_Messung, dann der Unterordner): der Baum klappt nichts von selbst auf
  await row(page, "Neubau Sonnenhain").click();
  await page.locator('.fx-item[data-kind="folder"]').filter({ hasText: "03_Messung" }).first().dblclick();
  await page.locator('.fx-item[data-kind="folder"]').filter({ hasText: childName }).first().dblclick();
  await expect(page.locator(".fx-crumb").last()).toContainText(childName);
  await expect(row(page, "03_Messung")).toHaveAttribute("aria-expanded", "false");

  // ausdrücklich springen (Pfadleiste): jetzt klappt der Weg auf – und Zuklappen gilt danach wieder
  await page.locator(".fx-crumb").filter({ hasText: childName }).last().click();
  await expect(row(page, "03_Messung")).toHaveAttribute("aria-expanded", "true");
  await row(page, "03_Messung").locator(".fx-twisty").click();
  await page.reload();
  await row(page, "03_Messung").waitFor();
  await expect(row(page, "03_Messung")).toHaveAttribute("aria-expanded", "false");
});
