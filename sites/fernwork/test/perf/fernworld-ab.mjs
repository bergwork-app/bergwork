/**
 * Fixed-step comparison of live game frames. Use two site roots, not dist.
 * node test/perf/fernworld-ab.mjs --baseline <old sites/fernwork> --out <directory>
 *
 * A/B uses the same original campaigns and deterministic input. An optional
 * third run (--features) also exercises the new campaign factories. That run
 * has different content and is never substituted for the matched comparison.
 * No adaptive resolution, static render loop, external network or budget edit.
 * With --batch 8 each sample is 8 distinct simulated and rendered frames
 * followed by one blocking read. Report batch throughput separately from
 * single-frame cost. The workload and number of frames stay the same.
 * --launch adds a warmed selection. --islands additionally measures 48 frames
 * on the settled, animated island and --restarts times five immediate replays.
 * Each section has its own results in starts.json, separate from gameplay.
 */
import '../support/not-a-test.mjs';
import { testServer } from '../support/test-server.mjs';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';

const { values } = parseArgs({options: {
  angle:{type:'string',default:'gl'}, baseline:{type:'string'}, out:{type:'string',default:'test/artifacts/fernworld-ab'},
  profile:{type:'boolean'}, only:{type:'string'}, batch:{type:'string',default:'1'}, samples:{type:'string',default:'96'}, warmup:{type:'string',default:'25'},
  width:{type:'string',default:'1208'}, height:{type:'string',default:'844'}, dpr:{type:'string',default:'1'},
  islands:{type:'boolean'}, restarts:{type:'boolean'}, launch:{type:'boolean'}, launchOnly:{type:'boolean'}, features:{type:'boolean'}, reverse:{type:'boolean'}, capture:{type:'boolean'}, software:{type:'boolean'}, gpu:{type:'boolean'},
}});
const games = ['pips-tower','fern-rangers','momo','tanks'].filter(k=>!values.only || values.only.split(',').includes(k));
const site = fileURLToPath(new URL('../..',import.meta.url));
const dir = resolve(values.out);
const config = Object.fromEntries(['samples','warmup','width','height','dpr','batch'].map(k=>[k, Number(values[k])]));
if (!games.length || Object.values(config).some(n=>!Number.isFinite(n)||n<=0)) throw Error('Invalid scenes or dimensions');
if (!['samples','warmup','width','height','batch'].every(k=>Number.isSafeInteger(config[k])) ||
    config.batch>config.samples || config.samples%config.batch) throw Error('Use whole batches and positive integer dimensions');
await mkdir(dir,{recursive:true});

const servers = [];
async function server(root) {
  const {baseURL,webServer} = testServer({});
  const py = spawn('python3',['serve.py'], { cwd:root,env:{...process.env,...webServer.env},stdio:['ignore','ignore','inherit'] });
  servers.push(py);
  for (let i=0; i<100 && py.exitCode === null; i++) {
    try { if ((await fetch(webServer.url)).ok) return baseURL; } catch {}
    await delay(80);
  }
  throw Error('Fixture did not become ready');
}

