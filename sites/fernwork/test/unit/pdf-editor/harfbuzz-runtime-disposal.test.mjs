import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { addDeterministicHarfBuzzDisposal } from '../../../../../packages/pdf-editor/src/pdf-editor/text/harfbuzz-runtime-disposal.js';

const upstream = await readFile(new URL(
  '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
), 'utf8');

test('HarfBuzz 1.4 runtime shim adds guarded idempotent deterministic disposal', () => {
  const patched = addDeterministicHarfBuzzDisposal(upstream, '1.4.0');
  assert.equal((patched.match(/const token = \{\};/g) || []).length, 2);
  assert.equal((patched.match(/registry\.unregister\(token\)/g) || []).length, 2);
  assert.equal((patched.match(/obj\.destroy =/g) || []).length, 1);
  assert.equal((patched.match(/this\.destroy =/g) || []).length, 1);
  assert.match(patched, /if \(disposed\) return;/);
  assert.throws(
    () => addDeterministicHarfBuzzDisposal(patched, '1.4.0'),
    /does not match the reviewed disposal shim anchors/,
  );
  assert.throws(
    () => addDeterministicHarfBuzzDisposal(upstream, '1.5.0'),
    /Unsupported harfbuzzjs runtime/,
  );

  const registrations = [];
  const registry = {
    register(target, cleanup, token) { registrations.push({ target, cleanup, token }); },
    unregister(token) { return registrations.some(item => item.token === token); },
  };
  const trackStart = patched.indexOf('function track(obj, destroy)');
  const trackEnd = patched.indexOf('\n/**', trackStart);
  const trackedDestroys = [];
  const tracked = new Function('registry', 'destroy',
    `${patched.slice(trackStart, trackEnd)}; const obj = { ptr: 17 }; track(obj, destroy); return obj;`,
  )(registry, ptr => trackedDestroys.push(ptr));
  tracked.destroy();
  tracked.destroy();
  registrations[0].cleanup();
  assert.deepEqual(trackedDestroys, [17]);

  const fontStart = patched.indexOf('var Font = class Font {');
  const fontEnd = patched.indexOf('\n\t/** The', fontStart);
  const nativeCalls = [];
  const exports = {
    hb_font_reference: ptr => ptr,
    hb_font_create: ptr => ptr,
    hb_font_destroy: ptr => nativeCalls.push(['font', ptr]),
    hb_draw_funcs_destroy: ptr => nativeCalls.push(['draw', ptr]),
  };
  const Module = { removeFunction: ptr => nativeCalls.push(['callback', ptr]) };
  const font = new Function('registry', 'exports', 'Module',
    `${patched.slice(fontStart, fontEnd)}\n}; return new Font(23);`,
  )(registry, exports, Module);
  Object.assign(font.drawPtrs, {
    drawFuncsPtr: 29, moveToPtr: 31, lineToPtr: 37, cubicToPtr: 41, quadToPtr: 43, closePathPtr: 47,
  });
  font.destroy();
  font.destroy();
  registrations.at(-1).cleanup();
  assert.deepEqual(nativeCalls, [
    ['font', 23], ['draw', 29], ['callback', 31], ['callback', 37],
    ['callback', 41], ['callback', 43], ['callback', 47],
  ]);
});
