// A line underlined, saved and opened again takes Bold and Italic. The file holds only the face its letters use, and the editor
// offered the two only with the bold or italic face at hand: both were grey, with the advice to upload a font file.
import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import { createAdvanceMeasurer, subsetTrueTypeFont } from '../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-subset.js';
import { clickAndDownload, clickInDocumentMenu, REPO_ROOT } from './util';
import { recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { openEveryday } from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 120_000 });

const TEXT = 'Office closed on Friday';

/** A line in a subset of Liberation Sans, as a word processor writes it. */
async function letter(path: string) {
  const program = subsetTrueTypeFont(new Uint8Array(readFileSync(join(REPO_ROOT, 'tools/vendor/pdf-tools/fallback-fonts/latin/LiberationSans-Regular.ttf'))),
    [...TEXT].map(character => character.codePointAt(0)!)).bytes;
  const advance = createAdvanceMeasurer(program), doc = await PDFDocument.create(), page = doc.addPage([480, 320]), { context } = doc;
  const descriptor = context.obj({ Type: 'FontDescriptor', FontName: 'ABCDEF+LiberationSans', Flags: 32, FontBBox: [-543, -303, 1301, 981],
    ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 687, StemV: 80,
    FontFile2: context.register(context.flateStream(program, { Length1: program.byteLength })) });
  const widths = Array.from({ length: 95 }, (_, index) => Math.round(advance(String.fromCharCode(32 + index)) * 1000));
  const font = context.register(context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'ABCDEF+LiberationSans', FirstChar: 32, LastChar: 126,
    Widths: widths, FontDescriptor: context.register(descriptor), Encoding: 'WinAnsiEncoding' }));
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font } }));
  page.node.set(PDFName.of('Contents'), context.register(context.stream(`BT /F1 18 Tf 60 220 Td (${TEXT}) Tj ET`)));
  writeFileSync(path, await doc.save({ useObjectStreams: false }));
}

const FACES = /fallback-fonts\/latin\/LiberationSans/u;
// The regular face is asked for when a file is opened, whatever is in it.
const STYLED = /fallback-fonts\/latin\/LiberationSans-(?:Bold|Italic)/u;
const lineOf = (page: Page) => page.locator('.oo-pdf-textbox[data-source-text*="closed"]');
const bar = (page: Page, label: string) => page.locator('.oo-pdf-mini-toolbar').getByRole('button', { name: label, exact: true });
async function save(page: Page, path: string) {
  await waitIdle(page, 30_000);
  writeFileSync(path, (await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click())).bytes);
  return execFileSync('pdffonts', [path], { encoding: 'utf8' });
}
const textOf = (path: string) => execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' }).trim();

/** The line underlined and saved, then opened in a browser that has fetched nothing yet. */
async function underlinedAndReopened(page: Page, browser: Browser, info: TestInfo, prepare: (other: Page) => Promise<unknown> = async () => {}) {
  const source = info.outputPath('letter.pdf'), first = info.outputPath('first.pdf'), baseURL = info.project.use.baseURL!;
  await letter(source);
  await openEveryday(page, source);
  await lineOf(page).click();
  await bar(page, 'Underline').click();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await save(page, first);
  const context = await browser.newContext({ baseURL, acceptDownloads: true, storageState: shippedDefaults(baseURL) as any, serviceWorkers: 'block' });
  const again = await context.newPage();
  const fetched: string[] = [];
  again.on('request', request => { if (FACES.test(request.url())) fetched.push(request.url()); });
  await prepare(again);
  await openEveryday(again, first);
  fetched.length = 0;
  return { again, fetched, close: () => context.close() };
}
const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true });

for (const [label, font] of [['Bold', /LiberationSans-Bold\b/u], ['Italic', /LiberationSans-Italic\b/u]] as const) {
  test(`${label} on a line underlined, saved and opened again`, async ({ page, browser }, info) => {
    const { again, close } = await underlinedAndReopened(page, browser, info);
    try {
      await lineOf(again).click();
      await expect(bar(again, label)).toBeEnabled({ timeout: 15_000 });
      // Fetching the faces is no change of the document.
      await expect(undo(again)).toBeDisabled();
      await bar(again, label).click();
      await expect(undo(again)).toBeEnabled({ timeout: 20_000 });
      const second = info.outputPath('second.pdf');
      expect(await save(again, second)).toMatch(font);
      expect(textOf(second)).toBe(TEXT);
    } finally { await close(); }
  });
}

