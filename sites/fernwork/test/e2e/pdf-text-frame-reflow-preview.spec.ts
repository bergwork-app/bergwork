import { expect, test, type Locator, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { openDetails, openPdfTools, uploadPdf, openLayers, selectAllObjects } from './util';

const TEXT = 'ALPHA BAND ONE\nALPHA BAND TWO\nALPHA BAND THREE';
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

async function makeFixture(path: string) {
  const result = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/create-rich-overflow-drag-fixture.mjs', path, 'visible'], { encoding:'utf8' }));
  expect(result).toMatchObject({ text:TEXT, overflow:'visible', upperPaint:false });
}

async function openFixture(page: Page, path: string) {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document'); await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const frame = page.locator('.oo-pdf-textbox[data-source-text*="ALPHA BAND THREE"]');
  await expect(frame).toHaveCount(1); await frame.click();
  return frame;
}

async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout:30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
}

async function frameDimension(page: Page, label: 'Width'|'Height') {
  await openLayers(page);
  const details=page.locator('.oo-pdf-layer-item.is-active .oo-pdf-layer-details');
  if (!await details.isVisible()) await page.locator('.oo-pdf-layer-item.is-active .oo-pdf-layer-row').click();
  const geometry=details.locator('.oo-pdf-geometry-section');await openDetails(geometry);
  return Number(await geometry.getByRole('group',{name:'Position and size'}).getByLabel(label,{exact:true}).inputValue());
}

async function exportNative(page: Page, path: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name:'Save PDF',exact:true }).click();
  await (await download).saveAs(path); execFileSync('qpdf', ['--check', path]);
  const rasterPrefix = path.replace(/\.pdf$/u, '');
  execFileSync('pdftocairo', ['-f','1','-l','1','-png','-singlefile','-r','144',path,rasterPrefix]);
  const native = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-base14-rich-text.mjs', path, TEXT], { encoding:'utf8' }));
  expect(native.text).toBe(TEXT);
  for (const glyph of native.glyphs) {
    expect(glyph.baseFont).toBe('Helvetica'); expect(glyph.fontSize).toBeCloseTo(24, 4);
    expect(glyph.color).toEqual([32,72,176,102]);
  }
  return { native, rasterHash:hash(`${rasterPrefix}.png`) };
}

const glyphState = (result: Awaited<ReturnType<typeof exportNative>>) => result.native.glyphs.map((glyph: any) => ({
  text:glyph.text, baseFont:glyph.baseFont, fontSize:glyph.fontSize, color:glyph.color,
  origin:glyph.origin, matrix:glyph.matrix,
}));

async function alphaBands(image: Locator, rotation: number) {
  return image.evaluate(async (node, angle) => {
    const img = node as HTMLImageElement;
    if (!img.complete) await new Promise<void>(resolve => img.addEventListener('load', () => resolve(), { once:true }));
    const canvas = document.createElement('canvas'); canvas.width=img.naturalWidth; canvas.height=img.naturalHeight;
    const context=canvas.getContext('2d')!; context.drawImage(img,0,0);
    const pixels=context.getImageData(0,0,canvas.width,canvas.height).data;
    const occupied=new Set<number>(); let maxAlpha=0;
    for(let y=0;y<canvas.height;y+=1)for(let x=0;x<canvas.width;x+=1){
      const alpha=pixels[(y*canvas.width+x)*4+3]; if(alpha)occupied.add(angle===90||angle===270?x:y); maxAlpha=Math.max(maxAlpha,alpha);
    }
    let bands=0,previous=-2; for(const line of [...occupied].sort((a,b)=>a-b)){if(line>previous+1)bands+=1;previous=line;}
    return { bands,maxAlpha };
  }, rotation);
}

const narrowDelta = (rotation: number) => rotation === 0 ? { x:-120,y:0 } : rotation === 90 ? { x:0,y:-120 } :
  rotation === 180 ? { x:120,y:0 } : { x:0,y:120 };

async function resizeGeometry(frame: Locator) {
  const frameBox=await frame.boundingBox();expect(frameBox).not.toBeNull();
  const handles:Array<{x:number;y:number;width:number;height:number}>=[];
  for(const name of ['nw','ne','se','sw']){const box=await frame.locator(`.oo-pdf-resize.${name}`).boundingBox();expect(box).not.toBeNull();handles.push(box!);}
  return { frame:frameBox!,handles };
}

function expectSameResizeGeometry(actual: Awaited<ReturnType<typeof resizeGeometry>>, expected: Awaited<ReturnType<typeof resizeGeometry>>) {
  for(const key of ['x','y','width','height'] as const)expect(actual.frame[key]).toBeCloseTo(expected.frame[key],2);
  actual.handles.forEach((box,index)=>{for(const key of ['x','y','width','height'] as const)expect(box[key]).toBeCloseTo(expected.handles[index][key],2);});
}

