import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools, uploadPdf, openLayers, selectAllObjects } from './util';

const TEXT = 'BASE14 FAMILY CHOICE';
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function installTransactionCapture(page: Page) {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const records: unknown[] = [];
    (window as any).__base14ColdTransactionRecords = records;
    window.Worker = class extends NativeWorker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        this.addEventListener('message', event => {
          const message = event.data;
          if (message?.type !== 'applyTransaction') return;
          records.push({ direction:'receive', ok:message.ok, error:message.error || null,
            revision:message.revision, effects:(message.result?.effects || []).map((effect: any) => ({
              stableId:effect.stableId, afterBindingError:effect.afterBindingError || null,
            })) });
        });
      }
      postMessage(message: any, ...args: any[]) {
        if (message?.type === 'applyTransaction') records.push({ direction:'send', revision:message.revision,
          commands:(message.payload?.commands || []).map((command: any) => ({ type:command.type, targetId:command.targetId,
            richTextDocument:command.payload?.richTextDocument || null })) });
        return super.postMessage(message, ...args as [any]);
      }
    } as typeof Worker;
  });
}

async function attachColdFailure(page: Page, info: TestInfo) {
  await info.attach('base14-cold-courier-failure.json', { body:JSON.stringify(await page.evaluate(() => ({
    records:(window as any).__base14ColdTransactionRecords || [],
    revision:Number((window as any).__fernworkPdfSession?.revision || 0),
    status:window.document.querySelector('.oo-pdf-viewport')?.getAttribute('data-pdf-session-status') || '',
    transitionError:(window as any).__fernworkLastLivePdfUiTransitionError || null,
    recovery:(window as any).__fernworkPdfRecovery || null,
    notices:[...window.document.querySelectorAll('.toast')].map(node => node.textContent?.trim() || '').slice(-4),
  })), null, 2), contentType:'application/json' });
}

async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout:30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}

async function selectFrame(page: Page) {
  await selectAllObjects(page);
  await page.locator(`.oo-pdf-textbox[data-source-text="${TEXT}"]`).click();
  await openLayers(page);
  const row = page.locator('.oo-pdf-layer-item.is-active');
  if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
  await expect(row.getByRole('textbox', { name:'Rich text', exact:true })).toHaveValue(TEXT);
  return row;
}

async function selectRange(page: Page, start: number, end: number) {
  const textarea = page.getByRole('textbox', { name:'Rich text', exact:true });
  await textarea.focus();
  await textarea.press('Control+Home');
  for (let index = 0; index < start; index += 1) await textarea.press('ArrowRight');
  for (let index = start; index < end; index += 1) await textarea.press('Shift+ArrowRight');
  await expect.poll(() => textarea.evaluate((node: HTMLTextAreaElement) =>
    [node.selectionStart, node.selectionEnd])).toEqual([start, end]);
}

async function save(page: Page, path: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name:'Save PDF',exact:true }).click();
  await (await download).saveAs(path);
  execFileSync('qpdf', ['--check', path]);
  return path;
}

function inspect(path: string) {
  return JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-base14-rich-text.mjs', path, TEXT], { encoding:'utf8' }));
}

function raster(path: string, prefix: string) {
  execFileSync('pdftocairo', ['-f','1','-l','1','-png','-singlefile','-r','144',path,prefix]);
  return createHash('sha256').update(readFileSync(`${prefix}.png`)).digest('hex');
}

