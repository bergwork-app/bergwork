import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import { createAdvanceMeasurer, subsetTrueTypeFont } from '../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-subset.js';
import { chooseFont, openLayers, openPdfTools, REPO_ROOT, selectAllObjects, uploadPdf, MISSING_PRIVATE_PDF, privatePdf, privateText } from './util';

test.use({ viewport: { width: 1440, height: 900 } });

const PRIVATE_PDF = privatePdf('serif-letter');
// The generated letters carry the title of the private one when it is there, so both run through the same flow.
const TITLE = existsSync(PRIVATE_PDF) ? privateText('serif-letter', 'title') : 'Gartenkonzert';
const GENERATED_BODY = 'Georgia body line';
const PRIVATE_BODY = privateText('serif-letter', 'body');
const TITLE_RGB = [0.55, 0.18, 0.1] as const;
const TITLE_RGBA = [140, 46, 26, 255] as const;
const EB_GARAMOND_ITALIC = join(REPO_ROOT, 'tools/vendor/pdf-tools/fallback-fonts/latin/EBGaramond-Italic.ttf');
const GELASIO_REGULAR = join(REPO_ROOT, 'tools/vendor/pdf-tools/fallback-fonts/latin/Gelasio-Regular.ttf');

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const historyDepth = (page: Page) => page.evaluate(
  () => Number((window as any).__fernworkDebugLog?.snapshot?.()?.pdf?.history?.past ?? 0),
);

async function waitForOneCommit(page: Page, beforeRevision: number, beforeDepth: number) {
  await expect.poll(() => revision(page), { timeout: 90_000 }).toBe(beforeRevision + 1);
  await expect.poll(() => historyDepth(page), { timeout: 30_000 }).toBe(beforeDepth + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 60_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}

async function expectOneRevision(page: Page, action: () => Promise<unknown>) {
  const beforeRevision = await revision(page);
  const beforeDepth = await historyDepth(page);
  await action();
  await waitForOneCommit(page, beforeRevision, beforeDepth);
}

async function undoOne(page: Page, expectedDepth: number) {
  const beforeRevision = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 90_000 }).toBe(beforeRevision + 1);
  await expect.poll(() => historyDepth(page), { timeout: 30_000 }).toBe(expectedDepth);
}

function subsetFont(document: PDFDocument, name: string, path: string, text: string, italic: boolean) {
  const context = document.context;
  const full = new Uint8Array(readFileSync(path));
  const program = subsetTrueTypeFont(full, [...text].map(character => character.codePointAt(0)!)).bytes;
  const advance = createAdvanceMeasurer(program);
  const descriptor = context.obj({
    Type: 'FontDescriptor', FontName: name, Flags: italic ? 96 : 32,
    FontBBox: [-850, -400, 2100, 1200], ItalicAngle: italic ? -15 : 0,
    Ascent: 1010, Descent: -310, CapHeight: 700, StemV: 80,
    FontFile2: context.register(context.flateStream(program, { Length1: program.byteLength })),
  });
  return context.register(context.obj({
    Type: 'Font', Subtype: 'TrueType', BaseFont: name, Encoding: 'WinAnsiEncoding',
    FirstChar: 32, LastChar: 126,
    Widths: Array.from({ length: 95 }, (_, index) =>
      Math.round(advance(String.fromCharCode(32 + index)) * 1000)),
    FontDescriptor: context.register(descriptor),
  }));
}

async function writeOwnerFixture(path: string) {
  const document = await PDFDocument.create();
  const sheet = document.addPage([520, 320]);
  const context = document.context;
  const titleFont = subsetFont(document, 'AAAAAA+Garamond-Italic', EB_GARAMOND_ITALIC, TITLE, true);
  const bodyFont = subsetFont(document, 'BBBBBB+Georgia', GELASIO_REGULAR, GENERATED_BODY, false);
  sheet.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: titleFont, F2: bodyFont } }));
  sheet.node.set(PDFName.of('Contents'), context.register(context.flateStream([
    `BT /F1 28 Tf ${TITLE_RGB.join(' ')} rg 72 220 Td (${TITLE}) Tj ET`,
    `BT /F2 18 Tf 0.12 0.16 0.2 rg 72 150 Td (${GENERATED_BODY}) Tj ET`,
  ].join('\n'))));
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function openFixture(page: Page, path: string) {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 60_000 },
  );
  await selectAllObjects(page);
}

