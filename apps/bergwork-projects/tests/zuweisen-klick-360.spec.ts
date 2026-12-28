// #360 (Windows-Abnahme 0.1.83, echte Klicks): Aufgabenmenü › „Zuweisen“ öffnete beim Überfahren, der Klick darauf
// klappte es wieder zu – wer hinfährt und klickt, sah das Untermenü kurz aufgehen und verschwinden. Am Touchscreen
// ebenso (Tippen = pointerenter + click). Jetzt wie Windows/macOS: Klick bzw. Tippen öffnet, schaltet nicht um.
// Hier echte Klicks (Maus fährt hin, verweilt wie ein Mensch, klickt) und ein echtes Tippen (Finger ~200 ms auf dem
// Glas), kein hover() als Ersatz für den Klick.
import { expect, test, type CDPSession, type Locator, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 }, timezoneId: "Europe/Berlin" });
test.setTimeout(90_000);

async function board(page: Page) {
  await page.goto("#/project/p-sonnenhain/tasks");
  const card = page.locator(".tk-card[data-task-id]").nth(1);
  await expect(card).toBeVisible({ timeout: 60_000 });
  return card;
}

const assignees = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const { getState } = await window.__bergworkMod("store/store");
    return [...getState().tasks.find((x) => x.id === id)!.assigneeIds];
  }, id);

const zuweisen = (page: Page) => page.getByRole("menuitem", { name: "Zuweisen", exact: true });
/** Das Untermenü „Zuweisen“: die Box mit den Personen (Häkchen-Zeilen) */
const personen = (page: Page) => page.getByRole("menu", { name: "Zuweisen", exact: true });

/** Maus wie ein Mensch: hinfahren, kurz verweilen (länger als die Öffnungspause), klicken */
async function mausKlick(page: Page, el: Locator, verweilen = 300) {
  const b = (await el.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 4 });
  await page.waitForTimeout(verweilen);
  await page.mouse.down();
  await page.waitForTimeout(60);
  await page.mouse.up();
}

/** Echtes Tippen über CDP: Finger setzt auf, bleibt `halten` ms, hebt ab */
async function tippen(cdp: CDPSession, el: Locator, halten = 200) {
  const b = (await el.boundingBox())!;
  const p = { x: b.x + Math.min(40, b.width / 2), y: b.y + b.height / 2 };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
  await new Promise((r) => setTimeout(r, halten));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test("Maus: „…“ › Zuweisen anklicken (nach dem Verweilen) → Personen bleiben offen, Person wählbar", async ({ page }) => {
  const card = await board(page);
  const id = (await card.getAttribute("data-task-id"))!;
  const before = await assignees(page, id);
  await card.hover();
  await mausKlick(page, card.locator(".tk-card-more"));
  await expect(zuweisen(page)).toBeVisible();
  await mausKlick(page, zuweisen(page));
  await expect(zuweisen(page)).toHaveAttribute("aria-expanded", "true");
  await expect(personen(page)).toBeVisible();
  // bleibt offen (alt: der Klick hatte es zugeklappt)
  await page.waitForTimeout(600);
  await expect(personen(page)).toBeVisible();
  const frei = personen(page).locator(".ui-menu-item[aria-checked='false']").first();
  await expect(frei).toBeVisible();
  await mausKlick(page, frei, 150);
  await expect.poll(() => assignees(page, id).then((a) => a.length)).toBe(before.length + 1);
});

test("Maus: Zuweisen sofort anklicken öffnet; ein zweiter Klick auf die Zeile schließt", async ({ page }) => {
  const card = await board(page);
  await card.click({ button: "right" });
  await zuweisen(page).click();
  await expect(personen(page)).toBeVisible();
  await page.waitForTimeout(400);
  await expect(personen(page)).toBeVisible();
  await zuweisen(page).click();
  await expect(personen(page)).toHaveCount(0);
});

test("Tastatur: Enter auf Zuweisen öffnet und führt hinein, ← zurück", async ({ page }) => {
  const card = await board(page);
  await card.click({ button: "right" });
  await zuweisen(page).focus();
  await page.keyboard.press("Enter");
  await expect(personen(page)).toBeVisible();
  await expect(personen(page).locator(".ui-menu-item").first()).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(personen(page)).toHaveCount(0);
  await expect(zuweisen(page)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(personen(page)).toBeVisible();
});

/** Stift über CDP (Surface-Stift): hinführen, aufsetzen, `halten` ms, abheben – Zeigertyp „pen“ */
async function stift(cdp: CDPSession, el: Locator, halten = 200) {
  const b = (await el.boundingBox())!;
  const p = { x: b.x + Math.min(40, b.width / 2), y: b.y + b.height / 2, pointerType: "pen" as const };
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p });
  await new Promise((r) => setTimeout(r, 150));
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...p });
  await new Promise((r) => setTimeout(r, halten));
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...p });
}

