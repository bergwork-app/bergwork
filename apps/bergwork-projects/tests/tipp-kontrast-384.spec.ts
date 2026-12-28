// #384 (Emulator 0.1.97, dunkel): Auf der Tipp-Karte stand der Hauptknopf „Verstanden“ weiß auf der hellgrauen Karte –
// Tinte färbt Hauptknöpfe mit der App-Schrift, die Karte hat aber die umgekehrte Fläche. Hier: in Hell und Dunkel
// erreicht jede Schrift auf der Tipp-Karte mindestens 4,5 : 1 gegen die Karte.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

async function freshWithTips(page: Page) {
  await page.goto("?seed=neu");
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible();
  await page.getByRole("button", { name: "Später einrichten" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  await page.locator(".tour-offer").getByRole("button", { name: "Später" }).click();
  await expect(page.locator(".tour-offer")).toHaveCount(0);
}

/** Kontrast (WCAG) von Schrift gegen die Kartenfläche für jedes Bedienelement mit Text auf der Karte */
async function contrasts(page: Page): Promise<{ text: string; ratio: number }[]> {
  return page.evaluate(() => {
    const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 4).map(Number);
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
    };
    const card = document.querySelector<HTMLElement>(".tip-card")!;
    const bg = rgb(getComputedStyle(card).backgroundColor);
    return [...card.querySelectorAll<HTMLElement>("button, a")]
      .filter((el) => (el.textContent ?? "").trim())
      .map((el) => {
        const own = rgb(getComputedStyle(el).backgroundColor);
        // eigene Fläche nur, wenn sie deckt; sonst gilt die Karte
        const back = own.length === 4 && own[3]! < 0.5 ? bg : own.length >= 3 && (own.length === 3 || own[3]! >= 0.5) ? own : bg;
        const fg = rgb(getComputedStyle(el).color);
        const [a, b] = [lum(fg), lum(back)].sort((x, y) => y - x);
        return { text: (el.textContent ?? "").trim(), ratio: Math.round(((a! + 0.05) / (b! + 0.05)) * 10) / 10 };
      });
  });
}

test("#384: Tipp-Karte – „Verstanden“ und „Keine Tipps mehr“ in Hell und Dunkel lesbar (≥ 4,5 : 1)", async ({ page }) => {
  await freshWithTips(page);
  await page.goto(`${page.url().split("#")[0]}#/personal/calendar`);
  const tip = page.locator(".tip-card");
  await expect(tip).toBeVisible({ timeout: 15_000 });
  await expect(tip.getByRole("button", { name: "Verstanden" })).toBeVisible();
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.classList.toggle("hc-theme-light", !d);
      document.documentElement.classList.toggle("hc-theme-dark", d);
    }, dark);
    await page.waitForTimeout(150);
    const low = (await contrasts(page)).filter((c) => c.ratio < 4.5);
    expect(low, dark ? "dunkel" : "hell").toEqual([]);
  }
});
