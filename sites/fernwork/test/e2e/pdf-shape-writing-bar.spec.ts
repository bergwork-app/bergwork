// While the text of a shape is written the bar has text tools (size, Bold, Italic, colour) instead of fill and stroke, on the
// desktop and on a phone (2026-12-24, inventory on the phone format). The look is a draft beside the words: both go into the
// document together when the writing ends, one Undo step.
import { expect, test, type Page } from '@playwright/test';
import { gotoEditor, openPdf, planFixture, shippedDefaults, waitIdle } from './support/editor';
import { selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });
test.setTimeout(120_000);

const field = (page: Page) => page.getByRole('textbox', { name: 'Text in the shape' });
const bar = (page: Page) => page.locator('.oo-pdf-mini-toolbar').filter({ visible: true });
const shape = (page: Page) => page.locator('.oo-pdf-object.type-rect').first();
const look = (page: Page) => field(page).evaluate(node => { const s = getComputedStyle(node); return { weight: s.fontWeight, style: s.fontStyle, color: s.color }; });
const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true }).filter({ visible: true }).first();

async function drawn(page: Page) {
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await selectPdfTool(page, 'Rect');
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.mouse.move(sheet.x + sheet.width * 0.3, sheet.y + sheet.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(sheet.x + sheet.width * 0.6, sheet.y + sheet.height * 0.35, { steps: 6 });
  await page.mouse.up();
  await waitIdle(page);
}
async function write(page: Page) {
  const box = (await shape(page).boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await expect(field(page)).toBeFocused();
}
const written = (page: Page) => shape(page).evaluate(node => (node as any).pdfShape?.shapeText || null);

test('size, Bold, Italic and colour while writing: the field stays open, all of it is one Undo step', async ({ page }, info) => {
  await drawn(page);
  await write(page);
  await expect(bar(page).getByRole('button', { name: 'Bold', exact: true })).toBeVisible();
  await expect(bar(page).getByRole('button', { name: 'Fill colour', exact: true })).toHaveCount(0);
  await page.keyboard.type('Tor');
  await bar(page).getByRole('button', { name: 'Bold', exact: true }).click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.press('Control+i');
  await page.keyboard.type(' West');
  expect(await look(page)).toMatchObject({ weight: '700', style: 'italic' });
  // A number is typed in the bar: the writing waits, and goes on behind the words.
  const size = bar(page).getByLabel('Text size').first();
  await size.click();
  await expect(field(page)).toBeVisible();
  await size.fill('22');
  await size.press('Enter');
  await expect(field(page)).toBeFocused();
  await page.keyboard.type('!');
  await bar(page).getByRole('button', { name: 'Text colour', exact: true }).click();
  await page.getByRole('dialog', { name: 'Text colour' }).getByRole('button').nth(3).click();
  await expect(field(page)).toBeFocused();
  await page.screenshot({ path: info.outputPath('writing.png') });
  const colour = (await look(page)).color;
  await page.keyboard.press('Escape');
  await expect(field(page)).toHaveCount(0);
  await waitIdle(page);
  expect(await written(page)).toMatchObject({ text: 'Tor West!', fontWeight: '700', fontStyle: 'italic', fontSize: 22 });
  expect(colour).not.toBe('rgb(0, 0, 0)');
  // The bar is the shape's again.
  await expect(bar(page).getByRole('button', { name: 'Fill colour', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('after.png') });
  await undo(page).click();
  await waitIdle(page);
  expect(await written(page)).toBeNull();
});

test('a Bold alone is kept, a size still being typed counts when a press on the page ends the writing, no words no step', async ({ page }) => {
  await drawn(page);
  await write(page);
  await page.keyboard.type('Tor');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await write(page);
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  expect(await written(page)).toMatchObject({ text: 'Tor', fontWeight: '700' });

  await write(page);
  const size = bar(page).getByLabel('Text size').first();
  await size.click();
  await size.fill('30');
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.mouse.click(sheet.x + sheet.width * 0.05, sheet.y + sheet.height * 0.6);
  await expect(field(page)).toHaveCount(0);
  await waitIdle(page);
  expect(await written(page)).toMatchObject({ text: 'Tor', fontSize: 30, fontWeight: '700' });
});

test('a look without words leaves no text and no Undo step', async ({ page }) => {
  await drawn(page);
  await write(page);
  await bar(page).getByRole('button', { name: 'Bold', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(field(page)).toHaveCount(0);
  expect(await written(page)).toBeNull();
  await undo(page).click(); // the only step is the shape itself
  await expect(shape(page)).toHaveCount(0, { timeout: 15_000 });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 412, height: 786 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

  test('the typing bar has the text tools, also when written text is opened again and all of it is marked', async ({ page }, info) => {
    await drawn(page);
    await write(page);
    const typing = page.locator('.oo-pdf-phone-card.is-typing');
    const tools = async (name: string, width = 412) => {
      await page.setViewportSize({ width, height: 420 }); // the keyboard is open
      for (const label of ['Save PDF', 'Bold', 'Italic', 'Text colour']) {
        const button = typing.getByRole('button', { name: label, exact: true });
        await expect(button, label).toBeInViewport({ ratio: 0.99 });
        const box = (await button.boundingBox())!;
        const covered = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.oo-pdf-card-done, .oo-ui-button.is-primary'), [box.x + box.width / 2, box.y + box.height / 2]);
        expect(covered, `${label} is not under Done`).toBe(false);
      }
      await expect(typing.getByLabel('Text size').first()).toBeInViewport({ ratio: 0.99 });
      await expect(typing.getByRole('button', { name: 'Done', exact: true })).toBeInViewport({ ratio: 0.99 });
      await expect(typing.getByRole('button', { name: 'Fill colour', exact: true })).toHaveCount(0);
      await page.screenshot({ path: info.outputPath(`${name}.png`) });
    };
    await page.keyboard.type('Tor');
    await tools('first');
    await tools('narrow', 360);
    await typing.getByRole('button', { name: 'Done', exact: true }).tap();
    await page.setViewportSize({ width: 412, height: 786 });
    await expect(field(page)).toHaveCount(0);
    await waitIdle(page);

    await write(page);
    await tools('again');
    await typing.getByRole('button', { name: 'Bold', exact: true }).tap();
    await expect(field(page), 'the keyboard stays open').toBeFocused();
    await typing.getByRole('button', { name: 'Done', exact: true }).tap();
    await waitIdle(page);
    expect(await written(page)).toMatchObject({ text: 'Tor', fontWeight: '700' });
  });

  test('a number typed in the card leaves the page where it was once the keyboard has closed', async ({ page }, info) => {
    await drawn(page);
    const box = (await shape(page).boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + 1);
    const radius = page.locator('.oo-pdf-phone-card').getByLabel('Corner radius').first();
    await expect(radius).toBeVisible();
    await page.waitForTimeout(700); // the shape has come above its card
    const before = (await shape(page).boundingBox())!;
    await radius.tap();
    await expect(radius).toBeFocused();
    await page.setViewportSize({ width: 412, height: 420 });
    await page.waitForTimeout(500);
    await radius.fill('14');
    await radius.press('Enter');
    await page.setViewportSize({ width: 412, height: 786 });
    await waitIdle(page);
    await page.screenshot({ path: info.outputPath('radius.png') });
    await expect.poll(async () => Math.abs((await shape(page).boundingBox())!.y - before.y), { timeout: 10_000 }).toBeLessThan(4);
    await expect(radius).toHaveValue('14');
  });

  // The one-row card: with text the shape has two tools more, and the fields shrank until they lay on top of each other.
  test('held sideways, no tool of a shape with text lies on another one', async ({ page }, info) => {
    await drawn(page);
    await write(page);
    await page.keyboard.type('Tor');
    await page.locator('.oo-pdf-phone-card.is-typing').getByRole('button', { name: 'Done', exact: true }).tap();
    await waitIdle(page);
    const card = page.locator('.oo-pdf-phone-card');
    for (const [width, height] of [[866, 308], [606, 256]]) {
      await page.setViewportSize({ width, height });
      await expect(card).toHaveClass(/is-one-row/);
      await expect(card.getByLabel('Text size').first()).toBeAttached();
      await page.screenshot({ path: info.outputPath(`row-${width}.png`) });
      const overlaps = await card.evaluate(node => {
        const seen = [...node.querySelectorAll('button, input, .oo-ui-card-title')]
          .map(part => ({ part, name: part.getAttribute('aria-label') || part.textContent || part.tagName, box: part.getBoundingClientRect() }))
          .filter(({ box }) => box.width > 0 && box.height > 0);
        const found: string[] = [];
        for (const [at, a] of seen.entries()) for (const b of seen.slice(at + 1)) {
          if (a.part.contains(b.part) || b.part.contains(a.part)) continue;
          // Head and tools: what is scrolled out of the row is not on the head.
          if (!!a.part.closest('.oo-ui-card-tools') !== !!b.part.closest('.oo-ui-card-tools')) continue;
          const wide = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
          const high = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
          if (wide > 2 && high > 2) found.push(`${a.name} / ${b.name}: ${Math.round(wide)} px`);
        }
        const [head, row] = ['.oo-ui-card-head', '.oo-ui-card-row'].map(name => node.querySelector(name)!);
        const end = Math.max(...[...head.querySelectorAll('button')].map(button => button.getBoundingClientRect().right));
        if (end > row.getBoundingClientRect().left + 1) found.push('the head runs into the tools');
        return found;
      });
      expect(overlaps, `${width}×${height}`).toEqual([]);
      const size = card.getByLabel('Text size').first();
      await size.scrollIntoViewIfNeeded();
      expect(await size.evaluate(input => input.scrollWidth <= input.clientWidth + 1), 'the size is readable').toBe(true);
    }
  });
});
