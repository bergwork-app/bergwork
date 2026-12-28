import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrintTurns } from '../../../../../packages/pdf-editor/src/pdf-editor/rendering/print-turns.js';

const gate = () => { let open; const promise = new Promise(resolve => { open = resolve; }); return { promise, open }; };
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test('asked again while the last print is being finished, the next one follows by itself, once', async () => {
  const said = [], printed = [], turns = createPrintTurns({ say: text => said.push(text) }), dialog = gate(), printer = gate();
  const first = turns.run(async handedOver => { printed.push('one'); await dialog.promise; handedOver(); await printer.promise; });
  assert.equal(await turns.run(async () => { printed.push('too early'); }), false);
  dialog.open();
  await settle();
  assert.equal(await turns.run(async () => { printed.push('replaced'); }), false);
  assert.equal(await turns.run(async () => { printed.push('two'); }), false);
  assert.deepEqual(printed, ['one']);
  printer.open();
  assert.equal(await first, true);
  await settle();
  assert.deepEqual(printed, ['one', 'two']);
  assert.match(said[0], /still being prepared/u);
  assert.match(said[1], /The next one follows/u);
  assert.equal(await turns.run(async () => { printed.push('three'); }), true);
});

test('a print that fails frees the next one', async () => {
  const turns = createPrintTurns({ say: () => {} });
  await assert.rejects(turns.run(async () => { throw new Error('no paper'); }), /no paper/u);
  assert.equal(await turns.run(async () => {}), true);
});