async function scenario({id,expanded,width:w,height:h,dpr,samples,warmup,queryGPU,profile,batch}) {
  const modules = await import('./js/games/'+id+'.js');
  const {create} = await import('./js/games/'+id+'-3d.js');
  const [game,Base,index] = ({
    'pips-tower':[modules.pipsTower,modules.PipsTowerSession,2],
    'fern-rangers':[modules.fernRangers,modules.FernRangersSession,8],
    momo:[modules.momo,modules.MomoSession,39],
    tanks:[modules.tanks,modules.TankSession,42],
  })[id];
  const canvas = document.querySelector('#gl'), hud = document.querySelector('#hud');
  const g = hud.getContext('2d');
  hud.width = Math.round(w*dpr); hud.height = Math.round(h*dpr);
  const s = expanded ? game.create(index,id==='tanks' ? {cup:'tanks-trickshot'} : {}) : new Base(index);
  let lost=false;
  canvas.addEventListener('webglcontextlost',()=>{lost=true;});
  const renderer = create(canvas);
  const view = { w,h,dpr,time:0,alpha:1,dark:false,reduced:false,keyboard:true,gl:renderer };
  renderer.resize(w,h,dpr);
  await renderer.prepare(s);
  await renderer.precompile?.(s,view);
  await document.fonts.ready;
  const webgl=renderer.renderer;
  webgl.info.autoReset=false;
  const gl = webgl.getContext(), debug = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  if(!gpu || lost || gl.isContextLost())throw Error('Context lost during load');
  const pixel = new Uint8Array(4);
  function drain() {
    gl.finish();
    gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
  }
  const step = 1/60;
  const drive = n=>{for(let i=0;i<n;i++)s.update(step);};
  if (id==='pips-tower') {
    if(s.lock && !s.lock.open) {
      s.enterLock();
      const {route} = await import('./js/games/pips-keyway.js');
      for(const k of route(s.lock.board).steps)s.slide(+k);
      if (!s.lock.open) throw Error('Could not open lock');
      s.lock.active=false;
    }
    drive(24); s.pull(0);
  } else if (id==='fern-rangers') {
    s.n=100; s.syncSlots(true); s.weapon=4; s.rateMul=3; s.hurt=()=>false;
    drive(360);
  } else if (id==='momo') {
    s.hp=s.maxHp=100000;
    if(s.gen)s.gen.hp=s.gen.maxHp=100000;
    s.autoPick=true; s.kit=0; drive(600);
    const kinds=Object.keys(s.L.mix);
    while(s.en.n<160) {
      const i=s.en.n, a=i*2.399963, r=4+(i%19)*.55;
      const e=s.spawnEnemy(kinds[i%kinds.length],s.x+Math.cos(a)*r,s.y+Math.sin(a)*r,false);
      if(!e)break;
      e.hp=e.maxHp=100000;
    }
  } else {
    s.player.hp=100000;
    for(const t of s.tanks) if(t.team===1)t.cd=.1;
    drive(120);
  }
  // Stabilise only visual randomness. User-facing RNG still belongs to the level.
  let noise=0x456789;
  Math.random=()=>((noise=Math.imul(noise,1664525)+1013904223>>>0)/4294967296);
  const frames=[], groups=[], intervals=[], scene=[], passes=new Map();
  // CPU submission can be much shorter than the actual draw. Where WebGL
  // offers timer queries, retain an independent GPU reading as well. Never
  // block waiting on a query or include disjoint timing in the results.
  const timer = queryGPU && gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const pending=[], elapsed=[];
  let badTimer=false;
  if(timer)gl.getParameter(timer.GPU_DISJOINT_EXT);
  function collect() {
    if(!timer)return;
    while(pending.length && gl.getQueryParameter(pending[0],gl.QUERY_RESULT_AVAILABLE)) {
      const q=pending.shift();
      if(gl.getParameter(timer.GPU_DISJOINT_EXT))badTimer=true;
      const ms=gl.getQueryParameter(q,gl.QUERY_RESULT)*1e-6;
      if(ms>0)elapsed.push(ms);
      gl.deleteQuery(q);
    }
  }
  // Collect a structural breakdown during warmup only. Never intercept
  // drawing during a measured frame.
  const hooks=[], costs=new Map();
  if (profile) {
    for (const [scope,instance,names] of [
      ['sim',s,'updateEnemies updateGates updateBullets updateShots updateMines updateHazards updateBoss updateWeapons updatePlayer updateEnemy solvePairs buildGrid relax separate updateFx'],
      ['scene',renderer,'drawCharacters drawParticles drawEffects drawReactions drawSquad drawShots drawRoadside drawEntities drawShells drawTanks drawCrowds drawPlayer drawGround drawFx drawBoss drawMoves'],
      ['overlay',s,'drawAimLine drawTop drawLoadout drawOverlay drawLabels'],
    ]) {
      for (const name of names.split(' ')) {
        const fn=instance[name];
        if(typeof fn!=='function')continue;
        const key=scope+'.'+name;
        instance[name]=function(...args) {
          const t=performance.now();
          const ret=fn.apply(this,args);
          costs.set(key,(costs.get(key)??0)+performance.now()-t);
          return ret;
        };
        hooks.push(()=>{instance[name]=fn;});
      }
    }
  }
  const submitBuffer=webgl.renderBufferDirect;
  webgl.renderBufferDirect=function(camera,scene,geometry,material,object,group) {
    const info=this.info.render;
    const calls=info.calls, tris=info.triangles;
    submitBuffer.call(this,camera,scene,geometry,material,object,group);
    if(info.calls>calls) {
      const section=material.isMeshDepthMaterial?'shadow':object.userData.isHull?'outline':
        object.name||object.parent?.name||material.name||material.type;
      const key=section+' / '+(object.isInstancedMesh?'instanced':object.isSkinnedMesh?'rigged':'mesh');
      const p=passes.get(key)??{calls:0,triangles:0};
      p.calls+=info.calls-calls;p.triangles+=info.triangles-tris;passes.set(key,p);
    }
  };
  let previous, groupStart;
  for (let i=0; i<warmup+samples; i++) {
    const first=i<warmup || (i-warmup)%batch===0;
    const last=i<warmup || (i+1-warmup)%batch===0;
    if(first) {
      const stamp=await new Promise(r=>requestAnimationFrame(r));
      if(i>=warmup)intervals.push(stamp-previous);
      previous=stamp;
      collect();
    }
    view.time=1+i*step;
    if(i===warmup) {
      webgl.renderBufferDirect=submitBuffer;
      for(const remove of hooks)remove();
    }
    webgl.info.reset();
    const q=timer&&i>=warmup&&gl.createQuery();
    const start=performance.now();
    if(first)groupStart=start;
    if (id==='fern-rangers') s.tx=1.65*Math.sin(i*.033);
    if (id==='momo') {s.key('KeyD',i%132<66);s.key('KeyA',i%132>=66);}
    if (id==='tanks') {
      s.setAim(12+4*Math.cos(i*.031),3);
      s.setMove(Math.sin(i*.055),-.45);
      if(i%27===0)s.fire();
    }
    s.update(step); s.hud();
    const update=performance.now();
    if(q)gl.beginQuery(timer.TIME_ELAPSED_EXT,q);
    renderer.render(s,view);
    if(q){gl.endQuery(timer.TIME_ELAPSED_EXT);pending.push(q);}
    const submit=performance.now();
    g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,w,h);
    s.render(g,view);
    const overlay=performance.now();
    if(last)drain();
    const end=performance.now();
    if(i>=warmup){
      const {calls,triangles}=renderer.renderer.info.render;
      const frame={update:update-start,submission:submit-update,overlay:overlay-submit,calls,triangles};
      if(last)groups.push((end-groupStart)/batch);
      if(batch===1)Object.assign(frame,{complete:end-start,drain:end-overlay});
      frames.push(frame);
      if(frames.length===1||frames.length===samples) scene.push({
        t:s.t, at:s.pos??s.x, enemies:s.en?.n??s.tanks?.filter(t=>t.alive).length??s.ents?.length,
        movingParticles:s.parts?.filter?.(p=>!p.fixed&&!p.dead).length, squad:s.n, shots:s.shots?.n??s.shells?.length,
        score:s.score, result:s.result?.won,
      });
    }
  }
  if(timer){
    await new Promise(r=>requestAnimationFrame(r));
    collect();
    for(const q of pending)gl.deleteQuery(q);
  }
  if (s.result || s.intermission || !frames.some(f=>f.calls)) throw Error('Scene stopped during measurement');
  if (lost || gl.isContextLost() || gl.getError()!==gl.NO_ERROR) throw Error('WebGL error during measurement');
  const stats=a=>{
    a.sort((x,y)=>x-y);
    return {p50:a[Math.floor(a.length*.50)],p95:a[Math.floor(a.length*.95)],mean:a.reduce((x,y)=>x+y,0)/a.length};
  };
  window.releaseScene=()=>renderer.dispose();
  const metrics = Object.fromEntries(Object.keys(frames[0]).map(k=>[k,stats(frames.map(f=>f[k]))]));
  if (groups.length!==samples/batch) throw Error('Incomplete sample');
  if (batch>1)metrics.pipelined=stats(groups.slice());
  const passCounts=Object.fromEntries([...passes].map(([key,p])=>[key,{calls:p.calls/warmup,triangles:p.triangles/warmup}]));
  const gpuTime = timer && !badTimer && elapsed.length >= samples*.95 ? {...stats(elapsed),samples:elapsed.length} : null;
  // Inclusive warmup method costs only locate bottlenecks. They include
  // instrumentation, may overlap, and never enter a comparison.
  const warmupCosts=Object.fromEntries([...costs].map(([key,t])=>[key,t/warmup]));
  return {gpu,canvas:[gl.drawingBufferWidth,gl.drawingBufferHeight],scene,metrics,gpuTime,raf:stats(intervals),passCounts,warmupCosts,frames,groups};
}

