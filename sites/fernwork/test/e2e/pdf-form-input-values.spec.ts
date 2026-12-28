import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { decodePDFRawStream, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFString, StandardFonts } from 'pdf-lib';
import { clickAndDownload, clickDocTab, fixturePath, openPdfTools, parsePdf, uploadPdf } from './util';
import { deviceOptions } from './support/editor';

const examples = [
  { name: 'zahl', value: '1234.5', appearance: '1.234,50 EUR', typed: '9876.5' },
  { name: 'datum', value: '2026-12-09', appearance: '09.12.2026', typed: '2026-12-24' },
];

async function openFields(page: Page, info: TestInfo, zoom: number, { phone = false, tabOrder = false } = {}) {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([420, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = doc.getForm();
  const fixtures = tabOrder ? [
    { name: 'previous', value: '', appearance: '' }, ...examples,
    { name: 'ordinary', value: 'sample', appearance: 'sample' },
    { name: 'next', value: '', appearance: '' },
  ] : [...examples, { name: 'password', value: '', appearance: '' },
    { name: 'usDate', value: '2026-12-09', appearance: '12/09/2026' },
    { name: 'plain', value: '12', appearance: '12.00' }];
  for (const [i, example] of fixtures.entries()) {
    const field = form.createTextField(example.name);
    field.addToPage(sheet, { x: 40, y: 300 - i * 70, width: 180, height: 28, font });
    field.setFontSize(14);
    if (example.name === 'password') field.enablePassword();
    field.setText(example.appearance);
    field.updateAppearances(font);
    const action = example.name === 'zahl' ? 'AFNumber_Format(2, 2, 0, 0, " EUR", false)'
      : example.name === 'datum' ? 'AFDate_FormatEx("dd.mm.yyyy")'
      : example.name === 'usDate' ? 'AFDate_FormatEx("mm/dd/yyyy")' : '';
    if (action) field.acroField.dict.set(PDFName.of('AA'), doc.context.obj({
      F: { S: 'JavaScript', JS: PDFString.of(action) },
    }));
    // Format actions leave a formatted /AP and an unformatted /V.
    field.acroField.dict.set(PDFName.of('V'), PDFString.of(example.value));
  }
  const file = info.outputPath('formatted.pdf');
  writeFileSync(file, await doc.save({ updateFieldAppearances: false }));
  if (!phone) await page.setViewportSize({ width: 1360, height: 1080 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  const control = page.locator('.oo-pdf-zoom-level').first();
  await control.click();
  await page.getByRole('button', { name: `Set zoom to ${zoom}%`, exact: true }).click();
  await expect(control).toHaveText(`${zoom}%`);
  await expect(page.locator('.oo-pdf-form-layer .oo-pdf-form-field.is-drawn')).toHaveCount(fixtures.length);
  for (const example of examples) await expect(input(page, example.name)).toHaveValue(example.appearance);
}

const input = (page: Page, name: string) => page.locator(`.oo-pdf-form-layer input[data-field-name="${name}"]`);

// Force two real key presses into one paint interval. Hold only callbacks scheduled between the keys,
// not the browser's native input events or the document's form writer.
async function firstTwoKeys(page: Page, text: string, delay: number) {
  await page.evaluate(() => {
    const request = window.requestAnimationFrame;
    const pending: FrameRequestCallback[] = [];
    window.requestAnimationFrame = fn => pending.push(fn);
    (window as any).__resumeFormFrames = () => {
      window.requestAnimationFrame = request;
      pending.forEach(fn => request.call(window, fn));
    };
  });
  try {
    await page.keyboard.type(text.slice(0, 2), { delay });
  } finally {
    await page.evaluate(() => {
      (window as any).__resumeFormFrames();
      return new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
  }
}

for (const [zoom, delay] of [[100, 20], [200, 100]]) {
  test(`Ctrl+A overwrite keeps the order of the number and date in /V at ${zoom}%`, async ({ page }, info) => {
    await openFields(page, info, zoom);
    for (const { name, typed } of examples) {
      const field = input(page, name);
      await field.click();
      await expect(field).toBeFocused();
      const box = (await field.boundingBox())!;
      await page.keyboard.press('Control+a');
      await firstTwoKeys(page, typed, delay);
      expect.soft(await field.evaluate(node => (node as HTMLInputElement).selectionStart), name).toBe(2);
      await page.keyboard.type(typed.slice(2), { delay });
      expect.soft(await field.inputValue(), name).toBe(typed);
      await page.mouse.click(box.x + box.width + 16, box.y + box.height / 2);
    }
    const { bytes } = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), info.testId);
    const form = (await parsePdf(bytes)).getForm();
    for (const { name, typed } of examples) {
      const stored = form.getTextField(name).acroField.getValue()?.decodeText();
      console.log(`[form-input] ${zoom}% ${name} /V = ${stored}`);
      expect.soft(stored, `${name} /V`).toBe(typed);
    }
  });

  test(`password characters are masked while typing at ${zoom}%`, async ({ page }, info) => {
    await openFields(page, info, zoom);
    const field = input(page, 'password');
    await field.click();
    await page.keyboard.type('xyz123', { delay });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('xyz123');
    await field.screenshot({ path: info.outputPath('typing.png') });
    await expect(field).toHaveAttribute('type', 'password');
  });
}

for (const zoom of [100, 200]) {
  test(`refocusing a changed number keeps the same PDF picture at ${zoom}%`, async ({ page }, info) => {
    await openFields(page, info, zoom);
    const field = input(page, 'zahl');
    const box = field.locator('..');
    await field.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('9876.5');
    await page.keyboard.press('Tab');
    await page.mouse.move(8, 500);
    await page.waitForFunction(() => Object.values((window as any).__fernworkFormTextMetrics || {})
      .some((item: any) => item.displayText === '9876.5'));
    await expect(box).toHaveClass(/is-drawn/);
    const before = await box.screenshot({ caret: 'hide' });
    await field.click();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('9876.5');
    const focused = await box.screenshot({ caret: 'hide' });
    expect(focused.equals(before), 'same pixels on the second focus').toBe(true);
  });
}

for (const mode of ['type', 'paste']) {
  test(`partial edits ${mode} into the raw date and number without Ctrl+A`, async ({ page, context }, info) => {
    if (mode === 'paste') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openFields(page, info, mode === 'type' ? 200 : 100);
    const edits = [
      { name: 'datum', remove: 2, suffix: '24', expected: '2026-12-24' },
      { name: 'zahl', remove: 0, suffix: '6', expected: '1234.56' },
    ];
    for (const { name, remove, suffix, expected } of edits) {
      const field = input(page, name);
      const box = (await field.boundingBox())!;
      await field.click({ position: { x: box.width * 0.9, y: box.height / 2 } });
      await expect(field).toBeFocused();
      // End addresses the end of the raw value, independent of the preceding click.
      await page.keyboard.press('End');
      for (let i = 0; i < remove; i++) await page.keyboard.press('Backspace');
      if (remove) expect.soft(await field.inputValue(), 'after Backspace').toBe('2026-12-');
      if (mode === 'paste') {
        await page.evaluate(text => navigator.clipboard.writeText(text), suffix);
        await page.keyboard.press('Control+v');
      } else {
        await page.keyboard.type(suffix, { delay: 100 });
      }
      expect.soft(await field.inputValue(), `${name} draft`).toBe(expected);
      await page.keyboard.press('Tab');
    }
    const { bytes } = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), info.testId);
    const form = (await parsePdf(bytes)).getForm();
    for (const { name, expected } of edits) {
      const stored = form.getTextField(name).acroField.getValue()?.decodeText();
      console.log(`[form-input] ${mode} ${name} /V = ${stored}`);
      expect.soft(stored, `${name} /V`).toBe(expected);
    }
  });
}

test('editing the day in the middle of a formatted date does not change the year', async ({ page }, info) => {
  await openFields(page, info, 100);
  const field = input(page, 'datum');
  await clickAt(page, 'datum', 2);
  const before = await field.evaluate((node: HTMLInputElement) => [node.value, node.selectionStart]);
  console.log(`[form-input] day caret = ${before}`);
  expect.soft(before, 'caret after the day in /V').toEqual(['2026-12-09', 10]);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('8');
  expect.soft(await field.inputValue(), 'changed day').toBe('2026-12-08');
  await page.keyboard.press('Tab');
  const { bytes } = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), info.testId);
  const stored = (await parsePdf(bytes)).getForm().getTextField('datum').acroField.getValue()?.decodeText();
  console.log(`[form-input] day /V = ${stored}`);
  expect(stored).toBe('2026-12-08');
});

