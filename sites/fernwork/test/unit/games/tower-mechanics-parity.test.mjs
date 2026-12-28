import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PipsTowerSession } from '../../../tools/js/games/pips-tower.js';
import { LEVELS } from '../../../tools/js/games/pips-tower-levels.js';
import { measure, scenarios } from './tower-mechanics-replay.mjs';

const baseline=JSON.parse(readFileSync(new URL('./tower-mechanics-baseline.json',import.meta.url)));
for(let i=0;i<LEVELS.length;i++) test(`tower level ${i+1}: solution, traps and seeded inputs preserve pre-port physics`,()=>{
  const runs=scenarios(LEVELS[i],i),rows=baseline.cases.filter(r=>r.level===i+1);
  assert.deepEqual(runs.map(r=>r.id),rows.map(r=>r.scenario));
  for(const [k,run]of runs.entries()){
    const measured=measure(PipsTowerSession,i,run.steps);
    assert.deepEqual(measured,rows[k].expected,run.id);
    if(run.id==='solution')assert(measured.won,'authored solution must remain solvable');
    if(run.id.startsWith('trap-'))assert(!measured.won,'authored trap must remain a losing path');
  }
});
