import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { clickAndDownload, openPdfTools, openToolbarPopover, redoFromChrome, resetAppState, selectDrawerTool, uploadPdf } from './util';
import { readComments } from '../../../../packages/pdf-editor/src/pdf-editor/engine/comment-index.js';

// XFDF import is one native transaction (PDF-C1). Its Undo takes the comments out of the PDF and its Redo puts them
// back; the annotation layer (notes, shapes), the measure layer (an area measurement) and the comment list follow
// each step at once, without reopening the file: what PDFium draws is what the user can select (xfdf-import-redo-layers).

const PLAN = { width: 841.89, height: 595.28 };

async function plainPlan(path: string) {
  const pdf = await PDFLib.PDFDocument.create();
  const page = pdf.addPage([PLAN.width, PLAN.height]);
  page.drawLine({ start: { x: 150, y: 300 }, end: { x: 291.732, y: 300 }, thickness: 1 });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

const XFDF = `<?xml version="1.0" encoding="UTF-8"?><xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve"><annots>
<text color="#FFFF00" flags="print" name="xr-note" page="0" rect="740,500,760,520" title="Anna" icon="Comment"><contents>Bitte prüfen</contents></text>
<square color="#1971C2" flags="print" name="xr-box" page="0" rect="560,120,700,200" width="2" title="Anna"><contents>Kasten</contents></square>
<polygon page="0" rect="440,390,660,560" color="#E03131" width="1" intent="PolygonDimension" name="xr-area" title="Anna">
  <contents>Fläche</contents><vertices>450,400;650,400;650,550;450,550</vertices>
  <measure rateValue="1:500"><axis c="0.17639" d="100" f="D" u="m"/><distance c="1" d="100" f="D" u="m"/><area c="1" d="100" f="D" u="m²"/></measure>
</polygon>
</annots></xfdf>`;

const sheet = (page: Page) => page.locator('.oo-pdf-sheet').first();
const annotationObjects = (page: Page) => sheet(page).locator('.oo-pdf-object[data-annotation-id]');
const measureItems = (page: Page) => sheet(page).locator('.oo-pdf-measure-item');
const commentItems = (page: Page) => page.locator('.oo-pdf-drawer').getByRole('list', { name: 'Comments' })
  .locator(':scope > li');
const settled = async (page: Page) => {
  await expect(page.getByText(/Applying (change|\d+ changes)/u)).toHaveCount(0, { timeout: 60_000 });
};
const undoButton = (page: Page) => page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Undo', exact: true });

async function screenPoint(page: Page, point: { x: number; y: number }) {
  const box = await sheet(page).boundingBox();
  if (!box) throw new Error('No page.');
  const zoom = box.width / PLAN.width;
  return { x: box.x + point.x * zoom, y: box.y + (PLAN.height - point.y) * zoom };
}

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

type Counts = { objects: number; measures: number; comments: number };
async function expectLayers(page: Page, counts: Counts, timeout: number) {
  await expect(annotationObjects(page)).toHaveCount(counts.objects, { timeout });
  await expect(measureItems(page)).toHaveCount(counts.measures, { timeout });
  await expect(commentItems(page)).toHaveCount(counts.comments, { timeout });
}

// Edit PDF: the measure layer shows its items (in Pan it draws only while measuring).
async function editMode(page: Page) {
  const edit = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Edit PDF', exact: true });
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await expect(edit).toHaveAttribute('aria-pressed', 'true');
}

// The imported comments can be selected: each object on the annotation layer, the area on the measure layer.
async function expectSelectable(page: Page) {
  await editMode(page);
  const objectIds = await annotationObjects(page).evaluateAll(nodes => nodes.map(node => node.getAttribute('data-annotation-id')));
  expect(new Set(objectIds).size, 'no annotation is shown twice').toBe(objectIds.length);
  for (const id of objectIds) {
    const object = sheet(page).locator(`.oo-pdf-object[data-annotation-id="${id}"]`);
    await object.click();
    await expect(object, `annotation ${id} selects`).toHaveAttribute('aria-pressed', 'true', { timeout: 5_000 });
  }
  const measureIds = await measureItems(page).evaluateAll(nodes => nodes.map(node => node.getAttribute('data-measure-id')));
  expect(new Set(measureIds).size, 'no measurement is shown twice').toBe(measureIds.length);
  await measureItems(page).first().scrollIntoViewIfNeeded();
  const at = await screenPoint(page, { x: 550, y: 400 }); // on the area's lower edge
  await page.mouse.click(at.x, at.y);
  await expect(measureItems(page).first()).toHaveClass(/is-selected/u, { timeout: 5_000 });
}

test('XFDF import: Undo and Redo show the comments on the annotation and measure layers at once (xfdf-import-redo-layers)', async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  const fixture = testInfo.outputPath('plain-plan.pdf');
  await plainPlan(fixture);
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await open(page, fixture);

  // A step before the import: the import's Undo takes back the import, not this text box.
  const markup = await openToolbarPopover(page, 'Markup');
  await markup.getByRole('button', { name: 'Text box', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Text box style' }).getByRole('radio', { name: 'Typewriter' }).click();
  await clickAt(page, { x: 100, y: 250 });
  await page.keyboard.type('Vorher');
  await page.keyboard.press('Control+Enter');
  await settled(page);
  await page.keyboard.press('Escape');
  await expect(annotationObjects(page)).toHaveCount(1, { timeout: 30_000 });
  await editMode(page);

  const xfdf = testInfo.outputPath('comments.xfdf');
  writeFileSync(xfdf, XFDF);
  await selectDrawerTool(page, 'Comments');
  const panel = page.locator('.oo-pdf-drawer');
  const before: Counts = { objects: await annotationObjects(page).count(), measures: await measureItems(page).count(),
    comments: await commentItems(page).count() };
  await panel.locator('input[type="file"][accept*=".xfdf"]').setInputFiles(xfdf);
  await expect(panel.getByText('3 comments added.')).toBeVisible({ timeout: 30_000 });
  await settled(page);
  // After the import itself: note and box on the annotation layer, the area on the measure layer, three in the list.
  await expect(measureItems(page)).toHaveCount(before.measures + 1, { timeout: 30_000 });
  await expect(annotationObjects(page)).toHaveCount(before.objects + 2, { timeout: 30_000 });
  await expect(commentItems(page)).toHaveCount(before.comments + 3, { timeout: 30_000 });
  const imported: Counts = { objects: before.objects + 2, measures: before.measures + 1, comments: before.comments + 3 };
  await expectSelectable(page);

  for (let round = 1; round <= 2; round += 1) {
    await undoButton(page).click();
    await settled(page);
    await expectLayers(page, before, 5_000);
    await redoFromChrome(page);
    await settled(page);
    // At once: no reopen, no extra read of the page markup.
    await page.screenshot({ path: testInfo.outputPath(`after-redo-${round}.png`) });
    await expectLayers(page, imported, 5_000);
    await expectSelectable(page);
  }

  // The saved file has every comment once; reopened, the layers show the same.
  const download = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'xfdf-redo');
  const bytes = new Uint8Array(download.bytes);
  const comments = await readComments(PDFLib, bytes);
  expect(comments.map(item => item.contents).sort()).toEqual(['Bitte prüfen', 'Fläche', 'Kasten', 'Vorher']);
  const saved = testInfo.outputPath('saved.pdf');
  writeFileSync(saved, bytes);
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await open(page, saved);
  await selectDrawerTool(page, 'Comments');
  await editMode(page);
  await expectLayers(page, imported, 30_000);
  await page.screenshot({ path: testInfo.outputPath('reopened.png') });
});
