import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';

import { openDetails, openPdfTools, uploadPdf, selectAllObjects, openLayers } from './util';

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const canvasPixels = (page: Page) => page.locator('.oo-pdf-page-canvas').first()
  .evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL('image/png'));
async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout:30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
}

test('first native Text resize stays an outline until exact frame promotion commits', async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const text = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]');
  await expect(text).toHaveCount(1);
  await text.click();
  const sourceId = await text.getAttribute('data-source-id');
  expect(sourceId).toBeTruthy();
  const beforeRevision = await revision(page);
  const beforeCanvas = await canvasPixels(page);
  const beforeFontPixels = await text.evaluate(node => getComputedStyle(node).fontSize);
  const handle = text.locator('.oo-pdf-resize.se');
  await expect(handle).toBeVisible();
  const box = await handle.boundingBox();
  expect(box).not.toBeNull();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 80, y, { steps: 8 });

  await expect(text.locator('img.oo-pdf-text-snapshot')).toHaveCount(0);
  await expect(page.locator(`.oo-pdf-text-cover[data-source-id="${sourceId}"]`)).toHaveCount(0);
  await expect(page.locator('img[data-native-text-reflow-preview="true"]')).toHaveCount(0);
  await expect(text).toContainText('Exact native reflow is shown after release');
  expect(await text.evaluate(node => getComputedStyle(node).fontSize)).toBe(beforeFontPixels);
  expect(await canvasPixels(page), 'holding the resize must not alter or scale native page pixels').toBe(beforeCanvas);
  expect(await revision(page)).toBe(beforeRevision);

  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeRevision + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  const effect = await page.evaluate(() => (window as any).__fernworkPdfSession?.transactionLog
    ?.flatMap((entry: any) => entry.effects || [])
    .findLast((entry: any) => entry.action === 'text-block.replace'));
  expect(effect?.afterBinding?.descriptor?.textFrame).toBe(true);
  expect(effect?.afterBinding?.descriptor?.fontSize).toBeCloseTo(24, 4);
  expect(effect?.textFrame?.lineCount).toBeGreaterThan(1);

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeRevision + 2);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  const restored = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]');
  await expect(restored).toHaveCount(1);
  await expect(restored).toHaveAttribute('aria-pressed', 'true');
});

