// #299 (Rückmeldung 03.12.2026): Termine sitzen nicht auf den Zeilen des Rasters – ein Termin
// 09:30–10:00 saß zwischen den Stundenlinien. Geprüft wird das gezeigte Bild: die Linien werden aus dem
// Bildschirmfoto der Spalte gelesen (nicht aus dem Code), Termin-Ober- und Unterkante gegen die Linien von 09:30
// (Mitte zwischen 9 und 10 Uhr) und 10:00, je bei Gerätepixel-Verhältnis 1, 1,25 und 1,5, in Tag, Woche und
// Arbeitswoche (schmales Fenster: leere Wochenenden ausgeblendet), mit Ganztagstermin und nach Scrollen.
// Bilder mit BERGWORK_SHOTS=<ordner>.
import { expect, test, type Locator, type Page } from "@playwright/test";

const DAY = "2026-12-01";
// erster Test kompiliert den Dev-Server (globalSetup wärmt bei BERGWORK_TEST_URL nicht an)
test.describe.configure({ timeout: 120_000 });
const shots = process.env.BERGWORK_SHOTS;

/** Punkt in einer Tagesspalte zur Uhrzeit (die Spalte ist 24 Stunden hoch, gescrollt wird im Raster) */
async function point(l: Locator, h: number, m = 0, dy = 4) {
  const box = (await l.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + ((h * 60 + m) / 1440) * box.height + dy };
}

async function open(page: Page, key: "d" | "w") {
  await page.clock.setFixedTime(new Date(`${DAY}T07:00:00+01:00`));
  await page.goto("#/personal/calendar");
  await page.locator(".cal-grid").waitFor();
  await page.keyboard.press(key);
  await expect(lane(page)).toBeVisible();
}

const lane = (page: Page) => page.locator(`.cal-lane[data-day="${DAY}"]`);

async function create(page: Page, title: string) {
  const l = lane(page);
  // Versatz 3 Minuten (in kleinen Fenstern sind 4 px schon fast eine Viertelstunde)
  const px3 = ((await l.boundingBox())!.height / 1440) * 3;
  const from = await point(l, 9, 30, px3);
  const to = await point(l, 10, 0, -px3);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 2, from.y + px3, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
  const peek = page.locator(".cal-detail");
  await expect(peek.getByLabel("Beginn", { exact: true })).toHaveValue("09:30");
  await expect(peek.getByLabel("Ende", { exact: true })).toHaveValue("10:00");
  await peek.getByLabel("Titel").fill(title);
  await peek.getByLabel("Titel").press("Enter");
  await page.keyboard.press("Escape");
}

async function createAllDay(page: Page, title: string) {
  await page.locator(`.cal-allday-cell[data-day="${DAY}"]`).dblclick();
  const peek = page.locator(".cal-detail");
  await peek.getByLabel("Titel").fill(title);
  await peek.getByLabel("Titel").press("Enter");
  await page.keyboard.press("Escape");
  await expect(page.locator(".cal-allday .cal-bar", { hasText: title })).toBeVisible();
}

/**
 * Stundenlinien der Spalte aus dem Bildschirmfoto: Blöcke, Arbeitszeit-Tönung und Jetzt-Linie ausgeblendet, je
 * Bildzeile die Abweichung vom Hintergrund; zusammenhängende Zeilen = eine Linie. Ergebnis: Oberkante jeder Linie in
 * CSS-Pixeln (Seitenkoordinaten) und ihre Stunde (aus dem Abstand zur Spaltenoberkante = 0:00).
 */
async function hourLines(page: Page): Promise<Map<number, number>> {
  const dpr = await page.evaluate(() => devicePixelRatio);
  const body = (await page.locator(".cal-body").boundingBox())!;
  const lb = (await lane(page).boundingBox())!;
  await page.addStyleTag({ content: ".cal-block,.cal-worktint,.cal-now{visibility:hidden!important}", });
  const clip = { x: Math.round(lb.x + 8), y: Math.round(body.y), width: Math.max(8, Math.round(lb.width - 24)), height: Math.round(body.height) };
  const png = await page.screenshot({ clip, animations: "disabled" });
  await page.evaluate(() => document.querySelectorAll("style").forEach((s) => s.textContent?.includes("visibility:hidden!important") && s.remove()));
  // Bildzeilen im Browser auswerten (Canvas), ohne PNG-Bibliothek
  const rows = await page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext("2d")!;
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
    const out: number[] = [];
    for (let y = 0; y < bmp.height; y += 1) {
      let sum = 0;
      for (let x = 0; x < bmp.width; x += 1) {
        const i = (y * bmp.width + x) * 4;
        sum += d[i]! + d[i + 1]! + d[i + 2]!;
      }
      out.push(sum / (3 * bmp.width));
    }
    return out;
  }, png.toString("base64"));
  const sorted = [...rows].sort((a, b) => a - b);
  const bg = sorted[Math.floor(sorted.length / 2)]!;
  const dev = rows.map((v) => Math.abs(v - bg));
  const lines: number[] = [];
  for (let y = 0; y < dev.length; y += 1) {
    if (dev[y]! < 2) continue;
    let w = 0;
    let c = 0;
    let end = y;
    while (end < dev.length && dev[end]! >= 2) {
      w += dev[end]!;
      c += dev[end]! * (end + 0.5);
      end += 1;
    }
    // Mittelpunkt der Linie in CSS-Pixeln; die Linie ist 1 px dick → Oberkante = Mitte − 0,5
    lines.push(clip.y + c / w / dpr - 0.5);
    y = end;
  }
  expect(lines.length, "sichtbare Stundenlinien").toBeGreaterThan(4);
  const gaps = lines.slice(1).map((y, i) => y - lines[i]!).sort((a, b) => a - b);
  const period = gaps[Math.floor(gaps.length / 2)]!;
  const out = new Map<number, number>();
  for (const y of lines) out.set(Math.round((y - lb.y) / period), y);
  return out;
}