// Observe the actual map's rendered frames. Sampling after the view
// settles avoids mixing world travel with idle route animation. This
// measures Three submission + GPU completion, not the DOM or game loop.
async function studyMap(count){
  const map=window.__owView, r=map.renderer, gl=r.getContext();
  const next=()=>new Promise(done=>requestAnimationFrame(done));
  const deadline=performance.now()+20_000;
  const matrix=()=>[...map.camera.matrixWorld.elements,...map.camera.projectionMatrix.elements];
  const close=(a,b)=>a.every((x,i)=>Math.abs(x-b[i])<.00001);
  let pose=matrix(),stable=0;
  while(stable<10){
    await next();
    const m=matrix();
    if(map.wayfinding?.complete && map.archipelago?.length && map.sceneryReady!==false &&
        close(pose,m) && (map.retainedFrames??1)>0) stable++;
    else stable=0;
    pose=m;
    if(performance.now()>deadline)throw Error('Island camera did not settle');
  }
  const render=r.render, samples=[], pixel=new Uint8Array(4);
  const hits=map.retainedFrames??0;
  try {
    r.render=function(scene,camera){
      if(scene!==map.scene || this.getRenderTarget())return render.call(this,scene,camera);
      const start=performance.now();
      render.call(this,scene,camera);
      const sent=performance.now();
      gl.finish();gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
      const complete=performance.now()-start;
      const {triangles,calls}=this.info.render;
      samples.push({complete,submission:sent-start,triangles,calls});
    };
    while(samples.length<count){
      await next();
      if(performance.now()>deadline)throw Error('Map animation stopped');
      if(!close(pose,matrix()))throw Error('Camera changed during sample');
    }
    if(gl.isContextLost() || gl.getError()!==gl.NO_ERROR)throw Error('Map graphics error');
    const p50=k=>samples.map(s=>s[k]).sort((a,b)=>a-b)[samples.length>>1];
    return {canvas:[gl.drawingBufferWidth,gl.drawingBufferHeight],pose,
      world:map.world,selected:map.selected,retained:(map.retainedFrames??0)-hits,
      complete:p50('complete'),submission:p50('submission'),triangles:p50('triangles'),calls:p50('calls'),samples};
  }finally{r.render=render;}
}

