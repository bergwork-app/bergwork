import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const start = source.indexOf('function restoreViewportAnchor(');
const end = source.indexOf('\n// Page surfaces clip editor overlays', start);
assert.ok(start > 0 && end > start);

function harness() {
  const frames = [];
  const listeners = new Map();
  const viewport = {
    scrollLeft: 0, scrollTop: 0,
    querySelector: () => null,
    addEventListener: (type, handler) => listeners.set(type, handler),
    removeEventListener: type => listeners.delete(type),
  };
  const windowStub = { requestAnimationFrame: callback => { frames.push(callback); return frames.length; } };
  const restore = new Function('window', `${source.slice(start, end)}; return restoreViewportAnchorOverFrames;`)(windowStub);
  const runFrame = () => { const next = frames.shift(); if (next) next(); return Boolean(next); };
  return { viewport, listeners, restore, runFrame, pending: () => frames.length };
}

test('the anchor holds the view while nothing else happens', async () => {
  const { viewport, restore, runFrame, listeners } = harness();
  const done = restore({ current: viewport }, { scrollLeft: 120, scrollTop: 900 }, { current: 2 }, 3);
  viewport.scrollTop = 0;
  while (runFrame());
  assert.equal(await done, true);
  assert.deepEqual([viewport.scrollLeft, viewport.scrollTop], [120, 900]);
  assert.equal(listeners.size, 0, 'listeners are removed when the hold ends');
});

test('user input ends the hold instead of snapping the view back', async () => {
  const { viewport, restore, runFrame, listeners, pending } = harness();
  const done = restore({ current: viewport }, { scrollLeft: 0, scrollTop: 900 }, { current: 2 }, 18);
  runFrame();
  assert.equal(viewport.scrollTop, 900);
  // The user pans away while pages are still re-mounting.
  listeners.get('pointerdown')();
  viewport.scrollTop = 2400;
  runFrame();
  await done;
  assert.equal(viewport.scrollTop, 2400);
  assert.equal(pending(), 0);
  assert.equal(listeners.size, 0);
});

test('a zoom change ends the hold too', async () => {
  const { viewport, restore, runFrame } = harness();
  const zoomRef = { current: 2 };
  const done = restore({ current: viewport }, { scrollLeft: 0, scrollTop: 900 }, zoomRef, 18);
  runFrame();
  zoomRef.current = 2.4;
  viewport.scrollTop = 1300;
  runFrame();
  await done;
  assert.equal(viewport.scrollTop, 1300);
});
