import { expect, test } from '@playwright/test';
test.use({video:'off',launchOptions:{args:process.env.FW_GPU_TESTS==='1'?['--ozone-platform=headless','--enable-gpu','--ignore-gpu-blocklist','--use-angle=gl']:['--ozone-platform=headless','--use-angle=swiftshader','--enable-unsafe-swiftshader']}});

test('arena renderer leaves combat state unchanged through shots, evolution and liberation',async({page})=>{
  test.setTimeout(240000);
  await page.route('**/__arena-mechanics',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><canvas></canvas><script type="importmap">{"imports":{"three":"/tools/vendor/three-0.170.0/three.module.min.js"}}</script>'}));
  await page.goto('/__arena-mechanics');
  const result=await page.evaluate(async()=>{
    const gp='/tools/js/games/momo.js',rp='/tools/js/games/momo-3d.js';
    const {MomoSession}=await import(gp),{create}=await import(rp);
    const canvas=document.querySelector('canvas'),view=create(canvas);view.resize(480,640,1);
    const scalars=['t','time','x','y','vx','vy','face','hp','maxHp','iframes','level','xp','need','pending','kit','kitLeft','kills','score','spawned','elitesKilled','elitesSpawned','spawnAcc','swarmT','eliteT','lavaT','bossDue','droneAngle','stage','model','damageScale','fossil','offerIndex','choice','weapons','passives','gen','storms','ice','onIce','inStorm'];
    const pools=['en','shots','gems','foeShots','haz','mines','bolts'];
    const state=(s:any)=>JSON.stringify({...Object.fromEntries(scalars.map(k=>[k,s[k]])),...Object.fromEntries(pools.map(k=>[k,s[k].items.slice(0,s[k].n)]))});
    let checked=0;const errors:string[]=[];
    const compare=(a:any,b:any,at:string)=>{checked++;if(state(a)!==state(b))errors.push(at);};
    try{for(const starter of ['glimmo','mossel','plashling']){
      const a=new MomoSession(24,{starter}),b=new MomoSession(24,{starter});
      for(const s of[a,b]){s.kit=0;s.director=()=>{};s.x=s.y=0;const enemy=s.spawnEnemy('blorb',3,0,false);enemy.spawnIn=0;enemy.hp=1000;s.spawnEnemy('spitter',-4,0,false).spawnIn=0;s.buildGrid();}
      await view.prepare(a);compare(a,b,`${starter}:prepare`);
      for(let k=0;k<90;k++){
        for(const s of[a,b]){s.setMove(Math.cos(k*.04),Math.sin(k*.04));if(k===20){s.level=5;s.evolve();}if(k===40){s.level=10;s.evolve();}if(k===60)s.kill(s.en.items[0]);s.update(1/60);}
        view.render(a,{reduced:true,dark:false});compare(a,b,`${starter}:${k}`);
      }
    }}finally{view.dispose();}
    return{checked,errors};
  });
  expect(result.checked).toBe(273);expect(result.errors).toEqual([]);
});
