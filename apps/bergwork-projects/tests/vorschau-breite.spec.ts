// #214 (Rückmeldung 26.11.: die Dateivorschau unter einer gewissen Breite abschalten): Die Vorschau steht nur, wenn
// die Liste daneben in Spalten bleibt. Beim schrittweisen Verkleinern darf die Liste neben offener Vorschau nie
// zweizeilig werden – auch nicht für ein einziges Bild (Wache 26.11.: kurzes Umbrechen beim Verkleinern). Ein
// MutationObserver im Fenster hält jeden DOM-Stand fest, in dem beides zugleich da ist.
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1600, height: 900 } });

test("Dateivorschau: Liste neben offener Vorschau wird beim Verkleinern nie zweizeilig, schmal schließt die Vorschau", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx-tree-row").filter({ hasText: "07_Bilder" }).first().click();
  const rows = page.locator('.fx-item[data-kind="file"]');
  await rows.nth(2).waitFor();
  await rows.nth(0).click();
  await expect(page.locator(".fx-peek-pane")).toBeVisible();
  await expect(page.locator(".fx-details.is-compact")).toHaveCount(0);

  await page.evaluate(() => {
    const w = window as unknown as { __bothSeen: number };
    w.__bothSeen = 0;
    const check = () => {
      if (document.querySelector(".fx-peek-pane") && document.querySelector(".fx-details.is-compact")) w.__bothSeen += 1;
    };
    new MutationObserver(check).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  });
  const frames = () => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

  let peekGone = false;
  // bis 800 px: darunter (≤ 760 px) gilt die Handy-Darstellung, die eine eigene Auswahl hat
  for (let width = 1550; width >= 800; width -= 50) {
    await page.setViewportSize({ width, height: 900 });
    await frames();
    await frames();
    const peek = await page.locator(".fx-peek-pane").count();
    // bei offener Vorschau bleibt die Liste in Spalten
    if (peek) await expect(page.locator(".fx-details.is-compact")).toHaveCount(0);
    else peekGone = true;
  }
  expect(peekGone, "bei 800 px ist neben der Liste kein Platz für die Vorschau").toBe(true);
  expect(await page.evaluate(() => (window as unknown as { __bothSeen: number }).__bothSeen), "Vorschau und zweizeilige Liste nie gleichzeitig").toBe(0);

  // wieder breit: die Vorschau kommt zurück, die Liste bleibt in Spalten
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(page.locator(".fx-peek-pane")).toBeVisible();
  await expect(page.locator(".fx-details.is-compact")).toHaveCount(0);
});

// #223 (Wache 26.11.): kurz unter 760 px (Handy-Darstellung, eigene Adresszeile) und zurück – die Auswahl bleibt, die
// Vorschau muss wiederkommen. Schon 0.1.39: die Breite der Adresszeile wurde nach dem Wiedereinhängen nicht mehr gemessen.
test("Dateivorschau: nach kurz unter 760 px und zurück kommt die Vorschau wieder", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx-tree-row").filter({ hasText: "07_Bilder" }).first().click();
  const rows = page.locator('.fx-item[data-kind="file"]');
  await rows.nth(2).waitFor();
  await rows.nth(0).click();
  await expect(page.locator(".fx-peek-pane")).toBeVisible();
  for (const narrow of [760, 700, 420]) {
    await page.setViewportSize({ width: narrow, height: 900 });
    await expect(page.locator(".fx-peek-pane")).toHaveCount(0);
    await expect(page.locator('.fx-item[aria-selected="true"]')).toHaveCount(1);
    await page.setViewportSize({ width: 1600, height: 900 });
    await expect(page.locator('.fx-item[aria-selected="true"]')).toHaveCount(1);
    await expect(page.locator(".fx-peek-pane"), `zurück von ${narrow} px`).toBeVisible();
    await expect(page.locator(".fx-details.is-compact")).toHaveCount(0);
  }
  // schrittweise über die Grenze (761 → 760 → 761) und auf eine mittlere Breite: Vorschau, sobald Platz ist
  await page.setViewportSize({ width: 761, height: 900 });
  await page.setViewportSize({ width: 760, height: 900 });
  await page.setViewportSize({ width: 1300, height: 900 });
  await expect(page.locator(".fx-peek-pane")).toBeVisible();
});

