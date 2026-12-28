import { PDFDocument, degrees } from 'pdf-lib';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

const heading = 'Quarterly report';
const box = (page: Page) => page.locator('.oo-pdf-textbox[aria-label="PDF text: Quarterly report"]');
const editor = (page: Page) => page.locator('.oo-pdf-textbox textarea:focus');

async function writeHeading(page: Page, zoom = false) {
  const file = test.info().outputPath('subset.pdf');
  writeFileSync(file, Buffer.from(readFileSync('test/fixtures/pdf-edit-subset-font.pdf.base64', 'utf8'), 'base64'));
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  if (zoom) {
    const sheet = page.locator('.oo-pdf-sheet').first();
    for (let i = 0; i < 5; i++) {
      const width = await sheet.evaluate(n => n.getBoundingClientRect().width);
      await box(page).hover();
      await page.keyboard.down('Control');
      await page.mouse.wheel(0, -240);
      await page.keyboard.up('Control');
      await expect.poll(() => sheet.evaluate(n => n.getBoundingClientRect().width)).toBeGreaterThan(width);
    }
  }
  await box(page).tap();
  await expect(box(page)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('F2');
  await expect(editor(page)).toHaveValue(heading);
  await page.keyboard.press('End');
}

async function tapMargin(page: Page, mouse = false) {
  const point = await page.locator('.oo-pdf-sheet').first().evaluate(sheet => {
    const rect = sheet.getBoundingClientRect();
    const x = Math.floor(rect.left / 2), y = Math.round(rect.top + rect.height / 2);
    const target = document.elementFromPoint(x, y);
    if (!target?.closest('.oo-pdf-viewport') || target.closest('.oo-pdf-sheet')) throw Error('No empty margin at ' + [x, y]);
    return { x, y };
  });
  if (mouse) await page.mouse.click(point.x, point.y);
  else await page.touchscreen.tap(point.x, point.y);
}

test('a tap beside the page commits the draft and clears the phone selection', async ({ page }) => {
  await writeHeading(page);
  await page.keyboard.type(' report');
  await tapMargin(page);
  await expect(editor(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await expect(box(page)).toHaveAttribute('data-current-text', heading + ' report');
  await expect(page.locator('.oo-pdf-sheet .is-selected, .oo-pdf-phone-card')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('margin.png') });
});

for (const input of ['touch', 'mouse']) test(`a refused margin edit restores the draft and selection (${input})`, async ({ page }) => {
  await writeHeading(page);
  // A letter no bundled font has (RUNIC LETTER FEHU): one that draws it turns this red.
  await page.keyboard.insertText(' ᚠ');
  await tapMargin(page, input === 'mouse');
  await expect(page.getByRole('alert', { name: 'Font choice required' })).toBeVisible();
  await expect(editor(page)).toHaveValue(heading + ' ᚠ');
  await expect(box(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.oo-pdf-phone-card')).toBeVisible();
});

test('rapid typing reaches the phone field before the selection card updates', async ({ page }) => {
  await writeHeading(page);
  const field = editor(page);
  const extra = ' report report report';
  // Under load a card update between the native input event and React's
  // onChange restored the previous value. Check the actual field on every key.
  await field.evaluate((n: HTMLTextAreaElement) => {
    const values: string[] = [];
    n.addEventListener('keyup', () => values.push(n.value));
    (window as any).__phoneKeyValues = values;
  });
  await page.keyboard.type(extra);
  expect(await page.evaluate(() => (window as any).__phoneKeyValues))
    .toEqual([...extra].map((_, i) => heading + extra.slice(0, i + 1)));
  await expect(field).toHaveValue(heading + extra);
  // While writing the card is the typing bar (one row with Done, mobile concept group C).
  await expect(page.locator('.oo-pdf-phone-card.is-typing')).toBeVisible();
  await tapMargin(page);
  await expect(box(page)).toHaveAttribute('data-current-text', heading + extra);
});

test('the card is the typing bar while writing and names the committed line after Escape', async ({ page }) => {
  await writeHeading(page);
  await page.keyboard.insertText(' report');
  const card = page.locator('.oo-pdf-phone-card .oo-ui-card-head');
  await expect(page.locator('.oo-pdf-phone-card.is-typing').getByRole('button', { name: 'Done', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-text-edit-renderer="pdfium"], [data-text-edit-renderer="pdfium-caret"]')).toHaveCount(0);
  await expect(card).toContainText(heading + ' report');
  await page.screenshot({ path: test.info().outputPath('card.png') });
});

test('typing past the screen edge and Home keep the drawn caret in view', async ({ page }) => {
  await writeHeading(page, true);
  const caret = page.locator('[data-text-edit-renderer="pdfium-caret"] polyline.oo-pdf-positioned-caret');
  const x = () => caret.evaluate(node => node.getBoundingClientRect().left);
  const start = await x();
  await page.keyboard.insertText(' report report');
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkTextEditPreviewLog?.at(-1)?.text)).toBe(heading + ' report report');
  await expect.poll(x, { message: 'drawn end of the line' }).toBeLessThan(390);
  console.log('caret x', start, await x());
  await page.screenshot({ path: test.info().outputPath('caret.png') });
  await page.keyboard.press('Home');
  await expect.poll(x).toBeLessThan(start);
  await expect.poll(x).toBeGreaterThan(0);
});

test('deleting on a zoomed phone restores the width without wrapping the line', async ({ page }) => {
  await writeHeading(page, true);
  const rect = () => box(page).evaluate(node => {
    const { width, height } = node.getBoundingClientRect();
    return { width, height };
  });
  const waitForPaint = async (text: string) => expect.poll(() => page.evaluate(() => {
    const last = (window as any).__fernworkTextEditPreviewLog?.at(-1);
    return last?.paintedAt ? last.text : null;
  })).toBe(text);
  await waitForPaint(heading);
  const start = await rect();
  await page.keyboard.insertText(' report');
  await waitForPaint(heading + ' report');
  const full = await rect();
  expect(full.width).toBeGreaterThan(start.width + 10);
  await page.keyboard.press('Backspace');
  await waitForPaint(heading + ' repor');
  const partial = await rect();
  expect.soft(partial.width).toBeLessThan(full.width - 1);
  expect(partial.width).toBeGreaterThan(start.width);
  await editor(page).evaluate((n: HTMLTextAreaElement, from) => n.setSelectionRange(from, n.value.length), heading.length);
  await page.keyboard.press('Backspace');
  await waitForPaint(heading);
  const restored = await rect();
  console.log('phone deletion', JSON.stringify({ start, full, partial, restored }));
  expect(Math.abs(restored.width - start.width)).toBeLessThanOrEqual(1);
  for (const state of [full, partial, restored]) expect(Math.abs(state.height - start.height)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: test.info().outputPath('restored-line.png') });
});

test('phone word handles follow the PDFium stops and can extend the selection by touch', async ({ page }) => {
  await writeHeading(page, true);
  const field = editor(page);
  // The range can replace Home before PDFium paints its first caret. Start with
  // the first stop just outside the viewport, as on a zoomed, panned phone.
  await expect(page.locator('polyline.oo-pdf-positioned-caret')).toBeAttached();
  await field.evaluate(node => {
    const view = node.closest('.oo-pdf-viewport')!;
    view.scrollLeft += node.getBoundingClientRect().left + 32;
  });
  await expect.poll(() => field.evaluate(n => n.getBoundingClientRect().left)).toBeLessThan(0);
  await page.keyboard.press('Shift+Home');
  await expect.poll(() => field.evaluate((n: HTMLTextAreaElement) => n.selectionStart)).toBe(0);
  const startX = () => page.locator('[data-selection-end="start"] circle:last-child')
    .evaluate(node => node.getBoundingClientRect().left + node.getBoundingClientRect().width / 2);
  await expect.poll(startX, { message: 'start grip inside the phone viewport' }).toBeGreaterThanOrEqual(22);
  await field.evaluate((n: HTMLTextAreaElement) => n.setSelectionRange(0, 9));
  const mark = page.locator('[data-text-edit-renderer="pdfium-caret"] polygon.oo-pdf-positioned-selection');
  const grips = page.locator('[data-text-edit-renderer="pdfium-caret"] [data-selection-end]');
  await expect(mark).toBeAttached();
  await expect(grips).toHaveCount(2);
  const ends = await mark.evaluate((node: SVGPolygonElement) =>
    [0, 1].map(i => node.points.getItem(i).matrixTransform(node.getScreenCTM()!).x));
  for (const [i, grip] of (await grips.all()).entries()) {
    const rect = (await grip.boundingBox())!;
    expect(Math.abs(rect.x + rect.width / 2 - ends[i])).toBeLessThan(1);
  }
  const end = (await grips.last().boundingBox())!;
  const client = await page.context().newCDPSession(page);
  const x = end.x + end.width / 2, y = end.y + end.height / 2;
  expect(await page.evaluate(([x, y]) =>
    document.elementFromPoint(x, y)?.closest('[data-selection-end]')?.getAttribute('data-selection-end'), [x, y])).toBe('end');
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 36, y }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => field.evaluate((n: HTMLTextAreaElement) => n.selectionEnd)).toBeGreaterThan(9);
  expect(await field.evaluate((n: HTMLTextAreaElement) => n.selectionStart)).toBe(0);
  await page.screenshot({ path: test.info().outputPath('handles.png') });
  const first = (await grips.first().boundingBox())!;
  const left = first.x + first.width / 2, top = first.y + first.height / 2;
  expect(await page.evaluate(([x, y]) =>
    document.elementFromPoint(x, y)?.closest('[data-selection-end]')?.getAttribute('data-selection-end'), [left, top])).toBe('start');
  console.log('phone grip centres', { left, top, x, y });
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: left, y: top }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: left + 42, y: top }] });
  await expect.poll(() => field.evaluate((n: HTMLTextAreaElement) => n.selectionStart)).toBeGreaterThan(0);
  await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await expect.poll(() => field.evaluate((n: HTMLTextAreaElement) => n.selectionStart)).toBe(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-text-edit-renderer="pdfium"], [data-text-edit-renderer="pdfium-caret"], [data-selection-end]')).toHaveCount(0);
});