// Browser hit testing on the original picture. No programmatic selection or caret changes.
async function clickAt(page: Page, name: string, offset: number, dragTo?: number) {
  const field = input(page, name);
  await field.scrollIntoViewIfNeeded();
  const point = await field.evaluate((node: HTMLInputElement, [from, to]) => {
    const rect = node.getBoundingClientRect();
    const context = document.createElement('canvas').getContext('2d')!;
    const style = getComputedStyle(node);
    context.font = `${style.fontSize} ${style.fontFamily}`;
    const at = (index: number) => index < 0 ? rect.x + rect.width * 0.9
      : rect.x + node.clientLeft + parseFloat(style.paddingLeft) + Math.max(1, context.measureText(node.value.slice(0, index)).width);
    return { x: at(from), y: rect.y + rect.height / 2, to: at(to) };
  }, [offset, dragTo ?? offset]);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  if (dragTo !== undefined) await page.mouse.move(point.to, point.y, { steps: 6 });
  await page.mouse.up();
  await expect(field).toBeFocused();
}

async function savedValues(page: Page, info: TestInfo, expected: Record<string, string>) {
  const { bytes } = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), info.testId);
  const form = (await parsePdf(bytes)).getForm();
  for (const [name, value] of Object.entries(expected)) {
    const stored = form.getTextField(name).acroField.getValue()?.decodeText();
    console.log(`[form-focus] ${name} /V = ${stored}`);
    expect.soft(stored, `${name} /V`).toBe(value);
  }
}

