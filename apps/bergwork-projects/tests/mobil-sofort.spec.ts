// Handy Etappe 0 (Sofort-Fixes 0.1.16): Aufgaben-Tabelle, Kalender-Ziehen per Finger, Viewport-Meta, Zurück aus der
// Mail, Chat-Schriftleiter, Geister-Tipp in Dateien. Langes Drücken und Ziehen laufen wie ein Finger über CDP-Touch.
// Lauf: BERGWORK_TEST_URL=http://127.0.0.1:<port>/projects/ npx playwright test tests/mobil-sofort.spec.ts
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

/** Finger aufsetzen, halten (länger als LONG_PRESS_MS = 450, schliff/touch/longPress.ts), in Schritten ziehen, loslassen (CDP, wie ein echter Touch inkl. Browser-Scrollen) */
async function fingerDrag(page: Page, x: number, y: number, opts: { hold: number; dy: number; steps?: number; release?: boolean }) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await page.waitForTimeout(opts.hold);
  const steps = opts.steps ?? 10;
  for (let i = 1; i <= steps; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + (opts.dy * i) / steps }] });
    await page.waitForTimeout(25);
  }
  if (opts.release !== false) await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  return cdp;
}

/**
 * Jeder Wochentag einmal (feste Uhr vor dem Laden, Woche Mo 23.11.–So 29.11.2026, 10:30): Die Beispieltermine hängen am
 * Wochentag – am Mittwoch lag der einzige lange unter der Montags-Teambesprechung (rot seit Mi 25.11.2026)
 */
const WEEK = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].map((name, i) => ({ name, time: new Date(2026, 10, 23 + i, 10, 30) }));

