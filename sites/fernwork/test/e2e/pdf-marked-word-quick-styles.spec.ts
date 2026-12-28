import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import {
  barControl, clickProperties, find, mouseClick, mouseDblclick, nativeObjects, note, openEveryday, openProperties, outFile, selectedText, settle, snap, stextXml,
  TAG, toScreen, wholeFontNames,
} from './support/everyday';
import { shippedDefaults } from './support/editor';

// As a new user has it: the mini toolbar is on.
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

// A word marked in a line, then styles in quick succession: each one lands, on the word only, and the word stays marked.
// A style on marked characters closes the on-page editor, commits and reopens it with the same mark. A press in between
// used to build on the text as it was before (Bold gone after Italic) or, with the mark away for a moment, hit the whole
// line (size). Every way to set a style goes through the text's row of waiting steps, with the marked range. What is typed
// meanwhile goes into an invisible field with the same text (interaction/waiting-text-field.js), never to the page.
test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus) return;
  const trace = await page.evaluate(() => ((window as any).__fernworkStyleTrace || []).slice(-60)).catch(() => []);
  console.log(`TRACE ${info.title}: ${JSON.stringify(trace).slice(0, 6000)}`);
});

const WORD = 'Zusammengestellt';
const REST = 'von Tom Muster mit Unterstützung von Lea Probe';
type Look = { fonts: string[]; sizes: number[]; colours: string[] };

/** Fonts, sizes and colours of the letters of `text` on the page as saved now. */
async function lookOf(page: Page, texts: string[]): Promise<Look[]> {
  const b64 = await page.evaluate(async () => {
    const bytes = new Uint8Array((await (window as any).__fernworkPdfDebugRuntime.engine.export()).bytes);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const file = outFile(`look-${Date.now()}.pdf`);
  writeFileSync(file, Buffer.from(b64, 'base64'));
  const whole = wholeFontNames(file);
  const letters: { c: string; font: string; size: number; colour: string }[] = [];
  for (const run of stextXml(file).split('<font ').slice(1)) {
    const font = whole(/name="([^"]*)"/.exec(run)?.[1] || '');
    const size = Math.round(Number(/size="([^"]*)"/.exec(run)?.[1]) * 10) / 10;
    for (const m of run.matchAll(/<char ([^>]*)>/g)) {
      const c = (/c="([^"]*)"/.exec(m[1])?.[1] || '').replace(/&#x([0-9a-f]+);/giu, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
      if (c.trim()) letters.push({ c, font, size, colour: /color="([^"]*)"/.exec(m[1])?.[1] || '' });
    }
  }
  const all = letters.map(letter => letter.c).join('');
  return texts.map(text => {
    const plain = text.replace(/\s+/g, '');
    const at = all.indexOf(plain);
    expect(at, `"${text}" is on the page`).toBeGreaterThanOrEqual(0);
    const part = letters.slice(at, at + plain.length);
    const each = <T>(pick: (letter: typeof part[number]) => T) => [...new Set(part.map(pick))];
    return { fonts: each(l => l.font), sizes: each(l => l.size), colours: each(l => l.colour) };
  });
}
async function markWord(page: Page) {
  await openEveryday(page, 'office-report');
  const line = find(await nativeObjects(page), WORD);
  const p = await toScreen(page, line.bounds.left + 25, (line.bounds.top + line.bounds.bottom) / 2);
  await mouseClick(page, p, { wait: 900 });
  await mouseDblclick(page, p, { wait: 1200 });
  expect(await selectedText(page), 'the word is marked').toBe(WORD);
  return lookOf(page, [WORD, REST]);
}
const at = async (page: Page, label: string) => {
  const box = (await barControl(page, label).boundingBox({ timeout: 3000 }))!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
/** Waits until the changes are in the PDF, then reads the page and the mark. */
async function landed(page: Page) {
  await page.waitForTimeout(1500);
  await settle(page);
  await expect.poll(() => selectedText(page), { timeout: 10_000, message: 'the word is marked again' }).toBe(WORD);
  await snap(page, 'end');
  return lookOf(page, [WORD, REST]);
}
/** Types as a person with a German keyboard: every letter is a key press (Playwright's own typing sends ü without one). */
async function typeKeys(page: Page, text: string, delay = 20) {
  const cdp = await page.context().newCDPSession(page);
  for (const key of text) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key });
    await page.waitForTimeout(delay);
  }
  await cdp.detach();
}
const activeTool = (page: Page) => page.getByRole('button', { name: 'Edit PDF', exact: true }).getAttribute('aria-pressed');
/** The typing is in the PDF and the text closed; no letter reached the page as a shortcut. */
async function written(page: Page) {
  await page.waitForTimeout(2500);
  await settle(page);
  await page.keyboard.press('Escape');
  await settle(page);
  expect(await activeTool(page), 'still in Edit PDF').toBe('true');
}
const bold = (look: Look) => look.fonts.every(name => /bold/i.test(name));
const italic = (look: Look) => look.fonts.every(name => /ital|obli/i.test(name));