for (const mode of ['type', 'paste']) {
  test(`focus maps the last visible year and number digit before Backspace and ${mode}`, async ({ page, context }, info) => {
    if (mode === 'paste') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openFields(page, info, mode === 'type' ? 100 : 200);
    for (const name of ['datum', 'usDate', 'zahl']) {
      const number = name === 'zahl';
      const field = input(page, name);
      await clickAt(page, name, -1);
      const state = await field.evaluate((node: HTMLInputElement) => [node.value, node.selectionStart, node.selectionEnd]);
      console.log(`[form-focus] ${name} before ${mode} = ${state}`);
      expect.soft(state, name).toEqual(number ? ['1234.5', 6, 6] : ['2026-12-09', 4, 4]);
      await page.keyboard.press('Backspace');
      if (!number) await page.keyboard.press('Backspace');
      const text = number ? '6' : '24';
      if (mode === 'paste') {
        await page.evaluate(data => navigator.clipboard.writeText(data), text);
        await page.keyboard.press('Control+v');
      } else await page.keyboard.type(text);
      expect.soft(await field.inputValue(), name).toBe(number ? '1234.6' : '2024-12-09');
      await page.keyboard.press('Enter');
    }
    await savedValues(page, info, { datum: '2024-12-09', usDate: '2024-12-09', zahl: '1234.6' });
  });
}

test('click, Delete and selection edit the visible component of a date or formatted number', async ({ page }, info) => {
  await openFields(page, info, 200);
  await clickAt(page, 'datum', 0);
  await page.keyboard.press('Delete');
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await clickAt(page, 'usDate', 3, 5);
  await page.keyboard.type('21');
  await page.keyboard.press('Enter');
  await clickAt(page, 'zahl', 2);
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.type('98');
  await page.keyboard.press('Enter');
  await savedValues(page, info, { datum: '2026-12-19', usDate: '2026-12-21', zahl: '1984.5' });
});

test('keyboard focus shows the raw value, Home edits its start and an unformatted field keeps its picture', async ({ page }, info) => {
  await openFields(page, info, 100);
  await clickAt(page, 'plain', -1);
  await expect(input(page, 'plain')).toHaveValue('12.00');
  await expect(input(page, 'plain')).toHaveAttribute('data-original-picture', '');
  await clickAt(page, 'zahl', 0);
  await page.keyboard.press('Delete');
  await page.keyboard.type('8');
  await page.keyboard.press('Tab');
  const date = input(page, 'datum');
  await expect(date).toBeFocused();
  expect.soft(await date.inputValue()).toBe('2026-12-09');
  await page.keyboard.press('Home');
  await page.keyboard.press('Delete');
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await savedValues(page, info, { zahl: '8234.5', datum: '1026-12-09', plain: '12' });
});

