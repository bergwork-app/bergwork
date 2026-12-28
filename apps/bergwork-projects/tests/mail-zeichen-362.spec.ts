// #362 (aus #356, Punkt 3): Weist man eine Aufgabe einem Kollegen zu, schickt Planner ihm eine Mail. Angekündigt war das
// nur im Tooltip – am Handy und am Touchscreen gibt es keinen. Jetzt trägt jeder solche Eintrag ein kleines Mail-Zeichen,
// sichtbar ohne Hover, und den Satz „Planner schickt … eine Mail“ als aria-description: Aufgabenmenü › Zuweisen,
// Personenwähler (Zuständig), Zuständige im Anlegen-Fenster, am Handy das Aktionsblatt der Aufgabe › Zuweisen.
// Geprüft wird nur, was ohne Hover dasteht (kein hover() auf die Zeile, Mail-Symbol über die lucide-Klasse, damit der alte
// Stand fair verglichen wird). Bilder je Ansicht in den Testausgaben, mit BERGWORK_SHOTS=<ordner> dort.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
test.beforeEach(klassischVorab);

const shots = process.env.BERGWORK_SHOTS;
const MAIL = /Planner schickt .+ eine Mail/;

async function shot(page: Page, name: string) {
  await page.evaluate(() => {
    for (const x of document.querySelectorAll<HTMLElement>(".app-toast, .tip-card")) x.style.display = "none";
  });
  await page.waitForTimeout(250);
  const path = shots ? `${shots}/${name}.png` : test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { path, contentType: "image/png" });
}

/** Mail-Zeichen in der Zeile: da, sichtbar, mit Fläche; die Zeile sagt es dem Screenreader */
async function zeichen(row: Locator) {
  const mark = row.locator("svg.lucide-mail");
  await expect(mark).toHaveCount(1);
  await expect(mark).toBeVisible();
  const b = (await mark.boundingBox())!;
  expect(b.width).toBeGreaterThanOrEqual(12);
  await expect(row).toHaveAttribute("aria-description", MAIL);
}

const ich = (page: Page) => page.evaluate(async () => {
  const { getState } = await window.__bergworkMod("store/store");
  const s = getState();
  return s.people.find((p) => p.id === s.me)!.name;
});

