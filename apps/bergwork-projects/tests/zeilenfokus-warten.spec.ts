// Fokus in langen Listen unter Last (Familie #270, scroll-springen.spec.ts:121 im vollen Lauf auf 9c7703f81): die
// Zeile bekommt den Fokus sofort, wenn sie gezeichnet ist, sonst sobald die Liste sie zeichnet. Bisher fokussierten
// Mail und Kontakte erst im nächsten Bild und suchten nur eine Handvoll Male; nach Pos1/Ende war die Zeile dann
// ausgewählt, bekam aber nie den Fokus. Nachgestellt wird ein ausgelasteter Rechner auf zwei Arten:
// - spätes Bild: jedes requestAnimationFrame 300 ms später;
// - spätes Zeichnen: die Liste verarbeitet das Scrollen 1 s später und zeichnet die Zielzeile entsprechend spät.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);
test.use({ viewport: { width: 1440, height: 900 } });

/** große Beispieldaten (~300 Projekte, Tausende Kontakte, lange Mail-Liste) */
const BIG = "?seed=gross";

async function spaetesBild(page: Page, ms = 300) {
  await page.addInitScript((delay) => {
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => (setTimeout(() => raf(cb), delay), 0);
  }, ms);
}

async function spaetesZeichnen(page: Page, ms = 1000) {
  await page.addInitScript((delay) => {
    const add = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) {
      if (type !== "scroll" || !fn) return add.call(this, type, fn, opts);
      const late = (ev: Event) => setTimeout(() => (typeof fn === "function" ? fn.call(this, ev) : fn.handleEvent(ev)), delay);
      return add.call(this, type, late, opts);
    };
  }, ms);
}

/** Kennung des Elements mit Fokus, sofort gelesen */
const focused = (page: Page, attr: string) => page.evaluate((a) => (document.activeElement as HTMLElement | null)?.getAttribute(a) ?? null, attr);

test.describe("Mail", () => {
  const rows = (page: Page) => page.locator(".ml-list").first().locator(".ml-row[data-conv]");
  async function start(page: Page) {
    await page.goto(`${BIG}#/personal/mail`);
    await rows(page).nth(2).waitFor();
    await rows(page).first().click();
    await expect(rows(page).first()).toBeFocused();
  }

  test("spätes Zeichnen: Ende fokussiert die letzte, Pos1 die erste Konversation", async ({ page }) => {
    await spaetesZeichnen(page);
    await start(page);
    await page.keyboard.press("End");
    await expect(rows(page).last()).toHaveClass(/is-selected/);
    await expect(rows(page).last()).toBeFocused();
    await page.keyboard.press("Home");
    await expect(rows(page).first()).toHaveClass(/is-selected/);
    await expect(rows(page).first()).toBeFocused();
  });

  // scroll-springen.spec.ts:121 (voller Lauf auf 9c7703f81): der Fokus war auf `body` gefallen – die Liste wählte nach
  // Ende die letzte Konversation, der Fokus blieb weg. Jetzt kommt er mit, und das Protokoll sagt es (ohne Kennungen).
  test("Fokus auf body gefallen: Ende wählt und fokussiert die letzte Konversation, Protokollzeile", async ({ page }) => {
    await start(page);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await page.keyboard.press("End");
    await expect(rows(page).last()).toHaveClass(/is-selected/);
    await expect(rows(page).last()).toBeFocused();
    const log = await page.evaluate(async () => ((await window.__bergworkMod("platform/applog")) as { recentLog(): string[] }).recentLog().filter((l) => l.includes("Taste ohne Fokus")));
    expect(log).toEqual([expect.stringMatching(/ info \[mail\] Taste ohne Fokus in der Liste: Fokus zurück auf die Zeile \(Pos1\/Ende\)$/)]);
  });

  test("Text im Leser markiert: ↓ wählt weiter, holt den Fokus aber nicht in die Liste", async ({ page }) => {
    await start(page);
    const head = page.locator(".ml-reader .ml-reader-title").first();
    await head.waitFor();
    await head.evaluate((el) => {
      (document.activeElement as HTMLElement | null)?.blur();
      const range = document.createRange();
      range.selectNodeContents(el);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
    });
    const second = await rows(page).nth(1).getAttribute("data-conv");
    await page.keyboard.press("ArrowDown");
    await expect(rows(page).nth(1)).toHaveClass(/is-selected/);
    expect(await page.evaluate(() => document.activeElement?.closest(".ml-row")?.getAttribute("data-conv") ?? null)).not.toBe(second);
  });

  test("spätes Bild: ↓ bewegt den Fokus mit der Taste", async ({ page }) => {
    await spaetesBild(page);
    await start(page);
    const second = await rows(page).nth(1).getAttribute("data-conv");
    await page.keyboard.press("ArrowDown");
    expect(await focused(page, "data-conv")).toBe(second);
  });
});

test.describe("Kontakte", () => {
  const rows = (page: Page) => page.locator(".ct-list .ct-row[role=option]");
  async function start(page: Page) {
    await page.goto(`${BIG}#/company/contacts`);
    await rows(page).nth(3).waitFor();
    await rows(page).first().click();
    await expect(rows(page).first()).toBeFocused();
  }

  test("spätes Zeichnen: Ende fokussiert den letzten, Pos1 den ersten Kontakt", async ({ page }) => {
    await spaetesZeichnen(page);
    await start(page);
    await page.keyboard.press("End");
    await expect(rows(page).last()).toHaveClass(/is-selected/);
    await expect(rows(page).last()).toBeFocused();
    await page.keyboard.press("Home");
    await expect(rows(page).first()).toBeFocused();
  });

  test("spätes Bild: ↓ und Tippen-Sprung bewegen den Fokus mit der Taste", async ({ page }) => {
    await spaetesBild(page);
    await start(page);
    const second = await rows(page).nth(1).getAttribute("data-clip-id");
    await page.keyboard.press("ArrowDown");
    expect(await focused(page, "data-clip-id")).toBe(second);
    const prefix = (await rows(page).nth(3).locator(".ct-row-name").innerText()).trim().slice(0, 5).toLowerCase();
    await page.keyboard.type(prefix);
    const name = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.querySelector(".ct-row-name")?.textContent?.trim().toLowerCase() ?? "");
    expect(name.startsWith(prefix), `Fokus auf „${prefix}…“`).toBe(true);
  });
});

test.describe("Projekte", () => {
  test("spätes Zeichnen: Ende fokussiert die letzte Projektzeile", async ({ page }) => {
    await spaetesZeichnen(page);
    await page.goto(`${BIG}#/company/projects`);
    const rows = page.locator(".pv-table tbody tr[data-project-row]");
    await rows.nth(3).waitFor();
    await rows.first().focus();
    await page.keyboard.press("End");
    await expect(rows.last()).toBeFocused();
  });
});
