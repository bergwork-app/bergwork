// Rückmeldung 20.11.2026: Tooltips für lange, abgeschnittene Begriffe – zentral im Tooltip-Host
// (shell/Overlays.tsx clippedText): jeder abgeschnittene Text zeigt beim Überfahren den ganzen Text.
import { expect, test } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1280, height: 800 } });

const LONG = "Neubau Wohn- und Geschäftshaus mit Tiefgarage Sonnenhain Bauabschnitt 3 – Lageplan und Absteckung";

test("abgeschnittener Text (Ellipse) zeigt den ganzen Text als Tooltip", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  await page.evaluate((text) => {
    const row = document.createElement("div");
    row.id = "probe";
    row.style.cssText = "position:fixed;left:300px;top:300px;width:160px;z-index:5000;background:#fff";
    row.innerHTML = `<span class="app-ellipsis" style="display:block">${text}</span>`;
    document.body.append(row);
  }, LONG);
  await page.locator("#probe span").hover();
  await expect(page.locator(".app-tooltip")).toHaveText(LONG);
});

test("nicht abgeschnittener Text: kein Tooltip", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  await page.evaluate(() => {
    const row = document.createElement("div");
    row.id = "probe";
    row.style.cssText = "position:fixed;left:300px;top:300px;width:400px;z-index:5000;background:#fff";
    row.innerHTML = `<span class="app-ellipsis" style="display:block">Kurz</span>`;
    document.body.append(row);
  });
  await page.locator("#probe span").hover();
  await page.waitForTimeout(800);
  await expect(page.locator(".app-tooltip")).toHaveCount(0);
});

test("Menüeintrag mit langem Namen (data-tip-overflow der Schliff-Bibliothek)", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  // Projekt mit langem Namen: Rechtsklick öffnet das Projektmenü, „In Teams-Kanal öffnen“ usw. – hier das Kontomenü-Muster
  await page.evaluate((text) => {
    const span = document.createElement("span");
    span.id = "probe";
    span.setAttribute("data-tip-overflow", "");
    span.style.cssText = "position:fixed;left:300px;top:300px;width:120px;overflow:hidden;white-space:nowrap;display:block;z-index:5000;background:#fff";
    span.textContent = text;
    document.body.append(span);
  }, LONG);
  await page.locator("#probe").hover();
  await expect(page.locator(".app-tooltip")).toHaveText(LONG);
});

test("unten abgeschnittener Titel (Kalender-Kästchen, data-tip-overflow) zeigt den ganzen Text", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  await page.evaluate((text) => {
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;left:300px;top:300px;width:140px;height:34px;overflow:hidden;z-index:5000;background:#fff";
    box.innerHTML = `<span id="probe" data-tip-overflow style="display:block">${text}</span>`;
    document.body.append(box);
  }, LONG);
  // sichtbarer Teil oben links (die Mitte liegt im abgeschnittenen Bereich)
  await page.locator("#probe").hover({ position: { x: 10, y: 8 }, force: true });
  await expect(page.locator(".app-tooltip")).toHaveText(LONG);
});

test("Tastatur: Fokus per Tab zeigt den Tooltip eines Symbol-Knopfs", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  const btn = page.locator(".titlebar").getByRole("button", { name: "Rückgängig" });
  await btn.evaluate((el) => (el as HTMLButtonElement).removeAttribute("disabled"));
  // Fokus per Tastatur (focus-visible): vorher etwas anderes fokussieren und mit Tab weiter
  await page.locator(".titlebar-search").focus();
  await page.keyboard.press("Tab");
  await expect(page.locator(".app-tooltip")).toBeVisible();
  // Klick-Fokus zeigt nichts zusätzlich
  await page.mouse.click(5, 400);
  await expect(page.locator(".app-tooltip")).toHaveCount(0);
});

test("Reiter-Zahl zeigt, was sie zählt (#275: Karte mit den Einträgen statt Text)", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/mail");
  const count = page.locator(".tab-count").first();
  await count.waitFor();
  await count.hover();
  await expect(page.locator(".cc-card")).toBeVisible();
  await expect(page.locator(".cc-card")).toHaveAttribute("data-total", (await count.textContent()) ?? "");
  await expect(page.locator(".app-tooltip")).toHaveCount(0);
});