test.describe('format actions on a phone', () => {
  test.use(deviceOptions('phone'));

  // Leitstand re-check on 3daf32b12 (13 of 13, form-phone-tap-caret-left): on a phone a tap into a plain text field put the
  // caret one character left of the tapped place; the page zooms the field on focus before the browser places the caret.
  for (const at of [1, 3, 5] as const) {
    test(`a tap into a plain field puts the caret where it was tapped (after ${at} characters)`, async ({ page }, info) => {
      test.setTimeout(150_000);
      await openFields(page, info, 100, { phone: true, tabOrder: true });
      const notice = page.getByRole('dialog', { name: 'Storage notice' });
      if (await notice.isVisible()) await notice.getByRole('button', { name: 'OK' }).tap();
      const field = input(page, 'ordinary');
      await field.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center' }));
      await expect(field).toHaveValue('sample');
      // A quarter into the next character: the nearest boundary is after `at` characters.
      const x = await field.evaluate((node: HTMLInputElement, count: number) => {
        const style = getComputedStyle(node);
        const context = document.createElement('canvas').getContext('2d')!;
        context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const before = context.measureText(node.value.slice(0, count)).width;
        const next = context.measureText(node.value.slice(count, count + 1)).width;
        const box = node.getBoundingClientRect();
        const left = parseFloat(style.paddingLeft) || 0;
        const align = style.textAlign;
        const textWidth = context.measureText(node.value).width;
        const start = align === 'right' ? box.width - (parseFloat(style.paddingRight) || 0) - textWidth
          : align === 'center' ? (box.width - textWidth) / 2 : left;
        return start + before + next * 0.25;
      }, at);
      const rect = (await field.boundingBox())!;
      await field.tap({ position: { x, y: rect.height / 2 } });
      await expect(field).toBeFocused();
      await page.waitForTimeout(400);
      const caret = await field.evaluate((node: HTMLInputElement) => [node.selectionStart, node.selectionEnd]);
      console.log(`[phone-tap] after ${at}: caret ${JSON.stringify(caret)}`);
      expect(caret, 'the caret where the finger was').toEqual([at, at]);
    });
  }

  for (const first of ['datum', 'zahl']) {
    test(`a tap shows the raw caret before Backspace, starting with ${first}`, async ({ page }, info) => {
      test.setTimeout(150_000);
      await openFields(page, info, 100, { phone: true });
      const notice = page.getByRole('dialog', { name: 'Storage notice' });
      if (await notice.isVisible()) await notice.getByRole('button', { name: 'OK' }).tap();
      expect(page.viewportSize()!.width).toBe(390);
      expect(await page.evaluate(() => devicePixelRatio)).toBe(3);
      for (const name of [first, first === 'datum' ? 'zahl' : 'datum']) {
        const field = input(page, name);
        await field.evaluate(node => {
          node.scrollIntoView({ block: 'center', inline: 'center' });
          const events: string[] = [];
          for (const type of ['pointerdown', 'mousedown', 'focus', 'pointerup', 'mouseup', 'click', 'beforeinput']) {
            node.addEventListener(type, event => {
              const box = node.getBoundingClientRect();
              const point = event instanceof MouseEvent ? Math.round((event.clientX - box.left) * 100 / box.width) : '-';
              const item = node as HTMLInputElement;
              events.push(`${type}@${point}%[${Math.round(box.width)}]:${item.value}/${item.selectionStart}`);
              (node as HTMLElement).dataset.testEvents = events.join(',');
            }, { once: true });
          }
        });
        await expect(field).toHaveValue(examples.find(example => example.name === name)!.appearance);
        const rect = (await field.boundingBox())!;
        await field.tap({ position: { x: rect.width * 0.9, y: rect.height / 2 } });
        await expect(field).toBeFocused();
        const state = await field.evaluate((node: HTMLInputElement) => ({
          value: node.value, start: node.selectionStart, end: node.selectionEnd,
          picture: node.hasAttribute('data-original-picture'), events: node.dataset.testEvents,
        }));
        console.log(`[form-phone] ${name} before key ${JSON.stringify(state)}`);
        const number = name === 'zahl';
        expect.soft(state).toMatchObject({ value: number ? '1234.5' : '2026-12-09',
          start: number ? 6 : 4, end: number ? 6 : 4, picture: false });
        expect.soft(state.events).not.toContain('beforeinput');
        await field.screenshot({ path: info.outputPath(`phone-${name}-before-key.png`), caret: 'initial' });
        await page.keyboard.press('Backspace');
        if (!number) await page.keyboard.press('Backspace');
        await page.keyboard.type(number ? '6' : '24');
        expect.soft(await field.inputValue()).toBe(number ? '1234.6' : '2024-12-09');
        await page.keyboard.press('Enter');
        await expect(field).not.toBeFocused();
      }
      // Check the start and an interior hit too. For a US picture the month
      // starts at raw offset 5 and the day ends at raw offset 10.
      const us = input(page, 'usDate');
      await expect(us).toHaveValue('12/09/2026');
      const month = first === 'datum';
      const position = await us.evaluate((node: HTMLInputElement, start) => {
        node.scrollIntoView({ block: 'center', inline: 'center' });
        const context = document.createElement('canvas').getContext('2d')!;
        const style = getComputedStyle(node);
        context.font = `${style.fontSize} ${style.fontFamily}`;
        return { x: start ? 1 : context.measureText('12/09').width, y: node.clientHeight / 2 };
      }, month);
      await us.tap({ position });
      await expect(us).toBeFocused();
      expect.soft(await us.evaluate((node: HTMLInputElement) => [node.value, node.selectionStart]))
        .toEqual(['2026-12-09', month ? 5 : 10]);
      await page.keyboard.press(month ? 'Delete' : 'Backspace');
      await page.keyboard.type(month ? '0' : '8');
      await page.keyboard.press('Enter');
      await savedValues(page, info, {
        datum: '2024-12-09', zahl: '1234.6', usDate: month ? '2026-02-09' : '2026-12-08',
      });
    });
  }
});

for (const key of ['Tab', 'Shift+Tab']) {
  for (const edit of ['type', 'paste']) {
    test(`${key} selects the whole number, date and plain text for ${edit} in /V`, async ({ page, context }, info) => {
      if (edit === 'paste') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await openFields(page, info, edit === 'type' ? 100 : 200, { tabOrder: true });
      const fields = [...examples, { name: 'ordinary', value: 'sample' }];
      const expected: Record<string, string> = { zahl: '42', datum: '2027-01-05', ordinary: 'OK' };
      const reverse = key === 'Shift+Tab';
      await input(page, reverse ? 'next' : 'previous').focus();
      for (const { name, value } of reverse ? fields.reverse() : fields) {
        await page.keyboard.press(key);
        const field = input(page, name);
        await expect(field).toBeFocused();
        const state = await field.evaluate((node: HTMLInputElement) => [node.value, node.selectionStart, node.selectionEnd]);
        console.log(`[form-tab] ${key} ${edit} ${name} = ${state}`);
        expect.soft(state, name).toEqual([value, 0, value.length]);
        if (edit === 'paste') {
          await page.evaluate(data => navigator.clipboard.writeText(data), expected[name]);
          await page.keyboard.press('Control+v');
        } else await page.keyboard.type(expected[name]);
        expect.soft(await field.inputValue(), name).toBe(expected[name]);
      }
      await page.keyboard.press(key);
      await expect(input(page, reverse ? 'previous' : 'next')).toBeFocused();
      await savedValues(page, info, expected);
    });
  }
}

