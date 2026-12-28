import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { clickAndDownload, openPdfTools, openToolbarPopover, resetAppState, selectDrawerTool, uploadPdf } from './util';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';
import { readPageMarkup } from '../../../../packages/pdf-editor/src/pdf-editor/engine/markup-annotations.js';
import { readComments } from '../../../../packages/pdf-editor/src/pdf-editor/engine/comment-index.js';
import { setScale } from './support/measure-ui';

// Measurements, stamps and callouts are written natively into the live document (PDF-C1 to C4, parity audit K5): no
// whole-file rewrite, Undo by the inverse command. The file they end up in is standard: pdf-lib, qpdf and PDF.js read
// /Measure, /IT, /CL and the appearances back, and Fernwork opens it again with everything editable.
// 141.732 pt = 50 mm on paper = 25.00 m at 1:500.

const PLAN = { width: 841.89, height: 595.28 };
const LINE = { from: { x: 150, y: 300 }, to: { x: 291.732, y: 300 } };

async function plainPlan(path: string) {
  const pdf = await PDFLib.PDFDocument.create();
  const page = pdf.addPage([PLAN.width, PLAN.height]);
  page.drawLine({ start: LINE.from, end: LINE.to, thickness: 1 });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function screenPoint(page: Page, point: { x: number; y: number }) {
  const box = await page.locator('.oo-pdf-sheet').first().boundingBox();
  if (!box) throw new Error('No page.');
  const zoom = box.width / PLAN.width;
  return { x: box.x + point.x * zoom, y: box.y + (PLAN.height - point.y) * zoom };
}

async function chooseMarkup(page: Page, label: string) {
  const panel = await openToolbarPopover(page, 'Markup');
  await panel.getByRole('button', { name: label, exact: true }).click();
}

const settled = async (page: Page) => {
  await expect(page.getByText(/Applying (change|\d+ changes)/u)).toHaveCount(0, { timeout: 60_000 });
};
const measurements = (page: Page) => page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-measure-item:not(.is-stamp)');
const stamps = (page: Page) => page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-measure-item.is-stamp');
const revision = (page: Page) => page.evaluate(() => Number((globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.engine?.revision ?? -1));

async function clickAt(page: Page, point: { x: number; y: number }) {
  const at = await screenPoint(page, point);
  await page.keyboard.down('Control'); // no snapping
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up('Control');
}

async function open(page: Page, path: string) {
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
}

test('a measurement, a stamp and a callout are written natively, survive Undo/Redo, save as standard PDF and stay editable', { tag: '@critical' }, async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const fixture = testInfo.outputPath('plain-plan.pdf');
  await plainPlan(fixture);
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await open(page, fixture);

  // Scale, distance (the second click commits it).
  await chooseMarkup(page, 'Distance');
  await setScale(page, '500');
  await settled(page);
  const writes = await page.evaluate(() => (globalThis as any).__fernworkPdfSession?.transactionLog?.length ?? 0);
  await clickAt(page, LINE.from);
  await clickAt(page, LINE.to);
  await expect(measurements(page)).toHaveCount(1, { timeout: 30_000 });
  await settled(page);
  // One native annotation transaction, not a document snapshot.
  const transaction = await page.evaluate(() => (globalThis as any).__fernworkLastLivePdfTransaction);
  expect(transaction?.normalEditPath).toBe('semantic-kernel-session');
  const log = await page.evaluate(() => ((globalThis as any).__fernworkDebugLog?.entries || [])
    .filter((entry: any) => entry.event === 'engine.response' && entry.data?.type === 'applyTransaction')
    .map((entry: any) => (entry.data.commands || []).map((command: any) => command.type)).flat());
  expect(log).toContain('annotation.set');
  expect(log).toContain('page.set-entry');
  expect(log).not.toContain('document.restore-snapshot');
  expect(await page.evaluate(() => (globalThis as any).__fernworkPdfSession?.transactionLog?.length ?? 0)).toBeGreaterThan(writes);

  // Undo takes it away, Redo brings the same measurement back.
  await page.keyboard.press('Escape');
  const beforeUndo = await revision(page);
  await page.keyboard.press('Control+z');
  await expect(measurements(page)).toHaveCount(0, { timeout: 30_000 });
  await page.keyboard.press('Control+Shift+z');
  // Escape put the Distance tool down (PDF-F46); the measurement elements belong to its layer, so choose it again to count them.
  await chooseMarkup(page, 'Distance');
  await expect(measurements(page)).toHaveCount(1, { timeout: 30_000 });
  await settled(page);
  expect(await revision(page)).toBeGreaterThan(beforeUndo);

  // A stamp.
  await chooseMarkup(page, 'Stamp');
  await clickAt(page, { x: 600, y: 450 });
  await expect(stamps(page)).toHaveCount(1, { timeout: 30_000 });
  await settled(page);

  // A callout: Text box in its Callout style, tip, then where the box goes, then the text.
  await chooseMarkup(page, 'Text box');
  await page.getByRole('radiogroup', { name: 'Text box style' }).getByRole('radio', { name: 'Callout' }).click();
  await clickAt(page, { x: 400, y: 200 });
  await clickAt(page, { x: 480, y: 250 });
  const dialog = page.getByRole('dialog', { name: 'Callout text' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Callout text' }).fill('Grenzabstand prüfen');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  await settled(page);

  const download = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'native-annotations');
  const bytes = new Uint8Array(download.bytes);

  // pdf-lib: the measurement with its scale, the stamp, the page scale, the callout as a comment.
  const measured = await readMeasureData(PDFLib, bytes);
  expect(measured.pages[0].items).toHaveLength(1);
  expect(measured.pages[0].items[0].kind).toBe('distance');
  expect(measured.pages[0].items[0].value).toBeCloseTo(25, 1);
  expect(measured.pages[0].viewports[0]?.scale?.label).toBe('1:500');
  const markup = await readPageMarkup(PDFLib, bytes);
  expect(markup.markups.map(item => item.kind)).toEqual(['stamp']);
  const comments = await readComments(PDFLib, bytes);
  expect(comments.map(item => item.type).sort()).toEqual(['Callout', 'Distance', 'Stamp']);
  expect(comments.find(item => item.type === 'Callout')?.contents).toBe('Grenzabstand prüfen');

  // qpdf: a valid file whose annotations carry /Measure, /IT, /CL and an appearance each.
  const file = testInfo.outputPath('saved.pdf');
  writeFileSync(file, bytes);
  execFileSync('qpdf', ['--check', file], { stdio: 'pipe' });
  const json = JSON.parse(execFileSync('qpdf', ['--json', '--json-key=qpdf', file]).toString());
  const annots = Object.values(json.qpdf[1]).map((entry: any) => entry.value || entry.stream?.dict)
    .filter((value: any) => value?.['/Type'] === '/Annot');
  const line = annots.find((value: any) => value['/Subtype'] === '/Line');
  expect(line['/IT']).toBe('/LineDimension');
  expect(line['/Measure']['/Type']).toBe('/Measure');
  const freeText = annots.find((value: any) => value['/Subtype'] === '/FreeText');
  expect(freeText['/IT']).toBe('/FreeTextCallout');
  expect(freeText['/CL']).toHaveLength(6);
  expect(freeText['/F']).toBe(4);
  expect(annots.filter((value: any) => value['/AP']).length).toBe(3);

  // PDF.js: lists the three annotations.
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  const listed = await (await document.getPage(1)).getAnnotations();
  expect(listed.map((item: any) => item.subtype).sort()).toEqual(['FreeText', 'Line', 'Stamp']);
  await document.destroy();

  // Open the saved file again: the measurement, stamp and callout are there and editable (delete the measurement).
  await page.evaluate(() => (globalThis as any).__fernworkDebugLog && ((globalThis as any).__fernworkDebugLog.entries.length = 0));
  await open(page, file);
  await chooseMarkup(page, 'Distance');
  await expect(measurements(page)).toHaveCount(1, { timeout: 30_000 });
  await expect(stamps(page)).toHaveCount(1);
  await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
  const item = measurements(page).first();
  const box = (await item.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByRole('toolbar', { name: 'Distance measurement' })).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press('Delete');
  await expect(measurements(page)).toHaveCount(0, { timeout: 30_000 });
  await settled(page);
  await page.keyboard.press('Control+z');
  await expect(measurements(page)).toHaveCount(1, { timeout: 30_000 });
});

// Replies, review status and XFDF import are native too (one transaction each, PDF-C1 /IRT /RT /State, XFDF in one
// transaction with replies linked by name); the comment list reads the live pages. A Typewriter text box says what it
// is (/IT /FreeTextTypeWriter, PDF-C4) and prints (/F 4, PDF-C2).
test('comment replies, review status, XFDF import and a typewriter are written natively and read from the live pages', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const fixture = testInfo.outputPath('plain-plan.pdf');
  await plainPlan(fixture);
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await open(page, fixture);

  // A typewriter text box.
  await chooseMarkup(page, 'Text box');
  await page.getByRole('radiogroup', { name: 'Text box style' }).getByRole('radio', { name: 'Typewriter' }).click();
  await clickAt(page, { x: 100, y: 500 });
  await page.keyboard.type('Notiz');
  await page.keyboard.press('Control+Enter');
  await settled(page);
  await page.keyboard.press('Escape');

  // XFDF: a note on page 1 and a reply to it.
  const xfdf = testInfo.outputPath('comments.xfdf');
  writeFileSync(xfdf, `<?xml version="1.0" encoding="UTF-8"?><xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
<text color="#FFFF00" flags="print" name="note-1" page="0" rect="300,400,320,420" title="Anna" icon="Comment"><contents>Bitte prüfen</contents></text>
<text name="reply-1" page="0" rect="300,400,320,420" inreplyto="note-1" title="Florian"><contents>Gesehen</contents></text>
</annots></xfdf>`);
  await selectDrawerTool(page, 'Comments');
  const panel = page.locator('.oo-pdf-drawer');
  await panel.locator('input[type="file"][accept*=".xfdf"]').setInputFiles(xfdf);
  await expect(panel.getByText('2 comments added.')).toBeVisible({ timeout: 30_000 });
  await settled(page);
  const items = panel.getByRole('list', { name: 'Comments' }).getByRole('listitem').filter({ hasText: 'Bitte prüfen' });
  await expect(items).toHaveCount(1, { timeout: 30_000 });
  await expect(items.getByRole('list', { name: 'Replies' })).toContainText('Gesehen');

  // Reply and set the review status.
  await items.getByRole('button', { name: 'Reply', exact: true }).click();
  await items.getByRole('textbox', { name: 'Reply' }).fill('Erledigt');
  await items.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(items.getByRole('list', { name: 'Replies' })).toContainText('Erledigt', { timeout: 30_000 });
  await items.getByRole('combobox', { name: 'Review status' }).selectOption('Accepted');
  await settled(page);
  await expect(items.getByRole('combobox', { name: 'Review status' })).toHaveValue('Accepted', { timeout: 30_000 });

  const download = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'native-comments');
  const bytes = new Uint8Array(download.bytes);
  const comments = await readComments(PDFLib, bytes);
  const note = comments.find(item => item.contents === 'Bitte prüfen');
  expect(note?.replies.map(item => item.contents)).toEqual(['Gesehen', 'Erledigt']);
  expect(note?.status).toBe('Accepted');
  const typewriter = comments.find(item => item.type === 'Typewriter');
  expect(typewriter?.contents).toBe('Notiz');
  const file = testInfo.outputPath('saved.pdf');
  writeFileSync(file, bytes);
  execFileSync('qpdf', ['--check', file], { stdio: 'pipe' });
  const json = JSON.parse(execFileSync('qpdf', ['--json', '--json-key=qpdf', file]).toString());
  // Poppler paints a reply icon over the original note unless it is thread-only.
  const replies = Object.values(json.qpdf[1]).map((entry: any) => entry.value)
    .filter(value => value?.['/Subtype'] === '/Text' && value['/IRT']);
  expect(replies).toHaveLength(3);
  for (const reply of replies) expect(reply['/F'] & (32 | 4)).toBe(32); // NoView, no Print
  const freeText = Object.values(json.qpdf[1]).map((entry: any) => entry.value || entry.stream?.dict)
    .find((value: any) => value?.['/Subtype'] === '/FreeText');
  expect(freeText['/IT']).toBe('/FreeTextTypeWriter');
  expect(freeText['/F']).toBe(4);
});