test('verified Base14 text switches selected and whole text to exact standard faces through history and reopen', async ({ page }, info) => {
  test.setTimeout(180_000);
  const source = info.outputPath('source.pdf');
  const pdf = await PDFDocument.create();
  const sourceFont = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([612,792]).drawText(TEXT, { x:72, y:640, size:18, font:sourceFont });
  writeFileSync(source, await pdf.save({ useObjectStreams:false }));
  const sourceRaster = raster(source, info.outputPath('source'));
  const prefixOrigins = Array.from({ length:7 }, (_, index) => 72 + sourceFont.widthOfTextAtSize(TEXT.slice(0,index),18));

  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1','1'));
  await openPdfTools(page, 'document'); await uploadPdf(page, source); await selectFrame(page);
  await selectRange(page, 7, 13); // FAMILY
  const font = page.getByRole('combobox', { name:'Font', exact:true });
  await font.click();
  let picker = page.getByRole('listbox', { name:'Font' });
  await picker.getByRole('searchbox', { name:'Search fonts' }).fill('times');
  await picker.getByRole('option', { name:'Times', exact:true }).click();
  await expect(font).toHaveAttribute('data-value', 'Times');
  await page.getByRole('button', { name:'Bold', exact:true }).click();
  await page.getByRole('button', { name:'Italic', exact:true }).click();
  await page.getByLabel('Rich text size', { exact:true }).fill('22');
  await page.getByLabel('Rich text size', { exact:true }).press('Enter');
  await page.getByLabel('Rich text color', { exact:true }).fill('#a02040');
  let before = await revision(page);
  await page.getByRole('textbox', { name:'Rich text', exact:true }).press('Control+Enter');
  await committed(page, before);
  const styledPath = await save(page, info.outputPath('times-range.pdf'));
  const styled = inspect(styledPath);
  expect(styled.runs).toEqual([
    expect.objectContaining({ text:'BASE14 ', baseFont:'Helvetica', fontSize:18 }),
    expect.objectContaining({ text:'FAMILY', baseFont:'Times-BoldItalic', fontSize:22, color:'#a02040ff' }),
    expect.objectContaining({ text:' CHOICE', baseFont:'Helvetica', fontSize:18 }),
  ]);
  for (const [index, glyph] of styled.glyphs.slice(0,7).entries()) {
    expect(glyph.baseFont).toBe('Helvetica');
    expect(glyph.origin[0]).toBeCloseTo(prefixOrigins[index],3);
    expect(glyph.origin[1]).toBeCloseTo(640,3);
  }
  const styledRaster = raster(styledPath, info.outputPath('times-range'));

  before = await revision(page); await page.getByRole('button', { name:'Undo', exact:true }).click(); await committed(page,before);
  const undone = await save(page, info.outputPath('undone.pdf'));
  expect(raster(undone, info.outputPath('undone'))).toBe(sourceRaster);
  before = await revision(page); await page.getByRole('button', { name:'Redo', exact:true }).click(); await committed(page,before);
  const redone = await save(page, info.outputPath('redone.pdf'));
  expect(inspect(redone).runs).toEqual(styled.runs);
  expect(raster(redone, info.outputPath('redone'))).toBe(styledRaster);

  const context = await page.context().browser()!.newContext({ baseURL:new URL(page.url()).origin, acceptDownloads:true });
  try {
    const fresh = await context.newPage();
    await installTransactionCapture(fresh);
    await fresh.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1','1'));
    await openPdfTools(fresh,'document'); await uploadPdf(fresh,redone); await selectFrame(fresh);
    await selectRange(fresh,0,TEXT.length);
    const freshFont = fresh.getByRole('combobox', { name:'Font', exact:true });
    await freshFont.click();
    picker = fresh.getByRole('listbox', { name:'Font' });
    await picker.getByRole('searchbox', { name:'Search fonts' }).fill('courier');
    await picker.getByRole('option', { name:'Courier', exact:true }).click();
    await expect(freshFont).toHaveAttribute('data-value', 'Courier');
    before = await revision(fresh);
    await fresh.getByRole('textbox', { name:'Rich text', exact:true }).press('Control+Enter');
    try { await committed(fresh,before); }
    catch (error) { await attachColdFailure(fresh,info); throw error; }
    const wholePath = await save(fresh, info.outputPath('courier-whole.pdf'));
    const whole = inspect(wholePath);
    expect(whole.text).toBe(TEXT);
    expect(whole.runs).toEqual([
      expect.objectContaining({ text:'BASE14 ', baseFont:'Courier', fontSize:18 }),
      expect.objectContaining({ text:'FAMILY', baseFont:'Courier-BoldOblique', fontSize:22, color:'#a02040ff' }),
      expect.objectContaining({ text:' CHOICE', baseFont:'Courier', fontSize:18 }),
    ]);
    const reopenedContext = await page.context().browser()!.newContext({ baseURL:new URL(page.url()).origin });
    try {
      const reopened = await reopenedContext.newPage();
      await reopened.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1','1'));
      await openPdfTools(reopened,'document'); await uploadPdf(reopened,wholePath); await selectFrame(reopened);
      await selectRange(reopened,0,TEXT.length);
      await expect(reopened.getByRole('combobox', { name:'Font', exact:true })).toHaveAttribute('data-value', 'Courier');
    } finally { await reopenedContext.close(); }
  } finally { await context.close(); }
});
