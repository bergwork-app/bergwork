import{test,expect}from'@playwright/test';
import{writeFile}from'node:fs/promises';
test.use({launchOptions:{args:['--ozone-platform=headless','--use-angle=swiftshader','--enable-unsafe-swiftshader']}});
test('Rangers retry retains one region, reports actual stages and safely resets aborted/bonus sessions',async({page})=>{
 test.setTimeout(180000);const errors:string[]=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.route('**/__rangers-lifecycle',route=>route.fulfill({contentType:'text/html',body:'<canvas id="screen"></canvas><script type="importmap">{"imports":{"three":"/tools/vendor/three-0.170.0/three.module.min.js"}}</script>'}));await page.goto('/__rangers-lifecycle');
 const result=await page.evaluate(async()=>{
  const renderPath='/tools/js/games/fern-rangers-3d.js',gamePath='/tools/js/games/fern-rangers.js',cachePath='/tools/games-assets/fernworld/runtime/loading-cache.js';
  const{create}=await import(renderPath),{fernRangers}=await import(gamePath),{loadingCacheStats}=await import(cachePath),r=create(document.querySelector('#screen'));r.resize(430,800,1);
  const rows:any[]=[];const run=async(index:number)=>{const events:any[]=[],s=fernRangers.create(index,{sound:{play(){}}}),start=performance.now();await r.prepare(s,{onProgress:e=>events.push(e)});rows.push({index,ms:performance.now()-start,metrics:r.prepareMetrics,events:events.map(({phase,stage,id,done,cacheHit,loaded,total})=>({phase,stage,id,done,cacheHit,loaded,total}))});return s;};
  const first=await run(10),art=r.art,native=r.native,backdrop=r.pano.scene,boss=r.bossActor;
  r.native.escapeFor=first.boss;r.native.lastTurret=true;r.native.escapePod.scene.visible=true;r.bullets.count=3;boss.pose('Hit',.1);boss.scene.visible=true;
  await run(10);const warm={sameArt:r.art===art,sameNative:r.native===native,sameBackdrop:r.pano.scene===backdrop,bakes:rows[1].events.filter(e=>e.phase==='bake').length,parses:rows[1].events.filter(e=>e.phase==='parse').length,compile:r.prepareMetrics.compiled,escape:r.native.escapeFor,lastTurret:r.native.lastTurret,escapeVisible:r.native.escapePod.scene.visible,bullets:r.bullets.count,bossVisible:boss.scene.visible,bossState:boss.current};
  await run(9);const sameRegion=r.art===art;await run(22);const disposedPrevious=art.library.disposed,current=r.art;
  await run(50);const bonus=r.bonus,modeA=!r.campaignScene.visible&&bonus.scene.visible;await run(51);const bonusWarm=r.bonus===bonus&&r.bonus.prepareMetrics.reused&&rows.at(-1).events.filter(e=>e.phase==='bake').length===0;
  r.resize(600,800,1);await run(22);const modeB=r.art===current&&r.campaignScene.visible&&!bonus.scene.visible&&r.campaignCamera.aspect===.75;
  const cachedBytes=loadingCacheStats().byteEntries,controller=new AbortController();let aborted=false;
  try{await r.prepare(fernRangers.create(33,{sound:{play(){}}}),{signal:controller.signal,onProgress:e=>{if(e.phase==='bake'&&!e.done)controller.abort();}});}catch(e){aborted=e instanceof Error&&e.name==='AbortError';}
  const clean=r.prepared===null&&r.art===null,bytesRemain=loadingCacheStats().byteEntries>=cachedBytes;
  await run(33);const recovered=r.prepared?.themeName==='ember'&&r.regionKey==='ember';
  await run(33);const bounded={batches:r.art.batches.size,actors:r.art.actors.length,labels:r.native.labels.length,fx:r.native.fx.length};r.dispose();return{rows,warm,sameRegion,disposedPrevious,modeA,bonusWarm,modeB,aborted,clean,bytesRemain,recovered,bounded};
 });
 expect(result.warm.sameArt&&result.warm.sameNative&&result.warm.sameBackdrop).toBe(true);expect(result.warm.bakes).toBe(0);expect(result.warm.parses).toBe(0);expect(result.warm.compile).toBe(0);expect(result.warm.escape).toBeNull();expect(result.warm.lastTurret).toBe(false);expect(result.warm.escapeVisible).toBe(false);expect(result.warm.bullets).toBe(0);expect(result.warm.bossVisible).toBe(false);expect(result.warm.bossState).toBeNull();
 expect(result.rows[0].events.some(e=>e.phase==='download')).toBe(true);expect(result.rows[0].events.some(e=>e.phase==='parse')).toBe(true);expect(result.rows[0].events.some(e=>e.phase==='bake')).toBe(true);expect(result.rows[0].events.some(e=>e.phase==='compile')).toBe(true);
 expect(result.sameRegion&&result.disposedPrevious&&result.modeA&&result.bonusWarm&&result.modeB&&result.aborted&&result.clean&&result.bytesRemain&&result.recovered).toBe(true);expect(result.bounded.labels).toBe(40);expect(result.bounded.fx).toBe(12);expect(result.bounded.batches).toBeLessThan(48);expect(result.bounded.actors).toBeLessThanOrEqual(2);expect(errors).toEqual([]);
 const artifact=test.info().outputPath('rangers-lifecycle.json');await writeFile(artifact,JSON.stringify(result,null,2));await test.info().attach('rangers-lifecycle.json',{path:artifact,contentType:'application/json'});
});
