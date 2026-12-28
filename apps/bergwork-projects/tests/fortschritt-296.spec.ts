// #296 (Rückmeldung 03.12.2026: kein Fortschritt zu sehen, auch nicht in den Aktivitäten): Dateien vom
// Feldrechner bzw. aus dem Explorer in einen Projektordner – derselbe Weg wie Dateiauswahl und Einfügen. Während des
// Kopierens läuft der Ring am Aktivitäten-Knopf, danach steht dort der Punkt „neu fertig“ (seit #298 klappt die Liste
// nicht mehr von selbst auf, wie Edge/Explorer); ein Klick zeigt den Eintrag „Nach „Ordner“ kopieren“, der mit „Fertig“
// endet; nie „hochgeladen“, bevor etwas im Ordner liegt.
import { expect, test } from "@playwright/test";

const SHOTS = process.env.SHOTS_296;

test("Hineinkopieren vieler Dateien: Eintrag in den Aktivitäten mit Abschluss", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".view .fx-item[data-kind=folder]", { hasText: "07_Bilder" }).dblclick();
  await page.locator(".view .fx-item[data-kind=file]").first().waitFor();
  const files = Array.from({ length: 25 }, (_, i) => ({ name: `Messung ${String(i + 1).padStart(2, "0")}.dxf`, mimeType: "application/dxf", buffer: Buffer.alloc(40_000 + i, 65) }));
  // Ring während des Kopierens mitschreiben (das Kopieren kann schneller sein als eine Abfrage)
  await page.evaluate(() => {
    const w = window as unknown as { __ring: boolean };
    w.__ring = false;
    const seen = () => void (document.querySelector(".titlebar-transfers.is-running .tr-ring") && (w.__ring = true));
    new MutationObserver(seen).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  });
  await page.locator('.view input[type=file]:not([webkitdirectory])').first().setInputFiles(files);
  const button = page.locator(".titlebar-transfers");
  await expect.poll(() => page.evaluate(() => (window as unknown as { __ring: boolean }).__ring)).toBe(true);
  // fertig: Punkt am Knopf, Liste zu – ohne Klick
  await expect(button.locator(".tr-new")).toBeVisible({ timeout: 30_000 });
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  const row = page.locator(".tr-row", { hasText: "Nach „07_Bilder“ kopieren" });
  await expect(row).toContainText("Fertig");
  await expect(row).toContainText(/Fertig · \d/);
  await expect(page.getByText(/hochgeladen/)).toHaveCount(0);
  await expect(page.locator(".view .fx-item", { hasText: "Messung 25.dxf" })).toBeVisible();
  // markierte Zeilen samt „…“ enden vor dem Vorschaufeld rechts (gleiche Fehlerart wie das Infofeld, #296)
  await expect(page.getByRole("separator", { name: "Vorschau" })).toBeVisible();
  await page.waitForTimeout(300);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/aktivitaeten-hineinkopieren.png` });
  const edge = await page.getByRole("separator", { name: "Vorschau" }).evaluate((el) => el.getBoundingClientRect().left);
  const rights = await page.locator(".view .fx-details .fx-item").evaluateAll((els) => els.map((el) => Math.max(el.getBoundingClientRect().right, ...[...el.querySelectorAll("*")].map((c) => c.getBoundingClientRect().right))));
  expect(Math.max(...rights)).toBeLessThanOrEqual(edge + 1);
});