// #229 (Rückmeldung 27.11. ~08:15: „je nachdem wie man größer kleiner zieht ist manchmal die dateivorschau sichtbar aber die
// ordnerübersicht nicht statt andersrum“): die Liste hat Vorrang vor der Vorschau, der Navigationsbereich auch. In
// keiner Breite, Höhe und Ziehfolge steht die Vorschau, während die Liste fehlt bzw. der Navigationsbereich
// eingeklappt ist. Gezählt wird jedes Bild (rAF) und jeder DOM-Stand (MutationObserver).
test("Dateivorschau: nie Vorschau ohne Liste bzw. ohne Navigationsbereich, in jeder Ziehfolge", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx-tree-row").filter({ hasText: "07_Bilder" }).first().click();
  const rows = page.locator('.fx-item[data-kind="file"]');
  await rows.nth(2).waitFor();
  await rows.nth(0).click();
  await expect(page.locator(".fx-peek-pane")).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { __noList: number; __noTree: number; __samples: number };
    w.__noList = 0;
    w.__noTree = 0;
    w.__samples = 0;
    const shown = (sel: string, min: number) => {
      const el = document.querySelector<HTMLElement>(sel);
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width >= min && r.height > 0 && r.left < innerWidth && getComputedStyle(el).visibility !== "hidden";
    };
    const check = () => {
      w.__samples += 1;
      if (!shown(".fx-peek-pane", 1)) return;
      // Liste: der Inhaltsbereich mit wenigstens der Mindestbreite aus files.css (240 px), sichtbar im Fenster
      if (!shown(".fx-main", 240)) w.__noList += 1;
      if (!shown(".fx-tree-pane", 1)) w.__noTree += 1;
    };
    new MutationObserver(check).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style"] });
    const tick = () => (check(), requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  });
  const frame = () => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  const counts = () => page.evaluate(() => {
    const w = window as unknown as { __noList: number; __noTree: number; __samples: number };
    return { noList: w.__noList, noTree: w.__noTree, samples: w.__samples };
  });
  const size = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await frame();
  };
  // in kleinen Schritten zusammen und auseinander, Höhe wechselnd (Bildlaufleiste kommt und geht)
  for (let width = 1600, i = 0; width >= 800; width -= 17, i += 1) await size(width, i % 2 ? 520 : 900);
  for (let width = 800, i = 0; width <= 1600; width += 23, i += 1) await size(width, i % 3 ? 900 : 480);
  // in großen Sprüngen hin und her
  for (const [w, h] of [[1600, 900], [900, 700], [1400, 500], [820, 900], [1250, 900], [980, 600], [1600, 900], [1050, 900], [870, 520], [1180, 900]] as const) await size(w, h);
  // Navigationsbereich eingeklappt, über den Knopf aufgeklappt (ersetzt die Liste), dann breiter und wieder schmaler
  await size(900, 900);
  const treeBtn = page.locator(".fx-nav").getByRole("button", { name: "Ordner", exact: true });
  if (await treeBtn.count()) {
    await treeBtn.click();
    await frame();
    await size(1600, 900);
    await size(900, 900);
    await size(1100, 900);
    await size(1600, 900);
  }
  // Kachelansicht: dieselben Sprünge
  await page.getByRole("button", { name: "Weitere Aktionen" }).first().click();
  await page.getByRole("menuitem", { name: "Ansicht" }).click();
  await page.locator(".ui-menu [role^=menuitem]", { hasText: "Kacheln" }).first().click();
  await expect(page.locator(".fx-tiles")).toBeVisible();
  for (const [w, h] of [[1600, 900], [960, 900], [1300, 520], [840, 900], [1600, 900], [1010, 700]] as const) await size(w, h);
  const c = await counts();
  expect(c.samples, "Bilder gezählt").toBeGreaterThan(50);
  expect(c.noList, "Vorschau sichtbar ohne Liste").toBe(0);
  expect(c.noTree, "Vorschau sichtbar, Navigationsbereich eingeklappt").toBe(0);
  // breit: Vorschau, Liste und Navigationsbereich zugleich
  await size(1600, 900);
  await expect(page.locator(".fx-peek-pane")).toBeVisible();
  await expect(page.locator(".fx-tree-pane")).toBeVisible();
});