async function check(page: Page, title: string, label: string) {
  const block = lane(page).locator(".cal-block", { hasText: title });
  await expect(block).toBeVisible();
  const lines = await hourLines(page);
  const l9 = lines.get(9);
  const l10 = lines.get(10);
  expect(l9, `${label}: 9-Uhr-Linie sichtbar`).toBeDefined();
  expect(l10, `${label}: 10-Uhr-Linie sichtbar`).toBeDefined();
  const l930 = (l9! + l10!) / 2;
  const box = (await block.boundingBox())!;
  // Oberkante auf der Linie, Unterkante 1 px davor (Lücke zwischen aufeinanderfolgenden Terminen, wie Outlook/Google)
  expect(Math.abs(box.y - l930), `${label}: Oberkante ${box.y} gegen 09:30-Linie ${l930}`).toBeLessThanOrEqual(1);
  expect(Math.abs(box.y + box.height + 1 - l10!), `${label}: Unterkante ${box.y + box.height} gegen 10:00-Linie ${l10}`).toBeLessThanOrEqual(1);
  // Uhrzeit links auf derselben Linie
  const tick = page.locator(".cal-gutter span", { hasText: /^10/ }).first();
  const tb = (await tick.boundingBox())!;
  expect(Math.abs(tb.y + tb.height / 2 - l10!), `${label}: „10:00“ links auf der Linie`).toBeLessThanOrEqual(1.5);
}

async function scrollBody(page: Page, dy: number) {
  await page.locator(".cal-body").evaluate((el, d) => {
    el.scrollTop += d;
  }, dy);
  await page.waitForTimeout(50);
}

for (const dpr of [1, 1.25, 1.5]) {
  test.describe(`Gerätepixel ${dpr}`, () => {
    test.use({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: dpr, timezoneId: "Europe/Berlin" });

    for (const [view, key] of [["Tag", "d"], ["Woche", "w"]] as const) {
      test(`${view}: Termin 09:30–10:00 sitzt auf den Linien, auch nach Scrollen und mit Ganztagstermin`, async ({ page }) => {
        await open(page, key);
        await create(page, "Anfahrt");
        if (shots) await page.locator(".cal-grid").screenshot({ path: `${shots}/${view.toLowerCase()}-${dpr}.png` });
        await check(page, "Anfahrt", `${view} ${dpr}`);
        await scrollBody(page, 37);
        await check(page, "Anfahrt", `${view} ${dpr} gescrollt`);
        await createAllDay(page, "Urlaub");
        await check(page, "Anfahrt", `${view} ${dpr} mit Ganztag`);
        await scrollBody(page, -53);
        await check(page, "Anfahrt", `${view} ${dpr} mit Ganztag gescrollt`);
      });
    }
  });

  test.describe(`Arbeitswoche, Gerätepixel ${dpr}`, () => {
    // schmales, niedriges Fenster: die Woche blendet leere Wochenenden aus (Mo–Fr), die Stunde ist am kleinsten.
    // Halbes Büro-Fenster (754 px, #320): seit der Symbolleiste statt der Projektleiste hat der Inhalt bei 1000 px
    // Platz für sieben Tage; 754 px gibt ihm die Breite, die er vorher bei 1000 px hatte (≈ 700 px)
    test.use({ viewport: { width: 754, height: 700 }, deviceScaleFactor: dpr, timezoneId: "Europe/Berlin" });
    test("Termin 09:30–10:00 sitzt auf den Linien", async ({ page }) => {
      await open(page, "w");
      await expect(page.locator(".cal-lane")).toHaveCount(5);
      await create(page, "Anfahrt");
      if (shots) await page.locator(".cal-grid").screenshot({ path: `${shots}/arbeitswoche-${dpr}.png` });
      await check(page, "Anfahrt", `Arbeitswoche ${dpr}`);
      await createAllDay(page, "Urlaub");
      await scrollBody(page, 41);
      await check(page, "Anfahrt", `Arbeitswoche ${dpr} mit Ganztag gescrollt`);
    });
  });
}

// Windows 150 % auf 1920×1080: Edge/WebView2 hat 1280×649. Die Stunde darf nicht so klein werden, dass ein
// 30-min-Termin über seine Mindesthöhe hinaus über 10:00 ragt (gemessen auf ssh win: 4,7 px)
test.describe("Woche bei Windows 150 % auf Full HD", () => {
  test.use({ viewport: { width: 1280, height: 649 }, deviceScaleFactor: 1.5, timezoneId: "Europe/Berlin" });
  test("Termin 09:30–10:00 sitzt auf den Linien", async ({ page }) => {
    await open(page, "w");
    await create(page, "Anfahrt");
    if (shots) await page.locator(".cal-grid").screenshot({ path: `${shots}/woche-win150.png` });
    await check(page, "Anfahrt", "Woche 1280×649 bei 1,5");
    await scrollBody(page, 29);
    await check(page, "Anfahrt", "Woche 1280×649 bei 1,5 gescrollt");
  });
});