// Escape after an edit restores the value the field had when it received focus, also once the typing timer has
// written the draft to the document (Leitstand re-check 3e, 2026-12-14: Escape kept the typed value, 24 of 24).
for (const wait of [0, 1000]) {
  test(`Escape after typing restores the number, date and plain text in /V (${wait} ms)`, async ({ page }, info) => {
    await openFields(page, info, 100, { tabOrder: true });
    const fields = [...examples, { name: 'ordinary', value: 'sample', appearance: 'sample' }];
    const typed: Record<string, string> = { zahl: '42', datum: '2027-01-05', ordinary: 'OK' };
    await input(page, 'previous').focus();
    for (const { name, appearance } of fields) {
      await page.keyboard.press('Tab');
      const field = input(page, name);
      await expect(field).toBeFocused();
      await page.keyboard.type(typed[name]);
      if (wait) await page.waitForTimeout(wait);
      await page.keyboard.press('Escape');
      await expect(field).not.toBeFocused();
      await expect.soft(field, name).toHaveValue(appearance);
      // Back into this field without a change, so the next Tab reaches the next field.
      await field.focus();
    }
    await savedValues(page, info, { zahl: '1234.5', datum: '2026-12-09', ordinary: 'sample' });
  });
}

// Leitstand re-check 3f, finding B (2026-12-15): leaving the page within the 350 ms typing timer lost the typed value
// without a question. The draft must reach the editor state on unload, so the page asks before leaving (the recovery copy
// is not yet written; a write started while the page goes away is not reliable). Staying keeps the value.
test('leaving the page right after typing asks first and staying keeps the typed value', async ({ page }, info) => {
  await openFields(page, info, 100, { tabOrder: true });
  await input(page, 'previous').focus();
  await page.keyboard.press('Tab');
  await expect(input(page, 'zahl')).toBeFocused();
  const asked = new Promise<string>(resolve => page.once('dialog', dialog => {
    resolve(dialog.type());
    void dialog.dismiss();
  }));
  await page.keyboard.type('42');
  await page.close({ runBeforeUnload: true });
  const question = await Promise.race([asked, new Promise<string>(resolve => setTimeout(() => resolve('none'), 5_000))]);
  console.log(`[form-unload] question ${question}, closed ${page.isClosed()}`);
  expect(question).toBe('beforeunload');
  expect(page.isClosed()).toBe(false);
  await expect(input(page, 'zahl')).toHaveValue('42');
  await savedValues(page, info, { zahl: '42', datum: '2026-12-09', ordinary: 'sample' });
});

// Leitstand re-check 3g, finding C (2026-12-15): Escape after the 350 ms typing timer, then leaving the page at once and
// confirming brought the discarded value back in the recovered document (2 of 2). The class: the recovery copy trails the
// editor state by the 350 ms workspace timer, so any step back (Escape, document Undo) or forward (typing, Redo) made just
// before a confirmed leave is missing from the recovered document. Each case leaves the page within that interval.
const leaveCases = [
  { name: 'escape after the timer', steps: ['type', 'wait', 'Escape'], expected: '1.234,50 EUR' },
  // Leaving the field (Tab, then Escape in the next one) and waiting: the value is in the editor state and the copy.
  // Ctrl+Z after this did not undo the field at all (shown 42 before leaving, 15.12.; note form-undo-after-leaving-field).
  { name: 'leaving the field and waiting', steps: ['type', 'Tab', 'Escape', 'wait'], expected: '42' },
  { name: 'typing right before leaving', steps: ['type'], expected: '42' },
] as const;
for (const leave of leaveCases) {
  test(`a confirmed leave right after ${leave.name} recovers the document as the user left it`, async ({ page }, info) => {
    await openFields(page, info, 100, { tabOrder: true });
    // The recovery copy of the freshly opened document exists before the steps (without it nothing comes back at all).
    await page.waitForTimeout(1500);
    await input(page, 'previous').focus();
    await page.keyboard.press('Tab');
    await expect(input(page, 'zahl')).toBeFocused();
    for (const step of leave.steps) {
      if (step === 'type') await page.keyboard.type('42');
      else if (step === 'wait') await page.waitForTimeout(1000);
      else await page.keyboard.press(step);
    }
    // What the user sees right before leaving: the recovered document must show the same.
    const shown = await input(page, 'zahl').inputValue();
    console.log(`[form-leave] ${leave.name}: shown before leaving "${shown}"`);
    expect.soft(shown, 'the field before leaving').toBe(leave.expected);
    page.on('dialog', dialog => void dialog.accept());
    await page.reload();
    const field = input(page, 'zahl');
    await expect(field).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(500);
    console.log(`[form-leave] ${leave.name}: recovered "${await field.inputValue()}", expected "${leave.expected}"`);
    await expect(field).toHaveValue(leave.expected);
  });
}