test('the button says that the font is loading, or that it could not be loaded; selected again it is there', async ({ page, browser }, info) => {
  let mode: 'offline' | 'on' = 'offline';
  const { again, close } = await underlinedAndReopened(page, browser, info, other => other.route(STYLED, async route => {
    if (mode === 'offline') { await new Promise(resolve => setTimeout(resolve, 1500)); await route.abort('internetdisconnected'); return; }
    await route.continue();
  }));
  try {
    await lineOf(again).click();
    await expect(bar(again, 'Bold')).toHaveAttribute('title', /^Loading font/u);
    await expect(bar(again, 'Bold')).toHaveAttribute('title', /offline/u, { timeout: 20_000 });
    await expect(bar(again, 'Bold')).toBeDisabled();
    mode = 'on';
    await again.keyboard.press('Escape');
    await expect(bar(again, 'Bold')).toHaveCount(0);
    await lineOf(again).click();
    await expect(bar(again, 'Bold')).toBeEnabled({ timeout: 15_000 });
  } finally { await close(); }
});

test('a line only passed by fetches no font', async ({ page, browser }, info) => {
  const { again, fetched, close } = await underlinedAndReopened(page, browser, info);
  try {
    await lineOf(again).click();
    await expect(bar(again, 'Bold')).toHaveCount(1);
    await again.keyboard.press('Escape');
    await again.waitForTimeout(1500);
    expect(fetched).toEqual([]);
  } finally { await close(); }
});

test('fetching the fonts leaves the document as it was: not marked unsaved, the same file, no question on closing', async ({ page, browser }, info) => {
  const { again, fetched, close } = await underlinedAndReopened(page, browser, info);
  try {
    const untouched = info.outputPath('untouched.pdf'), looked = info.outputPath('looked-at.pdf');
    await save(again, untouched);
    await lineOf(again).click();
    await expect(bar(again, 'Bold')).toBeEnabled({ timeout: 15_000 });
    expect(fetched.length).toBeGreaterThan(0);
    await again.waitForTimeout(2000);
    await expect(again.locator('.oo-pdf-unsaved')).toHaveCount(0);
    await save(again, looked);
    expect(readFileSync(looked).length).toBe(readFileSync(untouched).length);
    expect(execFileSync('pdffonts', [looked], { encoding: 'utf8' })).toBe(execFileSync('pdffonts', [untouched], { encoding: 'utf8' }));
    await clickInDocumentMenu(again.locator('.oo-pdf-doc-menu-list').getByRole('button', { name: 'Close first.pdf', exact: true }));
    await expect(again.locator('.oo-pdf-doc-menu-button')).toHaveAttribute('title', 'No PDF open');
    await expect(again.getByRole('dialog')).toHaveCount(0);
  } finally { await close(); }
});

test('Ctrl+B on a marked word while the font loads says so, and works once it is there', async ({ page, browser }, info) => {
  let said: Awaited<ReturnType<typeof recordToasts>> | null = null;
  const { again, close } = await underlinedAndReopened(page, browser, info, async other => {
    said = await recordToasts(other);
    await other.route(STYLED, async route => { await new Promise(resolve => setTimeout(resolve, 1500)); await route.continue(); });
  });
  try {
    const box = (await lineOf(again).boundingBox())!;
    const mark = async () => {
      await again.mouse.dblclick(box.x + box.width * 0.1, box.y + box.height / 2, { delay: 25 });
      await expect.poll(() => again.evaluate(() => { const area = document.activeElement as HTMLTextAreaElement; return area?.tagName === 'TEXTAREA' ? area.value.slice(area.selectionStart, area.selectionEnd).trim() : ''; })).toBe('Office');
      await expect(bar(again, 'Bold')).toHaveCount(1);
    };
    await mark();
    await expect(bar(again, 'Bold')).toHaveAttribute('title', /^Loading font/u);
    await again.keyboard.press('Control+b');
    await expect.poll(() => said!.toasts.map(toast => toast.text)).toContainEqual(expect.stringMatching(/^Loading font/u));
    await expect(undo(again)).toBeDisabled();
    await expect(bar(again, 'Bold')).toBeEnabled({ timeout: 30_000 });
    await again.keyboard.press('Control+b');
    await expect(undo(again)).toBeEnabled({ timeout: 20_000 });
    const second = info.outputPath('second.pdf');
    expect(await save(again, second)).toMatch(/LiberationSans-Bold\b/u);
    expect(textOf(second)).toBe(TEXT);
  } finally { await close(); }
});
