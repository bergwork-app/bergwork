// The bar on the keyboard while a line of the page or a text box is written on a phone: Save and Done stay, only the
// tools between them move sideways, and an arrow says that there are more. At 360 px a long font name took the room of
// the text colour, which came after several swipes, and Save went away with them.
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { shippedDefaults, waitIdle } from './support/editor';
import { selectPdfTool } from './util';

test.use({ isMobile: true, hasTouch: true, deviceScaleFactor: 2,
  storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });
test.setTimeout(120_000);

async function open(page: Page, width: number, { font = '', locale = 'en' } = {}) {
  await page.setViewportSize({ width, height: 786 });
  await page.route('**/tools/js/pdf-tools-shell.js*', async route => {
    const response = await route.fetch(), source = await response.text(), mount = 'controller = bundle.mount(host, {';
    expect(source).toContain(mount);
    await route.fulfill({ response, body: source.replace(mount, `${mount} locale: '${locale}',`) });
  });
  const pdf = await PDFDocument.create();
  const face = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([595, 842]).drawText('Chapter one', { x: 50, y: 700, size: 22, font: face });
  await pdf.flush();
  if (font) (pdf.context.lookup(face.ref) as any).set(PDFName.of('BaseFont'), PDFName.of(font));
  await page.goto('/tools/pdf-tools#document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first()
    .setInputFiles({ name: 'offer.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
}
async function writeLine(page: Page, width: number) {
  await page.locator('.oo-pdf-toolbar').getByRole('button', { name: /^(Edit PDF|PDF bearbeiten)$/u }).tap();
  const line = page.locator('.oo-pdf-textbox[data-source-text^="Chapter one"]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  // Two taps of a finger. A mouse double click is repeated by the test tool while the page zooms to the line: that press met
  // the handle of the marked word instead, which only a finger takes.
  const box = (await line.boundingBox())!;
  for (let tap = 0; tap < 2; tap += 1) await page.touchscreen.tap(box.x + box.width / 3, box.y + box.height / 2);
  const field = page.locator('.oo-pdf-textbox textarea');
  await expect(field).toBeFocused({ timeout: 15_000 });
  await page.setViewportSize({ width, height: 420 }); // the keyboard is open
  return field;
}

const card = (page: Page) => page.locator('.oo-pdf-phone-card.is-typing');
const parts = (page: Page) => {
  const bar = card(page);
  return {
    save: bar.locator('.oo-ui-card-lead button'), done: bar.locator('.oo-ui-card-done'),
    font: bar.locator('.oo-pdf-select-trigger'), bold: bar.locator('[data-pdf-action="Bold"]'),
    colour: bar.locator('.oo-pdf-color-well, input[type="color"]').first(),
  };
};
/** In the window, a finger's size, and the thing a finger in its middle and at its edges meets. */
async function inReach(page: Page, which: (keyof ReturnType<typeof parts>)[]) {
  for (const name of which) {
    const part = parts(page)[name];
    await expect(part, name).toBeInViewport({ ratio: 0.99 });
    const state = await part.evaluate(node => {
      const box = node.getBoundingClientRect(), y = box.top + box.height / 2;
      return { width: box.width, height: box.height,
        free: [box.left + 3, box.left + box.width / 2, box.right - 3].every(x => {
          const hit = document.elementFromPoint(x, y);
          return Boolean(hit && (node.contains(hit) || hit.contains(node) && hit.tagName === 'LABEL'));
        }) };
    });
    expect(state.free, `${name} is not covered`).toBe(true);
    expect(state.width, `${name} width`).toBeGreaterThanOrEqual(43.9);
    expect(state.height, `${name} height`).toBeGreaterThanOrEqual(43.9);
  }
}
const places = async (page: Page) => [await parts(page).save.boundingBox(), await parts(page).done.boundingBox()];
const toEnd = (page: Page) => card(page).locator('.oo-ui-card-tools').evaluate(node => { node.scrollLeft = node.scrollWidth; });
const marked = (page: Page) => page.evaluate(() => {
  const field = document.activeElement as HTMLTextAreaElement;
  return field.tagName === 'TEXTAREA' ? [field.selectionStart, field.selectionEnd] : field.tagName;
});

for (const [width, font, locale] of [[360, 'NimbusSansNarrow-Regular', 'de'], [360, '', 'en'], [390, 'NimbusSansNarrow-Regular', 'en'], [412, '', 'de']] as const) {
  test(`${width} px, ${font ? 'long' : 'short'} font name, ${locale}: font, Bold and colour without a swipe; Save and Done stay`, async ({ page }) => {
    await open(page, width, { font, locale });
    await writeLine(page, width);
    await inReach(page, ['save', 'font', 'bold', 'colour', 'done']);
    const before = await places(page);
    const more = card(page).locator('.oo-ui-card-more');
    await expect(more).toHaveClass(/is-end/);
    await more.tap(); // the arrow brings the next tools and does not press the one below it
    await expect(card(page).locator('.oo-ui-card-more.is-start')).toBeVisible();
    await expect(card(page).locator('[data-pdf-action="Italic"]')).toHaveAttribute('aria-pressed', 'false');
    await toEnd(page);
    await expect(more).toHaveCount(1);
    await expect(more).toHaveClass(/is-start/);
    await expect(card(page).locator('.oo-pdf-mini-align button').last()).toBeInViewport({ ratio: 0.99 });
    expect(await places(page), 'Save and Done have not moved').toEqual(before);
    await inReach(page, ['save', 'done']);
  });
}

test('a tap on the bar keeps the open text, its focus and its marked words; the colours open in full', async ({ page }, info) => {
  await open(page, 360, { font: 'NimbusSansNarrow-Regular' });
  const field = await writeLine(page, 360);
  const { bold, colour } = parts(page);
  await field.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, 7));
  const row = (await card(page).locator('.oo-ui-card-row').boundingBox())!;
  await page.touchscreen.tap(row.x + row.width / 2, row.y + 1); // beside the controls
  expect(await marked(page), 'beside the controls').toEqual([0, 7]);
  await card(page).locator('.oo-ui-card-more').tap();
  expect(await marked(page), 'the arrow').toEqual([0, 7]);
  await card(page).locator('.oo-ui-card-more.is-start').tap();
  await expect(card(page).locator('.oo-ui-card-more.is-start')).toHaveCount(0);
  await colour.tap();
  const red = page.getByRole('dialog', { name: 'Text colour' }).getByRole('button', { name: 'Red', exact: true });
  await expect(red).toBeInViewport({ ratio: 0.99 });
  expect(await red.evaluate(node => {
    const box = node.getBoundingClientRect();
    return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === node;
  }), 'the colours are not cut off by the bar').toBe(true);
  await page.screenshot({ path: info.outputPath('colours.png') });
  await red.tap();
  await expect(page.getByRole('dialog', { name: 'Text colour' })).toHaveCount(0);
  await expect.poll(() => marked(page), { message: 'after the colour', timeout: 15_000 }).toEqual([0, 7]);
  await expect(colour).toHaveAttribute('title', /#dc2626/iu, { timeout: 15_000 });
  await bold.tap();
  await expect(bold).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await expect.poll(() => marked(page), { message: 'after Bold', timeout: 15_000 }).toEqual([0, 7]);
  await parts(page).done.tap();
  await expect(page.locator('.oo-pdf-textbox textarea')).toHaveCount(0, { timeout: 15_000 });
  await waitIdle(page);
});

test('a new text box: Save and Done at the ends, no arrow without tools; with very little height only Done is left', async ({ page }) => {
  await open(page, 360);
  await selectPdfTool(page, 'Text');
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.touchscreen.tap(sheet.x + sheet.width * 0.2, sheet.y + sheet.height * 0.5);
  await expect(page.locator('.oo-pdf-object textarea').first()).toBeFocused({ timeout: 15_000 });
  await page.keyboard.type('New');
  await page.setViewportSize({ width: 360, height: 420 });
  await inReach(page, ['save', 'done']);
  await expect(card(page).locator('.oo-ui-card-more')).toHaveCount(0);
  await page.setViewportSize({ width: 866, height: 71 });
  await expect(parts(page).save).toBeInViewport({ ratio: 0.99 });
  await expect(parts(page).done).toBeInViewport({ ratio: 0.99 });
  await page.setViewportSize({ width: 606, height: 41 });
  await expect(parts(page).save).toBeHidden();
  await expect(parts(page).done).toBeInViewport({ ratio: 0.9 });
});
