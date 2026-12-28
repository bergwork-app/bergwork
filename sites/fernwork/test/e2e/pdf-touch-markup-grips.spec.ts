// The two grips of a text mark on a phone (interne Notiz phone-markup-grips-and-ios). Before: a mark could not be
// changed with a finger at all; a tap on it selected nothing, a long press gave one word that could not grow. Real
// touches through CDP.
import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { degrees, PDFDocument, StandardFonts } from 'pdf-lib';
import { clickZoom, selectPdfTool } from './util';

test.use({ viewport: { width: 412, height: 786 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
test.setTimeout(120_000);

type Point = { x: number; y: number };

async function open(page: Page, path: string, turned = 0) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const sheet = pdf.addPage([500, 500]);
  for (let i = 0; i < 12; i += 1) sheet.drawText(`Zeile ${i + 1} mit Testtext zum Markieren`, { x: 60, y: 420 - i * 30, size: 16, font });
  if (turned) sheet.setRotation(degrees(turned));
  writeFileSync(path, await pdf.save());
  await page.addInitScript(() => {
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    if (!document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
  });
  await page.goto('/tools/pdf-tools#document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await expect(page.locator('.oo-pdf-reading-text').first()).toBeAttached({ timeout: 30_000 });
  return page.context().newCDPSession(page);
}

/** On the screen, whatever way the page is turned: the first letter of a word (`at` 0), its last one (1), the gap behind it (2). */
const wordAt = (page: Page, lineStart: string, word: string, at: number) => page.evaluate(([start, wanted, share]) => {
  const node = [...document.querySelectorAll('.oo-pdf-reading-text')].find(item => item.textContent!.startsWith(start as string))!.firstChild!;
  const from = node.nodeValue!.indexOf(wanted as string);
  const box = (offset: number) => {
    const range = document.createRange();
    range.setStart(node, from + offset);
    range.setEnd(node, from + offset + 1);
    return range.getBoundingClientRect();
  };
  const rect = box(share === 0 ? 0 : (wanted as string).length - 2 + (share as number));
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}, [lineStart, word, at] as const);

const touch = (session: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', points: Point[]) =>
  session.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((point, id) => ({ ...point, id })) });
async function drag(session: CDPSession, from: Point, to: Point) {
  await touch(session, 'touchStart', [from]);
  for (let i = 1; i <= 12; i += 1) await touch(session, 'touchMove', [{ x: from.x + (to.x - from.x) * i / 12, y: from.y + (to.y - from.y) * i / 12 }]);
  await touch(session, 'touchEnd', []);
}
/** Both halves at once: waiting for the page between them made the tap a long press (0.45 s) on a busy machine. */
async function tap(session: CDPSession, point: Point) {
  await Promise.all([touch(session, 'touchStart', [point]), touch(session, 'touchEnd', [])]);
}

const marks = (page: Page) => page.locator('.oo-pdf-object.type-highlight');
const selected = (page: Page) => page.evaluate(() => String(getSelection() || '').replace(/\s+/gu, ' ').trim());
const grip = (page: Page, side: 'start' | 'end') => page.locator(`.oo-pdf-range-grip[data-range-end="${side}"]`);
const middle = async (page: Page, side: 'start' | 'end') => {
  const box = (await grip(page, side).boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
/** Moves a grip as far as a finger goes from one character to another. */
async function pull(page: Page, session: CDPSession, side: 'start' | 'end', from: Point, to: Point) {
  const at = await middle(page, side);
  await drag(session, at, { x: at.x + to.x - from.x, y: at.y + to.y - from.y });
}
const undo = (page: Page) => page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Undo', exact: true });

async function markWord(page: Page, session: CDPSession, start: string, word: string) {
  await selectPdfTool(page, 'Highlight');
  await drag(session, await wordAt(page, start, word, 0), await wordAt(page, start, word, 1));
  await expect(marks(page)).toHaveCount(1, { timeout: 15_000 });
  await selectPdfTool(page, 'Pan');
}

for (const [name, turned, zoomed] of [['an upright page', 0, false], ['a page turned by 90°', 90, false], ['a zoomed page', 0, true]] as const) {
  test(`a tapped mark grows over the next line and shrinks again with its grips: ${name}`, async ({ page }, info) => {
    const session = await open(page, info.outputPath('text.pdf'), turned);
    await markWord(page, session, 'Zeile 4 ', 'Testtext');
    if (zoomed) await clickZoom(page, 'in');
    const word = await wordAt(page, 'Zeile 4 ', 'Testtext', 0);
    await tap(session, word);
    await expect(grip(page, 'start')).toBeVisible();
    await expect(grip(page, 'end')).toBeVisible();
    const scroll = await page.locator('.oo-pdf-viewport').evaluate(node => [node.scrollTop, node.scrollLeft]);

    await pull(page, session, 'end', await wordAt(page, 'Zeile 4 ', 'Testtext', 1), await wordAt(page, 'Zeile 5 ', 'mit', 1));
    // From letter to letter the end may stop one short: a letter is 4 px wide on the turned page at this size.
    const whole = /^\S{0,2}esttext zum Markieren Zeile 5 mit$/u;
    let steps = 2;
    await expect.poll(() => selected(page)).toMatch(/^\S{0,2}esttext zum Markieren Zeile 5 mit?$/u);
    if (!whole.test(await selected(page))) {
      // Pulled on into the gap behind the word, all of the word is marked, exactly.
      await pull(page, session, 'end', await wordAt(page, 'Zeile 5 ', 'mit', 1), await wordAt(page, 'Zeile 5 ', 'mit', 2));
      steps = 3;
    }
    await expect.poll(() => selected(page)).toMatch(whole);
    await expect(marks(page)).toHaveCount(1);
    await expect(marks(page).locator('rect, polygon, path, line')).not.toHaveCount(0);
    expect(await page.locator('.oo-pdf-viewport').evaluate(node => [node.scrollTop, node.scrollLeft]), 'the page stays').toEqual(scroll);

    await pull(page, session, 'start', await wordAt(page, 'Zeile 4 ', 'Testtext', 0), await wordAt(page, 'Zeile 4 ', 'Markieren', 0));
    await expect.poll(() => selected(page)).toMatch(/^M?arkieren Zeile 5 mit$/u);

    // Each release is one step of the history, and the last one brings the word back.
    for (let step = 0; step < steps; step += 1) await undo(page).tap();
    await expect(marks(page)).toHaveCount(1);
    await tap(session, await wordAt(page, 'Zeile 4 ', 'Testtext', 0));
    await expect.poll(() => selected(page)).toMatch(/^\S?esttext?$/u);
  });
}

// mark-grips-keep-size-after-undo: the selection and the grips kept the size from before the Undo, over a mark that was small again.
test('the grips of a tapped mark go with it through Undo and Redo, and go away with the mark', async ({ page }, info) => {
  const session = await open(page, info.outputPath('text.pdf'));
  await markWord(page, session, 'Zeile 4 ', 'Testtext');
  await tap(session, await wordAt(page, 'Zeile 4 ', 'Testtext', 0));
  await expect(grip(page, 'end')).toBeVisible();
  const word = await selected(page);
  const small = await middle(page, 'end');
  await pull(page, session, 'end', await wordAt(page, 'Zeile 4 ', 'Testtext', 1), await wordAt(page, 'Zeile 5 ', 'mit', 1));
  await expect.poll(() => selected(page)).toMatch(/Markieren Zeile 5 mit?$/u);
  const long = await selected(page);
  const far = await middle(page, 'end');
  await undo(page).tap();
  await expect.poll(() => selected(page), { message: 'the selection is as short as the mark again' }).toBe(word);
  await expect.poll(async () => Math.hypot((await middle(page, 'end')).x - small.x, (await middle(page, 'end')).y - small.y)).toBeLessThan(3);
  await page.keyboard.press('Control+y');
  await expect.poll(() => selected(page), { message: 'and as long after Redo' }).toBe(long);
  await expect.poll(async () => Math.hypot((await middle(page, 'end')).x - far.x, (await middle(page, 'end')).y - far.y)).toBeLessThan(3);
  await undo(page).tap();
  await undo(page).tap();
  await expect(marks(page)).toHaveCount(0);
  await expect(grip(page, 'end')).toHaveCount(0);
  expect(await selected(page)).toBe('');
});

test('a grip that is only touched writes nothing, also when an Undo makes the mark short under the finger', async ({ page }, info) => {
  const session = await open(page, info.outputPath('text.pdf'));
  await markWord(page, session, 'Zeile 4 ', 'Testtext');
  await tap(session, await wordAt(page, 'Zeile 4 ', 'Testtext', 0));
  await expect(grip(page, 'end')).toBeVisible();
  const word = await selected(page);
  await pull(page, session, 'end', await wordAt(page, 'Zeile 4 ', 'Testtext', 1), await wordAt(page, 'Zeile 5 ', 'mit', 1));
  await expect.poll(() => selected(page)).toMatch(/Markieren Zeile 5 mit?$/u);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  const height = () => marks(page).first().evaluate(node => Math.round(node.getBoundingClientRect().height));
  const tall = await height();
  await touch(session, 'touchStart', [await middle(page, 'start')]);
  await page.keyboard.press('Control+z');
  await expect.poll(height, { message: 'the Undo is there while the finger rests' }).toBeLessThan(tall * 0.7);
  const short = await height();
  await touch(session, 'touchEnd', []);
  await page.waitForTimeout(1_000);
  expect(await height(), 'the mark stays short').toBe(short);
  expect(await selected(page)).toBe(word);
});

test('a long press gives a word that grows with the grips, and one tap beside it ends the selection', async ({ page }, info) => {
  const session = await open(page, info.outputPath('text.pdf'));
  const word = await wordAt(page, 'Zeile 3 ', 'Testtext', 0);
  await touch(session, 'touchStart', [word]);
  await expect.poll(() => selected(page), { timeout: 5_000 }).toBe('Testtext');
  await touch(session, 'touchEnd', []);
  await expect(grip(page, 'end')).toBeVisible();
  await pull(page, session, 'end', await wordAt(page, 'Zeile 3 ', 'Testtext', 1), await wordAt(page, 'Zeile 3 ', 'Markieren', 1));
  await expect.poll(() => selected(page)).toBe('Testtext zum Markieren');
  await page.getByRole('toolbar', { name: 'Selected text' }).getByRole('button', { name: 'Highlight', exact: true }).tap();
  await expect(marks(page)).toHaveCount(1, { timeout: 15_000 });
  await expect(grip(page, 'end')).toHaveCount(0);
  await tap(session, word);
  await expect(grip(page, 'end')).toBeVisible();
  await tap(session, await wordAt(page, 'Zeile 9 ', 'Testtext', 0));
  await expect(grip(page, 'end')).toHaveCount(0);
  expect(await selected(page)).toBe('');
});