for (const gap of [0, 250, 700]) test(`bar: Bold, ${gap} ms later Italic: the word is both`, { tag: TAG }, async ({ page }) => {
  const [, rest] = await markWord(page);
  const [b, i] = [await at(page, 'Bold'), await at(page, 'Italic')];
  await page.mouse.click(b.x, b.y);
  await page.waitForTimeout(gap);
  await page.mouse.click(i.x, i.y);
  const [word, restNow] = await landed(page);
  note('look', { word, restNow });
  expect([bold(word), italic(word)], `bold and italic: ${word.fonts}`).toEqual([true, true]);
  expect(restNow, 'the rest of the line is as before').toEqual(rest);
});

for (const gap of [0, 300]) test(`keys: Ctrl+B, Ctrl+I, Ctrl+U, ${gap} ms apart: the word has all three`, { tag: TAG }, async ({ page }) => {
  const [, rest] = await markWord(page);
  for (const key of ['b', 'i', 'u']) {
    await page.keyboard.press(`Control+${key}`);
    await page.waitForTimeout(gap);
  }
  const [word, restNow] = await landed(page);
  await expect(barControl(page, 'Underline'), 'underlined').toHaveAttribute('aria-pressed', 'true');
  expect([bold(word), italic(word)], `bold and italic: ${word.fonts}`).toEqual([true, true]);
  expect(restNow, 'the rest of the line is as before').toEqual(rest);
});

test('bar: Bold, then twice larger and a colour, at once: only the word, with all of it', { tag: TAG }, async ({ page }) => {
  const [before, rest] = await markWord(page);
  const [b, larger, colour] = [await at(page, 'Bold'), await at(page, 'Increase'), await at(page, 'Text colour')];
  await page.mouse.click(b.x, b.y);
  await page.mouse.click(larger.x, larger.y);
  await page.mouse.click(larger.x, larger.y);
  await page.mouse.click(colour.x, colour.y);
  const swatch = page.locator('.oo-pdf-color-pop').getByRole('button').nth(3);
  await swatch.click();
  const [word, restNow] = await landed(page);
  note('look', { before, word, restNow });
  expect(bold(word), `bold: ${word.fonts}`).toBe(true);
  expect(word.sizes, 'two steps larger').toEqual([before.sizes[0] + 2]);
  expect(word.colours, 'the chosen colour').not.toEqual(before.colours);
  expect(restNow, 'the rest of the line is as before').toEqual(rest);
});

test('Bold, at once Bold again: the word is as it was', { tag: TAG }, async ({ page }) => {
  const [before, rest] = await markWord(page);
  const b = await at(page, 'Bold');
  await page.mouse.click(b.x, b.y);
  await page.waitForTimeout(150);
  await page.mouse.click(b.x, b.y);
  const [word, restNow] = await landed(page);
  expect(bold(word), `not bold: ${word.fonts}`).toBe(bold(before));
  expect(restNow.fonts).toEqual(rest.fonts);
});

