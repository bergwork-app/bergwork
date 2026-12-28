import { expect, test } from '@playwright/test';
test.use({video:'off',launchOptions:{args:process.env.FW_GPU_TESTS==='1'?['--ozone-platform=headless','--enable-gpu','--ignore-gpu-blocklist','--use-angle=gl']:['--ozone-platform=headless','--use-angle=swiftshader','--enable-unsafe-swiftshader']}});

test('tower renderer preserves physical state and board-space clicks on desktop and phone',async({page})=>{
  test.setTimeout(240000);
  await page.route('**/__tower-mechanics',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><canvas></canvas><script type="importmap">{"imports":{"three":"/tools/vendor/three-0.170.0/three.module.min.js"}}</script>'}));
  await page.goto('/__tower-mechanics');
  const result=await page.evaluate(async()=>{
    const gp='/tools/js/games/pips-tower.js',rp='/tools/js/games/pips-tower-3d.js';
    const{PipsTowerSession}=await import(gp),{create}=await import(rp),v=create(document.querySelector('canvas'));
    const fields=['t','pending','calm','idle','result','collected','melted','eaten','pulled','parts','hero','enemies','rocks','pins','levers','plates','doors','gates','ice','breakables','portals'];
    const state=(s:any)=>JSON.stringify(Object.fromEntries(fields.map(k=>[k,s[k]])));
    let checked=0,clicks=0;const errors:string[]=[];
    const compare=(a:any,b:any,at:string)=>{checked++;if(state(a)!==state(b))errors.push(at);};
    try{for(const level of[0,21,32,43]){
      const a=new PipsTowerSession(level,{}),b=new PipsTowerSession(level,{});v.resize(720,900,1);await v.prepare(a);compare(a,b,`${level}:prepare`);
      for(const [w,h]of[[720,900],[390,844]]){
        v.resize(w,h,1);const layout=v.layoutFor();
        for(const c of a.controls){
          const bx=c.kind==='pin'?c.bx+c.dx*10:c.at[0],by=c.kind==='pin'?c.by+c.dy*10:c.at[1];
          const wanted=a.pinAt(bx,by,layout.s<1?26/layout.s:26);
          if(wanted<0)continue;
          const probe=new PipsTowerSession(level,{});probe.layout=layout;probe.pointer('down',layout.ox+bx*layout.s,layout.oy+by*layout.s);
          if(probe.controls[wanted].state!=='pulling')errors.push(`${level}:${w}:click:${wanted}`);clicks++;
        }
      }
      for(let k=0;k<120;k++){
        if(k===5){const first=a.L.solution[0],pin=Array.isArray(first)?first[0]:first;a.pull(pin);b.pull(pin);}
        a.update(1/60);b.update(1/60);v.render(a,{reduced:true,dark:false});compare(a,b,`${level}:${k}`);
      }
    }}finally{v.dispose();}return{checked,clicks,errors};
  });
  expect(result.checked).toBe(484);expect(result.clicks).toBeGreaterThan(20);expect(result.errors).toEqual([]);
});