// Form acceptance run of 2026-12-15, finding 2 (20 of 20): opening a second document right after typing, before leaving the
// field (drop or Ctrl+O with the file handed over at once), lost the draft; Save PDF on the first document wrote the old value.
// The field leaves the page with the document switch; its draft must reach its own document first.
for (const second of ['text-basic.pdf', 'formatted-twice'] as const) {
  test(`opening a second document right after typing keeps the draft (${second})`, async ({ page }, info) => {
    await openFields(page, info, 100, { tabOrder: true });
    await input(page, 'previous').focus();
    await page.keyboard.press('Tab');
    await expect(input(page, 'zahl')).toBeFocused();
    await page.keyboard.type('42');
    // A second form with the same field names: a draft written into the wrong document would show there.
    let file = second as string;
    if (second === 'formatted-twice') {
      const doc = await PDFDocument.create();
      const sheet = doc.addPage([420, 400]);
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const field = doc.getForm().createTextField('zahl');
      field.addToPage(sheet, { x: 40, y: 300, width: 180, height: 28, font });
      field.setText('7');
      file = info.outputPath('second.pdf');
      writeFileSync(file, await doc.save());
    }
    await uploadPdf(page, file);
    if (second === 'formatted-twice') {
      await expect(input(page, 'zahl')).toBeVisible();
      expect(await input(page, 'zahl').inputValue(), 'the second document keeps its own value').toBe('7');
    }
    await clickDocTab(page.locator('.oo-pdf-doc-tab').first());
    await expect(input(page, 'previous')).toBeVisible();
    await savedValues(page, info, { zahl: '42', datum: '2026-12-09', ordinary: 'sample' });
  });
}

// Form acceptance run of 2026-12-15, finding 3 (10 of 19): a password typed right before leaving the page, Stay, Save PDF:
// /V was right but the saved picture showed the plain text. Every way a password reaches the file draws it masked.
for (const way of ['leave and stay', 'save with the caret in the field', 'tab out and save'] as const) {
  test(`a password is drawn masked in the saved file (${way})`, async ({ page }, info) => {
    await openFields(page, info, 100);
    await input(page, 'password').click();
    await page.keyboard.type('xyz123');
    if (way === 'leave and stay') {
      page.once('dialog', dialog => void dialog.dismiss());
      await page.close({ runBeforeUnload: true });
      await page.waitForTimeout(500);
    } else if (way === 'tab out and save') {
      await page.keyboard.press('Tab');
      await page.waitForTimeout(1000);
    }
    const { bytes } = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), info.testId);
    const pdf = await parsePdf(bytes);
    const field = pdf.getForm().getTextField('password');
    expect(field.getText(), 'the password value').toBe('xyz123');
    const pictures = field.acroField.getWidgets().map(widget => {
      const normal = widget.getAppearances()?.normal;
      const stream = normal instanceof PDFRef ? pdf.context.lookup(normal) : normal;
      if (!(stream instanceof PDFRawStream)) return '';
      const raw = Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
      return raw.replace(/<([0-9A-Fa-f]+)>/g, (_, hex: string) => Buffer.from(hex, 'hex').toString('latin1'));
    });
    console.log(`[form-password] pictures ${JSON.stringify(pictures.map(text => text.includes('xyz123') ? 'plain' : text.includes('******') ? 'masked' : 'other'))}`);
    for (const text of pictures) expect(text, 'the saved picture').not.toContain('xyz123');
  });
}

// The acceptance run's own form (synthetic, ReportLab; test/fixtures/forms/form-acceptance.pdf): there the export drew the
// new password through pdf-lib in plain text (case P-002: <78797A313233> Tj with /Helvetica 12 Tf in the saved picture).
for (const way of ['leave and stay', 'save with the caret in the field'] as const) {
  test(`a password on the acceptance form is drawn masked in the saved file (${way})`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1360, height: 1080 });
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixturePath('forms/form-acceptance.pdf'));
    const field = page.locator('.oo-pdf-form-layer input[data-field-name="passwort"]');
    await field.scrollIntoViewIfNeeded();
    await field.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type('xyz123');
    if (way === 'leave and stay') {
      page.once('dialog', dialog => void dialog.dismiss());
      await page.close({ runBeforeUnload: true });
      await page.waitForTimeout(500);
    }
    const { bytes } = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), info.testId);
    const pdf = await parsePdf(bytes);
    const saved = pdf.getForm().getTextField('passwort');
    expect(saved.getText(), 'the password value').toBe('xyz123');
    const pictures = saved.acroField.getWidgets().map(widget => {
      const normal = widget.getAppearances()?.normal;
      const stream = normal instanceof PDFRef ? pdf.context.lookup(normal) : normal;
      if (!(stream instanceof PDFRawStream)) return '';
      const raw = Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
      return raw.replace(/<([0-9A-Fa-f]+)>/g, (_, hex: string) => Buffer.from(hex, 'hex').toString('latin1'));
    });
    console.log(`[form-password] acceptance form ${way}: ${JSON.stringify(pictures.map(text => text.includes('xyz123') ? 'plain' : text.includes('******') ? 'masked' : 'other'))}`);
    for (const text of pictures) expect(text, 'the saved picture').not.toContain('xyz123');
  });
}

