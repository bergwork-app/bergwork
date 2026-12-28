import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MomoSession } from '../../../tools/js/games/momo.js';
import { playLevel } from './momo-bot.mjs';

const baseline=JSON.parse(readFileSync(new URL('./arena-mechanics-baseline.json',import.meta.url)));
// Diagnostic isolation only: development remains visible, while the deliberate
// +20 HP / +12% damage bonuses are removed to compare the inherited combat rules.
// Production MomoSession is separately covered by momo.test and momo-fernworld.test.
class WithoutEvolutionBonus extends MomoSession {
  evolve(){const hp=this.hp,max=this.maxHp;super.evolve();this.hp=hp;this.maxHp=max;this.damageScale=1;}
}
const mechanics=r=>{const{reason,...rest}=r;return JSON.parse(JSON.stringify(rest));};
for(const row of baseline.levels) test(`arena level ${row.level}: inherited combat matches the pre-port bot and idle outcomes`,()=>{
  for(const mode of ['bot','idle']) assert.deepEqual(mechanics(playLevel(WithoutEvolutionBonus,row.level-1,mode)),row[mode],mode);
});
