import {expect,test} from '@playwright/test';
import {readFile} from 'node:fs/promises';
const entry=process.env.FW_GAMES_PATH||'/tools/games.html';
const assetRoot=new URL('./',new URL(entry.endsWith('/')||/\.html$/.test(entry)?entry:entry+'/', 'http://fixture.test')).pathname;
const fixture=JSON.parse(await readFile(new URL('../fixtures/rangers-live-presentation.json',import.meta.url),'utf8'));
test.use({video:'off',launchOptions:{args:['--ozone-platform=headless','--enable-gpu','--ignore-gpu-blocklist','--use-angle=gl']}});
test('Rangers match live projected role sizes through the actual GPU crowd',async({page})=>{
 test.setTimeout(120000);const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 const importMap=JSON.stringify({imports:{three:assetRoot+'vendor/three-0.170.0/three.module.min.js'}});
 await page.route('**/__rangers-size',r=>r.fulfill({contentType:'text/html',body:`<script type="importmap">${importMap}</script><canvas id="scene"></canvas>`}));await page.goto('/__rangers-size');
 const rows=await page.evaluate(async assets=>{
  const paths={three:'three',renderer:assets+'js/games/fern-rangers-3d.js',game:assets+'js/games/fern-rangers.js',levels:assets+'js/games/fern-rangers-levels.js',formation:assets+'js/games/fern-rangers-formation.js'};
  const T=await import(paths.three),{create}=await import(paths.renderer),{FernRangersSession,ENEMY}=await import(paths.game),{LEVELS}=await import(paths.levels);
  const formation=await import(paths.formation);
  const types=['zorbling','zipper','klonk','shield','spitter','blorb','buzz'];
  const s=new FernRangersSession(0,{level:{...LEVELS[0],events:types.map(kind=>({t:'wave',d:20,kind,n:1,x0:0,x1:0}))}}),r=create(document.querySelector('#scene'));r.resize(430,800,1);if(r.prepare)await r.prepare(s);
  const enemyId={zorbling:'KLONK',zipper:'DARTER',klonk:'KLONKBOT',shield:'SHIELD_KLONK',spitter:'SQUIRTER',blorb:'HULK',buzz:'BUZZ_DRONE'},troopId=formation.troopId;
  type Variant={kind:'friend'|'enemy';id:string;i:number;type:string};
  const variants:Variant[]=[...[0,1,2,3,17].map(i=>({kind:'friend' as const,id:troopId(i),i,type:''})),...types.map(type=>({kind:'enemy' as const,id:type,type,i:-1}))];
  const results:Array<Variant & {time:number;width:number;height:number;bounds:{minX:number;maxX:number;minY:number;maxY:number;width:number;height:number;pixels:number}}>=[];
  for(const [width,height]of[[430,800],[1280,720]]){
   r.resize(width,height,1);const camera=new T.PerspectiveCamera(50,width/height,.1,500);camera.position.set(0,4.1,6.4);camera.lookAt(0,.8,-7);camera.updateMatrixWorld(true);const target=new T.WebGLRenderTarget(width,height);const pixels=new Uint8Array(width*height*4);
   for(const v of variants)for(const time of[0,Math.PI/22,Math.PI/11]){
    let roots:any[]=[];
    r.art.begin();if(v.kind==='friend'){r.art.troop(v.i,0,0,time,{size:formation.troopScale(troopId(v.i)),speed:6});roots=[r.art.batches.get(troopId(v.i)+':lo').root];}else{r.art.machine(v.type,0,-12,time,{near:true,phase:time*ENEMY[v.type].speed*3,speed:ENEMY[v.type].speed,active:true});roots=[r.art.batches.get(enemyId[v.type]+':lo').root];}r.art.end();
    const belongs=o=>roots.some(root=>{for(let p=o;p;p=p.parent)if(p===root)return true;for(let p=root;p;p=p.parent)if(p===o)return true;return false;});
    r.scene.traverse(o=>{o.visible=o===r.scene||o.isLight||belongs(o);});r.scene.background=null;r.scene.fog=null;r.renderer.setClearColor(0,0);r.renderer.setRenderTarget(target);r.renderer.clear();r.renderer.render(r.scene,camera);r.renderer.readRenderTargetPixels(target,0,0,width,height,pixels);
    let minX=width,maxX=-1,minY=height,maxY=-1,count=0;for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(pixels[(y*width+x)*4+3]>0){minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);count++;}
    const row={...v,time,width,height,bounds:{minX,maxX,minY,maxY,width:maxX-minX+1,height:maxY-minY+1,pixels:count}};
    results.push(row);
   }target.dispose();
  }r.renderer.setRenderTarget(null);r.dispose();return results;
 },assetRoot);
 expect(errors).toEqual([]);
 for(const width of[430,1280])for(const i of[0,1,2,3,17]){
  const actual=rows.filter(r=>r.width===width&&r.i===i),reference=fixture.silhouettes.filter(r=>r.width===width&&r.i===i);
  const mean=a=>a.reduce((sum,r)=>sum+(r.pixelHeight??r.bounds.height),0)/a.length;
  expect(Math.abs(mean(actual)/mean(reference)-1),`role ${i}, viewport ${width}`).toBeLessThan(.05);
  actual.forEach((r,j)=>expect(Math.abs(r.bounds.height/reference[j].pixelHeight-1)).toBeLessThan(.05));
 }
 for(const r of rows.filter(r=>r.kind==='enemy'&&r.time===0)){
  const ref=fixture.silhouettes.find(x=>x.id===r.id&&x.width===r.width&&x.time===0);
  expect(Math.abs(r.bounds.height/ref.pixelHeight-1),`${r.id}/${r.width}`).toBeLessThan(.06);
 }
});