async function selectText(page: Page, text: string) {
  const target = page.locator(`.oo-pdf-textbox[data-source-text="${text}"], .oo-pdf-textbox[data-current-text="${text}"]`).first();
  await expect(target).toBeVisible({ timeout: 60_000 });
  await target.scrollIntoViewIfNeeded();
  await target.click();
  await openLayers(page, 'Properties');
  const row = page.locator('.oo-pdf-layer-item.is-active').first();
  if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
  await expect(row.getByRole('textbox', { name: /^(?:Text|Rich text)$/u })).toHaveValue(text);
  return row;
}

function richButton(row: Locator, name: 'Bold' | 'Italic' | 'Underline' | 'Strikethrough') {
  return row.getByRole('button', { name, exact: true });
}

function legacyToggle(row: Locator, name: 'Bold' | 'Italic' | 'Underline' | 'Strikethrough') {
  return row.getByRole('checkbox', { name, exact: true });
}

async function expectToggle(row: Locator, name: 'Bold' | 'Italic' | 'Underline' | 'Strikethrough', pressed: boolean) {
  const button = richButton(row, name);
  if (await button.count()) {
    await expect(button).toBeEnabled();
    await expect(button).toHaveAttribute('aria-pressed', String(pressed));
  } else {
    const checkbox = legacyToggle(row, name);
    await expect(checkbox).toBeEnabled();
    if (pressed) await expect(checkbox).toBeChecked();
    else await expect(checkbox).not.toBeChecked();
  }
}

async function setFont(page: Page, text: string, value: string) {
  const row = await selectText(page, text);
  await chooseFont(row, value === 'helvetica' ? 'Helvetica' : value === 'lib:montserrat' ? 'Montserrat' : value);
}

async function toggleStyle(page: Page, text: string, name: 'Bold' | 'Italic' | 'Underline' | 'Strikethrough') {
  const row = await selectText(page, text);
  const button = richButton(row, name);
  if (await button.count()) {
    await expect(row.getByRole('textbox', { name: 'Rich text', exact: true })).not.toBeFocused();
    await expect(button).toBeEnabled();
    await expectOneRevision(page, () => button.click());
  } else {
    const checkbox = legacyToggle(row, name);
    await expect(checkbox).toBeEnabled();
    await expectOneRevision(page, () => checkbox.click());
  }
}

