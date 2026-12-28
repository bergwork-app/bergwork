import { expect,test,type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { openPdfTools, uploadPdf, validatePdfWithExternalReaders, openLayers, selectAllObjects } from './util';

const TEXT='LEGACY LARGE\nsmall legacy';
const LARGE_END='LEGACY LARGE'.length;
const SMALL_START=TEXT.indexOf('small legacy');
const compact=(value:string)=>value.replace(/\s+/gu,'');
const revision=(page:Page)=>page.evaluate(()=>Number((window as any).__fernworkPdfSession?.revision||0));

async function waitForCommit(page:Page,before:number){
  await expect.poll(()=>revision(page),{timeout:30_000}).toBe(before+1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
}

async function makeFixture(path:string){
  return JSON.parse(execFileSync(process.execPath,['test/helpers/create-legacy-autofit-rich-fixture.mjs',path,'16.5'],{encoding:'utf8'}));
}

async function openFrame(page:Page,path:string){
  await page.addInitScript(()=>localStorage.setItem('oo-cookie-dismissed-v1','1'));
  await openPdfTools(page,'document');
  await uploadPdf(page,path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status','open');
  await selectAllObjects(page);
  const frame=page.locator('.oo-pdf-textbox[data-source-text*="small legacy"]');
  await expect(frame).toHaveCount(1);
  await frame.click();
  await openLayers(page);
  const active=page.locator('.oo-pdf-layer-item.is-active');
  if(!await active.locator('.oo-pdf-layer-details').isVisible())await active.locator('.oo-pdf-layer-row').click();
  await expect(page.getByRole('textbox',{name:'Rich text',exact:true})).toHaveValue(TEXT);
}

async function selectRange(page:Page,start:number,end:number){
  const editor=page.getByRole('textbox',{name:'Rich text',exact:true});
  await editor.focus();
  await editor.press('Control+Home');
  for(let index=0;index<start;index+=1)await editor.press('ArrowRight');
  for(let index=start;index<end;index+=1)await editor.press('Shift+ArrowRight');
  return editor;
}

async function exportAndInspect(page:Page,path:string,fontHash:string){
  const pending=page.waitForEvent('download');
  await page.getByRole('button',{name:'Save PDF',exact:true}).click();
  await(await pending).saveAs(path);
  validatePdfWithExternalReaders(path);
  const report=JSON.parse(execFileSync(process.execPath,['test/helpers/inspect-target-font-provenance.mjs',path,TEXT],{encoding:'utf8'}));
  expect(report.matches).toHaveLength(1);
  expect(compact(report.matches[0].text)).toBe(compact(TEXT));
  const children=report.matches[0].children.filter((child:any)=>compact(String(child.text)));
  expect(compact(children.map((child:any)=>String(child.text)).join(''))).toBe(compact(TEXT));
  for(const child of children){expect(child.fontHash).toBe(fontHash);expect(child.matrix.every(Number.isFinite)).toBe(true);}
  const prefix=path.replace(/\.pdf$/u,'');
  execFileSync('pdftocairo',['-f','1','-l','1','-png','-singlefile','-r','144',path,prefix]);
  return {children,raster:createHash('sha256').update(readFileSync(`${prefix}.png`)).digest('hex')};
}

function physical(result:Awaited<ReturnType<typeof exportAndInspect>>){
  return result.children.map((child:any)=>({text:child.text,fontHash:child.fontHash,fontSize:child.fontSize,color:child.color,matrix:child.matrix,origin:child.origin}));
}

function assertPaintedRuns(result:Awaited<ReturnType<typeof exportAndInspect>>,largeSize:number,smallSize:number){
  let offset=0;
  let largeCount=0,smallCount=0;
  for(const child of result.children){
    const painted=compact(String(child.text));
    const next=offset+painted.length;
    const expected=next<=compact('LEGACY LARGE').length?largeSize:smallSize;
    expect(Number(child.fontSize)).toBeCloseTo(expected,4);
    const expectedColor=expected===largeSize?'32,72,176,255':'196,43,56,255';
    expect(child.color.join(',')).toBe(expectedColor);
    if(expected===largeSize)largeCount+=painted.length;else smallCount+=painted.length;
    offset=next;
  }
  expect(largeCount).toBe(compact('LEGACY LARGE').length);
  expect(smallCount).toBe(compact('small legacy').length);
}

test('legacy RichText physical size is the editable property and materializes only the selected run',async({page},info)=>{
  test.setTimeout(180_000);
  const source=info.outputPath('legacy-rich-size.pdf');
  const meta=await makeFixture(source);
  await openFrame(page,source);
  expect(await revision(page)).toBe(0);
  const overflow=page.getByRole('combobox',{name:'Overflow',exact:true});
  await expect(overflow).toHaveAttribute('data-value','shrink');
  await overflow.click();
  await expect(page.getByRole('listbox',{name:'Overflow',exact:true})
    .locator('[role="option"][data-value="shrink"]')).toBeDisabled();
  await page.keyboard.press('Escape');
  const baseline=await exportAndInspect(page,info.outputPath('baseline.pdf'),meta.fontHash);
  assertPaintedRuns(baseline,9,4.5);
  expect(await revision(page)).toBe(0);

  await selectRange(page,0,LARGE_END);
  const size=page.getByLabel('Rich text size',{exact:true});
  await expect(size).toHaveValue('9');
  await selectRange(page,SMALL_START,TEXT.length);
  await expect(size).toHaveValue('4.5');
  const editor=await selectRange(page,0,LARGE_END);
  await expect(size).toHaveValue('9');
  const before=await revision(page);
  await size.fill('12');
  await size.press('Enter');
  await editor.press('Control+Enter');
  await waitForCommit(page,before);
  await expect(overflow).toHaveAttribute('data-value','visible');
  await overflow.click();
  await expect(page.getByRole('listbox',{name:'Overflow',exact:true})
    .locator('[role="option"][data-value="shrink"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  const changed=await exportAndInspect(page,info.outputPath('changed.pdf'),meta.fontHash);
  assertPaintedRuns(changed,12,4.5);

  let rev=await revision(page);
  await page.getByRole('button',{name:'Undo',exact:true}).click();
  await waitForCommit(page,rev);
  await expect(overflow).toHaveAttribute('data-value','shrink');
  const undone=await exportAndInspect(page,info.outputPath('undone.pdf'),meta.fontHash);
  expect(physical(undone)).toEqual(physical(baseline));
  expect(undone.raster).toBe(baseline.raster);

  rev=await revision(page);
  await page.getByRole('button',{name:'Redo',exact:true}).click();
  await waitForCommit(page,rev);
  await expect(overflow).toHaveAttribute('data-value','visible');
  const redone=await exportAndInspect(page,info.outputPath('redone.pdf'),meta.fontHash);
  expect(physical(redone)).toEqual(physical(changed));
  expect(redone.raster).toBe(changed.raster);

  const fresh=await page.context().browser()!.newContext({baseURL:test.info().project.use.baseURL,acceptDownloads:true});
  try{
    const cold=await fresh.newPage();
    await openFrame(cold,info.outputPath('redone.pdf'));
    expect(await revision(cold)).toBe(0);
    await expect(cold.getByRole('combobox',{name:'Overflow',exact:true})).toHaveAttribute('data-value','visible');
    await selectRange(cold,0,LARGE_END);
    await expect(cold.getByLabel('Rich text size',{exact:true})).toHaveValue('12');
    await selectRange(cold,SMALL_START,TEXT.length);
    await expect(cold.getByLabel('Rich text size',{exact:true})).toHaveValue('4.5');
    const reopened=await exportAndInspect(cold,info.outputPath('reopened.pdf'),meta.fontHash);
    expect(physical(reopened)).toEqual(physical(changed));
    expect(reopened.raster).toBe(changed.raster);
  }finally{await fresh.close();}
});
