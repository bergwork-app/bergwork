// #410 (Webseiten-Aufnahme 23.12.2026): „Abrechenbar“ in der Auswertung war angehakt nur ein volles Kästchen. Die
// Tinte-Regel für eingeschaltete Knöpfe färbte den Haken wie die Fläche dahinter, in jedem Kästchen der App. Hier: in
// Hell und Dunkel hebt sich der Haken mit mindestens 4,5 : 1 von seiner Fläche ab.
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

test("#410: Haken im angekreuzten Kästchen ist in Hell und Dunkel zu sehen", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/insights");
  const box = page.locator(".ins-budget-props").getByRole("checkbox");
  await expect(box).toHaveAttribute("aria-checked", "true", { timeout: 15_000 });
  await expect(box.locator("svg")).toHaveCount(1);
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.classList.toggle("hc-theme-light", !d);
      document.documentElement.classList.toggle("hc-theme-dark", d);
    }, dark);
    // Farbe wechselt mit kurzem Übergang: warten, bis sie steht
    await expect
      .poll(
        () =>
          box.evaluate((el) => {
            const lum = (c: string) => {
              const [r, g, b] = (c.match(/[\d.]+/g) ?? []).map(Number).map((v) => {
                const s = v / 255;
                return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
              });
              return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
            };
            const [a, b] = [lum(getComputedStyle(el.querySelector("svg")!).color), lum(getComputedStyle(el).backgroundColor)].sort((x, y) => y - x);
            return (a! + 0.05) / (b! + 0.05);
          }),
        { message: dark ? "dunkel" : "hell" },
      )
      .toBeGreaterThan(4.5);
  }
});
