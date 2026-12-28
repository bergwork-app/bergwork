import { expect, test, type Locator, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { openDetails, openPdfTools, uploadFontThroughPicker, uploadPdf, openLayers, selectAllObjects } from './util';

const TEXT='IMPORTED EMBEDDED RICH TEXT WRAPS NATIVELY';
const FONT=join(process.cwd(),'../../node_modules/@embedpdf/fonts-latin/fonts/NotoSans-Regular.ttf');
const FONT_HASH=createHash('sha256').update(readFileSync(FONT)).digest('hex');
const revision=(page:Page)=>page.evaluate(()=>Number((window as any).__fernworkPdfSession?.revision||0));

async function committed(page:Page,before:number){
  await expect.poll(()=>revision(page),{timeout:30_000}).toBe(before+1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
}

async function open(page:Page,path:string){
  await page.addInitScript(()=>localStorage.setItem('oo-cookie-dismissed-v1','1'));
  await openPdfTools(page,'document');await uploadPdf(page,path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status','open');
  await selectAllObjects(page);
}

async function exportPdf(page:Page,path:string){
  const pending=page.waitForEvent('download');await page.getByRole('button',{name:'Save PDF',exact:true}).click();
  await (await pending).saveAs(path);execFileSync('qpdf',['--check',path]);
}

function physical(path:string){
  const report=JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs',path,TEXT],{encoding:'utf8'}));
  expect(report.matches).toHaveLength(1);
  const children=report.matches[0].children.filter((child:any)=>String(child.text||'').trim());
  expect(children.length).toBeGreaterThan(0);
  expect(children.map((child:any)=>child.text).join('').replace(/\s/gu,'')).toBe(TEXT.replace(/\s/gu,''));
  for(const child of children){
    expect(child.fontSourceHash).toBe(FONT_HASH);expect(child.fontSize).toBeCloseTo(18,4);
    expect(child.color).toEqual([35,86,186,204]);
  }
  return children.map((child:any)=>({text:child.text,fontHash:child.fontHash,fontSize:child.fontSize,
    color:child.color,matrix:child.matrix,origin:child.origin}));
}

async function richProjection(page:Page){
  await openLayers(page);
  const row=page.locator('.oo-pdf-layer-item.is-active');
  await expect(row).toHaveCount(1);
  if(!await row.locator('.oo-pdf-layer-details').isVisible())await row.locator('.oo-pdf-layer-row').click();
  const editor=page.getByRole('textbox',{name:'Rich text',exact:true});await expect(editor).toHaveValue(TEXT);
  await editor.selectText();
  const toolbar=page.getByRole('toolbar',{name:'Character formatting'});
  return {text:await editor.inputValue(),family:await toolbar.getByRole('combobox',{name:'Font',exact:true}).getAttribute('data-value'),
    size:await toolbar.getByLabel('Rich text size',{exact:true}).inputValue(),color:await toolbar.getByLabel('Rich text color',{exact:true}).inputValue(),
    bold:await toolbar.getByRole('button',{name:'Bold',exact:true}).getAttribute('aria-pressed'),
    italic:await toolbar.getByRole('button',{name:'Italic',exact:true}).getAttribute('aria-pressed')};
}

async function selectFrame(page:Page){
  const frame=page.locator(`.oo-pdf-textbox[data-source-text="${TEXT}"]`);
  await expect(frame).toHaveCount(1);
  if(!await frame.evaluate(node=>node.classList.contains('is-selected')))await frame.click();
  await expect(frame).toHaveClass(/is-selected/);
  return frame;
}

async function createColdFixture(page:Page,info:any){
  const source=info.outputPath('source.pdf');const document=await PDFDocument.create();
  document.addPage([520,360]).drawText('SOURCE',{x:64,y:260,size:18,
    font:await document.embedFont(StandardFonts.Helvetica),color:rgb(35/255,86/255,186/255),opacity:0.8});
  writeFileSync(source,await document.save({useObjectStreams:false}));await open(page,source);
  const sourceText=page.locator('.oo-pdf-textbox[data-source-text="SOURCE"]');await sourceText.click();
  await openLayers(page);
  const row=page.locator('.oo-pdf-layer-item.is-active');
  if(!await row.locator('.oo-pdf-layer-details').isVisible())await row.locator('.oo-pdf-layer-row').click();
  await uploadFontThroughPicker(row,FONT);
  let before=await revision(page);const editor=page.getByRole('textbox',{name:'Rich text',exact:true});
  await editor.fill(TEXT);await editor.press('Control+Enter');await committed(page,before);
  const geometry=row.locator('.oo-pdf-geometry-section');
  await openDetails(geometry);
  for(const [label,value] of [['Width','210'],['Height','28']] as const){
    before=await revision(page);const input=geometry.getByRole('group',{name:'Position and size'}).getByLabel(label,{exact:true});
    await input.fill(value);await input.press('Enter');await committed(page,before);
  }
  const cold=info.outputPath('cold-embedded-source.pdf');await exportPdf(page,cold);return cold;
}

test('cold embedded rich frame held resize uses exact native reflow and preserves history',async({page},info)=>{
  test.setTimeout(150_000);const coldSource=await createColdFixture(page,info);
  const fresh=await page.context().browser()!.newContext({baseURL:test.info().project.use.baseURL});
  try{
    const cold=await fresh.newPage();await open(cold,coldSource);const frame=await selectFrame(cold);
    const originalDocument=await richProjection(cold);
    expect(originalDocument).toMatchObject({text:TEXT,size:'18',color:'#2356ba',bold:'false',italic:'false'});
    const baselinePath=info.outputPath('baseline.pdf');await exportPdf(cold,baselinePath);const baseline=physical(baselinePath);
    if(!await frame.evaluate(node=>node.classList.contains('is-selected')))await frame.click();
    const handle=frame.locator('.oo-pdf-resize.se');await expect(handle).toBeVisible();
    const box=await handle.boundingBox();expect(box).not.toBeNull();const before=await revision(cold);
    const x=box!.x+box!.width/2,y=box!.y+box!.height/2;
    await cold.mouse.move(x,y);await cold.mouse.down();await cold.mouse.move(x-120,y,{steps:10});
    const preview=cold.locator('img[data-native-text-reflow-preview="true"][data-reflow-frame-width]');
    await expect(preview).toHaveCount(1);
    await expect.poll(async()=>Number(await preview.getAttribute('data-reflow-frame-width'))).toBeCloseTo(90,1);
    await expect.poll(()=>preview.evaluate(async node=>{
      const image=node as HTMLImageElement;if(!image.complete)await new Promise<void>(resolve=>image.addEventListener('load',()=>resolve(),{once:true}));
      const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
      const context=canvas.getContext('2d')!;context.drawImage(image,0,0);
      const data=context.getImageData(0,0,canvas.width,canvas.height).data;let ink=0,bands=0,previous=false;
      for(let y=0;y<canvas.height;y+=1){let occupied=false;for(let x=0;x<canvas.width;x+=1){
        if(data[(y*canvas.width+x)*4+3]>0){occupied=true;ink+=1;}}
        if(occupied&&!previous)bands+=1;previous=occupied;}
      return {ink,bands};
    })).toMatchObject({ink:expect.any(Number),bands:expect.any(Number)});
    const heldInk=await preview.evaluate(node=>{
      const image=node as HTMLImageElement,canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
      const context=canvas.getContext('2d')!;context.drawImage(image,0,0);const data=context.getImageData(0,0,canvas.width,canvas.height).data;
      let ink=0,bands=0,previous=false;for(let y=0;y<canvas.height;y+=1){let occupied=false;
        for(let x=0;x<canvas.width;x+=1)if(data[(y*canvas.width+x)*4+3]>0){occupied=true;ink+=1;}
        if(occupied&&!previous)bands+=1;previous=occupied;}return {ink,bands};});
    expect(heldInk.ink).toBeGreaterThan(20);expect(heldInk.bands).toBeGreaterThan(1);
    await cold.screenshot({path:info.outputPath('held-embedded-reflow.png')});
    expect(await revision(cold)).toBe(before);await cold.mouse.up();await committed(cold,before);
    expect(await richProjection(cold)).toEqual(originalDocument);
    const changedPath=info.outputPath('changed.pdf');await exportPdf(cold,changedPath);const changed=physical(changedPath);
    expect(new Set(changed.map(glyph=>Math.round(glyph.matrix[5]*1000))).size).toBeGreaterThan(
      new Set(baseline.map(glyph=>Math.round(glyph.matrix[5]*1000))).size);
    const undoBefore=await revision(cold);await cold.getByRole('button',{name:'Undo',exact:true}).click();await committed(cold,undoBefore);
    const undonePath=info.outputPath('undone.pdf');await exportPdf(cold,undonePath);expect(physical(undonePath)).toEqual(baseline);
    // Reopen in its own context: a second tab of the same context restores
    // the still-open draft of `cold` from shared storage, and that draft is
    // correctly read-only there because `cold` owns its writer lease.
    const reopenContext=await page.context().browser()!.newContext({baseURL:test.info().project.use.baseURL});
    try{
      const reopened=await reopenContext.newPage();await open(reopened,changedPath);await selectFrame(reopened);
      expect(await richProjection(reopened)).toEqual(originalDocument);expect(physical(changedPath)).toEqual(changed);
    }finally{await reopenContext.close();}
  }finally{await fresh.close();}
});
