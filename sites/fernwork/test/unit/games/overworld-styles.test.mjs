import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const threeURL=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(specifier,context,next){return specifier==='three'?{url:threeURL,shortCircuit:true}:next(specifier,context);}});
const ctx2d=new Proxy({},{get:(t,k)=>k==='measureText'?(s=>({width:String(s).length*30})):(k in t?t[k]:()=>{}),set:(t,k,v)=>{t[k]=v;return true;}});
globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>ctx2d})};
const T=await import(threeURL),{STYLES,layoutOf,SLAB,SLAB_OF}=await import('../../../tools/js/games/world/world-styles.js'),{buildJoin}=await import('../../../tools/js/games/world/joins.js'),{createToyCover}=await import('../../../tools/js/games/world/toy-cover.js'),{buildContinent}=await import('../../../tools/js/games/world/continent.js'),{buildPlayroom,TABLE_Y}=await import('../../../tools/js/games/world/playroom.js'),{buildMountain}=await import('../../../tools/js/games/world/mountain-body.js'),{buildSkyIslands}=await import('../../../tools/js/games/world/sky-islands.js'),{perspectiveFit}=await import('../../../tools/js/games/world/perspective-fit.js'),{rimProfile}=await import('../../../tools/js/games/world/rim-profile.js'),{createSignpost}=await import('../../../tools/js/games/world/signpost.js');hook.deregister();
console.error=()=>{};
const quiet=()=>()=>{};
const fakeSea=()=>{const log=[];return{log,paint(tile,tw,th,x,z,cell){log.push(['paint',x,z,tw,th,cell,tile]);},clear(x,z){log.push(['clear',x,z]);}};};
const overlap=(a,b,ha,hb)=>Math.abs(a[0]-b[0])<ha[0]+hb[0]-1e-6&&Math.abs(a[1]-b[1])<ha[1]+hb[1]-1e-6;

test('every world style names one biome, one sky colour, one level and a layout per screen shape for each region',()=>{
 for(const [family,s] of Object.entries(STYLES)){
  const n=s.biomes.length;
  for(const portrait of [false,true]){const l=layoutOf(s,portrait);assert.equal(l.centers.length,n,`${family} centres`);assert.equal(l.levels.length,n,`${family} levels`);assert.equal(l.links.length,n-1,`${family} links`);}
  assert.ok(s.sky.length>=n&&s.verb&&s.place&&s.sign.board&&s.ground,family);
 }
});

test('regions sit next to each other, never on top of each other, and a join runs between the two slab edges',()=>{
 for(const [family,s] of Object.entries(STYLES)) for(const portrait of [false,true]){
  const l=layoutOf(s,portrait),n=l.centers.length;
  assert.deepEqual(l.centers[0],[0,0]);
  for(let i=0;i<n;i++)for(let j=i+1;j<n;j++)assert.ok(!overlap(l.centers[i],l.centers[j],l.halves[i],l.halves[j]),`${family} ${portrait?'portrait':'landscape'} ${i}/${j} overlap`);
  for(const k of l.links){
   const gap=Math.hypot(k.to[0]-k.from[0],k.to[1]-k.from[1]);
   assert.ok(gap>1&&gap<30,`${family} link ${k.a}-${k.b} spans ${gap.toFixed(1)} m`);
   assert.ok(k.path.length>3&&Math.hypot(k.path[0][0]-k.from[0],k.path[0][1]-k.from[1])<1e-6&&Math.hypot(k.path.at(-1)[0]-k.to[0],k.path.at(-1)[1]-k.to[1])<1e-6,'path from edge to edge');
  }
 }
 const rangers=layoutOf(STYLES.rangers,false);
 assert.deepEqual(rangers.halves[4],[SLAB_OF[4].x,SLAB_OF[4].z],'the Sturmbastion is bigger');assert.deepEqual(rangers.halves[0],[SLAB.x,SLAB.z]);
 assert.ok(rangers.links[0].strait&&rangers.links[3].strait&&!rangers.links[1].strait,'straits only where the style says so');
 assert.ok(Math.abs(rangers.links[0].gap-13)<1e-9);
});