// Form acceptance run 2026-12-15 (S-001, S-057, S-069): after a click beside or Escape the check box or radio button kept
// the focus, and Ctrl+Z then did not reach the document (the button swallowed every key). Leaving it must hand Undo and
// Redo back to the document, for every way out and both toggle kinds.
for (const kind of ['cb_check', 'radio1'] as const) {
  for (const out of ['escape', 'click beside', 'stay focused'] as const) {
    test(`Ctrl+Z after a ${kind === 'radio1' ? 'radio button' : 'check box'} reaches the document (${out})`, async ({ page }) => {
      await page.setViewportSize({ width: 1360, height: 1080 });
      await openPdfTools(page, 'document');
      await uploadPdf(page, fixturePath('forms/form-acceptance.pdf'));
      const all = page.locator(`.oo-pdf-form-layer [data-field-name="${kind}"]`);
      await expect(all.first()).toBeAttached();
      // An unchecked one: a click on the chosen radio button keeps it.
      const states = await all.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-checked')));
      const toggle = all.nth(Math.max(0, states.indexOf('false')));
      await toggle.scrollIntoViewIfNeeded();
      const before = await toggle.getAttribute('aria-checked');
      await toggle.click();
      await expect(toggle).not.toHaveAttribute('aria-checked', before || 'false');
      await page.waitForTimeout(600);
      if (out === 'escape') await page.keyboard.press('Escape');
      else if (out === 'click beside') {
        const box = (await toggle.boundingBox())!;
        await page.mouse.click(box.x + box.width + 16, box.y + box.height / 2);
      }
      const focused = await page.evaluate(() => document.activeElement?.getAttribute('data-field-name') || document.activeElement?.tagName);
      console.log(`[toggle-undo] ${kind} ${out}: focus ${focused}`);
      if (out !== 'stay focused') expect(focused, 'the toggle lets go of the focus').not.toBe(kind);
      await page.keyboard.press('Control+z');
      await expect(toggle, 'Undo restores the toggle').toHaveAttribute('aria-checked', before || 'false');
    });
  }
}

