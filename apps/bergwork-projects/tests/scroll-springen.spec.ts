// Springen in langen Listen (0.1.18, Rückmeldung 22.11.2026: ein Knopf für ganz nach oben und ganz nach unten): der Knopf
// „Nach oben“ erscheint erst nach mehr als zwei Bildschirmhöhen und verschwindet oben, Pos1/Ende springen (nicht aus
// Textfeldern), der Chat zeigt „Zu den neuesten“ erst, wenn die neueste Nachricht aus dem Bild ist, am Handy holt das
// Tippen auf die Kopfleiste die Liste nach oben. Gemeinsamer Baustein: packages/ui-bergwork/schliff/scroll/scrollJump.tsx.
// Lauf: BERGWORK_TEST_URL=http://127.0.0.1:<port>/projects/ npx playwright test tests/scroll-springen.spec.ts
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
import { leerlauf } from "./laden";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

/** große Beispieldaten (~300 Projekte, Tausende Kontakte) */
const BIG = "?seed=gross";

async function open(page: Page, hash: string, list: string) {
  await page.goto(`${BIG}${hash}`);
  const el = page.locator(list).first();
  await el.waitFor();
  // Liste muss lang genug sein (sonst prüfte der Test nichts)
  await expect.poll(() => el.evaluate((e) => e.scrollHeight / e.clientHeight), { timeout: 60_000 }).toBeGreaterThan(4);
  // Start der großen Beispieldaten fertig: sonst kam der Knopf nach dem Bildlauf unter Last erst nach > 5 s (#361)
  await leerlauf(page);
  return el;
}
const top = (l: Locator) => l.evaluate((e) => e.scrollTop);
const gap = (l: Locator) => l.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight);
const scrollScreens = (l: Locator, n: number) => l.evaluate((e, k) => (e.scrollTop = e.clientHeight * k), n);

