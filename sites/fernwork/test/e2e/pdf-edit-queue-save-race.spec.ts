import { expect, Locator, Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  PDFDocument, PDFName, StandardFonts, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState,
} from 'pdf-lib';
import { openPdfTools, REPO_ROOT, selectAllObjects, uploadPdf, MISSING_PRIVATE_PDF, privatePdf } from './util';
import { createAdvanceMeasurer, subsetTrueTypeFont } from '../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-subset.js';

test.use({ viewport: { width: 1440, height: 900 } });

const CARLITO = join(REPO_ROOT, 'tools/vendor/pdf-tools/fallback-fonts/latin/Carlito-Regular.ttf');
const PRIVATE_CASES = [
  {
    name: 'zahlen-fakten subset-font PDF',
    path: privatePdf('tagged-report'),
    // Keep this case about queueing: its second line is an Aptos subset with
    // no metric-compatible bundled face, so append only glyphs it owns.
    suffixes: [' Ausstieg', ' Grundlage'],
  },
  {
    name: 'Type 3 booklet Chrome Type 3 PDF',
    path: privatePdf('type3-booklet'),
    suffixes: [' QQ3Ü', ' QQ6Ü'],
  },
  {
    name: 'Word Form-wrapped PDF',
    path: privatePdf('nested-form'),
    suffixes: [' QQ3Ü', ' QQ6Ü'],
  },
];

const revision = (page: Page) =>
  page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const pdfText = (path: string) =>
  execFileSync('pdftotext', ['-raw', path, '-'], { encoding: 'utf8' });

async function writeSubsetFixture(path: string, fontName = 'ABCDEE+Calibri') {
  const lines = ['Subset alpha', 'Subset beta'];
  const carlito = new Uint8Array(readFileSync(CARLITO));
  const codePoints = [...new Set([...lines.join('')].map(character => character.codePointAt(0)!))];
  const program = subsetTrueTypeFont(carlito, codePoints).bytes;
  const advance = createAdvanceMeasurer(program);
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([440, 300]);
  const context = pdf.context;
  const descriptor = context.obj({
    Type: 'FontDescriptor', FontName: fontName, Flags: 32,
    FontBBox: [-503, -250, 1240, 750], ItalicAngle: 0,
    Ascent: 750, Descent: -250, CapHeight: 632, StemV: 80,
    FontFile2: context.register(context.flateStream(program, { Length1: program.byteLength })),
  });
  const font = context.obj({
    Type: 'Font', Subtype: 'TrueType', BaseFont: fontName, Encoding: 'WinAnsiEncoding',
    FirstChar: 32, LastChar: 126,
    Widths: Array.from({ length: 95 }, (_, index) =>
      Math.round(advance(String.fromCharCode(32 + index)) * 1000)),
    FontDescriptor: context.register(descriptor),
  });
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: context.register(font) } }));
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream([
    `BT /F1 20 Tf 50 210 Td (${lines[0]}) Tj ET`,
    `BT /F1 20 Tf 50 140 Td (${lines[1]}) Tj ET`,
  ].join('\n'))));
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  return lines;
}

async function writeFormWrappedFixture(path: string) {
  const lines = ['Form alpha', 'Form beta'];
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([440, 300]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const form = pdf.context.register(pdf.context.stream([
    `BT /F1 20 Tf 30 170 Td (${lines[0]}) Tj ET`,
    `BT /F1 20 Tf 30 100 Td (${lines[1]}) Tj ET`,
  ].join('\n'), {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 380, 240], Resources: { Font: { F1: font.ref } },
  }));
  const name = page.node.newXObject('WrappedPage', form);
  page.pushOperators(
    pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 20, 20), drawObject(name), popGraphicsState(),
  );
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  return lines;
}

async function installTransactionDelay(page: Page, count = 2, delayMs = 900) {
  await page.addInitScript(({ count, delayMs }) => {
    (window as any).__raceTransactionsToDelay = count;
    const postMessage = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message: any, transfer: any = []) {
      if (message?.type === 'applyTransaction' && (window as any).__raceTransactionsToDelay > 0) {
        (window as any).__raceTransactionsToDelay -= 1;
        window.setTimeout(() => postMessage.call(this, message, transfer), delayMs);
        return;
      }
      postMessage.call(this, message, transfer);
    };
  }, { count, delayMs });
}

