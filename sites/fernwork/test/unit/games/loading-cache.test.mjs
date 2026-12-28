import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {gzipSync} from 'node:zlib';
import {loadBytes,loadJSON,loadingCacheStats,assetRequestURL} from '../../../tools/games-assets/fernworld/runtime/loading-cache.js';

test('bounded shared downloads: repeated reuse, coalescing, independent abort, failed retry and honest byte totals',async t=>{
 const hits=new Map();
 const server=createServer((req,res)=>{
  const n=(hits.get(req.url)??0)+1;hits.set(req.url,n);
  if(req.url==='/version'){res.writeHead(409).end();return;}
  if(req.url==='/failure'&&n===1){res.writeHead(503).end();return;}
  if(req.url==='/malformed'&&n===1){res.end('{broken');return;}
  const data=req.url.startsWith('/large')?Buffer.alloc(4*1024*1024,7):Buffer.from(JSON.stringify({name:req.url,nested:{good:true}}));
  if(req.url==='/gzip'){const body=gzipSync(data);res.writeHead(200,{'content-encoding':'gzip','content-length':body.length});res.end(body);return;}
  res.writeHead(200,{'content-length':data.length});
  if(req.url.startsWith('/slow')){res.write(data.subarray(0,5));setTimeout(()=>res.end(data.subarray(5)),50);}else res.end(data);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base=`http://127.0.0.1:${server.address().port}`;
 try{
  await t.test('12 visits use a single download; metadata is deeply immutable',async()=>{
   const first=await loadJSON(`${base}/metadata`);
   assert(Object.isFrozen(first.nested));
   for(let n=0;n<12;n++)assert.equal(await loadJSON(`${base}/metadata`),first);
   assert.equal(hits.get('/metadata'),1);
  });
  await t.test('two subscribers coalesce and one subscriber may abort safely',async()=>{
   const controller=new AbortController();
   const a=loadBytes(`${base}/slow-shared`,{signal:controller.signal});
   const b=loadBytes(`${base}/slow-shared`);controller.abort();
   await assert.rejects(a,{name:'AbortError'});assert((await b).byteLength>5);
   assert.equal(hits.get('/slow-shared'),1);
  });
  await t.test('all-subscriber abort does not poison immediate retry',async()=>{
   const controller=new AbortController(),a=loadBytes(`${base}/slow-abort`,{signal:controller.signal});
   controller.abort();await assert.rejects(a,{name:'AbortError'});
   assert((await loadBytes(`${base}/slow-abort`)).byteLength>5);
  });
  await t.test('content-version rejection exposes a distinct reload reason',async()=>{
   await assert.rejects(loadBytes(`${base}/version`),error=>error.code==='ASSET_VERSION_MISMATCH');
  });
  await t.test('optional published fingerprint reaches every shared request URL',()=>{
   const revision='a'.repeat(64);globalThis.document={querySelector:()=>({content:revision})};
   try{assert.equal(new URL(assetRequestURL(`${base}/model.glb?x=1`)).searchParams.get('v'),revision);assert.equal(new URL(assetRequestURL(`${base}/data.json`)).searchParams.get('v'),revision);}
   finally{delete globalThis.document;}
  });
  await t.test('HTTP and malformed JSON are evicted for a clean retry',async()=>{
   await assert.rejects(loadBytes(`${base}/failure`),/503/);await loadBytes(`${base}/failure`);
   await assert.rejects(loadJSON(`${base}/malformed`),SyntaxError);assert((await loadJSON(`${base}/malformed`)).nested.good);
   assert.equal(hits.get('/failure'),2);assert.equal(hits.get('/malformed'),2);
  });
  await t.test('gzip decoded progress never divides by compressed Content-Length',async()=>{
   const events=[];const data=await loadBytes(`${base}/gzip`,{onProgress:e=>events.push(e)});
   assert(events.length);assert(events.every(e=>e.total===null));assert.equal(events.at(-1).loaded,data.byteLength);
  });
  await t.test('pending keys and retained bytes stay within declared limits',async()=>{
   const pending=Array.from({length:64},(_,n)=>loadBytes(`${base}/slow-${n}`));
   const during=loadingCacheStats();assert(during.inflight<=during.limits.inflight);assert(during.active<=during.limits.concurrency);
   const results=await Promise.allSettled(pending);assert(results.some(r=>r.status==='rejected'));
   for(let n=0;n<15;n++)await loadBytes(`${base}/large-${n}`);
   const large=loadingCacheStats();assert(large.byteSize<=large.limits.bytes);assert(large.evictions>0);
   for(let n=0;n<280;n++)await loadJSON(`${base}/small-${n}`);
   const stats=loadingCacheStats();assert(stats.byteSize<=stats.limits.bytes);assert(stats.jsonSize<=stats.limits.json);
   assert(stats.byteEntries<=stats.limits.entries);assert(stats.jsonEntries<=stats.limits.entries);assert.equal(stats.inflight,0);
   console.log(JSON.stringify({cacheEvidence:stats}));
  });
 }finally{await new Promise(resolve=>server.close(resolve));}
});
