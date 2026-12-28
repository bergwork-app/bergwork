// Suche Strg K (#246, Rückmeldung 27.11.2026: zu viele Chips, nicht scrollbar, unklar, was wo in einer Datei gefunden
// wurde – auf der Karte die Entfernung zur kopierten Koordinate zeigen – „nicht nur den pfad
// anzeigen sondern auch das projekt“ – „OHNE ZU CLUTTERN“). Index-Treffer (Koordinate, PDF-Volltext) gibt die
// Web-Vorschau über tests/fixtures/suche-index.ts vor; alle Dateien gibt es im Beispielmandanten.
import { expect, test, type Page } from "@playwright/test";
import { COORD_QUERY, withSucheIndex } from "./fixtures/suche-index";

test.use({ viewport: { width: 1440, height: 900 } });

const TILE_HOST = "sgx.geodatenzentrum.de";

async function open(page: Page, q: string, where = "#/project/p-sonnenhain/tasks") {
  await withSucheIndex(page);
  await page.goto(where);
  await page.locator(".tabbar").waitFor();
  await page.keyboard.press("Control+k");
  const input = page.locator(".palette input").first();
  await expect(input).toBeFocused();
  if (q) await input.fill(q);
  return input;
}

/** Kontrast (WCAG) zwischen Schrift und der tatsächlich sichtbaren Fläche dahinter */
async function contrasts(page: Page, selector: string): Promise<{ text: string; ratio: number }[]> {
  return page.locator(selector).evaluateAll((els) => {
    const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
    };
    const bgOf = (el: Element | null): number[] => {
      for (let e = el; e; e = e.parentElement) {
        const c = rgb(getComputedStyle(e).backgroundColor);
        if (c.length >= 3 && (c[3] === undefined || c[3] > 0.5)) return c;
      }
      return [255, 255, 255];
    };
    return els.map((el) => {
      const fg = lum(rgb(getComputedStyle(el).color));
      const bg = lum(bgOf(el));
      const [hi, lo] = fg > bg ? [fg, bg] : [bg, fg];
      return { text: (el.textContent ?? "").trim(), ratio: Math.round(((hi + 0.05) / (lo + 0.05)) * 10) / 10 };
    });
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`#246 Bug: Bereich und Arten nie ohne lesbaren Text (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => {
      try {
        localStorage.setItem("bergwork-projects:theme", t);
      } catch {
        // ohne Speicher: Standard
      }
    }, theme);
    await open(page, "Lageplan");
    await expect(page.locator(".palette-kinds")).toBeVisible();
    // Florians Foto: zwei weiße Chips ohne Text (gewählte Bereichs-Chips „Alles“/„Alle“ in Tinte)
    const controls = await contrasts(page, ".palette-scope [role=radio], .palette-scope button, .palette-kinds button");
    expect(controls.length).toBeGreaterThan(3);
    for (const c of controls) {
      expect(c.text, "Beschriftung").not.toBe("");
      expect(c.ratio, `Kontrast „${c.text}“`).toBeGreaterThanOrEqual(4.5);
    }
  });
}

test("#246 Handy: Bereichs- und Art-Chips mit lesbarem Text, auch die gewählten", async ({ browser }) => {
  for (const theme of ["light", "dark"] as const) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: "de-DE" });
    await ctx.addInitScript((t) => {
      try {
        localStorage.setItem("bergwork-projects:theme", t);
      } catch {
        // ohne Speicher: Standard
      }
    }, theme);
    const page = await ctx.newPage();
    await page.goto(new URL("#/project/p-sonnenhain/files", test.info().project.use.baseURL!).href);
    await page.locator(".titlebar-search").tap();
    await expect(page.locator(".palette.is-mobile .palette-chips")).toBeVisible();
    for (const c of await contrasts(page, ".palette-chips button")) {
      expect(c.text).not.toBe("");
      expect(c.ratio, `Kontrast „${c.text}“ (${theme})`).toBeGreaterThanOrEqual(4.5);
    }
    await ctx.close();
  }
});

test("#246: bei 1024 px läuft nichts aus dem Popup, die Arten scrollen in ihrer Zeile", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page, "Lageplan");
  const pal = page.locator(".palette");
  await expect(page.locator(".palette-kinds")).toBeVisible();
  const out = await pal.evaluate((root) => {
    const r = root.getBoundingClientRect();
    const past = [...root.querySelectorAll<HTMLElement>(".palette-input *, .palette-item, .palette-peek *")]
      .filter((e) => e.getBoundingClientRect().width > 0 && !e.closest(".pk-map, .pk-file"))
      .filter((e) => e.getBoundingClientRect().right > r.right + 1)
      .map((e) => e.className);
    const kinds = root.querySelector<HTMLElement>(".palette-kinds")!;
    return { past, inWindow: r.right <= innerWidth && r.left >= 0, kindsInside: kinds.getBoundingClientRect().right <= r.right + 1, kindsScroll: getComputedStyle(kinds).overflowX };
  });
  expect(out.past).toEqual([]);
  expect(out.inWindow).toBe(true);
  expect(out.kindsInside).toBe(true);
  expect(out.kindsScroll).toBe("auto");
  // Vorschau auch bei 1024 px (Popup breit genug), darunter nicht
  await expect(page.locator(".palette-peek")).toBeVisible();
  await page.setViewportSize({ width: 960, height: 768 });
  await expect(page.locator(".palette-peek")).toHaveCount(0);
});

test("#246: Datei-Treffer zeigen ihr Projekt und den Pfad ab Projektordner; Klick aufs Projekt öffnet es", async ({ page }) => {
  await open(page, "Lageplan_Sonnenhain");
  const row = page.locator(".palette-item", { hasText: "Lageplan_Sonnenhain_Entwurf.pdf" }).first();
  await expect(row.locator(".palette-proj")).toHaveText("Neubau Sonnenhain");
  await expect(row.locator(".palette-path")).toHaveText("04_Planung › Lageplan");
  // Dateien vor gleichnamigen Ordnern
  await page.locator(".palette input").fill("Lageplan");
  const files = page.locator(".palette-group", { hasText: /^Dateien$/ });
  await expect(files).toBeVisible();
  // Gruppenkopf und erster Treffer stehen im selben Rahmen
  await expect(files.locator("xpath=following-sibling::button[1]").locator(".palette-title")).toHaveText(/\.\w{2,4}$/);
  // Projekt anklicken: öffnet das Projekt, nicht die Datei
  await page.locator(".palette input").fill("Lageplan_Sonnenhain");
  await page.locator(".palette-item", { hasText: "Lageplan_Sonnenhain_Entwurf.pdf" }).first().locator(".palette-proj").click();
  await expect(page.locator(".palette")).toHaveCount(0);
  await expect(page).toHaveURL(/#\/project\/p-sonnenhain/);
});

test("#246: Fundstelle sichtbar – Textausschnitt mit Suchwort und Seite; Vorschau mit Fundstellen; Enter öffnet an der Stelle", async ({ page }) => {
  await open(page, "Kanaldeckel");
  const pdf = page.locator(".palette-item", { hasText: "2026-11_Bestandsaufnahme_Protokoll.pdf" });
  await expect(pdf.locator(".palette-spot mark")).toHaveText("Kanaldeckel");
  await expect(pdf.locator(".palette-meta")).toHaveText("S. 3, Z. 14");
  // das Suchwort steht sichtbar in der Zeile (nicht hinter der Kürzung)
  const seen = await pdf.evaluate((row) => {
    const m = row.querySelector("mark")!.getBoundingClientRect();
    const sub = row.querySelector(".palette-sub")!.getBoundingClientRect();
    return m.width > 0 && m.left >= sub.left && m.left + 8 <= sub.right;
  });
  expect(seen).toBe(true);
  await expect(pdf.locator(".palette-proj")).toHaveText("Neubau Sonnenhain");
  // Text-Datei aus dem Beispielmandanten: Zeile
  await expect(page.locator(".palette-item", { hasText: "Notizen Ortstermin.txt" }).locator(".palette-meta")).toHaveText("Z. 4");
  // Vorschau rechts: beide Fundstellen und die Datei
  await pdf.hover();
  const peek = page.locator(".palette-peek");
  await expect(peek.locator(".pk-title")).toHaveText("2026-11_Bestandsaufnahme_Protokoll.pdf");
  await expect(peek.locator(".pk-spot")).toHaveCount(2);
  await expect(peek.locator(".pk-spot").first().locator("mark")).toHaveText("Kanaldeckel");
  await expect(peek.locator(".pk-spot-at").nth(1)).toHaveText("S. 5, Z. 2");
  await expect(peek.locator(".pk-file > *").first()).toBeVisible();
  // Enter öffnet die Datei groß mit der Fundstellen-Leiste
  await page.keyboard.press("Enter");
  await expect(page.locator(".palette")).toHaveCount(0);
  await expect(page).toHaveURL(/#\/project\/p-sonnenhain\/files/);
  await expect(page.locator(".fx-full")).toBeVisible();
  await expect(page.locator(".fx-full")).toContainText("2026-11_Bestandsaufnahme_Protokoll.pdf");
});

test("#246: Koordinate – Abstand an jedem Treffer, nach Abstand sortiert; Lage in der Vorschau, Karte nur nach Zustimmung", async ({ page }) => {
  const tiles: string[] = [];
  await page.route(`https://${TILE_HOST}/**`, (route) => {
    tiles.push(route.request().url());
    return route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64") });
  });
  await open(page, COORD_QUERY);
  await expect(page.locator(".palette-group").first()).toHaveText("An Koordinate · WGS84");
  const rows = page.locator(".palette-item").filter({ has: page.locator(".palette-meta") });
  await expect(rows.locator(".palette-meta")).toHaveText(["liegt drin", "81 m daneben", "420 m daneben"]);
  await expect(rows.first().locator(".palette-proj")).toHaveText("Neubau Sonnenhain");
  await expect(rows.first().locator(".palette-path")).toHaveText("03_Messung › Bestandsaufnahme");
  // Vorschau: System und Abstand, Zeichnung ohne Kacheln, kein Abruf bei Dritten
  await rows.nth(1).hover();
  const peek = page.locator(".palette-peek");
  await expect(peek.locator(".pk-coord-line")).toHaveText(/UTM 32\s*·\s*81 m daneben/);
  await expect(peek.locator(".pk-geo-point")).toHaveCount(1);
  await expect(peek.locator(".pk-geo-box")).toHaveCount(1);
  await expect(peek.locator(".pk-tile")).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(tiles).toEqual([]);
  // „Karte zeigen“: nur dieses Mal
  await peek.getByRole("button", { name: "Karte zeigen" }).click();
  await expect(peek.locator(".pk-tile").first()).toBeVisible();
  await expect(peek.locator(".pk-map-credit")).toHaveText(/^© basemap\.de \/ BKG \d{4}$/);
  expect(tiles.length).toBeGreaterThan(0);
  expect(tiles.every((u) => u.includes("/wmts_basemapde/tile/1.0.0/de_basemapde_web_raster_grau/default/GLOBAL_WEBMERCATOR/"))).toBe(true);
  // anderer Treffer: wieder ohne Karte (nicht gemerkt)
  await rows.nth(2).hover();
  await expect(peek.locator(".pk-coord-line")).toContainText("420 m daneben");
  await expect(peek.locator(".pk-tile")).toHaveCount(0);
  // „Immer zeigen“: je Gerät gemerkt, danach lädt die Karte von selbst
  await peek.getByRole("button", { name: "Immer zeigen" }).click();
  await expect(peek.locator(".pk-tile").first()).toBeVisible();
  await rows.nth(0).hover();
  await expect(peek.locator(".pk-coord-line")).toContainText("liegt drin");
  await expect(peek.locator(".pk-tile").first()).toBeVisible();
  await expect(peek.getByRole("button", { name: "Karte zeigen" })).toHaveCount(0);
  // zurücknehmen an derselben Stelle: Karte aus, ab jetzt wieder nur auf Klick (auch beim nächsten Treffer)
  const before = tiles.length;
  await peek.getByRole("button", { name: "Nicht mehr automatisch" }).click();
  await expect(peek.locator(".pk-tile")).toHaveCount(0);
  await expect(peek.getByRole("button", { name: "Karte zeigen" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("bergwork-projects:suche-karte"))).toBeNull();
  await rows.nth(1).hover();
  await expect(peek.locator(".pk-coord-line")).toContainText("81 m daneben");
  await expect(peek.locator(".pk-tile")).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(tiles.length).toBe(before);
});