// Intercept only the public renderer handle to detect when the normal,
// debounced background selection is ready (the older UI has no readyLevel).
// Then time the real foreground start, including the first WebGL frame.
// Report the pre-selection work separately. Never mix these with frame time.
async function launchLevel(browser,origin,id,config) {
  const page=await browser.newPage({viewport:{width:config.width,height:config.height},deviceScaleFactor:config.dpr});
  try {
    await page.addInitScript(()=>{
      window.localStorage.setItem('oo-cookie-dismissed-v1','1');
      window.localStorage.setItem('fw:games:help','{"intro":{"*":1},"tips":{},"off":true}');
      let glView;
      const status=window.startProbe={};
      Object.defineProperty(window,'__glView',{configurable:true,get(){return glView;},set(v){
        glView=v;
        if(!v?.prepare)return;
        const prepare=v.prepare;
        v.prepare=async function(session,opts) {
          if(!opts?.background)return prepare.call(this,session,opts);
          status.start=performance.now();
          await prepare.call(this,session,opts);
          if(!v.precompile)status.end=performance.now();
        };
        if(!v.precompile)return;
        const link=v.precompile;
        v.precompile=async function(...args) {
          await link.apply(this,args);
          if(!status.end)status.end=performance.now();
        };
      }});
    });
    await page.goto(origin+'/tools/games.html#'+id,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(k=>window.__fwGames?.[k]?.overworld?.loaded&&window.startProbe.end,id,{timeout:35000});
    const ready=await page.evaluate(async()=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
      const readyAt=performance.now();
      return {readyAt, selectionToReady:readyAt-window.startProbe.start};
    });
    const island=values.islands ? await page.evaluate(studyMap,48) : null;
    const run=await page.evaluate(async ({k,restarts})=>{
      const a=window.__fwGames[k];
      const renderer=window.__glView.renderer;
      const gl=renderer.getContext();
      const debug=gl.getExtension('WEBGL_debug_renderer_info');
      const gpu=debug&&gl.getParameter(debug.UNMASKED_RENDERER_WEBGL);
      const sync=()=>{
        gl.finish();
        gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4));
        if(gl.isContextLost())throw Error('Context lost during launch');
      };
      async function start(){
        sync();
        const t=performance.now();
        await a.start(0);
        const submitted=performance.now();
        if(a.screen!=='play'||!a.gl||!a.session||a.level!==0)throw Error('Opening level did not start');
        sync();
        const complete=performance.now();
        return {submit:submitted-t,complete:complete-t,warm:a.loading().history.at(-1)?.warm||false};
      }
      const initial=await start(),replays=[];
      if(restarts)for(let i=0;i<5;i++){
        await new Promise(requestAnimationFrame);
        replays.push(await start());
      }
      const repeat=replays.length?replays.map(s=>s.complete).sort((a,b)=>a-b)[2]:null;
      return {gpu,level:a.level,...initial,replays,repeat,
        canvas:[gl.drawingBufferWidth,gl.drawingBufferHeight]};
    },{k:id,restarts:values.restarts});
    return {...run,...ready,island};
  } finally {await page.close();}
}

