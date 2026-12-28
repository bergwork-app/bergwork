// The program that ends every save (qpdf) is there before the first save: it used to be fetched only then, and the first save
// of a page waited for the network (2026-12-23: 1.2 to 8 s for the same small PDF on fernwork.net).
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { extractPdfText, openPdfTools, selectAllObjects, uploadPdf } from './util';

async function openSmall(page: Page, testInfo: TestInfo) {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]).drawText('KEEP A', { x: 72, y: 690, size: 22, font: await doc.embedFont(StandardFonts.Helvetica) });
  const fixture = testInfo.outputPath('small.pdf');
  writeFileSync(fixture, await doc.save());
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
}
async function change(page: Page) {
  const line = page.locator('.oo-pdf-textbox[data-source-text="KEEP A"]').first();
  await line.dblclick();
  await line.locator('textarea').fill('KEEP A NEW');
  await line.locator('textarea').press('Control+Enter');
}

test('after the first change the save program is fetched, and saving asks the network for nothing', async ({ page }, testInfo) => {
  const arrived: string[] = [], asked: string[] = [];
  page.on('requestfinished', request => arrived.push(new URL(request.url()).pathname));
  await openSmall(page, testInfo);
  // Twice: fetched ahead beside the scripts, then by the program itself once they are there. Only then it is ready.
  const toolkit = () => arrived.filter(path => path.endsWith('/qpdf.wasm')).length;
  expect(toolkit(), 'a PDF that is only read does not fetch it').toBe(0);
  await change(page);
  await expect.poll(toolkit, { message: 'fetched without a save', timeout: 30_000 }).toBeGreaterThan(1);
  page.on('request', request => { if (/^https?:/u.test(request.url())) asked.push(new URL(request.url()).pathname); });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  await (await download).delete();
  expect(asked.filter(path => /\.(?:wasm|js)$/u.test(path)), 'programs fetched by the save').toEqual([]);
});

test('without a connection for that program the PDF is saved all the same, only larger, and the editor says so', async ({ page }, testInfo) => {
  let refused = 0;
  await page.route(/\/qpdf\.wasm/u, route => { refused += 1; return route.abort('internetdisconnected'); });
  await openSmall(page, testInfo);
  await change(page);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const file = testInfo.outputPath('saved.pdf');
  await (await download).saveAs(file);
  expect(refused, 'the program was asked for').toBeGreaterThan(0);
  expect(await extractPdfText(readFileSync(file))).toContain('KEEP A NEW');
  await expect(page.getByText('the saved PDF is larger than usual')).toBeVisible();
  // The larger file is a whole PDF: another program finds no fault in it, and it opens here with the change.
  expect(execFileSync('qpdf', ['--check', file], { encoding: 'utf8' })).toContain('No syntax or stream encoding errors found');
  const again = await page.context().newPage();
  await openPdfTools(again, 'document');
  await uploadPdf(again, file);
  await selectAllObjects(again);
  await expect(again.locator('.oo-pdf-textbox[data-source-text="KEEP A NEW"]').first()).toBeVisible({ timeout: 30_000 });
});
