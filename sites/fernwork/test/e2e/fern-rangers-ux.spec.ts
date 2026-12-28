import { expect, test } from '@playwright/test';
test.use({launchOptions:{args:['--ozone-platform=headless','--use-angle=swiftshader','--enable-unsafe-swiftshader']}});

test('Rangers render the simulated squeezed formation and readable gate decisions', async ({page}) => {
  test.setTimeout(120000);
  const errors:string[]=[]; page.on('pageerror',e=>errors.push(String(e)));
  await page.route('**/__rangers-ux',route=>route.fulfill({contentType:'text/html',body:'<canvas id="screen"></canvas><script type="importmap">{"imports":{"three":"/tools/vendor/three-0.170.0/three.module.min.js"}}</script>'}));
  await page.goto('/__rangers-ux');
  const result=await page.evaluate(async()=>{
    const gamePath='/tools/js/games/fern-rangers.js',rendererPath='/tools/js/games/fern-rangers-3d.js';
    const {fernRangers}=await import(gamePath),{create}=await import(rendererPath);
    const r=create(document.querySelector('#screen')); r.resize(430,800,1);
    const s=fernRangers.create(0,{sound:{play(){}}});s.n=45;s.syncSlots(true);
    await r.prepare(s);
    s.ents=s.ents.filter(e=>e.kind==='gate');s.ents.push({kind:'fork',d:0,len:60,x:0,alive:true});s.px=s.tx=-1.6;s.pos=10;s.hurt=()=>false;
    for(let i=0;i<60;i++)s.update(1/60);
    const positions:number[][]=[];const original=r.art.troop;
    r.art.troop=(...args)=>positions.push([args[1],args[2],args[0]]);
    r.drawSquad(s);r.art.troop=original;
    const correctPositions=positions.length===18&&positions.every(p=>Math.abs(p[0]-s.px)<=s.radius&&-p[1]<=Math.max(.5,...s.slots.map(v=>v.z))+.001);
    // Actual canvas text measurement at phone width, independent of world plates.
    const c=document.createElement('canvas');c.width=430;c.height=800;const g=c.getContext('2d')!;
    const labels:{text:string;font:string}[]=[];const fill=g.fillText.bind(g);g.fillText=(text,x,y,...args)=>{labels.push({text:String(text),font:g.font});fill(text,x,y,...args);};
    s.ents=[{kind:'gate',x0:-3,x1:0,d:s.pos+30,op:'add',v:-15,alive:true}];s.projFn=r.projectFn();s.drawLabels(g);
    const decision=labels.find(x=>x.text==='−15');
    s.ents=[];r.render(s,{dark:true,reduced:true});
    const night=r.pano.sky.material.uniforms.night.value;
    const aspect=r.campaignCamera.aspect;
    const motion=r.art.batches.get('HUMAN_LEGIONARY:lo').atlas.clips.map(c=>c.name);
    r.dispose();return {correctPositions,count:positions.length,squeeze:s.formationSqueeze,combatSqueeze:s.squeeze,decision,motion,aspect,night};
  });
  expect(result.aspect).toBeCloseTo(430/800);expect(result.night).toBe(1);
  expect(result.correctPositions).toBe(true);expect(result.count).toBe(18);expect(result.squeeze).toBe(1);
  expect(result.combatSqueeze).toBe(0);
  expect(result.decision).toBeTruthy();expect(Number(result.decision?.font.match(/(\d+)px/)?.[1])).toBeGreaterThanOrEqual(18);
  expect(result.motion).toEqual(expect.arrayContaining(['Walk','Idle','WalkFire','Retreat']));expect(errors).toEqual([]);
});