test('the drawn line stays above the phone card after the typing area shrinks', async ({ page }) => {
  await writeHeading(page, true);
  await page.setViewportSize({ width: 390, height: 444 });
  await page.keyboard.insertText(' report');
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkTextEditPreviewLog?.at(-1)?.text)).toBe(heading + ' report');
  const caret = page.locator('polyline.oo-pdf-positioned-caret');
  await expect.poll(() => caret.evaluate(node => {
    const rect = node.getBoundingClientRect();
    const card = document.querySelector('.oo-pdf-phone-card')!.getBoundingClientRect();
    return rect.top > 0 && rect.bottom < Math.min(card.top, window.visualViewport!.height);
  })).toBe(true);
  await page.screenshot({ path: test.info().outputPath('short-viewport.png') });
});

test('double tapping reading text still zooms the page', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  const line = page.locator('.oo-pdf-reading-text').filter({ hasText: 'Hello World' }).first();
  await expect(line).toBeVisible();
  await line.scrollIntoViewIfNeeded();
  const sheet = page.locator('.oo-pdf-sheet').first();
  const width = await sheet.evaluate(n => n.getBoundingClientRect().width);
  const { x, y } = await line.evaluate(node => {
    const rect = node.getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    if (!node.contains(document.elementFromPoint(x, y))) throw Error('Reading text does not own the tap');
    return { x, y };
  });
  await page.touchscreen.tap(x, y);
  await page.touchscreen.tap(x, y);
  await expect.poll(() => sheet.evaluate(n => n.getBoundingClientRect().width)).toBeGreaterThan(2 * width);
});

