// #413: In sehr großen Ordnern (Datei-Index) holt das Drücken eine frische Zeile in den Zustand – sie bekommt dabei ihre
// echte ID. Bis dahin baute React die Zeile neu auf, und ein Klick wie von Hand (Drücken, gut 100 ms halten, Loslassen)
// ging ins Leere. Hier: Klick, Doppelklick, Rechtsklick, Ziehen und Finger auf frischen Zeilen, dazu Suchtreffer.
import { expect, test, type Page } from "@playwright/test";

const ordner = async (page: Page) => {
  test.setTimeout(180_000);
  await page.goto("?seed=gross#/project/p-g299/files");
  await page.locator(".fx-item").first().waitFor({ timeout: 150_000 });
  await page.locator('.fx-item[data-kind="folder"]', { hasText: "Punktwolke Export" }).first().dblclick();
  // geladene, noch nicht angefasste Zeilen (Vorschau aus dem Index)
  await page.locator('.fx-item[data-id^="@ix:"]').nth(12).waitFor({ timeout: 60_000 });
};

const gewaehlt = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.fx-item[aria-selected="true"] .fx-name')].map((e) => e.textContent));

/** frische Zeile `n` der Liste: noch Vorschau aus dem Index; Name und Mitte */
async function frisch(page: Page, n: number) {
  const zeile = page.locator(".fx-body .fx-item").nth(n);
  await expect(zeile).toHaveAttribute("data-id", /^@ix:/);
  const name = (await zeile.locator(".fx-name").textContent())!;
  const b = (await zeile.boundingBox())!;
  return { zeile, name, x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** wie von Hand: drücken, `ms` halten, loslassen */
async function druck(page: Page, p: { x: number; y: number }, ms = 150, button: "left" | "right" = "left", clickCount = 1) {
  await page.mouse.move(p.x, p.y);
  await page.mouse.down({ button, clickCount });
  await page.waitForTimeout(ms);
  await page.mouse.up({ button, clickCount });
}

test("frische Zeile im Index-Ordner: Drücken, 150 ms halten, Loslassen wählt sie aus", async ({ page }) => {
  await ordner(page);
  for (const n of [3, 7, 11]) {
    const z = await frisch(page, n);
    await druck(page, z);
    await expect.poll(() => gewaehlt(page), { message: `Zeile ${n}` }).toEqual([z.name]);
  }
});

test("Klick, Häkchen, Umschalt-Klick: der Bereich beginnt beim Häkchen, nicht beim ersten Klick", async ({ page }) => {
  await ordner(page);
  const namen = async (von: number, bis: number) => {
    const out: string[] = [];
    for (let i = von; i <= bis; i++) out.push((await page.locator(".fx-body .fx-item").nth(i).locator(".fx-name").textContent())!);
    return out;
  };
  const erwartet = await namen(6, 12);
  const z = await frisch(page, 2);
  await druck(page, z);
  await expect.poll(() => gewaehlt(page)).toEqual([z.name]);
  const haken = page.locator(".fx-body .fx-item").nth(6).locator(".fx-check [role=checkbox]");
  const hb = (await haken.boundingBox())!;
  await druck(page, { x: hb.x + hb.width / 2, y: hb.y + hb.height / 2 });
  await expect.poll(() => gewaehlt(page)).toEqual([z.name, erwartet[0]]);
  const ziel = await frisch(page, 12);
  await page.keyboard.down("Shift");
  await druck(page, ziel);
  await page.keyboard.up("Shift");
  await expect.poll(() => gewaehlt(page)).toEqual(erwartet);
});

test("frische Zeile: Doppelklick wie von Hand öffnet sie (steht danach unter „Zuletzt verwendet“)", async ({ page }) => {
  await ordner(page);
  const z = await frisch(page, 5);
  await druck(page, z, 90);
  await page.waitForTimeout(60);
  await druck(page, z, 90, "left", 2);
  await expect.poll(() => gewaehlt(page)).toEqual([z.name]);
  await page.getByText("Zuletzt verwendet", { exact: true }).first().click();
  await expect(page.locator(".fx-body .fx-item", { hasText: z.name })).toBeVisible();
});

test("frische Zeile: Rechtsklick wie von Hand wählt sie und öffnet ihr Menü", async ({ page }) => {
  await ordner(page);
  const z = await frisch(page, 4);
  await druck(page, z, 150, "right");
  await expect(page.getByRole("menuitem", { name: /^Umbenennen/ })).toBeVisible();
  await expect.poll(() => gewaehlt(page)).toEqual([z.name]);
});

test("frische Zeile: Ziehen ab der ersten Bewegung verschiebt sie in einen Ordner im Baum", async ({ page }) => {
  await ordner(page);
  const z = await frisch(page, 6);
  const ziel = page.locator(".fx-tree-row", { hasText: "11_Dokumente" }).first();
  const t = (await ziel.boundingBox())!;
  await page.mouse.move(z.x, z.y);
  await page.mouse.down();
  // kurz wie von Hand, dann gleich los
  await page.waitForTimeout(40);
  for (let i = 1; i <= 12; i++) await page.mouse.move(z.x + ((t.x + 40 - z.x) * i) / 12, z.y + ((t.y + t.height / 2 - z.y) * i) / 12);
  await page.waitForTimeout(150);
  await page.mouse.up();
  await expect(page.locator(".fx-body .fx-item", { hasText: z.name })).toHaveCount(0, { timeout: 15_000 });
  await ziel.click();
  await expect(page.locator(".fx-body .fx-item", { hasText: z.name })).toBeVisible({ timeout: 15_000 });
});

test("Suchtreffer aus dem Index: Klick wie von Hand wählt den Treffer", async ({ page }) => {
  await ordner(page);
  const name = (await page.locator(".fx-body .fx-item").nth(8).locator(".fx-name").textContent())!;
  await page.getByPlaceholder(/durchsuchen/).fill(name.replace(/\.[^.]+$/, ""));
  const treffer = page.locator(".fx-body .fx-item", { hasText: name }).first();
  await expect(treffer).toBeVisible({ timeout: 15_000 });
  const b = (await treffer.boundingBox())!;
  await druck(page, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
  await expect.poll(() => gewaehlt(page)).toEqual([name]);
});

test.describe("Handy", () => {
  // Android hat keinen einklappenden Seitentitel. Der Index kommt für diesen Test von der simulierten Platte.
  test.use({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
    userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
  });

  test("frische Zeile: Antippen öffnet sie", async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto("?seed=gross#/project/p-g299/files");
    await page.locator(".fx-item").first().waitFor({ timeout: 150_000 });
    await expect(page.locator("html")).toHaveAttribute("data-os", "android");
    await page.locator('.fx-item[data-kind="folder"]', { hasText: "Punktwolke Export" }).first().tap();
    await expect(page.locator(".fx-mbar-title")).toHaveText("Punktwolke Export");
    await page.locator('.fx-item[data-id^="@ix:"]').nth(6).waitFor({ timeout: 60_000 });
    const z = await frisch(page, 3);
    await z.zeile.tap();
    await expect(page.getByRole("dialog", { name: z.name })).toBeVisible();
  });
});