for (const width of [1600, 754]) {
  test.describe(`Desktop ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("Aufgabenmenü › Zuweisen: Kollegen tragen das Mail-Zeichen, ich und Zugewiesene nicht", async ({ page }) => {
      await page.goto("#/project/p-sonnenhain/tasks");
      const card = page.locator(".tk-card[data-task-id]").first();
      await expect(card).toBeVisible({ timeout: 60_000 });
      const me = await ich(page);
      await card.click({ button: "right" });
      const zuweisen = page.getByRole("menuitem", { name: "Zuweisen", exact: true });
      await zuweisen.click();
      const sub = page.getByRole("menu", { name: "Zuweisen", exact: true });
      await expect(sub).toBeVisible();
      const frei = sub.locator(".ui-menu-item[aria-checked='false']").filter({ hasNotText: me });
      expect(await frei.count()).toBeGreaterThan(0);
      // alle freien Kollegen, auch die, über denen die Maus nicht steht
      for (let i = 0; i < (await frei.count()); i += 1) await zeichen(frei.nth(i));
      for (const row of await sub.locator(".ui-menu-item[aria-checked='true']").all()) await expect(row.locator("svg.lucide-mail")).toHaveCount(0);
      await expect(sub.locator(".ui-menu-item", { hasText: me }).locator("svg.lucide-mail")).toHaveCount(0);
      // Desktop: der Tooltip bleibt
      await expect(frei.first()).toHaveAttribute("data-tip", MAIL);
      await shot(page, `mail-zeichen-362-menue-${width}`);
    });

    test("Personenwähler (Zuständig): Kollegen tragen das Mail-Zeichen", async ({ page }) => {
      await page.goto("#/project/p-sonnenhain/tasks");
      await expect(page.locator(".tk-card[data-task-id]").first()).toBeVisible({ timeout: 60_000 });
      const me = await ich(page);
      await page.getByRole("button", { name: /^Zuständig:/ }).first().click();
      const pop = page.locator(".tk-popover").filter({ has: page.locator(".tk-pick-row") });
      await expect(pop).toBeVisible();
      const frei = pop.locator(".tk-pick-row[aria-pressed='false']").filter({ hasNotText: me }).filter({ hasNot: page.locator(".tk-ext-av") });
      expect(await frei.count()).toBeGreaterThan(0);
      for (let i = 0; i < Math.min(4, await frei.count()); i += 1) await zeichen(frei.nth(i));
      await expect(pop.locator(".tk-pick-row", { hasText: me }).locator("svg.lucide-mail")).toHaveCount(0);
      await shot(page, `mail-zeichen-362-picker-${width}`);
    });

    test("Aufgabe aus Mail › Zuständige: Kollegen in der Liste und gewählt am Chip tragen das Mail-Zeichen", async ({ page }) => {
      await page.goto("#/personal/mail");
      await page.locator(".ml-row").filter({ hasText: "Neue Halle – wo genau abstecken?" }).click({ button: "right" });
      await page.locator("[role='menuitem']").filter({ hasText: "Aufgabe erstellen" }).last().click();
      const dialog = page.locator(".pp-dialog");
      await expect(dialog).toBeVisible();
      const chip = dialog.locator(".tp-chip[data-tp='people']");
      await expect(chip).toContainText("Ich");
      // nur ich: kein Zeichen am Chip
      await expect(chip.locator("svg.lucide-mail")).toHaveCount(0);
      await chip.click();
      const me = await ich(page);
      const opts = dialog.locator(".tp-pop .tp-opt");
      const kollege = opts.filter({ hasNotText: me }).filter({ hasNotText: "Niemand" }).first();
      await zeichen(kollege);
      await expect(opts.filter({ hasText: me }).locator("svg.lucide-mail")).toHaveCount(0);
      await shot(page, `mail-zeichen-362-anlegen-${width}`);
      await kollege.click();
      await page.keyboard.press("Escape");
      await zeichen(chip);
    });
  });
}

test.describe("Handy (Touch, Aktionsblatt)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("Aufgabe lang drücken › Zuweisen: Kollegen tragen das Mail-Zeichen im Aktionsblatt", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/tasks");
    const row = page.locator(".tk-mrow").first();
    await expect(row).toBeVisible({ timeout: 60_000 });
    const me = await ich(page);
    const b = (await row.boundingBox())!;
    const c = await page.context().newCDPSession(page);
    await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
    await page.waitForTimeout(650);
    await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    const sheet = page.locator(".bw-asheet");
    await expect(sheet).toBeVisible();
    await sheet.locator(".tk-sq", { hasText: "Zuweisen" }).tap();
    await expect(sheet.locator(".bw-asheet-title")).toHaveText("Zuweisen");
    const frei = sheet.locator(".bw-asheet-row[aria-checked='false']").filter({ hasNotText: me });
    expect(await frei.count()).toBeGreaterThan(0);
    for (let i = 0; i < Math.min(4, await frei.count()); i += 1) await zeichen(frei.nth(i));
    await expect(sheet.locator(".bw-asheet-row", { hasText: me }).locator("svg.lucide-mail")).toHaveCount(0);
    // das Zeichen steht rechts in der Zeile, nach dem Namen
    const first = frei.first();
    const [name, mark] = [await first.locator(".bw-asheet-label").boundingBox(), await first.locator("svg.lucide-mail").boundingBox()];
    expect(mark!.x).toBeGreaterThan(name!.x);
    await shot(page, "mail-zeichen-362-handy");
  });
});