test("#246: Mail-Treffer zeigen Absender und Stelle; Vorschau mit Betreff, Absender und hervorgehobener Stelle", async ({ page }) => {
  await open(page, "Halle", "#/personal/mail");
  const row = page.locator(".palette-item", { hasText: "Neue Halle – wo genau abstecken?" });
  await expect(row.locator(".palette-from")).toHaveText("Georg Maier");
  await expect(row.locator(".palette-spot mark")).toHaveText("Halle");
  await row.hover();
  const peek = page.locator(".palette-peek");
  await expect(peek.locator(".pk-title")).toHaveText("Neue Halle – wo genau abstecken?");
  await expect(peek.locator(".pk-fields")).toContainText("Georg Maier");
  await expect(peek.locator(".pk-text mark").first()).toHaveText("Halle");
});

test("#246 Tastatur: ↑/↓ mit Vorschau, Tab und ←/→ über die Arten, → Aktionen, Esc schließt Schritt für Schritt", async ({ page }) => {
  const input = await open(page, "Lageplan");
  const kinds = page.locator(".palette-kinds [role=radio]");
  await expect(kinds.first()).toHaveAttribute("aria-checked", "true");
  // ↓ wechselt den markierten Treffer und die Vorschau
  const title = page.locator(".palette-peek .pk-title");
  await expect(title).toBeVisible();
  const before = await title.textContent();
  for (let i = 0; i < 6 && (await title.textContent()) === before; i += 1) {
    await input.press("ArrowDown");
    await page.waitForTimeout(200);
  }
  expect(await title.textContent()).not.toBe(before);
  await expect(page.locator(".palette-item.is-on")).toHaveCount(1);
  // Tab: nächste Art (die Zeile bleibt stehen), Umschalt+Tab zurück
  await input.press("Tab");
  await expect(kinds.nth(1)).toHaveAttribute("aria-checked", "true");
  await expect(page.locator(".palette-group").first()).toHaveText(new RegExp(`^${(await kinds.nth(1).textContent())!.replace(/\d+$/, "").trim()}`));
  await input.press("Shift+Tab");
  await expect(kinds.first()).toHaveAttribute("aria-checked", "true");
  // ←/→ in der Arten-Zeile (Optionsgruppe: die Wahl folgt dem Fokus)
  await kinds.first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(kinds.nth(1)).toHaveAttribute("aria-checked", "true");
  await expect(kinds.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(kinds.first()).toHaveAttribute("aria-checked", "true");
  // → am Ende der Eingabe: Aktionen einer Datei
  await input.fill("Lageplan_Sonnenhain");
  await expect(page.locator(".palette-item.is-on")).toContainText("Lageplan_Sonnenhain");
  await input.press("ArrowRight");
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Pfad kopieren" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Im Projekt zeigen" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(page.locator(".palette")).toBeVisible();
  await input.press("Escape");
  await expect(page.locator(".palette")).toHaveCount(0);
});

test("#246: leer ohne Befehle und Arten; „Alle n“ je Gruppe filtert; Popup-Höhe bleibt beim Tippen", async ({ page }) => {
  const input = await open(page, "");
  await expect(page.locator(".palette-kinds")).toHaveCount(0);
  await expect(page.locator(".palette-group", { hasText: "Befehle" })).toHaveCount(0);
  await expect(page.locator(".palette-group").first()).toHaveText(/Zuletzt geöffnet|Meine Projekte/);
  // nach der Einblend-Animation messen
  await page.waitForTimeout(300);
  const h0 = (await page.locator(".palette").boundingBox())!.height;
  await input.fill("Lageplan");
  await expect(page.locator(".palette-kinds")).toBeVisible();
  expect((await page.locator(".palette").boundingBox())!.height).toBeCloseTo(h0, 0);
  // je Gruppe höchstens 5, darunter „Alle n“
  const more = page.locator(".palette-item.is-more").first();
  await expect(more).toHaveText(/^Alle \d+$/);
  await more.click();
  await expect(page.locator(".palette-kinds [aria-checked=true]")).not.toHaveText(/^Alle$/);
  // Befehle findet man getippt (ohne Art-Filter)
  await page.locator(".palette-kinds [role=radio]").first().click();
  await input.fill("Unternehmenseinst");
  await expect(page.locator(".palette-item").first()).toContainText("Unternehmenseinstellungen");
});