test('a promoted standard TextFrame uses exact native reflow on its second cold resize', async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }sessionStorage.clear();localStorage.setItem('oo-cookie-dismissed-v1','1'); });
  // This case tests exact raster admission without higher native paint. The
  // shared text-basic fixture places later text exactly across this frame's
  // wrapped overflow, which correctly requires the separate outline mode.
  const sourceDocument=await PDFDocument.create();
  sourceDocument.addPage([595,842]).drawText('Hello World',{x:60,y:700,size:24,
    font:await sourceDocument.embedFont(StandardFonts.Helvetica)});
  const sourcePath=info.outputPath('isolated-standard-source.pdf');
  writeFileSync(sourcePath,await sourceDocument.save({useObjectStreams:false}));
  await openPdfTools(page,'document');await uploadPdf(page,sourcePath);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status','open');
  await selectAllObjects(page);
  const original=page.locator('.oo-pdf-textbox[data-source-text="Hello World"]');await original.click();
  const firstHandle=original.locator('.oo-pdf-resize.se');const firstBox=await firstHandle.boundingBox();expect(firstBox).not.toBeNull();
  let before=await revision(page);const firstX=firstBox!.x+firstBox!.width/2,firstY=firstBox!.y+firstBox!.height/2;
  await page.mouse.move(firstX,firstY);await page.mouse.down();await page.mouse.move(firstX-80,firstY,{steps:8});await page.mouse.up();await committed(page,before);
  const firstEffect=await page.evaluate(()=>(window as any).__fernworkPdfSession?.transactionLog?.flatMap((entry:any)=>entry.effects||[]).findLast((effect:any)=>effect.action==='text-block.replace'));
  expect(firstEffect?.afterBinding?.descriptor?.textFrame).toBe(true);expect(firstEffect?.afterBinding?.descriptor?.fontSize).toBeCloseTo(24,4);
  const promotedPath=info.outputPath('promoted.pdf');const firstDownload=page.waitForEvent('download');
  await page.getByRole('button',{name:'Save PDF',exact:true}).click();await(await firstDownload).saveAs(promotedPath);execFileSync('qpdf',['--check',promotedPath]);

  const fresh=await page.context().browser()!.newContext({baseURL:test.info().project.use.baseURL,acceptDownloads:true});
  try{
    const cold=await fresh.newPage();await cold.addInitScript(()=>localStorage.setItem('oo-cookie-dismissed-v1','1'));
    await openPdfTools(cold,'document');await uploadPdf(cold,promotedPath);
    await expect(cold.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status','open');
    await selectAllObjects(cold);
    const frame=cold.locator('.oo-pdf-textbox[data-source-text="Hello World"]');await expect(frame).toHaveCount(1);await frame.click();
    await openLayers(cold);
    const details=cold.locator('.oo-pdf-layer-item.is-active .oo-pdf-layer-details');if(!await details.isVisible())await cold.locator('.oo-pdf-layer-item.is-active .oo-pdf-layer-row').click();
    const geometry=details.locator('.oo-pdf-geometry-section');await openDetails(geometry);
    const widthInput=geometry.getByRole('group',{name:'Position and size'}).getByLabel('Width',{exact:true});
    const initialWidth=Number(await widthInput.inputValue());expect(initialWidth).toBeGreaterThan(40);
    const targetWidth=Math.max(32,initialWidth*0.55);
    const frameBox=await frame.boundingBox();const handle=frame.locator('.oo-pdf-resize.se');const handleBox=await handle.boundingBox();
    expect(frameBox).not.toBeNull();expect(handleBox).not.toBeNull();
    const zoom=frameBox!.width/initialWidth;expect(zoom).toBeGreaterThan(0);
    const x=handleBox!.x+handleBox!.width/2,y=handleBox!.y+handleBox!.height/2;before=await revision(cold);
    await cold.mouse.move(x,y);await cold.mouse.down();await cold.mouse.move(x-(initialWidth-targetWidth)*zoom,y,{steps:8});
    const preview=cold.locator('img[data-native-text-reflow-preview="true"]');await expect(preview).toHaveCount(1);
    await expect.poll(async()=>Number(await preview.getAttribute('data-reflow-frame-width'))).toBeCloseTo(targetWidth,1);
    expect(await revision(cold)).toBe(before);
    await cold.screenshot({path:info.outputPath('cold-second-held-reflow.png')});
    await cold.mouse.up();await committed(cold,before);
    expect(Number(await widthInput.inputValue())).toBeCloseTo(targetWidth,1);
    const secondEffect=await cold.evaluate(()=>(window as any).__fernworkPdfSession?.transactionLog?.flatMap((entry:any)=>entry.effects||[]).findLast((effect:any)=>effect.action==='text-block.replace'));
    expect(secondEffect?.afterBinding?.descriptor?.fontSize).toBeCloseTo(24,4);
    const narrowedPath=info.outputPath('cold-second-narrowed.pdf');const narrowedDownload=cold.waitForEvent('download');
    await cold.getByRole('button',{name:'Save PDF',exact:true}).click();await(await narrowedDownload).saveAs(narrowedPath);execFileSync('qpdf',['--check',narrowedPath]);
    const native=JSON.parse(execFileSync(process.execPath,['test/helpers/inspect-target-font-provenance.mjs',narrowedPath,'Hello World'],{encoding:'utf8'}));
    expect(native.matches).toHaveLength(1);
    const target=native.matches[0];expect(String(target.text).replace(/\s+/gu,'')).toBe('HelloWorld');
    expect([target.bounds?.left,target.bounds?.bottom,target.bounds?.right,target.bounds?.top].every(Number.isFinite)).toBe(true);
    expect(target.bounds.right).toBeGreaterThan(target.bounds.left);expect(target.bounds.top).toBeGreaterThan(target.bounds.bottom);
    const painted=target.children.filter((child:any)=>String(child.text||'').length>0);expect(painted.length).toBeGreaterThan(0);
    // Compare the actual exported native baselines. Cold replacement effects do
    // not carry the first-promotion-only textFrame.lineCount diagnostic.
    const baselineNative=JSON.parse(execFileSync(process.execPath,['test/helpers/inspect-target-font-provenance.mjs',promotedPath,'Hello World'],{encoding:'utf8'}));
    expect(baselineNative.matches).toHaveLength(1);
    const lineCount=(children:any[])=>new Set(children.filter(child=>String(child.text||'').trim())
      .map(child=>Number(child.matrix[5]).toFixed(3))).size;
    expect(lineCount(painted),'narrowing must add actual native text baselines without resizing the font')
      .toBeGreaterThan(lineCount(baselineNative.matches[0].children));
    for(const child of painted){
      expect(child.baseFont).toBe('Helvetica');expect(child.fontSize).toBeCloseTo(24,4);
      expect(child.matrix).toHaveLength(6);expect(child.matrix.every(Number.isFinite)).toBe(true);
      expect(child.origin).toHaveLength(2);expect(child.origin.every(Number.isFinite)).toBe(true);
    }
    expect(execFileSync('pdftotext',[narrowedPath,'-'],{encoding:'utf8'}).replace(/\s+/gu,'')).toContain('HelloWorld');
    before=await revision(cold);await cold.getByRole('button',{name:'Undo',exact:true}).click();await committed(cold,before);
    expect(Number(await widthInput.inputValue())).toBeCloseTo(initialWidth,1);
    await expect(frame).toHaveAttribute('aria-pressed','true');
  }finally{await fresh.close();}
});