// Short enough that the line stays on the page: past its edge the text is there but not read below.
const SENTENCE = 'Geprüft für größere Räume, Übergabe';
for (const how of ['Ctrl+B', 'Bold in the bar'] as const) test(`${how}, at once a sentence typed over the marked word: all of it is there, bold; Undo takes back the text, then the style`, { tag: TAG }, async ({ page }) => {
  const [before] = await markWord(page);
  if (how === 'Ctrl+B') await page.keyboard.press('Control+b');
  else { const b = await at(page, 'Bold'); await page.mouse.click(b.x, b.y); }
  await typeKeys(page, SENTENCE);
  await written(page);
  await snap(page, 'typed');
  const [typed, rest] = await lookOf(page, [SENTENCE, REST]);
  note('look', { typed, rest });
  expect(bold(typed), `the typed text is bold: ${typed.fonts}`).toBe(true);
  expect(rest.fonts.some(name => /bold/i.test(name)), `the rest is not: ${rest.fonts}`).toBe(false);
  await page.keyboard.press('Control+z');
  await settle(page);
  expect(bold((await lookOf(page, [WORD]))[0]), 'one Undo: the old word, bold').toBe(true);
  await page.keyboard.press('Control+z');
  await settle(page);
  expect((await lookOf(page, [WORD]))[0], 'two: as it was').toEqual(before);
});

test('Ctrl+B on the marked word, at once End and typing: the word stays, the letters are at the end of the line', { tag: TAG }, async ({ page }) => {
  await markWord(page);
  await page.keyboard.press('Control+b');
  await page.keyboard.press('End');
  await typeKeys(page, ' neu für später');
  await written(page);
  await lookOf(page, [`${WORD} ${REST} neu für später`]);
  expect(bold((await lookOf(page, [WORD]))[0]), 'the marked word is bold').toBe(true);
});

for (const [where, keys, text] of [
  ['at the end of the line', ['End'], `${WORD} ${REST} neu für später`],
  ['inside a word', ['ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft'], `${WORD.slice(0, -3)} neu für später${WORD.slice(-3)} ${REST}`],
] as const) test(`the caret ${where}, nothing marked: Ctrl+B and typing on at once keeps the line, all of it bold`, { tag: TAG }, async ({ page }) => {
  await markWord(page);
  for (const key of keys) await page.keyboard.press(key);
  await page.keyboard.press('Control+b');
  await typeKeys(page, ' neu für später');
  await written(page);
  await snap(page, 'typed-on');
  const [line] = await lookOf(page, [text]);
  note('look', { line });
  expect(bold(line), `bold: ${line.fonts}`).toBe(true);
});

test('Ctrl+B, letters, Ctrl+I, letters, without a pause: no letter is lost', { tag: TAG }, async ({ page }) => {
  await markWord(page);
  await page.keyboard.press('Control+b');
  await typeKeys(page, 'Geprüft');
  await page.keyboard.press('Control+i');
  await typeKeys(page, ' heute');
  await written(page);
  const [line] = await lookOf(page, [`Geprüft heute ${REST}`]);
  note('look', { line });
});

test('Ctrl+B, then at once paste, a letter without a key press (é of a dead key or a phone), Backspace: all in the text', { tag: TAG }, async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await markWord(page);
  await page.evaluate(() => navigator.clipboard.writeText('Eingefügt'));
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Control+v');
  await typeKeys(page, ' am Caf');
  await page.keyboard.insertText('é');
  await typeKeys(page, 'x');
  await page.keyboard.press('Backspace');
  await written(page);
  const [typed] = await lookOf(page, ['Eingefügt am Café']);
  expect(bold(typed), `bold: ${typed.fonts}`).toBe(true);
  await lookOf(page, [REST]);
});

test('Ctrl+B, a word typed and at once a click beside the text: the word is in the PDF', { tag: TAG }, async ({ page }) => {
  await markWord(page);
  await page.keyboard.press('Control+b');
  await typeKeys(page, 'Geprüft');
  const spot = await toScreen(page, 60, 250);
  await page.mouse.click(spot.x, spot.y);
  await page.waitForTimeout(2500);
  await settle(page);
  await snap(page, 'clicked-away');
  const [line] = await lookOf(page, [`Geprüft ${REST}`]);
  note('look', { line });
  expect(await page.locator('.oo-pdf-textbox textarea').count(), 'the text is closed').toBe(0);
});

for (const [what, marked] of [['larger', false], ['larger', true], ['a colour', true]] as const) test(`${what} in the bar (${marked ? 'a marked word' : 'only the caret'}) and typing on at once: nothing is lost, no tool changes`, { tag: TAG }, async ({ page }) => {
  await markWord(page);
  if (!marked) await page.keyboard.press('End');
  const control = await at(page, what === 'larger' ? 'Increase' : 'Text colour');
  await page.mouse.click(control.x, control.y);
  if (what === 'a colour') await page.locator('.oo-pdf-color-pop').getByRole('button').nth(3).click();
  await typeKeys(page, marked ? 'Geprüft' : ' heute');
  await written(page);
  await snap(page, 'typed-on');
  const [line] = await lookOf(page, [marked ? `Geprüft ${REST}` : `${WORD} ${REST} heute`]);
  note('look', { line });
});

