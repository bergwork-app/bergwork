// #320: Als linke Bildschirmhälfte eines Büro-Monitors (1920 × 1080 bei 125 %, innerWidth 754) schaltete die App auf
// die Handy-Darstellung. Jetzt: am Desktop (Maus) bleibt die Desktop-Darstellung wie Outlook und Teams – die
// Projektleiste klappt zur Symbolleiste ein, die Vorschau macht der Liste Platz. Handy-Darstellung am Desktop erst unter
// 560 px, mit dem Finger wie bisher bis 760 px. Umbrüche: packages/ui-bergwork/schliff/breakpoints.ts.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1600, height: 900 } });

const phoneLayout = (page: Page) => page.locator(".large-title");
const rail = (page: Page) => page.locator(".app-rail");
const frames = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

/** Kein Text in der Symbolleiste bzw. eingeblendeten Leiste abgeschnitten (Namen voll lesbar oder per … gekürzt) */
async function railFits(page: Page) {
  const over = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(".app-rail *")) {
      const r = el.getBoundingClientRect();
      const nav = el.closest<HTMLElement>(".app-rail")!.getBoundingClientRect();
      if (r.width && (r.left < nav.left - 0.5 || r.right > nav.right + 0.5)) out.push(el.className || el.tagName);
    }
    return out;
  });
  expect(over, "nichts ragt aus der Symbolleiste").toEqual([]);
}

for (const width of [754, 900]) {
  test(`${width} px mit Maus: Desktop-Darstellung, Projektleiste als Symbolleiste und bedienbar`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("#/project/p-sonnenhain/tasks");
    await expect(rail(page)).toBeVisible();
    await expect(phoneLayout(page)).toHaveCount(0);
    await expect(page.locator(".workspace > .sidebar-slot")).toHaveCount(0);
    // Reiterleiste wie am Desktop im schmalen Fenster: der offene Reiter mit Beschriftung
    await expect(page.locator('.tab.is-on[data-tab="tasks"] .tab-label')).toBeVisible();
    await railFits(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "kein seitliches Rollen").toBe(true);

    // Symbole: Unternehmen, eigener Bereich, Projekt
    // Reihenfolge: Leiste einblenden, eigener Bereich, Unternehmen, Projekte
    await rail(page).locator(".app-rail-item").nth(2).click();
    await expect(page).toHaveURL(/#\/company/);
    await rail(page).locator('[data-project="p-sonnenhain"]').click();
    await expect(page).toHaveURL(/#\/project\/p-sonnenhain/);
    await expect(rail(page).locator('[data-project="p-sonnenhain"]')).toHaveAttribute("aria-current", "page");

    // volle Leiste über dem Inhalt: Projekt wählen schließt sie, Esc und Klick daneben ebenso
    const toggle = rail(page).getByRole("button", { name: "Projektleiste" });
    await toggle.click();
    const flyout = page.locator(".app-rail-flyout .sidebar");
    await expect(flyout).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(flyout).toHaveCount(0);
    await toggle.click();
    await rail(page).locator(".app-rail-sep").click({ force: true });
    await expect(flyout).toHaveCount(0);
    // der Knopf schaltet um
    await toggle.click();
    await expect(flyout).toBeVisible();
    await toggle.click();
    await expect(flyout).toHaveCount(0);
    await toggle.click();
    await flyout.getByRole("radio", { name: "Alle", exact: true }).click();
    await expect(flyout).toBeVisible();
    const other = flyout.locator(".project-row:not(.is-selected)").first();
    const id = await other.getAttribute("data-project");
    await other.click();
    await expect(flyout).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`#/project/${id}`));
    await page.screenshot({ path: test.info().outputPath(`aufgaben-${width}.png`) });
  });
}

test("1600 px: volle Projektleiste, keine Symbolleiste", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  await expect(page.locator(".workspace > .sidebar-slot .sidebar")).toBeVisible();
  await expect(rail(page)).toHaveCount(0);
  await expect(phoneLayout(page)).toHaveCount(0);
});

test("Desktop unter 560 px: Handy-Darstellung", async ({ page }) => {
  await page.setViewportSize({ width: 540, height: 900 });
  await page.goto("#/project/p-sonnenhain/tasks");
  await expect(phoneLayout(page)).toBeVisible();
  await expect(rail(page)).toHaveCount(0);
});

test.describe("Finger", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 754, height: 900 } });
  test("Touch bis 760 px: Handy-Darstellung wie bisher", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/tasks");
    await expect(phoneLayout(page)).toBeVisible();
    await expect(rail(page)).toHaveCount(0);
  });
});