for (const [angle, part, scroll] of [[35, 0.9], [70, 0.5], [35, 0.5], [35, 0.5, true]] as const) {
  test(`double tap on a turned line opens at the same place (${angle} degrees, ${part})${scroll ? ' with a viewport scroll on focus' : ''}`, async ({ page }, info) => {
    const file = info.outputPath('turned-line.pdf');
    const doc = await PDFDocument.create();
    const sheet = doc.addPage([360, scroll ? 1480 : 480]);
    const text = 'A long rotated test label';
    sheet.drawText(text, { x: 65, y: sheet.getHeight() - 335, size: 14, rotate: degrees(angle) });
    writeFileSync(file, await doc.save());
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, file);
    await selectAllObjects(page);
    const line = page.locator(`.oo-pdf-textbox[data-current-text="${text}"]`);
    const hit = line.locator('.oo-pdf-oriented-hit-surface');
    // Select without adding a third tap to the browser’s double-click sequence.
    await line.focus();
    await expect(line).toHaveAttribute('aria-pressed', 'true');
    const point = await hit.evaluate((node, part) => {
      const r = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      const m = new DOMMatrix(style.transform);
      const dx = (part - 0.5) * parseFloat(style.width);
      const x = Math.round(r.x + r.width / 2 + m.a * dx);
      const y = Math.round(r.y + r.height / 2 + m.b * dx);
      if (document.elementFromPoint(x, y) !== node) throw Error('test point missed the oriented line');
      // Keep the PDF line in sheet coordinates across the focus scroll. The
      // editor replaces this span, so measure before the first touch.
      const sheet = node.closest('.oo-pdf-sheet')!.getBoundingClientRect();
      return { x, y, cx: r.x + r.width / 2 - sheet.x, cy: r.y + r.height / 2 - sheet.y,
        width: parseFloat(style.width), height: parseFloat(style.height) };
    }, part);
    // The browser sends a compatibility mouse press after the touch handler opens
    // the field. At focus time the same point must belong to that field.
    await line.evaluate((node, { x, y, scroll }) => {
      if (scroll) {
        const events: string[] = (window as any).turnedEvents = [];
        for (const type of ['pointerup', 'touchend', 'focusin', 'focusout', 'mousedown', 'click']) {
          document.addEventListener(type, event => {
            const target = event.target as HTMLElement;
            events.push(type + ':' + (target.closest('.oo-pdf-textbox') ? 'line' : 'outside'));
          }, true);
        }
      }
      node.addEventListener('focusin', event => {
        if (event.target instanceof HTMLTextAreaElement) {
          (window as any).turnedHit = document.elementFromPoint(x, y) === event.target;
          if (scroll) {
            // A phone can scroll the focused editor into view before the browser
            // dispatches its mouse press at the finger's original screen point.
            const view = node.closest<HTMLElement>('.oo-pdf-viewport')!;
            view.scrollTop += 64;
            (window as any).turnedMiss = !document.elementFromPoint(x, y)?.closest('.oo-pdf-textbox');
          }
        }
      }, { once: true });
    }, { ...point, scroll });
    await page.touchscreen.tap(point.x, point.y);
    await page.waitForTimeout(105);
    await page.touchscreen.tap(point.x, point.y);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: info.outputPath('tapped.png') });
    const field = page.locator('.oo-pdf-textbox textarea');
    if (scroll) {
      const probe = await page.evaluate(() => ({ missed: (window as any).turnedMiss, events: (window as any).turnedEvents }));
      console.log('[turned]', JSON.stringify(probe));
      expect(probe.missed, 'the line moved out from under the finger').toBe(true);
      expect(probe.events).not.toContain('mousedown:outside');
    }
    await expect(field).toBeFocused({ timeout: 3000 });
    expect(await page.evaluate(() => (window as any).turnedHit)).toBe(true);
    // A positive PDF angle turns counter-clockwise in screen coordinates.
    // The four grips belong 4.75 CSS px beyond the line in its own axes.
    const errors = await line.evaluate((node, { point, angle }) => {
      const sheet = node.closest('.oo-pdf-sheet')!.getBoundingClientRect();
      const radians = angle * Math.PI / 180;
      const cos = Math.cos(radians), sin = Math.sin(radians);
      return ['nw', 'ne', 'se', 'sw'].map(corner => {
        const grip = node.querySelector(`:scope > .oo-pdf-resize.${corner}`)!.getBoundingClientRect();
        const dx = grip.left + grip.width / 2 - sheet.x - point.cx;
        const dy = grip.top + grip.height / 2 - sheet.y - point.cy;
        const along = (corner.endsWith('w') ? -1 : 1) * (point.width / 2 + 4.75);
        const across = (corner.startsWith('n') ? -1 : 1) * (point.height / 2 + 4.75);
        return Math.hypot(dx * cos - dy * sin - along, dx * sin + dy * cos - across);
      });
    }, { point, angle });
    console.log('[turned corners]', angle, JSON.stringify(errors));
    expect(Math.max(...errors), 'all four grips follow the turned line').toBeLessThanOrEqual(0.5);
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await expect(field).toHaveValue(text + '!');
    await page.keyboard.press('Escape');
    await expect(page.locator(`.oo-pdf-textbox[data-current-text="${text}!"]`)).toBeVisible();
  });
}
