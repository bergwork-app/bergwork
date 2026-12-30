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
  await expect(page.getByText('The file is a little larger than usual.')).toBeVisible();
  // The larger file is a whole PDF: another program finds no fault in it, and it opens here with the change.
  expect(execFileSync('qpdf', ['--check', file], { encoding: 'utf8' })).toContain('No syntax or stream encoding errors found');
  const again = await page.context().newPage();
  await openPdfTools(again, 'document');
  await uploadPdf(again, file);
  await selectAllObjects(again);
  await expect(again.locator('.oo-pdf-textbox[data-source-text="KEEP A NEW"]').first()).toBeVisible({ timeout: 30_000 });
});

// Hold the asynchronous start of the already compiled module. The PDFium
// session runs in a worker and is unaffected by this page-only hook.
for (const gtk of [true, false]) {
  test(gtk ? 'WebKitGTK starts the packer synchronously' : 'a stalled packer still saves the changed PDF once', async ({ page }, testInfo) => {
    await openSmall(page, testInfo);
    await page.clock.install();
    await page.evaluate(gtk => {
      if (gtk) Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 Safari/605.1.15' });
      const calls = { sync: 0, async: 0 };
      Object.assign(window, { packStarts: calls });
      WebAssembly.Instance = new Proxy(WebAssembly.Instance, {
        construct(target, args) {
          calls.sync++;
          return Reflect.construct(target, args);
        },
      });
      WebAssembly.instantiate = new Proxy(WebAssembly.instantiate, {
        apply(target, receiver, args) {
          if (!(args[0] instanceof WebAssembly.Module)) return Reflect.apply(target, receiver, args);
          calls.async++;
          return new Promise(() => {});
        },
      });
    }, gtk);
    await change(page);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
    await expect.poll(() => page.evaluate(() => (window as any).packStarts)).toEqual(
      gtk ? { sync: 1, async: 0 } : { sync: 0, async: 1 },
    );
    if (!gtk) await page.clock.fastForward(15_001);
    const file = testInfo.outputPath('changed.pdf');
    await (await download).saveAs(file);
    expect(await extractPdfText(readFileSync(file))).toContain('KEEP A NEW');
    expect(execFileSync('qpdf', ['--check', file], { encoding: 'utf8' })).toContain('No syntax or stream encoding errors found');
    await expect(page.getByText('The file is a little larger than usual.')).toHaveCount(gtk ? 0 : 1);
  });
}
