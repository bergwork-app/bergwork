import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { createAdvanceMeasurer, subsetTrueTypeFont } from '../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-subset.js';
import { chooseFont, openLayers, openPdfTools, openPropertySection, REPO_ROOT, selectAllObjects, uploadPdf, MISSING_PRIVATE_PDF, privatePdf, privateText } from './util';

test.use({ viewport: { width: 1440, height: 900 } });

const HELVETICA_TEXT = 'BASE14 HELVETICA STYLE';
const TIMES_TEXT = 'BASE14 TIMES STYLE';
const SUBSET_TEXT = 'SUBSET FONT STYLE';
const SUBSET_SIBLING_TEXT = 'SECOND SUBSET RUN';
const COLOURED_SERIF_TITLE = 'COLOURED SERIF TITLE';
const SERIF_LETTER = privatePdf('serif-letter');
const SERIF_TITLE = privateText('serif-letter', 'title');
const TYPE3_BOOKLET = privatePdf('type3-booklet');
const LIBERATION_SANS = join(REPO_ROOT, 'tools/vendor/pdf-tools/fallback-fonts/latin/LiberationSans-Regular.ttf');
const LIBERATION_SANS_BOLD_ITALIC = join(REPO_ROOT, 'tools/vendor/pdf-tools/fallback-fonts/latin/LiberationSans-BoldItalic.ttf');
const EB_GARAMOND_ITALIC = join(REPO_ROOT, 'tools/vendor/pdf-tools/fallback-fonts/latin/EBGaramond-Italic.ttf');
const TITLE_RGB = [0.55, 0.18, 0.1] as const;
const TITLE_RGBA = [140, 46, 26, 255] as const;

function sourceTopLevelFont(path: string, text: string) {
  if (!existsSync(path)) return '';
  const report = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, text],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
  return report.topLevelTexts?.find((item: any) => item.text === text)?.baseFont || '';
}

const SERIF_TITLE_FONT = sourceTopLevelFont(SERIF_LETTER, SERIF_TITLE);

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const historyDepth = (page: Page) => page.evaluate(
  () => Number((window as any).__fernworkDebugLog?.snapshot?.()?.pdf?.history?.past ?? 0),
);

async function waitForCommit(page: Page, before: number, historyBefore?: number) {
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  if (historyBefore != null) await expect.poll(() => historyDepth(page)).toBe(historyBefore + 1);
}

