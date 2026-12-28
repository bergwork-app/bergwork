import {expect,test} from '@playwright/test';
test.use({launchOptions:{args:['--ozone-platform=headless','--use-angle=swiftshader','--enable-unsafe-swiftshader']}});

test('all nine Fernling forms keep their moving paw cycle when automatic aim reverses',async({page})=>{
 test.setTimeout(180000);const errors:string[]=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.route('**/__momo-motion-probe',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><canvas id="screen"></canvas><script type="importmap">{"imports":{"three":"/tools/vendor/three-0.170.0/three.module.min.js"}}</script>'}));
 await page.goto('/__momo-motion-probe');
 const evidence=await page.evaluate(async()=>{
  const gamePath='/tools/js/games/momo.js',renderPath='/tools/js/games/momo-3d.js',canonPath='/tools/js/games/fernling-canon.js';
  const {MomoSession}=await import(gamePath),{create}=await import(renderPath),{STARTERS}=await import(canonPath);
  const v=create(document.querySelector('canvas'));v.resize(600,700,1);const forms:{model:string;turn:number;phaseDelta:number;walkWeight:number;finite:boolean;keeper:boolean}[]=[];
  try{for(const starter of ['glimmo','mossel','plashling']){
   const s=new MomoSession(0,{starter});s.kit=0;s.director=()=>{};s.weapons[0].t=100;s.setMove(1,0);await v.prepare(s);
   for(let stage=0;stage<3;stage++){
    s.stage=stage;s.model=STARTERS[starter].models[stage];for(let k=0;k<20;k++){s.update(1/60);v.render(s,{reduced:true});}
    const a=v.players[stage],walk=a.actions.get('Locomotion'),heading=a.root.rotation.y,phase=walk.time;
    s.cast(s.weapons[0],s.x-3,s.y);s.time+=1/60;v.render(s,{reduced:true});let finite=true;v.scene.traverse((o:any)=>{if(!o.matrixWorld.elements.every(Number.isFinite))finite=false;});
    forms.push({model:s.model,turn:Math.abs(a.root.rotation.y-heading),phaseDelta:Math.abs(walk.time-phase),walkWeight:walk.getEffectiveWeight(),finite,keeper:!!v.keeper});
   }
  }}finally{v.dispose();}return forms;
 });
 expect(evidence).toHaveLength(9);for(const form of evidence){expect(form.turn,form.model).toBeLessThanOrEqual(.151);expect(form.phaseDelta,form.model).toBeLessThan(.00001);expect(form.walkWeight,form.model).toBeGreaterThan(.7);expect(form.finite).toBe(true);expect(form.keeper).toBe(false);}expect(errors).toEqual([]);
});
