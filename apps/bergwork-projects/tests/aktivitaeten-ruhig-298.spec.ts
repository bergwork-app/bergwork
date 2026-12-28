// #298 (Rückmeldung 03.12.2026, aus der Windows-Abnahme 0.1.65): nach jedem Ziehen einer Mail in den Explorer ging das
// Aktivitäten-Fenster von selbst auf und verdeckte die Mailliste. Wie Browser und Explorer: eine Übertragung zeigt sich
// dezent am Aktivitäten-Knopf (Ring, Zähler); die Liste öffnet nur bei einem Fehler oder auf Klick. Gilt für alle
// Übertragungen (Herunterladen, Anhang, Hochladen, Kopieren, Verschieben, Ziehen in den Explorer).
import { expect, test } from "@playwright/test";

test.setTimeout(90_000);

test("Herunterladen: Knopf erscheint, die Liste bleibt zu; Klick öffnet sie", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx-item[data-kind=folder]", { hasText: "07_Bilder" }).dblclick({ timeout: 60_000 });
  const file = page.locator(".fx-item[data-kind=file]").first();
  const name = (await file.locator(".fx-name").first().textContent())!.trim();
  await file.click({ button: "right" });
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Herunterladen" }).click();
  await download;
  const button = page.locator(".titlebar-transfers");
  await expect(button).toBeVisible();
  await page.waitForTimeout(600);
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".tr-popover")).toHaveCount(0);
  await button.click();
  await expect(page.locator(".tr-row", { hasText: name })).toContainText("Fertig");
});

test("Mehrere Übertragungen (auch Ziehen in den Explorer): Zähler am Knopf, kein Fenster; ein Fehler öffnet die Liste", async ({ page }) => {
  await page.goto("#/personal/mail");
  await expect(page.locator(".titlebar")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(async () => {
    const tr = await window.__bergworkMod("platform/transfers");
    const w = window as unknown as { __tr: unknown[] };
    // Ziehen in den Explorer legt eine Übertragung „download“ an (features/mail/dragOut.ts), Hochladen „upload“
    w.__tr = [tr.startTransfer({ name: "3 .eml", kind: "download" }), tr.startTransfer({ name: "Plan.pdf", kind: "upload", total: 1000 })];
  });
  const button = page.locator(".titlebar-transfers");
  await expect(button).toBeVisible();
  await expect(button.locator(".tr-count")).toHaveText("2");
  await page.waitForTimeout(600);
  await expect(button).toHaveAttribute("aria-expanded", "false");
  // fertig: weiter zu
  await page.evaluate(() => (window as unknown as { __tr: { done(): void }[] }).__tr[0]!.done());
  await page.waitForTimeout(400);
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(button.locator(".tr-count")).toHaveCount(0);
  // Fehler: die Liste öffnet mit dem Grund
  await page.evaluate(() => (window as unknown as { __tr: { fail(e: unknown): void }[] }).__tr[1]!.fail(new Error("Keine Verbindung")));
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".tr-row.is-error", { hasText: "Plan.pdf" })).toBeVisible();
});