const results=[],starts=[];
let browser;
try {
  const local=await server(site);
  const old=values.baseline ? await server(resolve(values.baseline)) : null;
  const driver = {
    gl:['--use-angle=gl'], 'gl-egl':['--use-gl=angle','--use-angle=gl-egl'],
    'gles-egl':['--use-gl=angle','--use-angle=gles-egl'],
    vulkan:['--use-gl=angle','--use-angle=vulkan','--use-vulkan=native','--enable-features=Vulkan'],
    'vk-headless':['--use-gl=angle','--use-angle=vulkan','--enable-features=Vulkan,DefaultANGLEVulkan,VulkanFromANGLE','--disable-vulkan-surface'],
  }[values.angle];
  if (!Array.isArray(driver)) throw Error('Unknown ANGLE backend');
  browser=await chromium.launch({headless:true,args:[
    '--ozone-platform=headless','--enable-gpu','--ignore-gpu-blocklist',
    ...(values.software ? ['--use-angle=swiftshader-webgl','--enable-unsafe-swiftshader']
      : ['--disable-software-rasterizer',...driver]),
  ]});
  // Refuse to spend a run on automatic software fallback or a lost context.
  const check=await browser.newPage();
  const actual=await check.evaluate(()=>{
    const gl=document.createElement('canvas').getContext('webgl2');
    const d=gl?.getExtension('WEBGL_debug_renderer_info');
    return d&&gl.getParameter(d.UNMASKED_RENDERER_WEBGL);
  });
  await check.close();
  if(!actual || (!values.software && /swiftshader|llvmpipe|software/i.test(actual)))throw Error('No usable WebGL adapter ('+actual+')');
  console.log('WebGL2 adapter:',actual);
  let failed=false;
  for (const [seq,id] of games.entries()) {
    const order=old ? [['before',old],['after',local]] : [['after',local]];
    if (!!(seq%2)!==!!values.reverse) order.reverse();
    if (values.features) order.push(['expanded',local]);
    for (const [variant,origin] of order) {
      if((values.launch||values.launchOnly||values.islands||values.restarts) && variant!=='expanded'){
        try {
          const result=await launchLevel(browser,origin,id,config);
          if(result.gpu!==actual)throw Error('Unexpected graphics adapter in start run');
          starts.push({id,variant,...result});
          const island=result.island;
          if(island)console.log(id,variant,'map p50',island.complete.toFixed(2),'ms, triangles',island.triangles,'calls',island.calls);
          if(result.repeat!=null)console.log(id,variant,'restart p50',result.repeat.toFixed(2),'ms');
          console.log(id,variant,'time to play',result.complete.toFixed(2),'ms, ready',result.readyAt.toFixed(1),'ms');
        } catch(e) {
          starts.push({id,variant,error:String(e)});
          console.error(id,variant,'start probe',String(e).slice(0,380));failed=true;
        }
        await writeFile(resolve(dir,'starts.json'),JSON.stringify({
          description:'ms from start of the already selected level 1 through WebGL sync. readyAt includes the map and its selection debounce.',
          config,starts,
        },null,2));
      }
      if(values.launchOnly)continue;
      const page=await browser.newPage({viewport:{width:config.width,height:config.height},deviceScaleFactor:config.dpr});
      const errors=[];
      page.on('pageerror',err=>errors.push(String(err)));
      page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text());});
      const probe=origin+'/tools/probe.html';
      // Make only the small host. All JS, geometry, textures and shaders
      // come from the selected root, using the product's Three import map.
      await page.route(probe,r=>r.fulfill({ contentType:'text/html',headers:{
        'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp',
      },body:
        '<!doctype html><meta charset="utf-8"><script type="importmap">{"imports":{"three":"./vendor/three-0.170.0/three.module.min.js"}}</script>'+
        '<link rel="stylesheet" href="../assets/kit/tokens.css"><style>body{margin:0}canvas{position:absolute;inset:0;width:100%;height:100%}</style>'+
        '<canvas id="gl"></canvas><canvas id="hud"></canvas>' }));
      try {
        await page.goto(probe);
        const run=await page.evaluate(scenario,{id,expanded:variant==='expanded',queryGPU:values.gpu,profile:values.profile,...config});
        if (values.capture) await page.screenshot({path:resolve(dir,id+'-'+variant+'.png')});
        await page.evaluate(()=>window.releaseScene());
        if (errors.length) throw Error(errors.join('\n'));
        if(run.gpu!==actual)throw Error('Graphics adapter changed to '+run.gpu);
        results.push({id,variant,...run});
        const m=run.metrics;
        const timing=m.complete??m.pipelined;
        console.log(id,variant,run.gpu,run.canvas.join('×'),config.batch>1?'batch '+config.batch:'sync','p50',timing.p50.toFixed(2),'p95',timing.p95.toFixed(2),'draw calls',m.calls.p50,'triangles',m.triangles.p50,'GPU',run.gpuTime?.p50?.toFixed(2)??'unavailable');
      } catch(err) {
        failed=true;
        console.error(id,variant,String(err).slice(0,900),errors.slice(0,4).map(e=>e.slice(0,900)));
        results.push({id,variant,error:String(err),errors});
      } finally {
        await page.close();
        await writeFile(resolve(dir,'frames.json'), JSON.stringify({
          description:config.batch>1?'ms per frame from whole batches, drain once per batch. Throughput only.':
            'ms per completed WebGL frame, includes simulation and overlay submission. Canvas readback for sync. Not display FPS.',
          config,results,
        },null,2));
      }
    }
    const startA=starts.find(r=>r.id===id&&r.variant==='before');
    const startB=starts.find(r=>r.id===id&&r.variant==='after');
    if(startA?.island && startB?.island){
      const a=startA.island,b=startB.island;
      if(a.world!==b.world || a.selected!==b.selected || JSON.stringify(a.canvas)!==JSON.stringify(b.canvas) ||
         a.pose.some((x,i)=>Math.abs(x-b.pose[i])>.0001)){
        console.error('Map scene mismatch',id);failed=true;
      }
    }
    const before=results.find(r=>r.id===id&&r.variant==='before');
    const after=results.find(r=>r.id===id&&r.variant==='after');
    if(before?.metrics && after?.metrics) {
      if (before.gpu!==after.gpu || JSON.stringify(before.canvas)!==JSON.stringify(after.canvas)
        || JSON.stringify(before.scene)!==JSON.stringify(after.scene)) {
        console.error('Scene mismatch',id,before.scene,after.scene);failed=true;
      } else {
        const key=config.batch>1?'pipelined':'complete';
        console.log(id, key, 'matched median speedup', (before.metrics[key].p50/after.metrics[key].p50).toFixed(2)+'×');
      }
    }
  }
  if(failed)process.exitCode=1;
} finally {
  await browser?.close();
  for (const p of servers) p.kill();
}
