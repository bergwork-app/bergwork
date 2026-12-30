import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pipsTower} from '../../../tools/js/games/pips-tower.js';
import {clockKey} from '../../../tools/js/games/pips-clockwork.js';
import {CARD_PAR,unroll,cardFraming} from '../../../tools/js/games/pips-winding.js';
import * as Profile from '../../../tools/js/games/profile.js';

// Test cards are intentionally absent from the shipped level and hint data.
const examples=[
  '21','21','112','1221','1121','12133','123b3','22312','13b23','3123d1','113c23',
  '21','123','2313','112b32','213bb','231c','1132c','23312d','12231d','233112d','231c3',
  '12','232123','2113231','13','213b','321cc','22213d','1234d','342122','1344c2d2','1243dd',
  '22211','331323','312b332','3412cb','1114c324','1134c22','42234c1b31','24331db','1234d3','234b13b4','143bb223d12',
];

const play=i=>pipsTower.create(i,{cup:'pips-clockwork'});
const run=s=>{
  assert.equal(s.roll.start(s),true);
  for(let n=0;n<2000&&s.clock.film;n++)s.update(1/60);
  assert.ok(!s.clock.film);
};

test('all 44 printed budgets are achievable using the same switches, gears and physical clock',()=>{
  Profile.resetProfile();
  let longer=0;
  assert.equal(CARD_PAR.length,44);
  assert.equal(examples.length,44);
  for (const [i,card] of examples.entries()) {
    const s=play(i), r=s.roll, before=clockKey(s.clock.state);
    assert.equal(r.best,'');
    assert.equal(card.length,CARD_PAR[i]);
    assert.ok(r.toggle(s));
    for (const mark of card) {
      if('1234'.includes(mark))assert.ok(s.key('Digit'+mark,true));
      else assert.ok(r.press(s,mark));
    }
    assert.equal(r.code,card);
    assert.equal(clockKey(s.clock.state),before);
    assert.equal(s.pulled,0);
    run(s);
    assert.equal(s.result?.won,true,s.L.name);
    assert.equal(s.result.stars,3);
    assert.ok(r.gold);
    assert.equal(s.pulled,r.turns.length);
    if(s.pulled>s.clock.par)longer++;
    assert.equal(play(i).roll.best,card);
  }
  assert.ok(longer>=10);
  assert.equal(Object.keys(Profile.game('pips-clockwork').cards).length,44);
  assert.equal(Profile.game('pips-tower').cards,undefined);
});

test('a card rewinds as one unit including mid-fall and restarts from its own origin',()=>{
  Profile.resetProfile();
  const s=play(0),r=s.roll;
  r.toggle(s);
  s.pull(0);run(s);
  for(let i=0;i<60;i++)s.update(1/60);
  assert.equal(s.result.won,false);
  assert.ok(s.rewind());
  assert.equal(s.pulled,0);assert.equal(r.code,'1');
  assert.equal(s.result,null);assert.ok(r.writing);
  assert.ok(s.rewind());
  assert.equal(r.code,'');
  r.toggle(s);s.pull(1);while(s.clock.film)s.update(1/60);
  const snapshot=clockKey(s.clock.state);
  r.toggle(s);s.pull(0);r.start(s);s.update(.05);
  assert.ok(s.clock.film);assert.equal(s.pull(0),false);
  assert.ok(r.recall(s));
  assert.equal(clockKey(s.clock.state),snapshot);
  assert.equal(s.pulled,1);
  assert.equal(s.past.length,1);
  run(s);assert.ok(s.result.won);
  assert.equal(r.gold,false);
  assert.equal(Profile.game('pips-clockwork').cards,undefined);
});

test('repeat windows are bounded and point back to the active card notch',()=>{
  const keys=[0,1,2,3];
  assert.deepEqual(unroll('12bc',keys),{turns:'1212212',owners:'ABCCDDD'});
  for(const text of ['<','*','b12','2c','12d','0','5','d'.repeat(13),{},null])
    assert.equal(unroll(text,keys),null);
  assert.equal(unroll('4',[0,1,2]),null);
  const s=play(1);s.roll.toggle(s);s.pull(1);run(s);
  assert.equal(s.roll.review,true);
  assert.ok(s.roll.recall(s));
  assert.equal(s.pulled,0);
});

test('portrait framing fits all the working rows between the two rails',()=>{
  for(const [w,h] of [[320,476],[390,788],[705,825],[768,980]]) {
    const {scale,offset}=cardFraming(w,h);
    assert.ok(h/2+offset+(45-280)*scale>=59);
    assert.ok(h/2+offset+(522-280)*scale<=h-163);
  }
  assert.equal(cardFraming(740,356),null);
  assert.equal(cardFraming(1160,810),null);
});