async function holdNarrowResize(page: Page, frame: Locator, rotation: number) {
  const handle=frame.locator('.oo-pdf-resize.se'); await expect(handle).toBeVisible();
  const box=await handle.boundingBox(); expect(box).not.toBeNull(); const delta=narrowDelta(rotation);
  const x=box!.x+box!.width/2,y=box!.y+box!.height/2;
  await page.mouse.move(x,y); await page.mouse.down(); await page.mouse.move(x+delta.x,y+delta.y,{steps:8});
  const preview=page.locator('img[data-native-text-reflow-preview="true"]'); await expect(preview).toHaveCount(1);
  // A completed intermediate layout remains visible while the coalesced final
  // request catches up. Inspect wrapping only after the native preview echoes
  // the final local frame width requested by this gesture.
  await expect.poll(async()=>Number(await preview.getAttribute('data-reflow-frame-width'))).toBeCloseTo(140,1);
  await expect.poll(async()=>(await alphaBands(preview,rotation)).bands).toBeGreaterThan(3);
  const ink=await alphaBands(preview,rotation);
  expect(ink.maxAlpha).toBeGreaterThan(0); expect(ink.maxAlpha).toBeLessThanOrEqual(102);
  const heldFrame=await frame.boundingBox(),heldHandle=await handle.boundingBox();
  expect(heldFrame).not.toBeNull();expect(heldHandle).not.toBeNull();
  const displayedLocalWidth=rotation===90||rotation===270?heldFrame!.height:heldFrame!.width;
  expect(displayedLocalWidth).toBeCloseTo(140,1);
  expect(heldHandle!.x+heldHandle!.width/2).toBeCloseTo(x+delta.x,1);
  expect(heldHandle!.y+heldHandle!.height/2).toBeCloseTo(y+delta.y,1);
  return preview;
}

for(const rotation of [0,90,180,270]) test(`held native text-frame reflow preview remains exact at page rotation ${rotation}`,async({page},info)=>{
  test.setTimeout(120_000); const fixture=info.outputPath('source.pdf'); await makeFixture(fixture);
  const frame=await openFixture(page,fixture);
  for(let angle=0;angle<rotation;angle+=90){const before=await revision(page);await page.getByRole('button',{name:'Rotate page right',exact:true}).click();await committed(page,before);}
  const baseline=await exportNative(page,info.outputPath('before.pdf'));
  // Page rotation intentionally clears selection. Explicitly target the same
  // unique verified frame after rotation/export before requiring its handles.
  if(!await frame.evaluate(node=>node.classList.contains('is-selected')))await frame.click();
  await expect(frame).toHaveClass(/is-selected/);
  expect(await frameDimension(page,'Width')).toBeCloseTo(260,1);
  expect(await frameDimension(page,'Height')).toBeCloseTo(24,1);
  const logicalBefore=await frame.boundingBox();expect(logicalBefore).not.toBeNull();const before=await revision(page);
  await holdNarrowResize(page,frame,rotation); expect(await revision(page)).toBe(before);
  await page.screenshot({path:info.outputPath(`held-reflow-${rotation}.png`)});
  await page.mouse.up();await committed(page,before);
  const logicalAfter=await frame.boundingBox();expect(logicalAfter).not.toBeNull();
  // PDF-D1: let go, the frame is as high as the lines the preview showed.
  expect(await frameDimension(page,'Width')).toBeLessThan(260);expect(await frameDimension(page,'Height')).toBeGreaterThan(24*3);
  const changed=await exportNative(page,info.outputPath('changed.pdf'));expect(changed.native.text).toBe(TEXT);
  const undoBefore=await revision(page);await page.getByRole('button',{name:'Undo',exact:true}).click();await committed(page,undoBefore);
  const restored=await exportNative(page,info.outputPath('undone.pdf'));
  expect(glyphState(restored)).toEqual(glyphState(baseline));expect(restored.rasterHash).toBe(baseline.rasterHash);
  const fresh=await page.context().browser()!.newContext({baseURL:test.info().project.use.baseURL});
  try{const cold=await fresh.newPage();const coldFrame=await openFixture(cold,info.outputPath('changed.pdf'));await expect(coldFrame).toHaveAttribute('data-source-text',TEXT);}
  finally{await fresh.close();}
});

