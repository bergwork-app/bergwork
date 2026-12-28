import { expect,test,type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chooseInspectorOption, openPdfTools, uploadPdf, validatePdfWithExternalReaders, openLayers, selectAllObjects } from './util';

const TEXT='LEGACY LARGE\nsmall legacy';
const revision=(page:Page)=>page.evaluate(()=>Number((window as any).__fernworkPdfSession?.revision||0));
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');

async function committed(page:Page,before:number){await expect.poll(()=>revision(page),{timeout:30_000}).toBe(before+1);await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);}
async function fixture(path:string){return JSON.parse(execFileSync(process.execPath,['test/helpers/create-legacy-autofit-rich-fixture.mjs',path,'16.5'],{encoding:'utf8'}));}
async function open(page:Page,path:string){
  await page.addInitScript(()=>localStorage.setItem('oo-cookie-dismissed-v1','1'));await openPdfTools(page,'document');await uploadPdf(page,path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status','open');await selectAllObjects(page);
  const frame=page.locator('.oo-pdf-textbox[data-source-text*="small legacy"]');await expect(frame).toHaveCount(1);await frame.click();
  await openLayers(page);
  const row=page.locator('.oo-pdf-layer-item.is-active');if(!await row.locator('.oo-pdf-layer-details').isVisible())await row.locator('.oo-pdf-layer-row').click();return row;
}
async function exported(page:Page,path:string,fontHash:string){
  const pending=page.waitForEvent('download');await page.getByRole('button',{name:'Save PDF',exact:true}).click();await(await pending).saveAs(path);validatePdfWithExternalReaders(path);
  const report=JSON.parse(execFileSync(process.execPath,['test/helpers/inspect-target-font-provenance.mjs',path,TEXT],{encoding:'utf8'}));expect(report.matches).toHaveLength(1);
  const children=report.matches[0].children.filter((child:any)=>String(child.text).trim());expect(report.matches[0].text.replace(/\s+/gu,'')).toBe(TEXT.replace(/\s+/gu,''));
  for(const child of children){expect(child.fontHash).toBe(fontHash);expect(child.matrix.every(Number.isFinite)).toBe(true);}
  const prefix=path.replace(/\.pdf$/u,'');execFileSync('pdftocairo',['-f','1','-l','1','-png','-singlefile','-r','144',path,prefix]);
  return{children,raster:digest(readFileSync(`${prefix}.png`))};
}
const physical=(value:Awaited<ReturnType<typeof exported>>)=>value.children.map((child:any)=>({text:child.text,fontHash:child.fontHash,fontSize:child.fontSize,color:child.color,matrix:child.matrix,origin:child.origin}));
function assertSizes(value:Awaited<ReturnType<typeof exported>>){const sizes=[...new Set(value.children.map((child:any)=>Number(child.fontSize).toFixed(4)))].map(Number).sort((a,b)=>b-a);expect(sizes).toEqual([9,4.5]);}

type Sample={name:string,label:string;role:'button'|'combobox'|'textbox'|'slider';value:string;expected:string;opacity?:boolean};
const samples:Sample[]=[
  {name:'Align right',label:'Align text right',role:'button',value:'right',expected:'true'},
  {name:'Vertical middle',label:'Vertical',role:'combobox',value:'middle',expected:'middle'},
  {name:'Overflow visible',label:'Overflow',role:'combobox',value:'visible',expected:'visible'},
  {name:'Overflow clip',label:'Overflow',role:'combobox',value:'clip',expected:'clip'},
  {name:'Line height 2.0',label:'Line height',role:'textbox',value:'2',expected:'2'},
  {name:'Opacity 0.5',label:'Opacity',role:'slider',value:'0.5',expected:'0.5',opacity:true},
];

for(const sample of samples)test(`legacy AutoFit ${sample.name} materializes without changing physical font sizes`,async({page},info)=>{
  test.setTimeout(180_000);const source=info.outputPath('legacy.pdf'),meta=await fixture(source),row=await open(page,source);expect(await revision(page)).toBe(0);
  const baseline=await exported(page,info.outputPath('baseline.pdf'),meta.fontHash);assertSizes(baseline);
  const control=row.getByRole(sample.role,{name:sample.label,exact:true});const before=await revision(page);
  if(sample.role==='button')await control.click();
  else if(sample.role==='combobox')await chooseInspectorOption(row,sample.label,
    sample.value==='middle'?'Middle':sample.value==='clip'?'Clip frame (keep text)':'Show overflow');
  else{await control.fill(sample.value);if(sample.role==='textbox')await control.press('Enter');else await control.blur();}
  await committed(page,before);if(sample.role==='button')await expect(control).toHaveAttribute('aria-pressed',sample.expected);else if(sample.role==='combobox')await expect(control).toHaveAttribute('data-value',sample.expected);else await expect(control).toHaveValue(sample.expected);await expect(row.getByRole('combobox',{name:'Overflow',exact:true})).toHaveAttribute('data-value',sample.name==='Overflow clip'?'clip':'visible');
  const changed=await exported(page,info.outputPath('changed.pdf'),meta.fontHash);assertSizes(changed);
  if(sample.opacity){for(const child of changed.children)expect(child.color[3]).toBeCloseTo(128,0);for(const child of baseline.children)expect(child.color[3]).toBe(255);}
  else for(let index=0;index<changed.children.length;index+=1)expect(changed.children[index].color).toEqual(baseline.children[index].color);
  if(sample.name==='Align right')expect(changed.children[0].matrix[4]).toBeGreaterThan(baseline.children[0].matrix[4]+1);
  // Only 0.3pt of spare height remains in this deliberately tight legacy
  // frame. Centering must move the ink, not invent a full point of free space.
  if(sample.name==='Vertical middle')expect(changed.children[0].matrix[5]).toBeLessThan(baseline.children[0].matrix[5]-0.01);
  if(sample.name==='Line height 2.0'){const ys=(v:typeof baseline)=>[...new Set(v.children.map((child:any)=>Number(child.origin[1]).toFixed(3)))].map(Number).sort((a,b)=>b-a);expect(ys(changed)[0]-ys(changed).at(-1)!).toBeGreaterThan(ys(baseline)[0]-ys(baseline).at(-1)!);}

  let rev=await revision(page);await page.getByRole('button',{name:'Undo',exact:true}).click();await committed(page,rev);const undone=await exported(page,info.outputPath('undone.pdf'),meta.fontHash);expect(physical(undone)).toEqual(physical(baseline));expect(undone.raster).toBe(baseline.raster);
  rev=await revision(page);await page.getByRole('button',{name:'Redo',exact:true}).click();await committed(page,rev);const redone=await exported(page,info.outputPath('redone.pdf'),meta.fontHash);expect(physical(redone)).toEqual(physical(changed));expect(redone.raster).toBe(changed.raster);
  const fresh=await page.context().browser()!.newContext({baseURL:test.info().project.use.baseURL,acceptDownloads:true});try{const cold=await fresh.newPage(),coldRow=await open(cold,info.outputPath('redone.pdf'));expect(await revision(cold)).toBe(0);const coldControl=coldRow.getByRole(sample.role,{name:sample.label,exact:true});if(sample.role==='button')await expect(coldControl).toHaveAttribute('aria-pressed',sample.expected);else if(sample.role==='combobox')await expect(coldControl).toHaveAttribute('data-value',sample.expected);else await expect(coldControl).toHaveValue(sample.expected);const reopened=await exported(cold,info.outputPath('reopened.pdf'),meta.fontHash);expect(physical(reopened)).toEqual(physical(changed));expect(reopened.raster).toBe(changed.raster);}finally{await fresh.close();}
});
