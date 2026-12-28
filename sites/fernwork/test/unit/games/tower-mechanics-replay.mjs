import { createHash } from 'node:crypto';

// Compare physical state, not artwork, wording, UI caches or visual particles.
// The complete fluid particle set and every moving/triggering body are sampled.
const withoutVisual = value => JSON.parse(JSON.stringify(value, (k,v) => k === 'diedAt' || k === 'cause' ? undefined : v));
export function physicsState(s) {
  return withoutVisual({
    t:s.t,pending:s.pending&&{lose:s.pending.lose,t:s.pending.t},calm:s.calm,idle:s.idle,
    result:s.result&&{won:s.result.won,stars:s.result.stars,score:s.result.score},
    score:s.score,need:s.need,total:s.totalGems,collected:s.collected,melted:s.melted,eaten:s.eaten,pulled:s.pulled,
    parts:s.parts,hero:s.hero,enemies:s.enemies,rocks:s.rocks,pins:s.pins,levers:s.levers,
    plates:s.plates,doors:s.doors,gates:s.gates,ice:s.ice,breakables:s.breakables,portals:s.portals,
  });
}

export function scenarios(level, index) {
  let seed=(0x71a90c5 ^ Math.imul(index+1,0x9e3779b9))>>>0;
  const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return(seed>>>0)/4294967296;};
  const count=level.pins.length+(level.levers?.length||0)+(level.flaps?.length||0);
  return [
    {id:'solution',steps:level.solution},
    ...(level.fails||[]).map((steps,i)=>({id:`trap-${i+1}`,steps})),
    ...Array.from({length:2},(_,i)=>({id:`seeded-${i+1}`,steps:Array.from({length:count+2},()=>[Math.floor(rand()*count),.35+rand()*2.8])})),
  ];
}

export function measure(Session,index,steps) {
  const s=new Session(index,{}),hash=createHash('sha256');let frames=0,samples=0;
  const sample=()=>{hash.update(JSON.stringify(physicsState(s)));samples++;};
  const run=seconds=>{for(let k=0;k<seconds*60&&!s.result;k++){s.update(1/60);frames++;if(frames%15===0)sample();}};
  sample();run(.5);
  for(const step of steps){const[control,wait]=Array.isArray(step)?step:[step,2.5];if(s.result)break;s.pull(control);sample();run(wait);}
  run(6);sample();
  return {hash:hash.digest('hex'),frames,samples,won:!!s.result?.won,result:!!s.result,stars:s.result?.stars??0,score:s.score,collected:s.collected,need:s.need,heroDead:s.hero.dead,aliveEnemies:s.enemies.filter(e=>!e.dead).length,pulled:s.pulled};
}
