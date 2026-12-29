// Handy, Mail offen: Die Meldung nach einem Download kam nur von der Titelleiste, die im Detail fehlt (#447)
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test("Download aus der offenen Mail: Meldung mit Öffnen und Teilen", async ({ page }) => {
  await page.goto("?seed=allgemein#/personal/mail");
  await page.locator(".vl-row.is-m").first().tap();
  await expect(page.locator(".app.is-detail .bw-navbar")).toBeVisible();
  await page.evaluate(async () => {
    const m = await window.__bergworkMod("platform/transfers") as typeof import("../src/platform/transfers");
    m.startTransfer({ name: "Skizze.jpg", kind: "download", total: 3 }).done({ path: "bw-download:1/Skizze.jpg", name: "Skizze.jpg" });
  });
  const meldung = page.locator(".app-toast", { hasText: "Skizze.jpg" });
  await expect(meldung).toBeVisible();
  await expect(meldung.getByRole("button", { name: "Öffnen" })).toBeVisible();
  await expect(meldung.getByRole("button", { name: "Teilen" })).toBeVisible();
  await expect(page.locator(".bw-navbar .titlebar-transfers")).toBeVisible();
});