async function savePdf(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.pdf`);
  const pending = page.waitForEvent('download', { timeout: 120_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await pending).saveAs(path);
  execFileSync('qpdf', ['--check', path]);
  execFileSync('pdfinfo', [path]);
  return path;
}

function provenance(path: string, text: string) {
  const report = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, text],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
  const matches = report.matches.filter((item: any) => item.text === text);
  if (matches.length) {
    expect(matches).toHaveLength(1);
    return { frame:matches[0], topLevel:null };
  }
  const topLevel = report.topLevelTexts.filter((item: any) => item.text === text);
  expect(topLevel).toHaveLength(1);
  return { frame:null, topLevel:topLevel[0] };
}

function topLevelText(path: string, text: string) {
  const report = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, text],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
  const matches = report.topLevelTexts.filter((item: any) => item.text === text);
  expect(matches).toHaveLength(1);
  return matches[0];
}

function expectOneLineColour(frame: any, color: readonly number[]) {
  const textChildren = frame.children.filter((child: any) => child.text);
  expect(textChildren.length).toBeGreaterThan(0);
  expect(new Set(textChildren.map((child: any) => child.origin[1].toFixed(3))).size).toBe(1);
  const fontSize = Math.max(...textChildren.map((child: any) => child.fontSize));
  expect(frame.bounds.top - frame.bounds.bottom).toBeLessThan(fontSize * 1.55);
  expect(textChildren.every((child: any) => child.color.every(
    (channel: number, index: number) => Math.abs(channel - color[index]) <= 1,
  ))).toBe(true);
}

async function checkTitleStep(page: Page, info: TestInfo, name: string, color: readonly number[], state: {
  bold: boolean; italic: boolean; underline: boolean; strike: boolean; face: RegExp;
}) {
  const row = await selectText(page, TITLE);
  await expectToggle(row, 'Bold', state.bold);
  await expectToggle(row, 'Italic', state.italic);
  await expectToggle(row, 'Underline', state.underline);
  await expectToggle(row, 'Strikethrough', state.strike);
  const output = await savePdf(page, info, name);
  const { frame, topLevel } = provenance(output, TITLE);
  if (frame) {
    expectOneLineColour(frame, color);
    expect(frame.children.filter((child: any) => child.text).every((child: any) => state.face.test(child.baseFont))).toBe(true);
    expect(frame.decorations.some((item: any) => item.kind === 'underline')).toBe(state.underline);
    expect(frame.decorations.some((item: any) => item.kind === 'strike')).toBe(state.strike);
  } else {
    expect(state.underline || state.strike).toBe(false);
    expect(topLevel.baseFont).toMatch(state.face);
    expect(topLevel.color).toEqual([...color]);
  }
  expect(execFileSync('pdftotext', [output, '-'], { encoding: 'utf8' })).toContain(TITLE);
  return output;
}

async function runHelveticaFlow(page: Page, info: TestInfo, source: string, color: readonly number[], prefix: string) {
  await openFixture(page, source);
  const initialDepth = await historyDepth(page);

  await setFont(page, TITLE, 'helvetica');
  await checkTitleStep(page, info, `${prefix}-01-helvetica`, color,
    { bold:false, italic:false, underline:false, strike:false, face:/^Helvetica$/u });
  await toggleStyle(page, TITLE, 'Underline');
  await checkTitleStep(page, info, `${prefix}-02-underline`, color,
    { bold:false, italic:false, underline:true, strike:false, face:/^Helvetica$/u });
  await toggleStyle(page, TITLE, 'Bold');
  await checkTitleStep(page, info, `${prefix}-03-bold`, color,
    { bold:true, italic:false, underline:true, strike:false, face:/^Helvetica-Bold$/u });
  await toggleStyle(page, TITLE, 'Italic');
  await checkTitleStep(page, info, `${prefix}-04-italic`, color,
    { bold:true, italic:true, underline:true, strike:false, face:/^Helvetica-BoldOblique$/u });

  let row = await selectText(page, TITLE);
  await expectToggle(row, 'Strikethrough', false);
  await toggleStyle(page, TITLE, 'Strikethrough');
  await checkTitleStep(page, info, `${prefix}-05-strike`, color,
    { bold:true, italic:true, underline:true, strike:true, face:/^Helvetica-BoldOblique$/u });

  await setFont(page, TITLE, 'lib:montserrat');
  const output = await checkTitleStep(page, info, `${prefix}-06-montserrat`, color,
    { bold:true, italic:true, underline:true, strike:true, face:/^(?:[A-Z]{6}\+)?Montserrat-BoldItalic$/u });
  const fonts = execFileSync('pdffonts', [output], { encoding: 'utf8' });
  expect(fonts).toMatch(/Montserrat-BoldItalic/u);

  for (let depth = initialDepth + 5; depth >= initialDepth; depth -= 1) await undoOne(page, depth);
  expect(await historyDepth(page)).toBe(initialDepth);
  row = await selectText(page, TITLE);
  await expect(row.getByRole('textbox', { name: 'Text', exact: true })).toBeVisible();
}

async function runGaramondFlow(page: Page, info: TestInfo, source: string, color: readonly number[], prefix: string) {
  await openFixture(page, source);
  const initialDepth = await historyDepth(page);
  await toggleStyle(page, TITLE, 'Underline');
  let row = await selectText(page, TITLE);
  await expectToggle(row, 'Italic', true);
  await expectToggle(row, 'Underline', true);
  await expect(richButton(row, 'Bold')).toBeEnabled();
  await expect(page.getByText(/uses EB Garamond for Garamond; line widths may differ/u)).toBeVisible();
  const notices = page.locator('.toast').filter({ hasText: /uses EB Garamond for Garamond/u });
  await expect(notices).toHaveCount(1);
  await expect(notices.locator('.toast-repeat-count')).toHaveCount(0);
  await checkTitleStep(page, info, `${prefix}-01-eb-garamond-underline`, color,
    { bold:false, italic:true, underline:true, strike:false, face:/^(?:[A-Z]{6}\+)?EBGaramond-Italic$/u });

  await toggleStyle(page, TITLE, 'Bold');
  row = await selectText(page, TITLE);
  await expectToggle(row, 'Bold', true);
  await expectToggle(row, 'Italic', true);
  await checkTitleStep(page, info, `${prefix}-02-eb-garamond-bold-italic`, color,
    { bold:true, italic:true, underline:true, strike:false, face:/^(?:[A-Z]{6}\+)?EBGaramond-BoldItalic$/u });
  await toggleStyle(page, TITLE, 'Italic');
  const output = await checkTitleStep(page, info, `${prefix}-03-eb-garamond-bold`, color,
    { bold:true, italic:false, underline:true, strike:false, face:/^(?:[A-Z]{6}\+)?EBGaramond-Bold$/u });
  expect(execFileSync('pdffonts', [output], { encoding: 'utf8' })).toMatch(/EBGaramond-Bold/u);
  if (await notices.count()) await expect(notices.locator('.toast-repeat-count')).toHaveCount(0);
  expect(await historyDepth(page)).toBe(initialDepth + 3);
}

async function runGeorgiaFlow(page: Page, info: TestInfo, source: string, body: string, prefix: string) {
  await openFixture(page, source);
  await toggleStyle(page, body, 'Bold');
  // The line stays a line in its own font; its bold letters come from the face with the same widths, under the name of the font.
  await expectToggle(await selectText(page, body), 'Bold', true);
  const output = await savePdf(page, info, `${prefix}-gelasio-bold`);
  const fonts = execFileSync('pdffonts', [output], { encoding: 'utf8' });
  expect(fonts).toMatch(/Georgia,Bold/u);
  expect(execFileSync('pdftotext', [output, '-'], { encoding: 'utf8' })).toContain(body);
}

test('generated owner title flow A: Helvetica through Montserrat and exact undo', async ({ page }, info) => {
  test.setTimeout(600_000);
  const source = info.outputPath('owner-title-source.pdf');
  await writeOwnerFixture(source);
  await runHelveticaFlow(page, info, source, TITLE_RGBA, 'generated-a');
});

test('generated owner title flow B: Garamond promotion retains all sibling faces', async ({ page }, info) => {
  test.setTimeout(360_000);
  const source = info.outputPath('owner-title-source.pdf');
  await writeOwnerFixture(source);
  await runGaramondFlow(page, info, source, TITLE_RGBA, 'generated-b');
});

test('generated owner body flow C: Georgia Bold keeps the line in Georgia, its letters from the metric-fit Gelasio face', async ({ page }, info) => {
  test.setTimeout(300_000);
  const source = info.outputPath('owner-title-source.pdf');
  await writeOwnerFixture(source);
  await runGeorgiaFlow(page, info, source, GENERATED_BODY, 'generated-c');
});

test('private owner title flow A: Helvetica through Montserrat and exact undo', async ({ page }, info) => {
  test.skip(!existsSync(PRIVATE_PDF), MISSING_PRIVATE_PDF);
  test.setTimeout(600_000);
  const sourceTitle = topLevelText(PRIVATE_PDF, TITLE);
  await runHelveticaFlow(page, info, PRIVATE_PDF, sourceTitle.color, 'private-a');
});

test('private owner title flow B: Garamond promotion retains all sibling faces', async ({ page }, info) => {
  test.skip(!existsSync(PRIVATE_PDF), MISSING_PRIVATE_PDF);
  test.setTimeout(360_000);
  const sourceTitle = topLevelText(PRIVATE_PDF, TITLE);
  await runGaramondFlow(page, info, PRIVATE_PDF, sourceTitle.color, 'private-b');
});

test('private owner body flow C: Georgia Bold keeps the line in Georgia, its letters from the metric-fit Gelasio face', async ({ page }, info) => {
  test.skip(!existsSync(PRIVATE_PDF), MISSING_PRIVATE_PDF);
  test.setTimeout(300_000);
  await runGeorgiaFlow(page, info, PRIVATE_PDF, PRIVATE_BODY, 'private-c');
});