// Form acceptance run 2026-12-15 (37 cases, e.g. N-048): Tab into a multiline field left the caret at a position without
// selecting the content, so typing was inserted. As for single-line fields (form-tab-selects-value), keyboard focus selects
// the whole value and typing replaces it; a mouse press keeps its caret.
for (const way of ['Tab', 'Shift+Tab', 'click'] as const) {
  test(`a multiline field entered by ${way} ${way === 'click' ? 'keeps the pressed caret' : 'selects its whole value'}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1360, height: 1080 });
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixturePath('forms/form-acceptance.pdf'));
    const fields = page.locator('.oo-pdf-form-layer [data-field-name]');
    await expect(fields.first()).toBeAttached();
    const names = await fields.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-field-name')));
    const at = names.indexOf('mehrzeilig');
    const field = page.locator('.oo-pdf-form-layer textarea[data-field-name="mehrzeilig"]');
    await field.scrollIntoViewIfNeeded();
    const before = await field.inputValue();
    expect(before.length, 'the field has a value to replace').toBeGreaterThan(0);
    if (way === 'click') {
      const box = (await field.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    } else {
      const neighbour = fields.nth(way === 'Tab' ? at - 1 : at + 1);
      await neighbour.focus();
      await page.keyboard.press(way);
    }
    await expect(field).toBeFocused();
    const range = await field.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]);
    console.log(`[multiline-tab] ${way}: selection ${JSON.stringify(range)} of ${before.length}`);
    if (way === 'click') expect(range[0], 'a press keeps a caret').toBe(range[1]);
    else expect(range, 'the whole value is selected').toEqual([0, before.length]);
    await page.keyboard.type('Neu');
    await page.keyboard.press('Tab');
    const { bytes } = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), info.testId);
    const saved = (await parsePdf(bytes)).getForm().getTextField('mehrzeilig').getText();
    if (way === 'click') expect(saved, 'typing at the caret').not.toBe('Neu');
    else expect(saved, 'typing replaces the value').toBe('Neu');
  });
}

// Rückmeldung 2026-12-15 (form-calculated-fields-open-notice): calculated fields are not recalculated before the release (PDF-B9),
// so opening a form with calculated fields says so once; a form without them says nothing.
for (const file of ['form-acceptance-extra.pdf', 'form-acceptance.pdf'] as const) {
  const calculated = file === 'form-acceptance-extra.pdf';
  test(`opening ${calculated ? 'a form with calculated fields notes that they are not recalculated' : 'a form without calculated fields notes nothing'}`, async ({ page }) => {
    await page.setViewportSize({ width: 1360, height: 1080 });
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixturePath(`forms/${file}`));
    await expect(page.locator('.oo-pdf-form-layer [data-field-name]').first()).toBeAttached();
    const notice = page.getByText('Calculated fields in this form are not recalculated.');
    if (calculated) await expect(notice).toHaveCount(1);
    else {
      await page.waitForTimeout(3000);
      await expect(notice).toHaveCount(0);
    }
  });
}

// Form acceptance run 2026-12-15 (K-064) and the coordinator's probe: Ctrl+Z inside a text field took back one character in
// a multiline field and "cdef" then "ab" in a single-line one. A typing run is one step; a pause starts a new one; Redo
// brings it back; the saved /V follows. Single-line, multiline and password field of the acceptance form.
for (const name of ['nackt', 'mehrzeilig', 'passwort'] as const) {
  test(`Ctrl+Z inside the ${name} field takes back a typing run as one step`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1360, height: 1080 });
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixturePath('forms/form-acceptance.pdf'));
    const field = page.locator(`.oo-pdf-form-layer [data-field-name="${name}"]`).first();
    await field.scrollIntoViewIfNeeded();
    const box = (await field.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.press('Control+End');
    const before = await field.inputValue();
    await page.keyboard.type('ab', { delay: 30 });
    await page.waitForTimeout(1300);
    await page.keyboard.type('cdef', { delay: 30 });
    const typed = await field.inputValue();
    expect(typed).toBe(`${before}abcdef`);
    await page.keyboard.press('Control+z');
    await expect(field, 'the second run goes as one step').toHaveValue(`${before}ab`);
    await page.keyboard.press('Control+z');
    await expect(field, 'then the first run').toHaveValue(before);
    await page.keyboard.press('Control+y');
    await expect(field, 'Redo brings the first run back').toHaveValue(`${before}ab`);
    await page.keyboard.press('Tab');
    const { bytes } = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), info.testId);
    const saved = (await parsePdf(bytes)).getForm().getTextField(name).getText() || '';
    expect(saved.replace(/\r\n?/g, '\n'), 'the saved value').toBe(`${before}ab`.replace(/\r\n?/g, '\n'));
  });
}

// Form acceptance run 2026-12-15 (46 cases, e.g. K-016) and re-check 3f finding A: Escape after the typing timer restored the
// value but left the unsaved mark on. Rückmeldung 2026-12-15: fixed before the release. Escape back to the saved value clears the
// mark only when nothing else changed the document since the field was entered.
for (const story of ['escape after the timer', 'escape at once', 'another change before', 'leaving without escape'] as const) {
  test(`unsaved mark after typing in a field: ${story}`, async ({ page }, info) => {
    await openFields(page, info, 100, { tabOrder: true });
    const mark = page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes');
    await expect(mark, 'a freshly opened document is saved').toHaveCount(0);
    if (story === 'another change before') {
      await input(page, 'ordinary').focus();
      await page.keyboard.press('Control+a');
      await page.keyboard.type('Anders');
      await page.keyboard.press('Tab');
      await expect(mark).toHaveCount(1);
    }
    await input(page, 'previous').focus();
    await page.keyboard.press('Tab');
    await expect(input(page, 'zahl')).toBeFocused();
    await page.keyboard.type('42');
    if (story !== 'escape at once') await page.waitForTimeout(1000);
    if (story === 'leaving without escape') await page.keyboard.press('Tab');
    else await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    const expected = story === 'escape after the timer' || story === 'escape at once' ? 0 : 1;
    console.log(`[escape-mark] ${story}: mark ${await mark.count()}`);
    await expect(mark, expected ? 'the document stays unsaved' : 'back on the saved state').toHaveCount(expected);
  });
}

// Form acceptance run 2026-12-15 (A-072, form-undo-after-leaving-field): in an originally empty format field, Undo after
// leaving it took the value back in the data (saved /V empty) but the field kept showing the typed text – the picture metrics
// of an appearance that became empty were never replaced.
test('Undo after leaving an originally empty field shows it empty again', async ({ page }, info) => {
  await page.setViewportSize({ width: 1360, height: 1080 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixturePath('forms/form-acceptance-extra.pdf'));
  const field = page.locator('.oo-pdf-form-layer [data-field-name="leer"]').first();
  await expect(field).toBeAttached();
  await field.scrollIntoViewIfNeeded();
  await expect(field).toHaveValue('');
  await field.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('42');
  const box = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  await page.mouse.click(box.x + box.width - 30, box.y + box.height - 30);
  await expect(field).toHaveValue('42');
  await page.waitForTimeout(800);
  await page.keyboard.press('Control+z');
  await expect(field, 'the field shows the empty value again').toHaveValue('', { timeout: 5000 });
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), info.testId);
  expect((await parsePdf(bytes)).getForm().getTextField('leer').getText() ?? '', 'the saved value').toBe('');
});

// Leitstand re-check on fa039838d: (b) Ctrl+Z inside the field back to its value on focus left the unsaved mark on (12 of 12);
// (c) Escape after the timer and a confirmed reload within 150 ms brought the document back right but marked unsaved (12 of
// 12). Both are a return to the saved state with nothing else changed (form-unsaved-mark-after-escape).
for (const way of ['undo back to the start', 'escape and reload at once'] as const) {
  test(`unsaved mark after a return to the saved value: ${way}`, async ({ page }, info) => {
    await openFields(page, info, 100, { tabOrder: true });
    await page.waitForTimeout(1500);
    const mark = page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes');
    await expect(mark).toHaveCount(0);
    await input(page, 'previous').focus();
    await page.keyboard.press('Tab');
    await expect(input(page, 'zahl')).toBeFocused();
    await page.keyboard.type('42');
    await page.waitForTimeout(1000);
    await expect(mark).toHaveCount(1);
    if (way === 'undo back to the start') {
      await page.keyboard.press('Control+z');
      await expect(input(page, 'zahl')).toHaveValue('1234.5');
      await page.waitForTimeout(500);
    } else {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);
      page.on('dialog', dialog => void dialog.accept());
      await page.reload();
      await expect(input(page, 'zahl')).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(800);
      await expect(input(page, 'zahl')).toHaveValue('1.234,50 EUR');
    }
    console.log(`[mark-return] ${way}: mark ${await mark.count()}`);
    await expect(mark, 'back on the saved state').toHaveCount(0);
  });
}