test.describe("Handy 390 px – Sofort-Fixes", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("Viewport-Meta: viewport-fit=cover und Tastatur verkleinert den Inhalt", async ({ page }) => {
    await page.goto("#/personal/tasks");
    const content = await page.locator('meta[name="viewport"]').getAttribute("content");
    expect(content).toContain("viewport-fit=cover");
    expect(content).toContain("interactive-widget=resizes-content");
  });

  test("Aufgaben: Titel ist lesbar breit, keine Zeilenknöpfe (am Handy Liste statt Tabelle, Etappe 2)", async ({ page }) => {
    await page.goto("#/personal/tasks");
    const title = page.locator(".tk-mrow-title").first();
    await title.waitFor();
    expect((await title.boundingBox())!.width).toBeGreaterThan(150);
    await expect(page.locator(".tk-row-actions")).toHaveCount(0);
  });

  for (const day of WEEK)
    test(`Kalender: langer Druck + Ziehen verschiebt den Termin, statt zu scrollen (${day.name})`, async ({ page }) => {
      await page.clock.install({ time: day.time });
      await page.goto("#/personal/calendar");
      await ownEvent(page, "Zieh-Probe");
      const { block, title } = await findEventBlock(page, 40, "Zieh-Probe");
      const before = (await block.locator(".cal-block-time").textContent())!;
      const scrollBefore = await page.locator(".cal-body").evaluate((el) => el.scrollTop);
      await page.evaluate(() => {
        (window as unknown as { __cancel: number }).__cancel = 0;
        window.addEventListener("pointercancel", () => (window as unknown as { __cancel: number }).__cancel++, true);
      });
      const b = (await block.boundingBox())!;
      await fingerDrag(page, b.x + b.width / 2, b.y + Math.min(20, b.height / 2), { hold: 650, dy: 96 });
      await page.waitForTimeout(300);
      expect(await page.evaluate(() => (window as unknown as { __cancel: number }).__cancel)).toBe(0);
      expect(await page.locator(".cal-body").evaluate((el) => el.scrollTop)).toBe(scrollBefore);
      const moved = page.locator(".cal-block", { hasText: title }).first();
      await expect(moved.locator(".cal-block-time")).not.toHaveText(before);
    });

  for (const day of WEEK)
    test(`Kalender: Griff unten ist fingerbreit und verlängert per langem Druck (${day.name})`, async ({ page }) => {
      await page.clock.install({ time: day.time });
      await page.goto("#/personal/calendar");
      await ownEvent(page, "Griff-Probe");
      const { block, title } = await findEventBlock(page, 64, "Griff-Probe");
      const handle = block.locator(".cal-handle.is-bottom");
      const hb = (await handle.boundingBox())!;
      expect(hb.height).toBeGreaterThanOrEqual(12);
      const startBefore = (await block.locator(".cal-block-time > span").first().textContent())!;
      const endBefore = (await block.locator(".cal-block-end").textContent())!;
      await fingerDrag(page, hb.x + hb.width / 2, hb.y + hb.height / 2, { hold: 650, dy: 48, steps: 6 });
      await page.waitForTimeout(300);
      const after = page.locator(".cal-block", { hasText: title }).first();
      await expect(after.locator(".cal-block-end")).not.toHaveText(endBefore);
      await expect(after.locator(".cal-block-time > span").first()).toHaveText(startBefore);
    });

  test("Mail: Zurück (Android-Taste/Geste) führt aus der geöffneten Mail zur Liste, nicht in den vorigen Reiter", async ({ page }) => {
    await page.goto("#/personal/tasks");
    await page.locator(".tk-view, .tk-board, .tk-table-wrap").first().waitFor();
    await page.getByText("Mail", { exact: true }).last().tap();
    await page.locator(".ml-row").first().waitFor();
    await page.locator(".ml-row").nth(1).tap();
    await expect(page).toHaveURL(/#\/personal\/mail\?item=/);
    await page.goBack();
    await expect(page).toHaveURL(/#\/personal\/mail$/);
    await expect(page.locator(".ml-row").first()).toBeVisible();
    // Zurück-Knopf in der Ansicht geht denselben Weg: danach führt Systemzurück in den vorigen Reiter (keine doppelte Liste)
    await page.locator(".ml-row").nth(2).tap();
    await expect(page).toHaveURL(/#\/personal\/mail\?item=/);
    await page.getByRole("button", { name: "Zurück" }).first().tap();
    await expect(page).toHaveURL(/#\/personal\/mail$/);
    await page.goBack();
    await expect(page).toHaveURL(/#\/personal\/tasks/);
  });

  test("Chat: Name nicht kleiner als Vorschau bzw. Unterzeile (Schrift-Tokens)", async ({ page }) => {
    await page.goto("#/personal/chat");
    const size = (sel: string) => page.locator(sel).first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    await page.locator(".cht-row-title").first().waitFor();
    expect(await size(".cht-row-title")).toBeGreaterThanOrEqual(await size(".cht-row-preview"));
    expect(await size(".cht-row-title")).toBe(17);
    await page.locator(".cht-row").first().tap();
    await page.locator(".cht-head-name").first().waitFor();
    expect(await size(".cht-head-name")).toBeGreaterThanOrEqual(await size(".cht-head-sub"));
  });

  test("Dateien: Loslassen nach langem Druck löst im Menü keinen Eintrag aus (Geister-Tipp)", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/files");
    const names = ["04_Planung", "06_Abgabe", "07_Bilder"];
    const row = (n: string) => page.locator(".fx-item").filter({ hasText: n }).first();
    await row(names[0]!).waitFor();
    // langes Drücken wählt aus, Antippen nimmt weitere dazu
    let b = (await row(names[0]!).boundingBox())!;
    let cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + 60, y: b.y + b.height / 2 }] });
    // mindestens 700 ms halten und den Finger erst heben, wenn der lange Druck angekommen ist (unter Last feuert der
    // Zeitgeber der App später als nach 700 ms Wanduhr)
    await page.waitForTimeout(700);
    await expect(row(names[0]!)).toHaveAttribute("aria-selected", "true");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(300);
    for (const n of names.slice(1)) await row(n).tap();
    await expect(page.locator('.fx-item[aria-selected="true"]')).toHaveCount(3);
    for (const n of names) await expect(row(n)).toHaveAttribute("aria-selected", "true");
    // langer Druck auf eine ausgewählte Zeile öffnet das Menü (mit dem Finger seit Etappe 1 als Aktionsblatt);
    // Loslassen darf nichts auswählen
    b = (await row(names[2]!).boundingBox())!;
    cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
    await page.waitForTimeout(700);
    const items = page.locator(":is(.bw-asheet, .ui-menu) [role=menuitem]");
    await expect(items.first()).toBeVisible();
    const count = await items.count();
    expect(count).toBeGreaterThan(3);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(400);
    await expect(items).toHaveCount(count);
    await expect(page.locator('.fx-item[aria-selected="true"]')).toHaveCount(3);
  });
});

