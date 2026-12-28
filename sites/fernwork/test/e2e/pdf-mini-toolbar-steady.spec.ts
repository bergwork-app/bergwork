// Wave 20 (a), (b), (f): the mini toolbar of a text keeps its spot while the same text is selected and edited, seen
// as the user sees it: an office PDF (a LibreOffice Writer export with a running header, centred title lines and a
// multi-line italic paragraph, test/fixtures/writer-office-letter.fodt), the editor's shipped defaults (mini toolbar
// and snapping on), a real mouse, the bar's rectangle on screen after every click.
// (a) clicking into the text flipped the bar between above and below it; (b) Bold or a size step moved the bar away
// from under the pointer. (f) the bar is torn down and built again on the way from selected to editing: that group is
// the acceptance test for the per-object state rebuild (Florian, 2026-11-15); green since Umbau U3a (one bar per selection).
// (g) one form for the selected text, marked characters and a caret (PDF-F42 S7).
import { test, expect, Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { deviceOptions, shippedDefaults, gotoEditor, openPdf } from './support/editor';

test.use({ trace: 'off', video: 'off' });

function writerFixture() {
  const dir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
  const file = join(dir, 'writer-office-letter.pdf');
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, Buffer.from(readFileSync(join(dir, 'writer-office-letter.pdf.base64'), 'utf8'), 'base64'));
  }
  return file;
}

// The running header at the top of page 1 (no room above it under the top bars) and a centred line in the middle.
const TEXTS = { top: 'BEISPIEL & PARTNER PLANUNGSBUERO', middle: 'Zusammengestellt von' } as const;