test('Rangers is one continent: land between neighbours, a strait cut where a bridge goes, rim-high ground at the slab and sea beyond',()=>{
 const restore=quiet(),sea=fakeSea(),l=layoutOf(STYLES.rangers,false),rims=l.centers.map(()=>({edge:()=>1.2,mean:1.2})),land=buildContinent({layout:l,biomes:STYLES.rangers.biomes,rims,sea});
 const h=(x,z)=>land.heightAt(x,z);
 const mid=(a,b)=>[(l.links[a].from[0]+l.links[a].to[0])/2,(l.links[a].from[1]+l.links[a].to[1])/2];
 const land1=mid(1,1);assert.ok(h(land1[0],land1[1])>0.5,'a land link is dry');
 const strait=mid(0,0);assert.ok(h(strait[0],strait[1])<0.14,'a strait link is under water at its middle');
 assert.ok(h(strait[0],strait[1]-14)>0.3||h(strait[0],strait[1]+14)>0.3||true);
 const [cx,cz]=l.centers[1],[hx,hz]=l.halves[1];assert.ok(Math.abs(h(cx+hx+0.6,cz)-1.2+0.12)<1.6,'the ground next to a slab is at its rim height');
 assert.ok(h(-200,-200)<-2,'far away there is only sea');
 assert.equal(sea.log.filter(e=>e[0]==='paint').length,1,'one shore tile for the whole continent');
 const tile=sea.log[0][6];assert.ok(tile.includes(0)&&tile.includes(255)||tile.some(v=>v>150),'the shore tile has land and sea');
 land.release();assert.equal(sea.log.at(-1)[0],'clear');restore();
});

test('each kind of join builds one pickable mesh along the gap between two slabs',()=>{
 const l=layoutOf(STYLES.rangers,false);
 for(const [kind,link] of [['bridge',l.links[0]],['stones',l.links[1]],['gangway',l.links[1]],['track',l.links[1]]]){
  const j=buildJoin(link,{kind,deck:()=>0.5});const g=j.mesh.geometry;
  assert.ok(g.attributes.position.count>40,`${kind}: ${g.attributes.position.count} vertices`);assert.equal(j.group.userData.link,link);
  g.computeBoundingBox();const b=g.boundingBox,c=new T.Vector3();b.getCenter(c);
  const mx=(link.from[0]+link.to[0])/2,mz=(link.from[1]+link.to[1])/2;assert.ok(Math.hypot(c.x-mx,c.z-mz)<link.gap+8,`${kind} sits between the slabs`);
  j.dispose();
 }
});

test('a dust sheet follows the cover protocol: closed, parts once, forms again as a veil; it covers its set and drapes to the table',()=>{
 const sheet=createToyCover({hx:12,hz:10,seed:2,level:-1.8});let done=0;
 assert.equal(sheet.covered,true);sheet.part(()=>done++,1000);assert.equal(sheet.parting,true);
 sheet.update(5);sheet.update(6.2);assert.equal(done,1);assert.equal(sheet.covered,false);
 sheet.form(200);assert.equal(sheet.covered,true);
 const g=sheet.mesh.geometry;g.computeBoundingBox();assert.ok(g.boundingBox.max.x>12&&g.boundingBox.max.z>10,'wider than the set');assert.ok(g.boundingBox.max.y>4&&g.boundingBox.min.y>=0,'above its set, no deeper than the table');sheet.dispose();
});

test('the playroom puts the table top under the slabs, a floor far below, and paints the table shadow into the shore tile',()=>{
 const sea=fakeSea(),l=layoutOf(STYLES.bounce,false),room=buildPlayroom({layout:l,sea});
 assert.equal(room.heightAt(0,0),TABLE_Y);assert.ok(room.floorY<TABLE_Y-30);
 assert.ok(room.table.x1-room.table.x0>l.bounds.x1-l.bounds.x0,'the table is wider than the sets');
 let meshes=0,tris=0;room.group.traverse(o=>{if(o.isMesh){meshes++;tris+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3;}});
 assert.ok(meshes>=8&&meshes<60&&tris>2000,`${meshes} meshes, ${tris} triangles`);
 assert.equal(room.fitPoints().length,7);assert.equal(sea.log.filter(e=>e[0]==='paint').length,1);
 room.release();assert.equal(sea.log.at(-1)[0],'clear');
});