async function openFixture(page: Page, path: string) {
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 60_000 },
  );
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-textbox').first())
    .toBeVisible({ timeout: 30_000 });
}

async function commitRapidTextEdits(
  page: Page,
  targets: Array<{ locator: Locator; suffix: string }>,
) {
  const committed: string[] = [];
  for (const { locator, suffix } of targets) {
    await locator.scrollIntoViewIfNeeded();
    await locator.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea');
    await expect(editor).toBeVisible();
    const replacement = `${await editor.inputValue()}${suffix}`;
    committed.push(replacement);
    await editor.fill(replacement);
    await editor.press('Control+Enter');
    await page.waitForTimeout(300);
  }
  return committed;
}

async function savePdf(page: Page, name: string, expectApplying = false) {
  const downloadPromise = page.waitForEvent('download', { timeout: 150_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  if (expectApplying) {
    await expect(page.getByRole('status').filter({ hasText: /Saving… \(applying \d+ changes?\)/u }))
      .toBeVisible({ timeout: 5_000 });
  }
  const download = await downloadPromise;
  const path = test.info().outputPath(`${name}.pdf`);
  await download.saveAs(path);
  return path;
}

async function assertTwoUndoSteps(page: Page, first: string, second: string, prefix: string) {
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  let before = await revision(page);
  await undo.click();
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBe(before + 1);
  let text = pdfText(await savePdf(page, `${prefix}-undo-second`));
  expect(text).toContain(first);
  expect(text).not.toContain(second);

  before = await revision(page);
  await undo.click();
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBe(before + 1);
  text = pdfText(await savePdf(page, `${prefix}-undo-first`));
  expect(text).not.toContain(first);
  expect(text).not.toContain(second);
}

test('Save serializes two rapid subset-font substitutions and each edit is one Undo step', async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  await installTransactionDelay(page);
  const fixture = testInfo.outputPath('rapid-subset-font.pdf');
  const lines = await writeSubsetFixture(fixture);
  await openFixture(page, fixture);
  const committed = await commitRapidTextEdits(page, lines.map((line, index) => ({
    locator: page.locator(`.oo-pdf-textbox[data-source-text=${JSON.stringify(line)}]`),
    suffix: index ? ' ÜTWO' : ' ÜONE',
  })));

  const exported = await savePdf(page, 'rapid-subset-font-export', true);
  const text = pdfText(exported);
  expect(text).toContain(committed[0]);
  expect(text).toContain(committed[1]);
  expect(execFileSync('pdffonts', [exported], { encoding: 'utf8' })).toMatch(/Carlito/u);
  await expect(page.locator('.toast-error')).toHaveCount(0);
  await expect(page.getByRole('alert', { name: 'Font choice required' })).toHaveCount(0);
  await assertTwoUndoSteps(page, committed[0], committed[1], 'rapid-subset-font');
});

test('Save serializes rapid edits inside one Form XObject and each edit is one Undo step', async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  await installTransactionDelay(page);
  const fixture = testInfo.outputPath('rapid-form-wrapped.pdf');
  const lines = await writeFormWrappedFixture(fixture);
  await openFixture(page, fixture);
  const committed = await commitRapidTextEdits(page, lines.map((line, index) => ({
    locator: page.locator(`.oo-pdf-textbox[data-source-text=${JSON.stringify(line)}]`),
    suffix: index ? ' TWO' : ' ONE',
  })));

  const exported = await savePdf(page, 'rapid-form-wrapped-export', true);
  const text = pdfText(exported);
  expect(text).toContain(committed[0]);
  expect(text).toContain(committed[1]);
  await expect(page.locator('.toast-error')).toHaveCount(0);
  await assertTwoUndoSteps(page, committed[0], committed[1], 'rapid-form-wrapped');
});