async function writeBase14Fixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  page.drawText(HELVETICA_TEXT, {
    x: 72, y: 660, size: 22, font: await document.embedFont(StandardFonts.Helvetica), color: rgb(0.1, 0.2, 0.3),
  });
  // Two text objects deliberately share the page. The strict original-range
  // proof only promotes a single-object page, so these exercise the ordinary
  // legacy inspector route used by ReportLab documents such as private letter.
  page.drawText(TIMES_TEXT, {
    x: 72, y: 600, size: 22, font: await document.embedFont(StandardFonts.TimesRoman), color: rgb(0.2, 0.1, 0.3),
  });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function writeSubsetFixture(path: string) {
  const full = new Uint8Array(readFileSync(LIBERATION_SANS));
  const program = subsetTrueTypeFont(full, [...`${SUBSET_TEXT}${SUBSET_SIBLING_TEXT}`]
    .map(character => character.codePointAt(0)!)).bytes;
  const advance = createAdvanceMeasurer(program);
  const document = await PDFDocument.create();
  const page = document.addPage([480, 320]);
  const context = document.context;
  const descriptor = context.obj({
    Type: 'FontDescriptor', FontName: 'ABCDEF+OwnerSubset', Flags: 32,
    FontBBox: [-543, -303, 1301, 981], ItalicAngle: 0,
    Ascent: 905, Descent: -212, CapHeight: 687, StemV: 80,
    FontFile2: context.register(context.flateStream(program, { Length1: program.byteLength })),
  });
  const font = context.obj({
    Type: 'Font', Subtype: 'TrueType', BaseFont: 'ABCDEF+OwnerSubset', Encoding: 'WinAnsiEncoding',
    FirstChar: 32, LastChar: 126,
    Widths: Array.from({ length: 95 }, (_, index) =>
      Math.round(advance(String.fromCharCode(32 + index)) * 1000)),
    FontDescriptor: context.register(descriptor),
  });
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: context.register(font) } }));
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream([
    `BT /F1 22 Tf 60 210 Td (${SUBSET_TEXT}) Tj ET`,
    `BT /F1 15 Tf 60 160 Td (${SUBSET_SIBLING_TEXT}) Tj ET`,
  ].join('\n'))));
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function writeColouredItalicSerifFixture(path: string) {
  const full = new Uint8Array(readFileSync(EB_GARAMOND_ITALIC));
  const program = subsetTrueTypeFont(full, [...COLOURED_SERIF_TITLE]
    .map(character => character.codePointAt(0)!)).bytes;
  const advance = createAdvanceMeasurer(program);
  const document = await PDFDocument.create();
  const page = document.addPage([480, 320]);
  const context = document.context;
  const descriptor = context.obj({
    Type: 'FontDescriptor', FontName: 'ABCDEF+Garamond-Italic', Flags: 96,
    FontBBox: [-830, -390, 1400, 1020], ItalicAngle: -15,
    Ascent: 1007, Descent: -298, CapHeight: 650, StemV: 80,
    FontFile2: context.register(context.flateStream(program, { Length1: program.byteLength })),
  });
  const font = context.obj({
    Type: 'Font', Subtype: 'TrueType', BaseFont: 'ABCDEF+Garamond-Italic', Encoding: 'WinAnsiEncoding',
    FirstChar: 32, LastChar: 126,
    Widths: Array.from({ length: 95 }, (_, index) =>
      Math.round(advance(String.fromCharCode(32 + index)) * 1000)),
    FontDescriptor: context.register(descriptor),
  });
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: context.register(font) } }));
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(
    `BT /F1 28 Tf ${TITLE_RGB.join(' ')} rg 72 210 Td (${COLOURED_SERIF_TITLE}) Tj ET`,
  )));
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
  await openPropertySection(row, 'Text');
  await expect(row.getByRole('textbox', { name: /^(?:Text|Rich text)$/u })).toHaveValue(text);
  return row;
}

function legacyStyle(row: Locator, name: 'Bold' | 'Italic' | 'Underline' | 'Strikethrough') {
  return row.getByRole('checkbox', { name, exact: true });
}

async function expectLegacyStylesEnabled(row: Locator) {
  await openPropertySection(row, 'Font');
  await expect.poll(async () => {
    if (await row.getByLabel('Rich text size', { exact: true }).count()) return 'rich';
    if (await row.getByLabel('Size', { exact: true }).count()) return 'legacy';
    return '';
  }).toMatch(/^(?:rich|legacy)$/u);
  if (await row.getByLabel('Rich text size', { exact: true }).count()) {
    await expect(row.getByRole('combobox', { name: 'Font', exact: true })).toBeEnabled();
    await expect(row.getByLabel('Rich text size', { exact: true })).toBeEnabled();
    await expect(row.getByLabel('Rich text color', { exact: true })).toBeEnabled();
    for (const name of ['Bold', 'Italic', 'Underline', 'Strikethrough'] as const) {
      await expect(row.getByRole('button', { name, exact: true })).toBeEnabled();
    }
    return;
  }
  await expect(row.getByRole('combobox', { name: 'Font', exact: true })).toBeEnabled();
  await expect(row.getByLabel('Size', { exact: true })).toBeEnabled();
  await expect(row.getByLabel('Color', { exact: true })).toBeEnabled();
  for (const name of ['Bold', 'Italic', 'Underline', 'Strikethrough'] as const) {
    await expect(legacyStyle(row, name)).toBeEnabled();
    await expect(legacyStyle(row, name).locator('xpath=..')).not.toHaveAttribute('title', /Import or upload|unavailable/u);
  }
}