test.describe("Desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Projektleiste: Knopf erst nach zwei Bildschirmhöhen, springt weich nach oben und verschwindet", async ({ page }) => {
    const list = await open(page, "#/personal/mail", ".sidebar-list");
    const btn = list.locator(".bw-jump");
    await expect(btn).toHaveCount(0);
    await scrollScreens(list, 1.5);
    await page.waitForTimeout(200);
    await expect(btn).toHaveCount(0);
    await scrollScreens(list, 3);
    await expect(btn).toBeVisible();
    await expect(btn).toHaveAttribute("aria-label", "Nach oben");
    await expect(btn).toHaveAttribute("data-tip", /Nach oben\s+Pos1/);
    // unten rechts in der Liste, über der sichtbaren Unterkante
    const lb = (await list.boundingBox())!;
    const bb = (await btn.boundingBox())!;
    expect(bb.x + bb.width).toBeGreaterThan(lb.x + lb.width - 40);
    expect(bb.y + bb.height).toBeLessThan(lb.y + lb.height);
    expect(bb.y + bb.height).toBeGreaterThan(lb.y + lb.height - 60);
    await btn.click();
    await expect.poll(() => top(list)).toBe(0);
    await expect(btn).toHaveCount(0);
  });

  test("Projekttabelle und Mailliste: derselbe Knopf", async ({ page }) => {
    for (const [hash, sel] of [
      ["#/company/projects", ".pv-scroll"],
      ["#/personal/mail", ".ml-list"],
    ] as const) {
      const list = await open(page, hash, sel);
      await scrollScreens(list, 3);
      const btn = list.locator(".bw-jump");
      await expect(btn, sel).toBeVisible();
      await btn.click();
      await expect.poll(() => top(list), { message: sel }).toBe(0);
    }
  });

  test("Pos1/Ende springen in der Liste mit dem Fokus – auch in gefensterten Listen ganz ans Ende", async ({ page }) => {
    const list = await open(page, "#/personal/mail", ".sidebar-list");
    await list.locator("button:visible").first().focus();
    await page.keyboard.press("End");
    await expect.poll(() => gap(list)).toBeLessThan(3);
    await page.keyboard.press("Home");
    await expect.poll(() => top(list)).toBe(0);

    // Notizbücher (gefenstert, ~30 Bildschirme): Ende steht wirklich am Ende
    const tree = await open(page, "#/company/notes", ".nt-nav-body");
    await tree.locator("button:visible").first().focus();
    await page.keyboard.press("End");
    await expect.poll(() => gap(tree), { timeout: 5000 }).toBeLessThan(3);
  });

  test("Pos1/Ende nach einem Klick in die Liste, auch wenn der Fokus danach auf dem Dokument liegt", async ({ page }) => {
    const list = await open(page, "#/company/contacts", ".ct-list");
    const b = (await list.boundingBox())!;
    // Klick auf eine Gruppenüberschrift (kein Fokusziel)
    await page.mouse.click(b.x + b.width / 2, b.y + 12);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("End");
    await expect.poll(() => gap(list), { timeout: 5000 }).toBeLessThan(3);
    await page.keyboard.press("Home");
    await expect.poll(() => top(list)).toBe(0);
  });

  test("Pos1/Ende im Suchfeld bleiben beim Text", async ({ page }) => {
    const list = await open(page, "#/personal/mail", ".sidebar-list");
    await scrollScreens(list, 2);
    const before = await top(list);
    await page.getByRole("button", { name: "Projekte durchsuchen" }).first().click();
    const field = page.getByRole("textbox", { name: "Projekt suchen" });
    await field.focus();
    await field.press("Home");
    await field.press("End");
    await page.waitForTimeout(700);
    expect(before).toBeGreaterThan(0);
    expect(await top(list)).toBe(before);
  });

  test("Dateien: Pos1/Ende bewegen weiter den Cursor (Explorer), die Liste springt mit", async ({ page }) => {
    await page.goto(`${BIG}#/company/files`);
    const body = page.locator(".fx-body");
    await body.waitFor();
    const items = body.locator(".fx-item");
    await items.first().waitFor();
    await items.first().click();
    await page.keyboard.press("End");
    await expect(items.last()).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => gap(body)).toBeLessThan(60);
    await page.keyboard.press("Home");
    await expect(items.first()).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => top(body)).toBeLessThan(60);
  });

  test("Mail: Pos1/Ende wählen die erste bzw. letzte Konversation (Outlook), die Liste springt mit", async ({ page }) => {
    const list = await open(page, "#/personal/mail", ".ml-list");
    const rows = list.locator(".ml-row[data-conv]");
    await rows.first().click();
    await page.keyboard.press("End");
    await expect.poll(() => gap(list), { timeout: 5000 }).toBeLessThan(3);
    await expect(rows.last()).toHaveClass(/is-selected/);
    await expect(rows.last()).toBeFocused();
    await page.keyboard.press("Home");
    await expect.poll(() => top(list), { timeout: 5000 }).toBe(0);
    await expect(rows.first()).toHaveClass(/is-selected/);
    await expect(rows.first()).toBeFocused();
  });

  test("„Bewegung reduzieren“: der Sprung ist sofort da", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const list = await open(page, "#/company/projects", ".pv-scroll");
    await scrollScreens(list, 4);
    await list.locator(".bw-jump").click();
    expect(await top(list)).toBe(0);
  });

  test("Chat: „Zu den neuesten“ erst, wenn die neueste Nachricht ganz aus dem Bild ist; Ende springt dorthin", async ({ page }) => {
    await page.goto(`${BIG}#/personal/chat`);
    await page.locator(".cht-row").first().click();
    const body = page.locator(".cht-conv .cht-body");
    await expect.poll(() => body.evaluate((e) => e.scrollHeight / e.clientHeight), { timeout: 30_000 }).toBeGreaterThan(2);
    await expect.poll(() => gap(body)).toBeLessThan(60);
    const pill = page.locator(".cht-conv .cht-jump");
    // ein Stück hoch: noch keine Pille
    await body.evaluate((e) => (e.scrollTop = e.scrollHeight - e.clientHeight * 1.5));
    await page.waitForTimeout(200);
    await expect(pill).toHaveCount(0);
    // weiter hoch: Pille mit Text
    await body.evaluate((e) => (e.scrollTop = e.scrollHeight - e.clientHeight * 2.6));
    await expect(pill).toBeVisible();
    await expect(pill).toHaveText("Zu den neuesten");
    // Ende (Fokus im Verlauf) springt zur neuesten
    await body.locator(".cht-msg").first().click({ position: { x: 4, y: 4 } });
    await page.keyboard.press("End");
    await expect.poll(() => gap(body), { timeout: 5000 }).toBeLessThan(60);
    await expect(pill).toHaveCount(0);
  });
});

test.describe("Handy 390 px", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("Projektliste: Knopf mittig (rechts liegt der Plus-Knopf), Tippen auf die Kopfleiste holt nach oben", async ({ page }) => {
    const list = await open(page, "#/company/projects", ".pv-mlist");
    await scrollScreens(list, 3);
    const btn = list.locator(".bw-jump");
    await expect(btn).toBeVisible();
    const bb = (await btn.boundingBox())!;
    expect(Math.abs(bb.x + bb.width / 2 - 195)).toBeLessThan(12);
    expect(bb.width).toBeGreaterThanOrEqual(40);
    await btn.tap();
    await expect.poll(() => top(list)).toBe(0);

    // Kopfleiste: freie Stelle rechts neben dem Kontext
    await scrollScreens(list, 1);
    const bar = (await page.locator("header.titlebar").boundingBox())!;
    const spacer = (await page.locator("header.titlebar .titlebar-spacer").boundingBox())!;
    await page.touchscreen.tap(spacer.x + spacer.width / 2, bar.y + bar.height / 2);
    await expect.poll(() => top(list)).toBe(0);
  });
});

test.describe("Englisch", () => {
  test.use({ locale: "en-US", viewport: { width: 1440, height: 900 } });

  test("Back to top · Home", async ({ page }) => {
    const list = await open(page, "#/personal/mail", ".sidebar-list");
    await scrollScreens(list, 3);
    const btn = list.locator(".bw-jump");
    await expect(btn).toHaveAttribute("aria-label", "Back to top");
    await expect(btn).toHaveAttribute("data-tip", /Back to top\s+Home/);
  });
});