test('Save reports a queued edit failure and does not download stale bytes', { tag: '@critical' }, async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await installTransactionDelay(page, 1, 1_200);
  const fixture = testInfo.outputPath('rapid-unmatched-subset-font.pdf');
  const [line] = await writeSubsetFixture(fixture, 'ABCDEE+AuditSerif');
  await openFixture(page, fixture);
  await commitRapidTextEdits(page, [{
    locator: page.locator(`.oo-pdf-textbox[data-source-text=${JSON.stringify(line)}]`),
    // No bundled font has RUNIC LETTER FEHU; one that draws it turns this red.
    suffix: ' ᚠFAIL',
  }]);

  let downloaded = false;
  page.once('download', () => { downloaded = true; });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await expect(page.locator('.toast-error')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('alert', { name: 'Font choice required' })).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(downloaded).toBe(false);
  await expect(page.locator('.toast-success').filter({ hasText: /PDF saved|Download started/u })).toHaveCount(0);
});

// The test above was red about 1 of 5 times on the 0.1.4 candidate: the refusal was handled by the input itself, and the question for a font was not
// drawn yet when Save looked. Here React draws nothing while the refusal comes, so the gap is there every time.
for (const [name, open] of [
  ['Save', (page: Page) => page.getByRole('button', { name: 'Save PDF', exact: true }).click()],
  ['Print', (page: Page) => page.getByRole('button', { name: 'Print', exact: true }).click()],
] as const) test(`${name} sees a refused text before its question is drawn`, { tag: '@critical' }, async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const w = window as any, post = MessagePort.prototype.postMessage as (...args: any[]) => void, held: (() => void)[] = [];
    // React's scheduler asks for its next turn with an empty message to its own channel.
    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: any[]) {
      if (w.__holdRenders && args.length === 1 && args[0] === null) held.push(() => post.apply(this, args));
      else post.apply(this, args);
    } as any;
    w.__letRender = () => { w.__holdRenders = false; for (const run of held.splice(0)) run(); };
    const print = w.print; w.print = () => { w.__printed = true; void print; };
    const url = URL.createObjectURL; w.__blobs = 0;
    URL.createObjectURL = (object: any) => { if (object instanceof Blob && object.type === 'application/pdf') w.__blobs += 1; return url.call(URL, object); };
  });
  await installTransactionDelay(page, 1, 2_500);
  const fixture = testInfo.outputPath('refused-before-drawn.pdf');
  const [line] = await writeSubsetFixture(fixture, 'ABCDEE+AuditSerif');
  await openFixture(page, fixture);
  await commitRapidTextEdits(page, [{ locator: page.locator(`.oo-pdf-textbox[data-source-text=${JSON.stringify(line)}]`), suffix: ' ᚠFAIL' }]);
  let downloaded = false;
  page.once('download', () => { downloaded = true; });
  const blobs = await page.evaluate(() => (window as any).__blobs);
  await open(page);
  await page.waitForTimeout(600);
  await page.evaluate(() => { (window as any).__holdRenders = true; });
  await page.waitForTimeout(6_000);
  expect(downloaded, 'a file without the typed text').toBe(false);
  expect(await page.evaluate(() => [(window as any).__blobs, Boolean((window as any).__printed)])).toEqual([blobs, false]);
  await page.evaluate(() => (window as any).__letRender());
  await expect(page.locator('.toast-error')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('alert', { name: 'Font choice required' })).toBeVisible();
  await expect(page.locator('.toast-success')).toHaveCount(0);
});

for (const privateCase of PRIVATE_CASES) {
  test(`private regression: ${privateCase.name} keeps both rapid edits in Save`, async ({ page }) => {
    test.skip(!existsSync(privateCase.path), MISSING_PRIVATE_PDF);
    test.setTimeout(300_000);
    // Hold the first two native transactions like the generated cases: without it, whether Save still finds the
    // edits queued depends on the machine (2026-12-04 the PC applied them before the click and the case went red
    // without any lost edit).
    await installTransactionDelay(page);
    await openFixture(page, privateCase.path);
    const boxes = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-textbox');
    const committed = await commitRapidTextEdits(page, [3, 6].map((index, suffixIndex) => ({
      locator: boxes.nth(index),
      suffix: privateCase.suffixes[suffixIndex],
    })));
    const text = pdfText(await savePdf(
      page,
      `private-${privateCase.name.replace(/\W+/gu, '-').toLowerCase()}`,
      true,
    ));
    expect(text).toContain(committed[0]);
    expect(text).toContain(committed[1]);
    await expect(page.locator('.toast-error')).toHaveCount(0);
    await expect(page.locator('.toast').filter({ hasText: /edit queued before it failed/u })).toHaveCount(0);
  });
}