async function openLetter(browser: any, baseURL: string, scheme: 'light' | 'dark') {
  const context = await browser.newContext({ ...deviceOptions('desktop'), baseURL, colorScheme: scheme, storageState: shippedDefaults(baseURL) });
  const page: Page = await context.newPage();
  await gotoEditor(page);
  await openPdf(page, writerFixture(), { timeout: 180_000 });
  await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
  await page.waitForTimeout(1_000);
  // Every frame: where the bar is on screen ('none' when it is not shown) and how many bar elements were built.
  await page.evaluate(() => {
    const w = window as any;
    w.__barFrames = [];
    w.__barNodes = new WeakSet();
    w.__barBuilt = 0;
    const tick = () => {
      const bar = [...document.querySelectorAll('.oo-pdf-mini-toolbar')].find(node => {
        const r = node.getBoundingClientRect();
        return r.width > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
      });
      if (bar && !w.__barNodes.has(bar)) { w.__barNodes.add(bar); w.__barBuilt += 1; }
      const key = bar ? `${Math.round(bar.getBoundingClientRect().left)},${Math.round(bar.getBoundingClientRect().top)}` : 'none';
      if (w.__barFrames[w.__barFrames.length - 1] !== key) w.__barFrames.push(key);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return { context, page };
}

const barBox = (page: Page) => page.evaluate(() => {
  const bar = [...document.querySelectorAll('.oo-pdf-mini-toolbar')].find(node => {
    const r = node.getBoundingClientRect();
    return r.width > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
  });
  if (!bar) return null;
  const r = bar.getBoundingClientRect();
  return { left: r.left, top: r.top, height: r.height };
});

/** Frames seen since the last call (the last one is kept as the start of the next run) and bars built meanwhile. */
const takeFrames = (page: Page) => page.evaluate(() => {
  const w = window as any;
  const out = { frames: w.__barFrames.slice() as string[], built: w.__barBuilt as number };
  w.__barFrames = w.__barFrames.slice(-1);
  w.__barBuilt = 0;
  return out;
});

async function click(page: Page, x: number, y: number) {
  await page.mouse.move(x, y, { steps: 6 });
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(1_200);
}

async function textPoint(page: Page, text: string) {
  const box = (await page.locator(`.oo-pdf-textbox[data-source-text^="${text}"]`).first().boundingBox())!;
  return { x: box.x + Math.min(box.width * 0.3, 80), y: box.y + box.height / 2 };
}

async function controlPoint(page: Page, label: string) {
  // Measured again until it has a box: right after a step the bar's field re-renders and a single read could fall
  // between the old and the new button (null box although the bar stood still with the button in it, 2026-11-30,
  // red on main too once the timing shifted).
  const control = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first().locator(`[aria-label="${label}"]`).first();
  let box = await control.boundingBox();
  for (let i = 0; i < 10 && !box; i += 1) { await page.waitForTimeout(100); box = await control.boundingBox(); }
  expect(box, `the bar has "${label}"`).not.toBeNull();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
}

const SHOTS = process.env.PDF_BAR_SHOTS;

for (const scheme of ['light', 'dark'] as const) {
  for (const where of ['top', 'middle'] as const) {
    test(`the mini toolbar keeps its spot through select, double click in, Bold, size up and down: ${where} text, ${scheme}`, async ({ browser, baseURL }) => {
      test.setTimeout(180_000);
      const { context, page } = await openLetter(browser, baseURL!, scheme);
      const steps: { name: string; box: { left: number; top: number; height: number } | null }[] = [];
      const record = async (name: string) => {
        steps.push({ name, box: await barBox(page) });
        if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${where}-${scheme}-${steps.length}-${name}.png`) }); }
      };
      const at = await textPoint(page, TEXTS[where]);
      await page.mouse.move(at.x - 30, at.y + 40);
      await click(page, at.x, at.y);
      await record('selected');
      expect(steps[0].box, 'a bar once the text is selected').not.toBeNull();
      // Into the text with a double click on a word (a single slow click leaves only a caret and no bar: group (f) below).
      await page.mouse.move(at.x + 12, at.y, { steps: 4 });
      await page.mouse.dblclick(at.x + 12, at.y);
      await page.waitForTimeout(1_200);
      await record('double click into a word');
      const bold = await controlPoint(page, 'Bold');
      await click(page, bold.x, bold.y);
      await record('Bold');
      const up = await controlPoint(page, 'Increase');
      await click(page, up.x, up.y);
      await record('size up');
      // (b) The pointer is still on the button it clicked.
      const under = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[aria-label]')?.getAttribute('aria-label') ?? null, up);
      expect(under, `after "Increase" the pointer at ${Math.round(up.x)},${Math.round(up.y)} is over`).toBe('Increase');
      const down = await controlPoint(page, 'Decrease');
      await click(page, down.x, down.y);
      await record('size down');
      const first = steps[0].box!;
      const moved = steps.filter(step => step.box)
        .filter(step => Math.abs(step.box!.left - first.left) > 1 || Math.abs(step.box!.top - first.top) > 1)
        .map(step => `${step.name}: ${Math.round(step.box!.left)},${Math.round(step.box!.top)}`);
      expect(moved, `steps where the bar left its first spot ${Math.round(first.left)},${Math.round(first.top)}`).toEqual([]);
      expect(steps.filter(step => !step.box).map(step => step.name), 'steps without a bar').toEqual([]);
      await context.close();
    });
  }
}

// (f) Acceptance for the per-object state rebuild (2026-11-15): from selected to editing the same text keeps one bar,
// it is not built again and does not vanish for a moment, and it stays while the caret sits in the text.
test.describe('the mini toolbar is one bar from selected to editing', () => {
  // A2 and A3 of the rebuild's acceptance set (docs/pdf/UMBAU-2026-11.md, tag @everyday).
  test('a double click on the selected text keeps the bar: no rebuild, no blink', { tag: '@everyday' }, async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const { context, page } = await openLetter(browser, baseURL!, 'light');
    const at = await textPoint(page, TEXTS.middle);
    await click(page, at.x, at.y);
    await takeFrames(page);
    await page.mouse.dblclick(at.x + 12, at.y);
    await page.waitForTimeout(1_200);
    const { frames, built } = await takeFrames(page);
    expect({ frames, built }, 'the bar from selected to editing').toEqual({ frames: [frames[0]], built: 0 });
    await context.close();
  });

  test('a click into the edited text keeps the bar at its spot', { tag: '@everyday' }, async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const { context, page } = await openLetter(browser, baseURL!, 'light');
    const at = await textPoint(page, TEXTS.middle);
    await click(page, at.x, at.y);
    const before = await barBox(page);
    await click(page, at.x + 12, at.y);
    await click(page, at.x + 40, at.y);
    const after = await barBox(page);
    expect(after, 'a bar while the caret is in the text').not.toBeNull();
    expect([Math.round(after!.left), Math.round(after!.top)]).toEqual([Math.round(before!.left), Math.round(before!.top)]);
    await context.close();
  });
});

// PDF-F42, Rückmeldung 2026-11-30: the font field is fixed (150 px), so the bar never changes width with the font. The closed
// field names the font only, cut with an ellipsis when it is long and named whole in its tooltip; where the font comes
// from ("(from the PDF)") stays in the list.
test.describe('the mini toolbar font field is fixed', () => {
  const fontField = (page: Page) => page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first()
    .locator('.oo-pdf-font-field [role="combobox"][aria-label="Font"]');
  const measure = (page: Page) => page.evaluate(() => {
    const bar = [...document.querySelectorAll('.oo-pdf-mini-toolbar')].find(node => node.getBoundingClientRect().width > 0)!;
    const field = bar.querySelector('.oo-pdf-font-field')!;
    const trigger = field.querySelector('[role="combobox"]') as HTMLElement;
    const label = trigger.querySelector('.oo-pdf-select-option-label, .oo-pdf-select-value') as HTMLElement;
    return { bar: Math.round(bar.getBoundingClientRect().width), field: Math.round(field.getBoundingClientRect().width),
      text: (label.textContent || '').trim(), title: trigger.getAttribute('title') || '', cut: label.scrollWidth > label.clientWidth + 1 };
  });

  test('the closed field names the font only; the list says it is from the PDF', async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const { context, page } = await openLetter(browser, baseURL!, 'light');
    const at = await textPoint(page, TEXTS.middle);
    await click(page, at.x, at.y);
    const shown = await measure(page);
    expect(shown.text, 'the closed field').not.toMatch(/from the PDF/i);
    expect(shown.text.length, 'the closed field names a font').toBeGreaterThan(0);
    expect(shown.title, 'the tooltip names the font whole').toBe(shown.text);
    expect(shown.field, 'the font field is 150 px wide').toBe(150);
    await fontField(page).click();
    const chosen = page.locator('.oo-pdf-select-popover [role="option"][aria-selected="true"]');
    await expect(chosen).toHaveCount(1);
    expect(await chosen.getAttribute('aria-label'), 'the list entry of the font').toBe(`${shown.text} (from the PDF)`);
    await page.keyboard.press('Escape');
    await context.close();
  });

  test('a long font name is cut and the bar keeps its width, selected and editing', async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const { context, page } = await openLetter(browser, baseURL!, 'light');
    const at = await textPoint(page, TEXTS.middle);
    await click(page, at.x, at.y);
    const before = await measure(page);
    await fontField(page).click();
    await page.locator('.oo-pdf-select-popover [role="option"][aria-label="Courier Bold Italic"]').click();
    await expect(fontField(page)).toHaveAttribute('data-value', 'courierBoldItalic', { timeout: 30_000 });
    await page.waitForTimeout(1_200);
    const long = await measure(page);
    expect(long, 'with "Courier Bold Italic" (shown in Courier, longer than the field) while selected').toMatchObject(
      { bar: before.bar, field: 150, title: 'Courier Bold Italic', cut: true });
    await page.mouse.dblclick(at.x + 12, at.y);
    await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
    await page.waitForTimeout(1_000);
    expect(await measure(page), 'the same while the text is edited').toMatchObject({ bar: before.bar, field: 150, title: 'Courier Bold Italic' });
    await context.close();
  });
});

// (g) PDF-F42 S7: one bar, one form. The bar of a selected text, of characters marked in it (a double click on a word or
// a dragged range) and of a caret left in it has the same controls in the same order, at the same place and width, and
// the bar keeps its width (Word and Acrobat: one mini toolbar for the object and the selection). On a text over another
// object (a cell on a fill) the stack switcher is one of them: it went missing while characters were marked (the bar
// shrank from 919 to 626 px under the pointer and grew again with the caret, 2026-12-01).
test.describe('the mini toolbar has one form for the object, marked characters and a caret', () => {
  const form = (page: Page) => page.evaluate(() => {
    const bar = [...document.querySelectorAll('.oo-pdf-mini-toolbar')].find(node => {
      const r = node.getBoundingClientRect();
      return r.width > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
    });
    if (!bar) return null;
    const box = bar.getBoundingClientRect();
    const controls = [...bar.querySelectorAll('button, input, select, [role="combobox"]')]
      .filter(node => { const r = node.getBoundingClientRect(); return r.width >= 2 && r.height >= 2; })
      .map(node => {
        const r = node.getBoundingClientRect();
        const name = (node.getAttribute('aria-label') || (node as HTMLElement).innerText || '').trim().replace(/^“.*”, /, '“…”, ');
        return `${name} @${Math.round(r.left - box.left)} w${Math.round(r.width)}`;
      });
    return { width: Math.round(box.width), controls };
  });
  const marked = (page: Page) => page.locator('.oo-pdf-textbox textarea').evaluate((node: HTMLTextAreaElement) => node.selectionEnd - node.selectionStart);

  async function walk(page: Page, at: { x: number; y: number }) {
    const states: { name: string; form: Awaited<ReturnType<typeof form>> }[] = [];
    await page.mouse.move(at.x - 30, at.y + 40);
    await click(page, at.x, at.y);
    states.push({ name: '(a) the text selected', form: await form(page) });
    await page.mouse.move(at.x + 12, at.y, { steps: 4 });
    await page.mouse.dblclick(at.x + 12, at.y);
    await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
    await page.waitForTimeout(1_200);
    expect(await marked(page), 'the double click marked a word').toBeGreaterThan(1);
    states.push({ name: '(b) a word marked by a double click', form: await form(page) });
    await page.mouse.move(at.x - 20, at.y, { steps: 4 });
    await page.mouse.down();
    await page.mouse.move(at.x + 60, at.y, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(1_200);
    expect(await marked(page), 'the drag marked a range').toBeGreaterThan(4);
    states.push({ name: '(b) a range dragged in the text', form: await form(page) });
    await click(page, at.x + 40, at.y);
    expect(await marked(page), 'the click left a caret').toBe(0);
    states.push({ name: '(c) a caret in the text', form: await form(page) });
    const first = states[0].form;
    expect(first, 'a bar once the text is selected').not.toBeNull();
    for (const state of states.slice(1)) expect(state.form, `the bar in ${state.name} as in ${states[0].name}`).toEqual(first);
    return first!;
  }

  test('a line of the office letter: the same controls, places and width in every state', { tag: '@everyday' }, async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const { context, page } = await openLetter(browser, baseURL!, 'light');
    const shown = await walk(page, await textPoint(page, TEXTS.middle));
    expect(shown.controls.map(control => control.split(' @')[0]), 'the controls of a text, in order').toEqual(['Font', 'Bold', 'Italic',
      'Underline', 'Strikethrough', 'Size', 'Increase', 'Decrease', 'Common values', 'Text colour', 'Align text left', 'Center text',
      'Align text right', 'Justify text']);
    await context.close();
  });

  test('a text on a fill keeps the stack switcher while characters are marked, and the switcher works there', async ({ browser, baseURL }, testInfo) => {
    test.setTimeout(180_000);
    const file = testInfo.outputPath('text-on-a-fill.pdf');
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const sheet = pdf.addPage([595, 842]);
    sheet.drawText('A line above the cell', { x: 90, y: 560, size: 12, font });
    sheet.drawRectangle({ x: 80, y: 500, width: 360, height: 40, color: rgb(0.85, 0.9, 0.97) });
    sheet.drawText('Cell text on a fill in the middle of the page', { x: 90, y: 515, size: 12, font });
    writeFileSync(file, await pdf.save({ useObjectStreams: false }));
    const context = await browser.newContext({ ...deviceOptions('desktop'), baseURL, colorScheme: 'light', storageState: shippedDefaults(baseURL!) });
    const page: Page = await context.newPage();
    await gotoEditor(page);
    await openPdf(page, file, { timeout: 180_000 });
    await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
    await page.waitForTimeout(1_000);
    const shown = await walk(page, await textPoint(page, 'Cell text on a fill'));
    expect(shown.controls.some(control => control.startsWith('Object below')), `the bar has the stack switcher\n${shown.controls.join('\n')}`).toBe(true);
    // Characters marked again; "Object below" picks the fill and ends the editing, the text keeps its words.
    const at = await textPoint(page, 'Cell text on a fill');
    await page.mouse.move(at.x + 12, at.y, { steps: 4 });
    await page.mouse.dblclick(at.x + 12, at.y);
    await page.waitForTimeout(1_200);
    expect(await marked(page), 'a word marked').toBeGreaterThan(1);
    const below = await controlPoint(page, 'Object below');
    await click(page, below.x, below.y);
    await expect(page.locator('.oo-pdf-textbox textarea')).toHaveCount(0, { timeout: 15_000 });
    await expect.poll(() => page.locator('.oo-pdf-viewport .is-selected').count(), { message: 'the fill is selected' }).toBeGreaterThan(0);
    await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveCount(0);
    await expect(page.locator('.oo-pdf-textbox[data-source-text="Cell text on a fill in the middle of the page"]')).toHaveCount(1);
    await context.close();
  });
});