test('Properties: with a word marked on the page, Bold and at once Italic there style the word', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const line = find(await nativeObjects(page), WORD);
  const p = await toScreen(page, line.bounds.left + 25, (line.bounds.top + line.bounds.bottom) / 2);
  await mouseClick(page, p, { wait: 900 });
  await openProperties(page);
  await settle(page);
  const [, rest] = await lookOf(page, [WORD, REST]);
  const now = find(await nativeObjects(page), WORD);
  const q = await toScreen(page, now.bounds.left + 25, (now.bounds.top + now.bounds.bottom) / 2);
  await mouseDblclick(page, q, { wait: 1200 });
  expect(await selectedText(page)).toBe(WORD);
  expect(await clickProperties(page, 'Bold')).toBe(true);
  expect(await clickProperties(page, 'Italic')).toBe(true);
  const [word, restNow] = await landed(page);
  note('look', { word, restNow });
  expect([bold(word), italic(word)], `bold and italic: ${word.fonts}`).toEqual([true, true]);
  expect(restNow, 'the rest of the line is as before').toEqual(rest);
});

test.describe('phone', () => {
  test.use({ isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  // The selection card carries the bar on a phone; with Properties open there is no card, and the panel did not know of
  // the marked word.
  for (const place of ['Properties', 'card'] as const) test(`a word marked by a long press, Bold and Italic in the ${place}: they style the word, and Undo takes them back`, { tag: TAG }, async ({ page }) => {
    await openEveryday(page, 'office-report', { viewport: { width: 412, height: 786 } });
    const word = async () => {
      const line = find(await nativeObjects(page), WORD);
      return toScreen(page, line.bounds.left + 25, (line.bounds.top + line.bounds.bottom) / 2);
    };
    let p = await word();
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForTimeout(900);
    const panel = page.locator(place === 'card' ? '.oo-pdf-phone-card' : '.oo-pdf-inspector.is-tab-properties').filter({ visible: true });
    if (place === 'Properties') await page.locator('.oo-pdf-phone-card').getByRole('button', { name: 'Show properties' }).last().tap();
    await expect(panel).toBeVisible();
    await settle(page);
    await page.waitForTimeout(600);
    const [plain, rest] = await lookOf(page, [WORD, REST]);
    p = await word();
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForTimeout(100);
    await page.touchscreen.tap(p.x, p.y);
    const field = page.locator('textarea.is-positioned-text-input');
    await expect(field, 'the double tap opens the line').toBeFocused({ timeout: 10_000 });
    // Marked as Android leaves it after a long press on the word (headless Chromium marks nothing on one).
    await field.evaluate((node, marked) => {
      const input = node as HTMLTextAreaElement, start = input.value.indexOf(marked);
      input.setSelectionRange(start, start + marked.length);
    }, WORD);
    await page.waitForTimeout(1200);
    await snap(page, 'phone-marked');
    expect(await selectedText(page), 'the word is marked').toBe(WORD);
    await expect(panel, 'its controls stay').toBeVisible();
    for (const label of ['Bold', 'Italic']) await panel.locator(`[aria-label="${label}"]`).filter({ visible: true }).first().tap();
    const [marked, restNow] = await landed(page);
    note('look', { marked, restNow });
    expect([bold(marked), italic(marked)], `bold and italic: ${marked.fonts}`).toEqual([true, true]);
    expect(restNow, 'the rest of the line is as before').toEqual(rest);
    // The top bar is away while a text is open on a phone.
    if (place === 'card') await panel.getByRole('button', { name: 'Done', exact: true }).tap();
    else await page.keyboard.press('Escape');
    await settle(page);
    for (let step = 0; step < 2; step += 1) {
      await page.getByRole('button', { name: /^Undo/ }).filter({ visible: true }).first().tap();
      await settle(page);
      await page.waitForTimeout(800);
    }
    expect(await lookOf(page, [WORD, REST]), 'Undo twice: the line as it was').toEqual([plain, rest]);
  });
});