test("Stift: „…“ › Zuweisen antippen → Personen bleiben offen, Person wählbar", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  const card = await board(page);
  const id = (await card.getAttribute("data-task-id"))!;
  const before = await assignees(page, id);
  await card.hover();
  await stift(cdp, card.locator(".tk-card-more"), 80);
  await expect(zuweisen(page)).toBeVisible();
  await stift(cdp, zuweisen(page));
  await expect(personen(page)).toBeVisible();
  await page.waitForTimeout(600);
  await expect(personen(page)).toBeVisible();
  await stift(cdp, personen(page).getByRole("menuitemcheckbox", { checked: false }).first(), 80);
  await expect.poll(() => assignees(page, id).then((a) => a.length)).toBe(before.length + 1);
});

test.describe("Touchscreen (Windows-Tablet, breites Fenster)", () => {
  test.use({ hasTouch: true });

  // Menü mit der Maus geöffnet, „Zuweisen“ mit dem Finger getippt (Notebook mit Touchscreen): das ist MenuSub
  test("Maus öffnet das Menü, Finger tippt Zuweisen → Personen bleiben offen, Person wählbar", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    const card = await board(page);
    const id = (await card.getAttribute("data-task-id"))!;
    const before = await assignees(page, id);
    await card.click({ button: "right" });
    await expect(zuweisen(page)).toBeVisible();
    await tippen(cdp, zuweisen(page));
    await expect(personen(page)).toBeVisible();
    await page.waitForTimeout(600);
    await expect(personen(page)).toBeVisible();
    await tippen(cdp, personen(page).getByRole("menuitemcheckbox", { checked: false }).first(), 80);
    await expect.poll(() => assignees(page, id).then((a) => a.length)).toBe(before.length + 1);
  });

  // #395: ab 450 ms galt der Druck als langes Drücken, der Klick wurde verschluckt – im Menü passierte nichts
  test("Finger drückt länger (700 ms) → Zuweisen und Priorität öffnen, Person wählbar", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    const card = await board(page);
    const id = (await card.getAttribute("data-task-id"))!;
    const before = await assignees(page, id);
    await card.click({ button: "right" });
    await tippen(cdp, page.getByRole("menuitem", { name: "Priorität", exact: true }), 700);
    await expect(page.getByRole("menu", { name: "Priorität", exact: true })).toBeVisible();
    await tippen(cdp, zuweisen(page), 700);
    await expect(personen(page)).toBeVisible();
    await page.waitForTimeout(600);
    await expect(personen(page)).toBeVisible();
    await tippen(cdp, personen(page).getByRole("menuitemcheckbox", { checked: false }).first(), 700);
    await expect.poll(() => assignees(page, id).then((a) => a.length)).toBe(before.length + 1);
  });

  test("Playwright tap auf Zuweisen öffnet", async ({ page }) => {
    const card = await board(page);
    await card.click({ button: "right" });
    await zuweisen(page).tap();
    await expect(personen(page)).toBeVisible();
    await page.waitForTimeout(600);
    await expect(personen(page)).toBeVisible();
  });

  // Nur mit dem Finger: Aktionsblatt statt Kontextmenü (kein MenuSub) – Zuweisen geht dort auch
  test("Finger: „…“ › Zuweisen im Aktionsblatt → Person wählbar", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    const card = await board(page);
    const id = (await card.getAttribute("data-task-id"))!;
    const before = await assignees(page, id);
    await tippen(cdp, card.locator(".tk-card-more"), 80);
    // das Blatt fährt ein: tap() wartet, bis die Zeile still steht (CDP-Tippen träfe sonst die Nachbarzeile)
    await zuweisen(page).tap();
    await expect(personen(page)).toBeVisible();
    await personen(page).getByRole("menuitemcheckbox", { checked: false }).first().tap();
    await expect.poll(() => assignees(page, id).then((a) => a.length)).toBe(before.length + 1);
  });
});
