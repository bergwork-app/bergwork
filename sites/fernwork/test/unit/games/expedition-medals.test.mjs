import test from 'node:test';
import assert from 'node:assert/strict';
import * as Profile from '../../../tools/js/games/profile.js';
import { gameProgress } from '../../../tools/js/games/core.js';
import { medalGoal, levelMedal } from '../../../tools/js/games/expedition-medals.js';
import { fernRangers } from '../../../tools/js/games/fern-rangers.js';
import { pipsTower } from '../../../tools/js/games/pips-tower.js';
import { momo } from '../../../tools/js/games/momo.js';
import { tanks } from '../../../tools/js/games/tanks.js';

test('each of the 363 campaign boards has an independent optional objective', () => {
  const keys = new Set();
  for (const game of [pipsTower, fernRangers, tanks, momo]) for (const { id, levels } of game.cups ?? [game]) {
    const progress = game.createProgress?.(Profile, levels) ?? gameProgress(id, levels);
    levels.forEach((level,i) => {
      const key = progress.keys[i];
      const medal = levelMedal(Profile.profile(), id, key, level);
      assert.ok(medal.goal.length>0);
      assert.doesNotMatch(medal.label, /NaN|undefined|^0\b/);
      assert.equal(medal.earned, false);
      keys.add((key.gameId??id)+'/'+key.id);
    });
  }
  assert.equal(keys.size, 363);
});

test('one award per board, also when a save moves to another device', () => {
  Profile.resetProfile();
  const id='tanks', [level]=tanks.levels;
  const g=gameProgress(id,tanks.levels), k=g.keys[0];
  const award=()=>levelMedal(Profile.profile(),id,k,level).earned;
  const clear={won:true,stars:2,score:400,medal:true};
  g.finish(0,{...clear,won:false});
  assert.equal(award(),false);
  assert.equal(g.open(1),false);
  const a=g.finish(0,clear);
  assert.equal(a.coins,20+4+Profile.MEDAL_COINS);
  assert.equal(award(),true);
  assert.equal(g.open(1),true);
  const save=Profile.exportCode();
  Profile.resetProfile();
  Profile.importCode(save);
  assert.equal(g.finish(0,clear).coins,4);
  assert.equal(award(),true);
  assert.equal(levelMedal(Profile.profile(),'tanks-trickshot',k,tanks.cups[1].levels[0]).earned,false);
});

test('a clock rewind forfeits the optional badge, the original par is still worth three stars', () => {
  const cup=pipsTower.cups[1];
  const s=pipsTower.create(0,{cup:cup.id});
  const medal=medalGoal(cup.id,s.L);
  const run=key=>{
    s.key('Digit'+key,true);
    for(let i=0;i<240&&!s.result;i++)s.update(1/60);
  };
  run(2);
  assert.ok(s.rewind());
  run(2);run(1);
  assert.equal(s.result.stars,3);
  assert.equal(medal.met(s),false);
  assert.match(medal.status(s),/2\/2 turns · Undo used/);
});

test('optional thresholds count shots, rescued routes, trails or the bonus base', () => {
  const shot=medalGoal('tanks',tanks.levels[0]);
  assert.equal(shot.met({shots:1}),true);
  assert.match(shot.status({shots:1}),/^1\/\d+ shots$/);
  assert.equal(shot.met({shots:70}),false);
  const route=medalGoal('fern-rangers',fernRangers.levels[0]);
  assert.equal(route.met({convoy:{medals:1}}),true);
  assert.equal(route.met({convoy:{medals:0}}),false);
  const bonus=fernRangers.levels[44];
  assert.equal(medalGoal('fern-rangers',bonus).met({base:bonus.base}),true);
  const trail=medalGoal('momo',momo.levels[0]);
  assert.equal(trail.met({trials:{work:{won:1}}}),true);
  assert.equal(trail.met({trials:{work:{won:0}}}),false);
});
