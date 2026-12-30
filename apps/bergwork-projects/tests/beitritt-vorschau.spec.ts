import { expect, test } from "@playwright/test";
import { startTenant, stopTenants } from "./buero-tag-lib";

test.afterAll(stopTenants);

for (const mobile of [false, true]) test.describe(mobile ? "Handy" : "Desktop", () => {
  if (mobile) test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("Projekt auf der Verbindungsseite auswählen und nach dem Beitritt öffnen", async ({ page }) => {
    test.setTimeout(150_000);
    const mock = await startTenant();
    const user = mock.users.at(-1)!;
    // Das erste Postfach kommt nach den Projektordnern. Bis zum Klick bleibt der Abgleich dort stehen.
    let weiter!: () => void;
    const halt = new Promise<void>((ok) => { weiter = ok; });
    await page.route(/\/mailFolders\?/, async (route) => {
      await halt;
      await route.continue();
    });
    let id: string | null;
    try {
      await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock.url)}&graphUser=${encodeURIComponent(user)}`);
      await page.getByRole("button", { name: "Los geht’s" }).click();
      await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
      const zeile = page.locator("[data-vorschau]").first();
      await zeile.waitFor({ timeout: 60_000 });
      await expect.soft(page.locator(".app, .sidebar, .pv-table")).toHaveCount(0, { timeout: 1000 });
      await expect.soft(page.locator(".welcome [data-vorschau]").first()).toBeVisible({ timeout: 1000 });
      id = await zeile.getAttribute("data-vorschau");
      expect(id).toBeTruthy();
      await zeile.click();
      await expect(zeile).toHaveAttribute("aria-busy", "true");
      expect(page.url()).not.toContain(id!);
    } finally {
      weiter();
    }
    const beitritt = page.locator(".fr-root");
    await expect(beitritt.getByRole("heading", { name: /Du trittst .* bei|berg:work für / }).first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator("[data-vorschau]")).toHaveCount(0);
    for (let i = 0; i < 3; i++) await beitritt.locator(".fr-next").click();
    await beitritt.getByRole("button", { name: "Ohne Rundgang loslegen" }).click();
    await expect(beitritt).toHaveCount(0);
    await expect(page).toHaveURL((url) => url.hash.startsWith("#/project/" + id + "/"));
  });
});
