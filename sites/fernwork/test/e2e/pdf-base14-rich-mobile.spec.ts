import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools, uploadPdf, openLayers, selectAllObjects } from './util';

const TEXT = 'MOBILE FONT TEST';
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function selectFrame(page: Page) {
  await selectAllObjects(page);
  await page.locator(`.oo-pdf-textbox[data-source-text="${TEXT}"]`).click();
  await openLayers(page);
  // Phones show the properties as a bottom sheet that starts as a one-line peek.
  const inspector = page.locator('.oo-pdf-inspector');
  if (await inspector.evaluate(node => node.classList.contains('is-sheet-peek'))) {
    await inspector.locator('.oo-pdf-sheet-peek-title').click();
    await expect(inspector).not.toHaveClass(/is-sheet-peek/);
  }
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
  const direct = page.getByRole('button', { name:'Save PDF', exact:true });
  if (await direct.isVisible()) await direct.click();
  else {
    await page.getByRole('button', { name:'More document actions', exact:true }).click();
    await page.getByRole('group', { name:'More document actions' }).getByRole('button', { name:'Save PDF', exact:true }).click();
  }
  await (await download).saveAs(path);
  execFileSync('qpdf', ['--check', path]);
  return path;
}

function inspect(path: string) {
  return JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-base14-rich-text.mjs', path, TEXT], { encoding:'utf8' }));
}

async function expectReachable(page: Page, locator: Locator) {
  await locator.scrollIntoViewIfNeeded();
  await locator.focus();
  await expect(locator).toBeFocused();
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(320.5);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeLessThan(720);
}

test('320px Base14 character controls remain reachable and persist an exact real face after reopen', async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width:320, height:720 });
  const source = info.outputPath('source.pdf');
  const pdf = await PDFDocument.create();
  pdf.addPage([612,792]).drawText(TEXT, { x:72, y:640, size:18, font:await pdf.embedFont(StandardFonts.Helvetica) });
  writeFileSync(source, await pdf.save({ useObjectStreams:false }));
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1','1'));
  await openPdfTools(page,'document'); await uploadPdf(page,source); const row = await selectFrame(page);
  await selectRange(page,7,11); // FONT
  const family = row.getByRole('combobox', { name:'Font', exact:true });
  const bold = row.getByRole('button', { name:'Bold', exact:true });
  const italic = row.getByRole('button', { name:'Italic', exact:true });
  const color = row.getByLabel('Rich text color', { exact:true });
  for (const control of [family,bold,italic,color]) await expectReachable(page,control);
  await family.click();
  const picker = page.getByRole('listbox', { name:'Font' });
  await picker.getByRole('searchbox', { name:'Search fonts' }).fill('times');
  await picker.getByRole('option', { name:'Times', exact:true }).click();
  await expect(family).toHaveAttribute('data-value', 'Times');
  await bold.click(); await italic.click(); await color.fill('#2050c0');
  const before = await revision(page);
  await row.getByRole('textbox', { name:'Rich text', exact:true }).press('Control+Enter');
  await expect.poll(() => revision(page), { timeout:30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status','open');
  const editedPath = await save(page, info.outputPath('mobile-times.pdf'));
  expect(inspect(editedPath).runs).toEqual([
    expect.objectContaining({ text:'MOBILE ', baseFont:'Helvetica', fontSize:18 }),
    expect.objectContaining({ text:'FONT', baseFont:'Times-BoldItalic', fontSize:18, color:'#2050c0ff' }),
    expect.objectContaining({ text:' TEST', baseFont:'Helvetica', fontSize:18 }),
  ]);

  const context = await page.context().browser()!.newContext({
    baseURL:new URL(page.url()).origin, viewport:{ width:320,height:720 }, acceptDownloads:true,
  });
  try {
    const fresh = await context.newPage();
    await fresh.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1','1'));
    await openPdfTools(fresh,'document'); await uploadPdf(fresh,editedPath); const freshRow = await selectFrame(fresh);
    await selectRange(fresh,7,11);
    await expect(freshRow.getByRole('combobox', { name:'Font', exact:true })).toHaveAttribute('data-value', 'Times');
    await expect(freshRow.getByRole('button', { name:'Bold', exact:true })).toHaveAttribute('aria-pressed','true');
    await expect(freshRow.getByRole('button', { name:'Italic', exact:true })).toHaveAttribute('aria-pressed','true');
    await expect(freshRow.getByLabel('Rich text color', { exact:true })).toHaveValue('#2050c0');
    expect(inspect(await save(fresh,info.outputPath('mobile-fresh.pdf'))).runs).toEqual(inspect(editedPath).runs);
  } finally { await context.close(); }
});