test.describe("Handy 390 px – Auswahl", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  // #257: Mit einer ausgewählten Datei steht sie in der Adresse und der große Titel ist eingeklappt; mit zwei stand dort
  // wieder der Ordner, der Titel klappte auf und schob alle Zeilen um seine Höhe nach unten – der nächste Tipp traf
  // die Zeile darunter (im Trace: 08_Rechnung statt 07_Bilder ausgewählt)
  test("Dateien: Häkchen setzen verschiebt die Zeilen nicht (#257)", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/files");
    const row = (n: string) => page.locator(".fx-item").filter({ hasText: n }).first();
    await row("04_Planung").waitFor();
    const b = (await row("04_Planung").boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + 60, y: b.y + b.height / 2 }] });
    await page.waitForTimeout(700);
    await expect(row("04_Planung")).toHaveAttribute("aria-selected", "true");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    const title = page.locator(".large-title");
    const settle = () => title.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => undefined));
    await expect(title).toHaveClass(/is-collapsed/);
    await settle();
    const one = page.url();
    const y = async () => (await row("07_Bilder").boundingBox())!.y;
    const before = await y();
    await row("06_Abgabe").tap();
    await expect(row("06_Abgabe")).toHaveAttribute("aria-selected", "true");
    // Adresse von der Datei zurück auf den Ordner: erst danach hätte der Titel aufgeklappt
    await expect(page).not.toHaveURL(one);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await expect(title).toHaveClass(/is-collapsed/);
    await settle();
    expect(await y()).toBe(before);
    // Auswahl aufheben: der Titel darf wieder groß werden
    await row("06_Abgabe").tap();
    await row("04_Planung").tap();
    await expect(page.locator('.fx-item[aria-selected="true"]')).toHaveCount(0);
    await expect(title).not.toHaveClass(/is-collapsed/);
  });
});

test.describe("Desktop bleibt", () => {
  test("Mail öffnen ersetzt am Desktop weiter den Verlaufseintrag", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("#/personal/mail");
    await page.locator(".ml-row").first().waitFor();
    const len = await page.evaluate(() => history.length);
    await page.locator(".ml-row").nth(1).click();
    await expect(page).toHaveURL(/item=/);
    expect(await page.evaluate(() => history.length)).toBe(len);
  });
});

/**
 * Eigener Termin morgen 18:00–20:30 (2,5 h, frei von anderen Terminen): Die Beispieltermine hängen am Wochentag – am
 * Mittwoch lag der einzige lange (Vorabsteckung, W(3) = Montag) unter der wöchentlichen Teambesprechung und war nur noch
 * eine Zeile hoch („kein Termin in den nächsten 10 Tagen“, rot seit Mittwoch, 25.11.2026)
 */
async function ownEvent(page: Page, title: string) {
  // Kalender gezeichnet = Beispieldaten geladen (sonst ersetzte der Start den Zustand samt Termin)
  await page.locator(".cal-mbar-view, .cal-body").first().waitFor();
  await page.evaluate(async (title) => {
    const store = await window.__bergworkMod("store/store");
    const day = new Date();
    day.setDate(day.getDate() + 1);
    const at = (h: number, m: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m).toISOString();
    store.mutate("Testtermin", (d: { me: string; events: unknown[] }) => void d.events.push({ id: `e2e-${title}`, ownerId: d.me, title, start: at(18, 0), end: at(20, 30), attendeeIds: [], response: "accepted" }));
  }, title);
}

/** Tagesansicht so lange weiterblättern, bis ein Termin (`title`: genau dieser) mit mindestens `minH` px Höhe sichtbar ist */
async function findEventBlock(page: Page, minH: number, only?: string) {
  // Etappe 3: am Handy startet der Kalender mit der Agenda – für das Raster in die Tagesansicht; blättern über den
  // Wochenstreifen (die Pfeile ‹ › gibt es am Handy nicht mehr, dafür Wischen)
  if (!(await page.locator(".cal-body").count())) {
    await page.locator(".cal-mbar-view").tap();
    await page.locator(".bw-asheet-row", { hasText: "Tag" }).first().tap();
  }
  await page.locator(".cal-body").waitFor();
  for (let i = 0; i < 10; i++) {
    const found = await page.evaluate(([minH, only]) => {
      for (const el of document.querySelectorAll<HTMLElement>(".cal-block.is-event")) {
        const r = el.getBoundingClientRect();
        const title = el.querySelector(".cal-block-title")?.textContent?.trim();
        if (title && (!only || title === only) && r.height >= minH && !el.classList.contains("is-short")) {
          el.scrollIntoView({ block: "center" });
          el.dataset.title = title;
          return title;
        }
      }
      return null;
    }, [minH, only ?? ""] as const);
    if (found) {
      await page.waitForTimeout(200);
      return { block: page.locator(".cal-block[data-title]").first(), title: found };
    }
    // nächster Tag: nach links wischen (Etappe 3)
    const box = (await page.locator(".cal-body").boundingBox())!;
    const c = await page.context().newCDPSession(page);
    const y = box.y + 60;
    await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width - 40, y }] });
    for (let k = 1; k <= 8; k++) {
      await c.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: box.x + box.width - 40 - 25 * k, y }] });
      await page.waitForTimeout(16);
    }
    await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(200);
  }
  throw new Error("kein Termin in den nächsten 10 Tagen");
}
