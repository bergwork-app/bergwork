// Übertragungen sichtbar (Rückmeldung 20.11.: beim Herunterladen ist nirgends zu sehen, wie weit die Datei ist):
// Herunterladen über das Kontextmenü → Symbol oben erscheint, Klick zeigt die Liste, Eintrag „Fertig“; die Seite bleibt
// bedienbar (Regression: nachgeladene Liste hing beim ersten Start in einer Endlosschleife).
import { expect, test } from "@playwright/test";

test("Herunterladen erscheint in der Übertragungsliste oben", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  // ruhig = kein Ring (der Knopf darf nach Hintergrundarbeit noch stehen, #217)
  await expect(page.locator(".titlebar-transfers .tr-ring")).toHaveCount(0);
  await page.locator(".fx-item[data-kind=folder]", { hasText: "07_Bilder" }).dblclick();
  const file = page.locator(".fx-item[data-kind=file]").first();
  const name = (await file.locator(".fx-name").first().textContent())!.trim();
  await file.click({ button: "right" });
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Herunterladen" }).click();
  expect((await download).suggestedFilename()).toBe(name);
  const button = page.locator(".titlebar-transfers");
  await expect(button).toBeVisible();
  // #298: die Liste klappt nicht mehr von selbst auf (nur bei Fehler, tests/aktivitaeten-ruhig-298.spec.ts) – öffnen
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  // Ebene unter Dialogen: ein später geöffneter Dialog (z. B. Anhang-Vorschau) liegt über der Liste (Abnahme 0.1.15)
  const layers = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.className = "app-dialog-backdrop";
    probe.style.display = "none";
    document.body.append(probe);
    const dialog = Number(getComputedStyle(probe).zIndex);
    probe.remove();
    return { list: Number(getComputedStyle(document.querySelector(".tr-popover")!).zIndex), dialog };
  });
  expect(layers.list).toBeLessThan(layers.dialog);
  const row = page.locator(".tr-row", { hasText: name });
  await expect(row).toContainText("Fertig");
  await expect(row).toContainText("Vom Browser gespeichert");
  // Seite bleibt bedienbar: Liste schließen, Ordner wechseln, Liste wieder öffnen und leeren
  await page.keyboard.press("Escape");
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Zurück" }).first().click().catch(() => undefined);
  await button.click();
  await page.locator(".tr-panel").getByRole("button", { name: "Liste leeren" }).click();
  await expect(page.locator(".titlebar-transfers")).toHaveCount(0);
});
