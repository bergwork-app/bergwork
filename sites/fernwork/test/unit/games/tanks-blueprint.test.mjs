import test from 'node:test';
import assert from 'node:assert/strict';
import { tanks } from '../../../tools/js/games/tanks.js';
import { W, H } from '../../../tools/js/games/tanks-levels.js';
import { Blueprint, BRUSHES, PALETTES, template, inspect, encode, decode } from '../../../tools/js/games/tanks-blueprint.js';

test('a challenge shares just the drawing, region and gold time with all forty pieces round-tripping', () => {
  const keys=PALETTES.flatMap(([,letters])=>[...letters]);
  assert.equal(keys.length,40);
  assert.deepEqual(new Set(keys),new Set(Object.keys(BRUSHES)));
  const d={world:3,tiles:keys.join('').repeat(6),par:240};
  assert.deepEqual(decode(encode({...d,stars:3,coins:100})),d);
  for (const i of [0,1,2,3]) {
    const drawing=template(i), code=encode(drawing);
    assert.deepEqual(decode(code),drawing);
    assert.ok(inspect(drawing).level);
    for(const text of [code.slice(0,-1),code+'A', code+'AZ', 'BB1.0.10.-A', 'BB1.4.10.AA', 'a'.repeat(601)])assert.equal(decode(text),null);
  }
});
test('strokes, mirror direction, one player, erase, redo and clear are reversible', () => {
  const d=new Blueprint();
  const first=d.drawing;
  d.clear();d.start();
  for(let i=0;i<5;i++)d.paint(i,'#');
  d.paint(5,'/');d.paint(6,'>');
  d.paint(24,'P');d.paint(25,'P');
  d.paint(30,'B');d.finish();
  const placed=d.drawing;
  assert.equal(placed.tiles[24],'.');
  assert.equal(placed.tiles[25],'P');
  assert.ok(inspect(placed).level);
  d.mirror();
  assert.equal(d.drawing.tiles[14],'j');
  assert.equal(d.drawing.tiles[13],'<');
  assert.equal(d.drawing.tiles[28],'B');
  d.mirror();assert.deepEqual(d.drawing,placed);
  d.undo();d.undo();d.undo();
  assert.equal(d.drawing.tiles,'.'.repeat(W*H));
  d.undo();assert.deepEqual(d.drawing,first);
  d.redo();d.redo();assert.deepEqual(d.drawing,placed);
  d.clear();assert.equal(d.redoStack.length,0);
});
test('invalid layouts remain editable, with precise reasons before play', () => {
  const d=new Blueprint();
  const check=(tiles,issue)=>{
    d.clear();d.start();d.paint(0,'P');
    for(const [i,tile] of tiles)d.paint(i,tile);
    d.finish();
    const {level,error}=inspect(d.drawing);
    assert.equal(level,undefined);
    assert.match(error,issue);
    assert.deepEqual(decode(encode(d.drawing)),d.drawing);
  };
  check([[5,'O']],/pairs/);
  check([[3,'D']],/lever/);
  check([[4,'F'],[7,'H']],/one goal/);
  check([[19,'B']],/2 × 2/);
  check([[100,'B'],[121,'o']],/2 × 2/);
  check([[6,'2']],/start at 1/);
  check([[1,'#'],[W,'o'],[9,'F']],/cut off/);
  check(Array.from({length:13},(_,i)=>[i+1,'s']),/twelve/);
});
test('playtest is a new tank session, including on retry with no enemies in a time trial', () => {
  const d=new Blueprint();
  d.clear();d.start();d.paint(0,'P');d.paint(1,'F');d.finish();
  const {level}=inspect(d.drawing);
  assert.equal(level.mode,'race');
  const start=()=>tanks.create(0,{custom:level});
  const s=start();
  s.setMove(1,0);
  for(let i=0;i<150 && !s.result;i++)s.update(1/60);
  assert.ok(s.result.won);assert.equal(s.result.stars,3);
  assert.equal(start().cup.count,0);
  assert.ok(!tanks.create(0).cup);
  assert.equal(level.pieces[0].used,undefined);
});