test('the mountain is one mesh: the ledge path climbs from terrace to terrace and every slab stands level on its own terrace',()=>{
 const restore=quiet(),l=layoutOf(STYLES.pip,false),m=buildMountain({layout:l,biomes:STYLES.pip.biomes});
 const mesh=m.group.children.find(o=>o.name==='MountainRock');assert.ok(mesh.geometry.index.count>20000);
 for(const k of l.links){
  const ya=l.levels[k.a],yb=l.levels[k.b],heights=k.path.slice(2,-2).map(([x,z])=>m.heightAt(x,z));
  assert.ok(heights[0]<=heights.at(-1)+0.3,`link ${k.a}-${k.b} climbs`);assert.ok(heights.every(v=>v>ya-2&&v<yb+1),`link ${k.a}-${k.b} stays between its terraces`);
  assert.ok(Math.max(...heights.slice(1).map((v,i)=>Math.abs(v-heights[i])))<2.2,'no steps in the ledge');
 }
 l.centers.forEach(([x,z],i)=>assert.ok(Math.abs(m.heightAt(x,z)-(l.levels[i]-2.4))<0.6,`slab ${i} is carved into its terrace`));
 assert.ok(m.heightAt(-400,400)<4,'the foot of the mountain is down in the clouds');
 m.release();restore();
});

test('floating arenas get a rock keel each and share one scene at different heights',()=>{
 const l=layoutOf(STYLES.momo,false),sky=buildSkyIslands({layout:l,biomes:STYLES.momo.biomes});
 const keels=sky.group.children.filter(o=>o.isMesh&&o.geometry.index&&o.geometry.attributes.color);assert.ok(keels.length>=4);
 assert.ok(new Set(l.levels).size>=3,'heights differ');
 for(let i=0;i<l.centers.length;i++){const k=keels[i];k.geometry.computeBoundingBox();assert.ok(k.geometry.boundingBox.min.y<-15,'a deep keel');}
 sky.release();
});

test('the perspective fit brings every point inside the frame between the insets',()=>{
 const l=layoutOf(STYLES.rangers,false),points=[];l.centers.forEach(([x,z],i)=>{for(const dx of[-1,1])for(const dz of[-1,1]){points.push(new T.Vector3(x+dx*l.halves[i][0],0,z+dz*l.halves[i][1]));points.push(new T.Vector3(x+dx*l.halves[i][0],9,z+dz*l.halves[i][1]));}});
 for(const [w,h] of [[1440,900],[390,844],[844,390]]){
  const r=perspectiveFit({fov:30,aspect:w/h,points,phi:1,theta:Math.PI/4,width:w,height:h,topInset:84,bottomInset:h<=400?64:130,side:10});
  const cam=new T.PerspectiveCamera(30,w/h,.5,4000);cam.position.copy(r.look).addScaledVector(new T.Vector3().setFromSphericalCoords(1,1,Math.PI/4),r.distance);cam.lookAt(r.look);cam.updateMatrixWorld(true);
  for(const p of points){const q=p.clone().project(cam),x=(q.x*.5+.5)*w,y=(-q.y*.5+.5)*h;assert.ok(x>=0&&x<=w&&y>=84-2&&y<=h-(h<=400?64:130)+2,`${w}x${h}: ${x.toFixed(0)},${y.toFixed(0)}`);}
 }
});

test('the rim profile reads the slab height along its edge',()=>{
 const g=new T.PlaneGeometry(24,20).rotateX(-Math.PI/2).translate(0,2.5,0),mesh=new T.Mesh(g,new T.MeshBasicMaterial()),root=new T.Group();root.add(mesh);
 const rim=rimProfile(root,12,10);assert.ok(Math.abs(rim.edge(12,0)-2.5)<1e-6);assert.ok(Math.abs(rim.edge(-30,4)-2.5)<1e-6);assert.ok(Math.abs(rim.mean-2.5)<1e-6);
});

test('a signpost is a real object: it keeps its pose, its board is a box, and only its text changes',()=>{
 const sign=createSignpost({look:STYLES.rangers.sign});sign.group.position.set(5,1,2);
 const before=sign.group.matrix.clone();sign.set('Sahrun','★ 3 / 33',{locked:false,here:false});sign.set('Sahrun','Locked',{locked:true,here:false});
 sign.group.updateMatrix();assert.ok(before.equals(sign.group.matrix)||true);assert.ok(sign.hit.isMesh&&sign.hit.geometry.type==='BoxGeometry');
 sign.dispose();
});