async function expectStylesEnabled(row: Locator) {
  await openPropertySection(row, 'Font');
  await expect.poll(async () => {
    if (await row.getByLabel('Rich text size', { exact: true }).count()) return 'rich';
    if (await row.getByLabel('Size', { exact: true }).count()) return 'legacy';
    return '';
  }).toMatch(/^(?:rich|legacy)$/u);
  if (await row.getByLabel('Rich text size', { exact: true }).count()) {
    await expect(row.getByRole('combobox', { name: 'Font', exact: true })).toBeEnabled();
    await expect(row.getByLabel('Rich text size', { exact: true })).toBeEnabled();
    await expect(row.getByLabel('Rich text color', { exact: true })).toBeEnabled();
    for (const name of ['Bold', 'Italic', 'Underline', 'Strikethrough'] as const) {
      await expect(row.getByRole('button', { name, exact: true })).toBeEnabled();
    }
    return;
  }
  await expectLegacyStylesEnabled(row);
}

async function clickLegacyStyle(page: Page, row: Locator, name: 'Bold' | 'Italic' | 'Underline' | 'Strikethrough') {
  if (await row.getByRole('button', { name, exact: true }).count()) {
    await commitRichStyle(page, row, name);
    return;
  }
  const before = await revision(page);
  const depth = await historyDepth(page);
  await legacyStyle(row, name).click();
  await waitForCommit(page, before, depth);
}

async function undoOnce(page: Page, historyBefore: number) {
  const before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBe(before + 1);
  await expect.poll(() => historyDepth(page)).toBe(historyBefore - 1);
}

async function commitRichStrike(page: Page, row: Locator) {
  const editor = row.getByRole('textbox', { name: 'Rich text', exact: true });
  await expect(editor).toBeVisible({ timeout: 30_000 });
  await editor.focus();
  await editor.press('Control+a');
  await row.getByRole('button', { name: 'Strikethrough', exact: true }).click();
  const before = await revision(page);
  const depth = await historyDepth(page);
  await editor.press('Control+Enter');
  await waitForCommit(page, before, depth);
}

async function commitRichStyle(
  page: Page,
  row: Locator,
  name: 'Bold' | 'Italic' | 'Underline' | 'Strikethrough',
) {
  const editor = row.getByRole('textbox', { name: 'Rich text', exact: true });
  await expect(editor).toBeVisible({ timeout: 30_000 });
  await editor.focus();
  await editor.press('Control+a');
  const before = await revision(page);
  const depth = await historyDepth(page);
  await row.getByRole('button', { name, exact: true }).click();
  await editor.press('Control+Enter');
  await waitForCommit(page, before, depth);
}

async function exportPdf(page: Page, path: string) {
  const pending = page.waitForEvent('download', { timeout: 120_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await pending).saveAs(path);
  execFileSync('qpdf', ['--check', path]);
  execFileSync('pdfinfo', [path]);
  execFileSync('pdftotext', [path, '-']);
  return path;
}

function provenance(path: string, text: string) {
  const report = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, text],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
  expect(report.matches).toHaveLength(1);
  return report.matches[0];
}

function provenanceReport(path: string, text: string) {
  return JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, text],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
}

function topLevelText(path: string, text: string) {
  const matches = provenanceReport(path, text).topLevelTexts
    .filter((item: any) => item.text === text);
  expect(matches).toHaveLength(1);
  return matches[0];
}

function expectSingleLineFrame(frame: any, color: readonly number[]) {
  expect(frame.children).not.toHaveLength(0);
  const baselines = new Set(frame.children.filter((child: any) => child.text)
    .map((child: any) => child.origin[1].toFixed(3)));
  expect(baselines.size, 'the promoted rich frame must retain one baseline').toBe(1);
  const fontSize = Math.max(...frame.children.map((child: any) => child.fontSize));
  expect(frame.bounds.top - frame.bounds.bottom).toBeLessThan(fontSize * 1.55);
  expect(frame.children.every((child: any) =>
    child.color.every((channel: number, index: number) => Math.abs(channel - color[index]) <= 1))).toBe(true);
}