test('held real reflow response commits after pointer-up once and cancellation cannot commit later',async({page},info)=>{
  test.setTimeout(120_000);
  await page.addInitScript(()=>{
    const nativeAdd=Worker.prototype.addEventListener,nativePost=Worker.prototype.postMessage;
    const ids=new Set<string>();(window as any).__heldReflowResponses=[];(window as any).__deliveredReflowResponses=0;(window as any).__reflowApplyRequests=0;
    Worker.prototype.postMessage=function(this:Worker,message:any,transfer?:Transferable[]){
      if(message?.type==='renderTextFrameReflowPreview')ids.add(message.requestId);
      if(message?.type==='applyTransaction')(window as any).__reflowApplyRequests+=1;
      return (nativePost as any).call(this,message,transfer||[]);
    } as typeof Worker.prototype.postMessage;
    Worker.prototype.addEventListener=function(this:Worker,type:string,listener:EventListenerOrEventListenerObject,options?:boolean|AddEventListenerOptions){
      if(type!=='message')return nativeAdd.call(this,type,listener,options);
      const wrapped:EventListener=raw=>{const event=raw as MessageEvent;if(ids.delete(event.data?.requestId)){
        (window as any).__heldReflowResponses.push(()=>{
          (window as any).__deliveredReflowResponses+=1;
          return typeof listener==='function'?listener.call(this,event):listener.handleEvent(event);
        });
      }else typeof listener==='function'?listener.call(this,event):listener.handleEvent(event);};
      return nativeAdd.call(this,type,wrapped,options);
    } as typeof Worker.prototype.addEventListener;
  });
  const fixture=info.outputPath('source.pdf');await makeFixture(fixture);const frame=await openFixture(page,fixture);
  let before=await revision(page);const handle=frame.locator('.oo-pdf-resize.se');const box=await handle.boundingBox();expect(box).not.toBeNull();
  await page.mouse.move(box!.x+box!.width/2,box!.y+box!.height/2);await page.mouse.down();await page.mouse.move(box!.x+box!.width/2-120,box!.y+box!.height/2,{steps:5});
  await expect.poll(()=>page.evaluate(()=>(window as any).__heldReflowResponses.length)).toBeGreaterThan(0);
  await page.mouse.up();await committed(page,before);
  const committedRevision=await revision(page),appliesAfterCommit=await page.evaluate(()=>Number((window as any).__reflowApplyRequests));
  const deliveredBefore=await page.evaluate(()=>Number((window as any).__deliveredReflowResponses));
  await page.evaluate(()=>(window as any).__heldReflowResponses.shift()());
  await expect.poll(()=>page.evaluate(()=>Number((window as any).__deliveredReflowResponses))).toBe(deliveredBefore+1);
  await expect(page.locator('img[data-native-text-reflow-preview="true"]')).toHaveCount(0);
  expect(await revision(page)).toBe(committedRevision);
  expect(await page.evaluate(()=>Number((window as any).__reflowApplyRequests))).toBe(appliesAfterCommit);
  before=await revision(page);const beforeCancelGeometry=await resizeGeometry(frame);const next=await handle.boundingBox();expect(next).not.toBeNull();
  await page.mouse.move(next!.x+next!.width/2,next!.y+next!.height/2);await page.mouse.down();await page.mouse.move(next!.x+next!.width/2-40,next!.y+next!.height/2,{steps:5});
  await expect.poll(()=>page.evaluate(()=>(window as any).__heldReflowResponses.length)).toBeGreaterThan(0);
  const visibleDraftGeometry=await resizeGeometry(frame);
  expect(visibleDraftGeometry.frame.width).not.toBeCloseTo(beforeCancelGeometry.frame.width,1);
  const applies=await page.evaluate(()=>Number((window as any).__reflowApplyRequests));await page.keyboard.press('Escape');await page.mouse.up();
  await page.evaluate(()=>(window as any).__heldReflowResponses.shift()());
  await expect.poll(()=>page.locator('img[data-native-text-reflow-preview="true"]').count()).toBe(0);
  // Escape also clears selection. First prove the cancelled object's geometry
  // is restored while unselected, then reselect to inspect all corner handles.
  const cancelledFrame=await frame.boundingBox();expect(cancelledFrame).not.toBeNull();
  for(const key of ['x','y','width','height'] as const)
    expect(cancelledFrame![key]).toBeCloseTo(beforeCancelGeometry.frame[key],1);
  if(!await frame.evaluate(node=>node.classList.contains('is-selected')))await frame.click();
  expectSameResizeGeometry(await resizeGeometry(frame),beforeCancelGeometry);
  expect(await revision(page)).toBe(before);expect(await page.evaluate(()=>Number((window as any).__reflowApplyRequests))).toBe(applies);
});