// Florian: nach kurzem Unterschreiten von 760 px kam die Dateivorschau beim Breitziehen nicht zurück. Bei 754 px mit Maus
// bleibt jetzt die Desktop-Darstellung (Adresszeile, Auswahl, Ort); die Vorschau macht der Liste Platz und kommt wieder.
test("Dateivorschau: 754 px mit Maus bleibt Desktop, die Vorschau weicht der Liste und kommt beim Breitziehen zurück", async ({ page }) => {
  // drei Durchgänge mit zusammen ~130 Fenstergrößen und je zwei Bildern: unter Last (Oracle, 4–8 Worker, auch gegen den
  // gebauten Stand) über 30 s, ohne dass eine Erwartung scheiterte (#361)
  test.setTimeout(120_000);
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx-tree-row").filter({ hasText: "07_Bilder" }).first().click();
  const rows = page.locator('.fx-item[data-kind="file"]');
  await rows.nth(2).waitFor();
  await rows.nth(0).click();
  await expect(page.locator(".fx-peek-pane")).toBeVisible();
  const crumbs = await page.locator(".fx-address .fx-crumb").allInnerTexts();
  for (const back of [1600, 1300, 1600]) {
    for (let w = back; w >= 754; w -= 40) {
      await page.setViewportSize({ width: w, height: 900 });
      await frames(page);
    }
    await page.setViewportSize({ width: 754, height: 900 });
    await expect(phoneLayout(page)).toHaveCount(0);
    await expect(page.locator(".fx-nav")).toBeVisible();
    await expect(page.locator(".fx-peek-pane")).toHaveCount(0);
    await expect(page.locator('.fx-item[aria-selected="true"]')).toHaveCount(1);
    await expect(page.locator(".fx-main")).toBeVisible();
    // kein Tooltip von der alten Breite, der aus dem Fenster ragt
    expect(await page.evaluate(() => [...document.querySelectorAll(".app-tooltip")].every((e) => e.getBoundingClientRect().right <= innerWidth)), "Tooltip im Fenster").toBe(true);
    if (back === 1600) await page.screenshot({ path: test.info().outputPath("dateien-754.png") });
    for (let w = 754; w <= back; w += 40) {
      await page.setViewportSize({ width: w, height: 900 });
      await frames(page);
    }
    await page.setViewportSize({ width: back, height: 900 });
    await expect(page.locator(".fx-address .fx-crumb")).toHaveText(crumbs);
    await expect(page.locator('.fx-item[aria-selected="true"]')).toHaveCount(1);
    await expect(page.locator(".fx-peek-pane"), `zurück auf ${back} px`).toBeVisible();
  }
});

/** Beschriftungen des offenen Menüs (ohne Kurzbefehle) */
const menuLabels = (page: Page) => page.getByRole("menu").getByRole("menuitem").evaluateAll((els) => els.map((e) => (e.getAttribute("aria-label") ?? e.textContent ?? "").trim()));

test("Symbolleiste: Rechtsklick und Kontextmenü-Taste auf ein Projekt öffnen dasselbe Projektmenü wie die volle Leiste", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  // Vorlage: Menü der vollen Leiste (1600 px)
  await page.locator('.sidebar [data-project="p-sonnenhain"]').click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /^Umbenennen/ })).toBeVisible();
  const full = await menuLabels(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  await page.setViewportSize({ width: 754, height: 900 });
  const item = rail(page).locator('[data-project="p-sonnenhain"]');
  await expect(item).toBeVisible();
  await item.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /^Umbenennen/ })).toBeVisible();
  expect(await menuLabels(page)).toEqual(full);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  // Tastatur: Umschalt+F10 auf dem fokussierten Symbol, Menü am Symbol
  await item.focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: /^Umbenennen/ })).toBeVisible();
  expect(await menuLabels(page)).toEqual(full);
  const box = (await item.boundingBox())!;
  const menuBox = (await page.getByRole("menu").boundingBox())!;
  expect(Math.abs(menuBox.y - (box.y + box.height)), "Menü direkt unter dem Symbol").toBeLessThan(24);

  // Umbenennen: die volle Leiste blendet ein, der Name ist im Eingabefeld
  await page.getByRole("menuitem", { name: /^Umbenennen/ }).click();
  const flyout = page.locator(".app-rail-flyout .sidebar");
  await expect(flyout).toBeVisible();
  await expect(flyout.locator('[data-project="p-sonnenhain"]').getByRole("textbox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(flyout.locator('[data-project="p-sonnenhain"]').getByRole("textbox")).toHaveCount(0);

  // Emoji ändern (bis 20.12.2026 „Symbol und Farbe“): Auswahl am Symbol der Leiste
  await page.keyboard.press("Escape");
  await expect(flyout).toHaveCount(0);
  await item.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Emoji/ }).click();
  await expect(page.locator(".app-popover")).toBeVisible();
  await frames(page);
  await page.screenshot({ path: test.info().outputPath("symbolleiste-menue-754.png") });
});

for (const width of [600, 754, 900, 1600]) {
  test(`Titelleiste ${width} px: nichts liegt über dem Suchfeld (Kürzel-Hinweis rutscht nicht unter Rückgängig)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("#/project/p-sonnenhain/tasks");
    await expect(page.locator(".titlebar-search")).toBeVisible();
    // im Browser fehlen die Fensterknöpfe der Desktop-App (Minimieren/Maximieren/Schließen, je 46 px): nachbilden
    await page.evaluate(() => {
      const wc = document.createElement("div");
      wc.className = "winctl";
      wc.style.cssText = "flex:0 0 138px;height:30px";
      document.querySelector("header.titlebar")!.appendChild(wc);
    });
    await frames(page);
    const overlap = await page.evaluate(() => {
      const search = document.querySelector<HTMLElement>(".titlebar-search")!;
      const s = search.getBoundingClientRect();
      const out: string[] = [];
      // Inhalt des Suchfelds bleibt im Suchfeld
      for (const el of search.querySelectorAll<HTMLElement>("*")) {
        const r = el.getBoundingClientRect();
        if (r.width && getComputedStyle(el).display !== "none" && r.right > s.right + 0.5) out.push(`ragt heraus: ${el.tagName}`);
      }
      // Knöpfe der Titelleiste daneben überdecken das Suchfeld nicht
      for (const el of document.querySelectorAll<HTMLElement>(".titlebar button:not(.titlebar-search), .titlebar .winctl")) {
        const r = el.getBoundingClientRect();
        if (r.width && r.left < s.right - 0.5 && r.right > s.left + 0.5) out.push(`über dem Suchfeld: ${el.getAttribute("aria-label") ?? el.className}`);
      }
      return out;
    });
    expect(overlap).toEqual([]);
  });
}