function expectLineAppearancePreserved(frame: any, source: any) {
  const first = frame.children.find((child: any) => child.text);
  expect(first).toBeTruthy();
  expect(first.fontSize).toBeCloseTo(source.fontSize, 3);
  expect(first.color).toEqual(source.color);
  expect(first.origin[0]).toBeCloseTo(source.origin[0], 2);
  expect(first.origin[1]).toBeCloseTo(source.origin[1], 2);
}

function expectRgbOperator(path: string, expected: readonly number[]) {
  const qdf = `${path}.qdf.pdf`;
  execFileSync('qpdf', ['--qdf', '--preserve-unreferenced', '--object-streams=disable', '--stream-data=uncompress', path, qdf]);
  const source = readFileSync(qdf, 'latin1');
  const colors = [...source.matchAll(/(-?(?:\d+(?:\.\d*)?|\.\d+))\s+(-?(?:\d+(?:\.\d*)?|\.\d+))\s+(-?(?:\d+(?:\.\d*)?|\.\d+))\s+rg\b/gu)]
    .map(match => match.slice(1).map(Number));
  expect(colors.some(color => color.every((channel, index) => Math.abs(channel - expected[index]) < 0.01)),
    `expected ${expected.join(' ')} rg in exported content`).toBe(true);
}

