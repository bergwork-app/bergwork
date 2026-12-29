import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const shellSource = (await readFile(
  new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url),
  'utf8',
)).replace(/\r\n/g, '\n');
const start = shellSource.indexOf('function afterSelectionOutlinePaint(');
const end = shellSource.indexOf('\n\nfunction LocalizedEditor(', start);
assert.ok(start >= 0 && end > start, 'Could not locate the Inspector deferral helper.');
const scopeStart = shellSource.indexOf('function inspectorSelectionScopeKey(');
const scopeEnd = shellSource.indexOf('\n\nfunction makePageLayers(', scopeStart);
assert.ok(scopeStart >= 0 && scopeEnd > scopeStart, 'Could not locate the Inspector selection scope helper.');

const inspectorSelectionScopeKey = new Function(
  `${shellSource.slice(scopeStart, scopeEnd)}; return inspectorSelectionScopeKey;`,
)();

function runtime() {
  const frames = [];
  const cancelled = new Set();
  let nextFrameId = 1;
  const requestAnimationFrame = callback => {
    const id = nextFrameId++;
    frames.push({ callback, id });
    return id;
  };
  const cancelAnimationFrame = id => cancelled.add(id);
  const schedule = new Function(
    'requestAnimationFrame',
    'cancelAnimationFrame',
    `${shellSource.slice(start, end)}; return afterSelectionOutlinePaint;`,
  )(requestAnimationFrame, cancelAnimationFrame);
  const paint = () => {
    const batch = frames.splice(0);
    batch.forEach(({ callback, id }) => {
      if (!cancelled.has(id)) callback(performance.now());
    });
  };
  return { schedule, paint, frames };
}

test('Properties receives selection only after one outline paint', () => {
  const { schedule, paint, frames } = runtime();
  let mounted = false;
  schedule(() => { mounted = true; });
  assert.equal(mounted, false);
  assert.equal(frames.length, 1);
  paint();
  assert.equal(mounted, false, 'the first frame is reserved for the selection outline');
  assert.equal(frames.length, 1);
  paint();
  assert.equal(mounted, true);
});

test('a superseded selection cancels its deferred Inspector update', () => {
  const { schedule, paint } = runtime();
  let mounted = false;
  const cancel = schedule(() => { mounted = true; });
  paint();
  cancel();
  paint();
  assert.equal(mounted, false);
});

test('Inspector projection identity follows the document and page carrying a layer', () => {
  const source = inspectorSelectionScopeKey('doc-a', 'page-1', 'image:7');
  assert.notEqual(inspectorSelectionScopeKey('doc-a', 'page-2', 'image:7'), source);
  assert.notEqual(inspectorSelectionScopeKey('doc-b', 'page-1', 'image:7'), source);
  assert.equal(inspectorSelectionScopeKey('doc-a', 'page-1', 'image:7'), source);
});