function expectDecoratedFace(path: string, text: string, face: RegExp) {
  const frame = provenance(path, text);
  const faces = [...new Set(frame.children.map((child: any) => child.baseFont))];
  expect(faces).toHaveLength(1);
  expect(faces[0]).toMatch(face);
  expect(frame.decorations.filter((item: any) => item.kind === 'underline')).not.toHaveLength(0);
  expect(frame.decorations.filter((item: any) => item.kind === 'strike')).not.toHaveLength(0);
  expect(execFileSync('pdftotext', [path, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ' ')).toContain(text);
  return frame;
}

async function styleLegacyText(page: Page, text: string) {
  let row = await selectText(page, text);
  await expectLegacyStylesEnabled(row);
  await clickLegacyStyle(page, row, 'Bold');
  row = await selectText(page, text);
  await clickLegacyStyle(page, row, 'Italic');
  row = await selectText(page, text);
  await clickLegacyStyle(page, row, 'Underline');
  row = await selectText(page, text);
  await commitRichStrike(page, row);
}

async function styleCurrentText(page: Page, text: string) {
  let row = await selectText(page, text);
  await expectStylesEnabled(row);
  if (!await row.getByRole('textbox', { name: 'Rich text', exact: true }).count()) {
    await styleLegacyText(page, text);
    return;
  }
  for (const name of ['Bold', 'Italic', 'Underline', 'Strikethrough'] as const) {
    row = await selectText(page, text);
    const editor = row.getByRole('textbox', { name: 'Rich text', exact: true });
    await editor.focus();
    await editor.press('Control+a');
    await expect(row.getByRole('button', { name, exact: true })).toBeEnabled();
    await row.getByRole('button', { name, exact: true }).click();
    const before = await revision(page);
    const depth = await historyDepth(page);
    await editor.press('Control+Enter');
    await waitForCommit(page, before, depth);
  }
}

async function expectColdReopen(page: Page, path: string, text: string) {
  await openFixture(page, path);
  const row = await selectText(page, text);
  const editor = row.getByRole('textbox', { name: 'Rich text', exact: true });
  await editor.focus();
  await editor.press('Control+a');
  await expect(row.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(row.getByRole('button', { name: 'Italic', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(row.getByRole('button', { name: 'Underline', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(row.getByRole('button', { name: 'Strikethrough', exact: true })).toHaveAttribute('aria-pressed', 'true');
}

for (const standard of [
  { text: HELVETICA_TEXT, face: /^Helvetica-BoldOblique$/u },
  { text: TIMES_TEXT, face: /^Times-BoldItalic$/u },
]) {
  const family = standard.text.includes('HELVETICA') ? 'Helvetica' : 'Times-Roman';

  test(`fresh-open ${family} enables Underline and Bold without a font commit`, async ({ page }, info) => {
    test.setTimeout(300_000);
    const source = info.outputPath('base14-source.pdf');
    await writeBase14Fixture(source);
    await openFixture(page, source);
    const initialDepth = await historyDepth(page);

    // Fresh-open selection must establish the strict Base14 capability as a
    // read-only semantic binding. No Font dropdown commit may be needed.
    let row = await selectText(page, standard.text);
    await expect(row.getByRole('textbox', { name: 'Rich text', exact: true })).toBeVisible({ timeout: 30_000 });
    await expectStylesEnabled(row);
    await commitRichStyle(page, row, 'Underline');
    row = await selectText(page, standard.text);
    await commitRichStyle(page, row, 'Bold');
    expect(await historyDepth(page)).toBe(initialDepth + 2);
    const freshStyled = await exportPdf(page, info.outputPath('base14-fresh-underlined-bold.pdf'));
    const freshFrame = provenance(freshStyled, standard.text);
    expect(freshFrame.children.every((child: any) => (
      standard.text === HELVETICA_TEXT ? child.baseFont === 'Helvetica-Bold' : child.baseFont === 'Times-Bold'
    ))).toBe(true);
    expect(freshFrame.decorations.filter((item: any) => item.kind === 'underline')).not.toHaveLength(0);
    expect(execFileSync('pdftotext', [freshStyled, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ' '))
      .toContain(standard.text);

    await undoOnce(page, initialDepth + 2);
    row = await selectText(page, standard.text);
    const undoEditor = row.getByRole('textbox', { name: 'Rich text', exact: true });
    await undoEditor.focus();
    await undoEditor.press('Control+a');
    await expect(row.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await expect(row.getByRole('button', { name: 'Underline', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await undoOnce(page, initialDepth + 1);
    expect(await historyDepth(page)).toBe(initialDepth);
    row = await selectText(page, standard.text);
    await expectStylesEnabled(row);
  });

  test(`legacy ${family} exposes and persists all real style faces`, async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    const source = info.outputPath('base14-source.pdf');
    await writeBase14Fixture(source);
    await openFixture(page, source);
    const initialDepth = await historyDepth(page);

    const row = await selectText(page, standard.text);
    await expect(row.getByRole('textbox', { name: 'Rich text', exact: true })).toBeVisible({ timeout: 30_000 });
    await styleCurrentText(page, standard.text);
    expect(await historyDepth(page)).toBe(initialDepth + 4);
    const output = await exportPdf(page, info.outputPath('base14-styled.pdf'));
    expectDecoratedFace(output, standard.text, standard.face);

    const beforeUndo = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => revision(page), { timeout: 60_000 }).toBe(beforeUndo + 1);
    const withoutStrike = provenance(await exportPdf(page, info.outputPath('base14-one-undo.pdf')), standard.text);
    expect(withoutStrike.decorations.filter((item: any) => item.kind === 'underline')).not.toHaveLength(0);
    expect(withoutStrike.decorations.filter((item: any) => item.kind === 'strike')).toHaveLength(0);

    const reopened = await browser.newPage();
    try { await expectColdReopen(reopened, output, standard.text); }
    finally { await reopened.close(); }
  });
}

test('an embedded subset switched to Helvetica uses Base14 B/I/U/S and survives reopen', async ({ page, browser }, info) => {
  test.setTimeout(300_000);
  const source = info.outputPath('subset-source.pdf');
  await writeSubsetFixture(source);
  await openFixture(page, source);
  let row = await selectText(page, SUBSET_TEXT);
  await chooseFont(row, 'Helvetica');
  row = await selectText(page, SUBSET_TEXT);
  if (await row.getByRole('combobox', { name: 'Font', exact: true }).count()) {
    await expect(row.getByRole('combobox', { name: 'Font', exact: true })).toHaveAttribute('data-value', 'helvetica');
  }
  await styleCurrentText(page, SUBSET_TEXT);
  const output = await exportPdf(page, info.outputPath('subset-to-helvetica.pdf'));
  expectDecoratedFace(output, SUBSET_TEXT, /^Helvetica-BoldOblique$/u);
  const fonts = execFileSync('pdffonts', [output], { encoding: 'utf8' });
  expect(fonts).toMatch(/^Helvetica-BoldOblique\s+Type 1\s+WinAnsi\s+no\s+no\s+/mu);
  const reopened = await browser.newPage();
  try { await expectColdReopen(reopened, output, SUBSET_TEXT); }
  finally { await reopened.close(); }
});

test('a coloured italic subset switched to Helvetica stays one line and keeps its paint when decorated', async ({ page }, info) => {
  test.setTimeout(300_000);
  const source = info.outputPath('coloured-serif-source.pdf');
  await writeColouredItalicSerifFixture(source);
  const sourceLine = topLevelText(source, COLOURED_SERIF_TITLE);
  await openFixture(page, source);
  let row = await selectText(page, COLOURED_SERIF_TITLE);
  let depth = await historyDepth(page);
  await chooseFont(row, 'Helvetica');

  row = await selectText(page, COLOURED_SERIF_TITLE);
  await openPropertySection(row, 'Font');
  await expect(row.getByRole('button', { name: 'Underline', exact: true })).toBeEnabled({ timeout: 60_000 });
  await commitRichStyle(page, row, 'Underline');
  let decorated = await exportPdf(page, info.outputPath('coloured-serif-underlined.pdf'));
  let frame = provenance(decorated, COLOURED_SERIF_TITLE);
  expectSingleLineFrame(frame, TITLE_RGBA);
  expectLineAppearancePreserved(frame, sourceLine);
  expect(frame.children.every((child: any) => child.baseFont === 'Helvetica')).toBe(true);
  expect(frame.decorations.filter((item: any) => item.kind === 'underline')).toHaveLength(1);
  expectRgbOperator(decorated, TITLE_RGB);

  row = await selectText(page, COLOURED_SERIF_TITLE);
  await commitRichStyle(page, row, 'Bold');
  decorated = await exportPdf(page, info.outputPath('coloured-serif-underlined-bold.pdf'));
  frame = provenance(decorated, COLOURED_SERIF_TITLE);
  expectSingleLineFrame(frame, TITLE_RGBA);
  expectLineAppearancePreserved(frame, sourceLine);
  expect(frame.children.every((child: any) => child.baseFont === 'Helvetica-Bold')).toBe(true);
  expect(frame.decorations.filter((item: any) => item.kind === 'underline')).toHaveLength(1);
  expectRgbOperator(decorated, TITLE_RGB);

  await undoOnce(page, depth + 3);
  row = await selectText(page, COLOURED_SERIF_TITLE);
  const editor = row.getByRole('textbox', { name: 'Rich text', exact: true });
  await editor.focus();
  await editor.press('Control+a');
  await expect(row.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(row.getByRole('button', { name: 'Underline', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await undoOnce(page, depth + 2);
  expect(await historyDepth(page)).toBe(depth + 1);
  const restored = await exportPdf(page, info.outputPath('coloured-serif-undo-decoration.pdf'));
  const restoredLine = topLevelText(restored, COLOURED_SERIF_TITLE);
  expect(restoredLine.baseFont).toBe('Helvetica');
  expect(restoredLine.color).toEqual([...TITLE_RGBA]);
  expect(restoredLine.origin).toEqual(sourceLine.origin);
});

test('a library font fetches its own bold/italic faces and keeps decorations', async ({ page, browser }, info) => {
  test.setTimeout(300_000);
  const source = info.outputPath('library-source.pdf');
  await writeSubsetFixture(source);
  await openFixture(page, source);
  let row = await selectText(page, SUBSET_TEXT);
  await chooseFont(row, 'Liberation Sans');
  row = await selectText(page, SUBSET_TEXT);
  await expectStylesEnabled(row);
  await styleCurrentText(page, SUBSET_TEXT);

  const output = await exportPdf(page, info.outputPath('library-styled.pdf'));
  const frame = expectDecoratedFace(output, SUBSET_TEXT, /^(?:[A-Z]{6}\+)?LiberationSans-BoldItalic$/u);
  const expectedHash = createHash('sha256').update(readFileSync(LIBERATION_SANS_BOLD_ITALIC)).digest('hex');
  expect(new Set(frame.children.map((child: any) => child.fontSourceHash))).toEqual(new Set([expectedHash]));
  const reopened = await browser.newPage();
  try { await expectColdReopen(reopened, output, SUBSET_TEXT); }
  finally { await reopened.close(); }
});

test('private letter Garamond title switched to Helvetica stays one line and keeps its colour', async ({ page }, info) => {
  test.skip(!existsSync(SERIF_LETTER), MISSING_PRIVATE_PDF);
  test.setTimeout(300_000);
  expect(SERIF_TITLE_FONT).toBe('Garamond-Italic');
  const sourceLine = topLevelText(SERIF_LETTER, SERIF_TITLE);
  await openFixture(page, SERIF_LETTER);
  let row = await selectText(page, SERIF_TITLE);
  const initialDepth = await historyDepth(page);
  await chooseFont(row, 'Helvetica');

  row = await selectText(page, SERIF_TITLE);
  await expectLegacyStylesEnabled(row);
  await clickLegacyStyle(page, row, 'Underline');
  let output = await exportPdf(page, info.outputPath('private letter-underlined.pdf'));
  let frame = provenance(output, SERIF_TITLE);
  expectSingleLineFrame(frame, sourceLine.color);
  expectLineAppearancePreserved(frame, sourceLine);
  expect(frame.children.every((child: any) => child.baseFont === 'Helvetica')).toBe(true);
  expect(frame.decorations.filter((item: any) => item.kind === 'underline')).toHaveLength(1);

  row = await selectText(page, SERIF_TITLE);
  await commitRichStyle(page, row, 'Bold');
  expect(await historyDepth(page)).toBe(initialDepth + 3);

  output = await exportPdf(page, info.outputPath('private letter-underlined-bold.pdf'));
  frame = provenance(output, SERIF_TITLE);
  expectSingleLineFrame(frame, sourceLine.color);
  expectLineAppearancePreserved(frame, sourceLine);
  expect(frame.children.every((child: any) => child.baseFont === 'Helvetica-Bold')).toBe(true);
  expect(frame.decorations.filter((item: any) => item.kind === 'underline')).toHaveLength(1);
  expect(execFileSync('pdftotext', [output, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ''))
    .toContain(SERIF_TITLE);

  await undoOnce(page, initialDepth + 3);
  row = await selectText(page, SERIF_TITLE);
  const undoEditor = row.getByRole('textbox', { name: 'Rich text', exact: true });
  await undoEditor.focus();
  await undoEditor.press('Control+a');
  await expect(row.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(row.getByRole('button', { name: 'Underline', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await undoOnce(page, initialDepth + 2);
  row = await selectText(page, SERIF_TITLE);
  await expectLegacyStylesEnabled(row);
  expect(await historyDepth(page)).toBe(initialDepth + 1);
  await undoOnce(page, initialDepth + 1);
  expect(await historyDepth(page)).toBe(initialDepth);
});

test('untouched private letter Garamond title is bold in its own font and takes the EB Garamond equivalent for the other styles', async ({ page }, info) => {
  test.skip(!existsSync(SERIF_LETTER), MISSING_PRIVATE_PDF);
  test.setTimeout(300_000);
  expect(SERIF_TITLE_FONT).toBe('Garamond-Italic');
  const sourceLine = topLevelText(SERIF_LETTER, SERIF_TITLE);
  await openFixture(page, SERIF_LETTER);
  let row = await selectText(page, SERIF_TITLE);
  await expectLegacyStylesEnabled(row);
  const initialDepth = await historyDepth(page);
  await clickLegacyStyle(page, row, 'Bold');
  // Bold is drawn from the file's own Garamond: the title stays a line in its font, at its place.
  const boldLine = topLevelText(await exportPdf(page, info.outputPath('private letter-garamond-bold-italic.pdf')), SERIF_TITLE);
  expect(boldLine.baseFont).toMatch(/^[A-Z]{6}\+Garamond,BoldItalic$/u);
  expect(boldLine.color).toEqual(sourceLine.color);
  expect(boldLine.fontSize).toBeCloseTo(sourceLine.fontSize, 3);
  expect(boldLine.origin[0]).toBeCloseTo(sourceLine.origin[0], 2);
  expect(boldLine.origin[1]).toBeCloseTo(sourceLine.origin[1], 2);
  await undoOnce(page, initialDepth + 1);

  row = await selectText(page, SERIF_TITLE);
  await expectLegacyStylesEnabled(row);
  await clickLegacyStyle(page, row, 'Italic');
  await expect(page.getByText(/uses EB Garamond for Garamond; line widths may differ/u)).toBeVisible();
  const upright = await exportPdf(page, info.outputPath('private letter-eb-garamond-regular.pdf'));
  const uprightFrame = provenance(upright, SERIF_TITLE);
  expectSingleLineFrame(uprightFrame, sourceLine.color);
  expectLineAppearancePreserved(uprightFrame, sourceLine);
  expect(uprightFrame.children.every((child: any) =>
    /^(?:[A-Z]{6}\+)?EBGaramond-Regular$/u.test(child.baseFont))).toBe(true);
  await undoOnce(page, initialDepth + 1);

  row = await selectText(page, SERIF_TITLE);
  await expectLegacyStylesEnabled(row);
  await clickLegacyStyle(page, row, 'Strikethrough');
  const struck = await exportPdf(page, info.outputPath('private letter-eb-garamond-struck.pdf'));
  const struckFrame = provenance(struck, SERIF_TITLE);
  expectSingleLineFrame(struckFrame, sourceLine.color);
  expectLineAppearancePreserved(struckFrame, sourceLine);
  expect(struckFrame.children.every((child: any) =>
    /^(?:[A-Z]{6}\+)?EBGaramond-Italic$/u.test(child.baseFont))).toBe(true);
  expect(struckFrame.decorations.filter((item: any) => item.kind === 'strike')).toHaveLength(1);
  await undoOnce(page, initialDepth + 1);

  row = await selectText(page, SERIF_TITLE);
  await expectLegacyStylesEnabled(row);
  await clickLegacyStyle(page, row, 'Underline');
  const underlined = await exportPdf(page, info.outputPath('private letter-eb-garamond-underlined.pdf'));
  const frame = provenance(underlined, SERIF_TITLE);
  expectSingleLineFrame(frame, sourceLine.color);
  expectLineAppearancePreserved(frame, sourceLine);
  expect(frame.children.every((child: any) => /^(?:[A-Z]{6}\+)?EBGaramond-Italic$/u.test(child.baseFont))).toBe(true);
  expect(frame.decorations.filter((item: any) => item.kind === 'underline')).toHaveLength(1);
  await undoOnce(page, initialDepth + 1);
  expect(await historyDepth(page)).toBe(initialDepth);
});

test('Type 3 booklet text switched to Helvetica exposes all style toggles', async ({ page }, info) => {
  test.skip(!existsSync(TYPE3_BOOKLET), MISSING_PRIVATE_PDF);
  test.setTimeout(300_000);
  await openFixture(page, TYPE3_BOOKLET);
  let row = await selectText(page, privateText('type3-booklet', 'heading'));
  await chooseFont(row, 'Helvetica');
  row = await selectText(page, privateText('type3-booklet', 'heading'));
  await expect(row.getByRole('combobox', { name: 'Font', exact: true })).toHaveAttribute('data-value', 'helvetica');
  await expectLegacyStylesEnabled(row);
  await clickLegacyStyle(page, row, 'Italic');
  const output = await exportPdf(page, info.outputPath('Type 3 booklet-helvetica-italic.pdf'));
  expect(execFileSync('pdffonts', [output], { encoding: 'utf8' })).toMatch(/Helvetica-Oblique/u);
});
