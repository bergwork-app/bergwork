import test from 'node:test';
import assert from 'node:assert/strict';
import { MoveSnapRuntime } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/move-snap-runtime.js';

function fixture() {
  const runtime = new MoveSnapRuntime();
  const nodes = new Set();
  let reads = 0;
  let created = 0;
  const state = { enabled: true, pageRect: { x: 0, y: 0, w: 500, h: 600 }, selectedIds: ['moving'],
    items: () => { reads++; return [
      { id: 'moving', rect: { x: 30, y: 40, w: 50, h: 20 } },
      { id: 'target', rect: { x: 150, y: 200, w: 80, h: 40 } },
    ]; } };
  const surface = {
    ownerDocument: { createElement: () => {
      created++;
      const node = { style: {}, dataset: {}, setAttribute: () => {},
        append: child => { node.firstChild = child; child.parentNode = node; },
        remove: () => { nodes.delete(node); node.parentNode = null; } };
      return node;
    } },
    append: node => { nodes.add(node); node.parentNode = surface; },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 500, bottom: 600 }),
  };
  const unregister = runtime.register(surface, () => state);
  const element = { closest: () => surface };
  const event = { clientX: 152, clientY: 201, shiftKey: false, altKey: false };
  return { runtime, state, nodes, surface, element, event, unregister, reads: () => reads, created: () => created };
}

test('move snap runtime indexes once, snaps preview and cleans guides on completion', () => {
  const f = fixture();
  assert.equal(f.runtime.begin(1, f.element), true);
  for (let index = 0; index < 5; index++) {
    const result = f.runtime.resolve(1, 122, 161, f.event, 1);
    assert.equal(result.dx, 120);
    assert.equal(result.dy, 160);
    assert.equal(f.nodes.size, 2);
  }
  assert.equal(f.reads(), 1);
  assert.equal(f.created(), 2, 'two guide nodes are reused across pointer frames');
  f.runtime.resolve(1, 122, 161, { ...f.event, altKey: true }, 1);
  assert.equal(f.nodes.size, 0);
  f.runtime.resolve(1, 122, 161, f.event, 1);
  assert.equal(f.nodes.size, 2);
  assert.equal(f.created(), 2, 'Ctrl-release reattaches the same guide nodes');
  assert.equal(f.runtime.end(1), true);
  assert.equal(f.nodes.size, 0);
});

test('Ctrl, leaving page, disabling and unregister remove stale guides without changing free movement', () => {
  for (const override of [{ altKey: true }, { clientX: 501 }, { disabled: true }]) {
    const f = fixture();
    f.runtime.begin(1, f.element);
    f.runtime.resolve(1, 122, 161, f.event, 1);
    if (override.disabled) f.state.enabled = false;
    const result = f.runtime.resolve(1, 122, 161, { ...f.event, ...override }, 1);
    assert.equal(result.dx, 122);
    assert.equal(result.dy, 161);
    assert.equal(f.nodes.size, 0);
    f.unregister();
    assert.equal(f.runtime.end(1), false);
  }
});

test('disabled or stale selections do not start snapping; multi-selection excludes every member', () => {
  const f = fixture();
  f.state.enabled = false;
  assert.equal(f.runtime.begin(1, f.element), false);
  f.state.enabled = true;
  f.state.selectedIds = ['missing'];
  assert.equal(f.runtime.begin(1, f.element), false);
  f.state.selectedIds = ['moving', 'target'];
  assert.equal(f.runtime.begin(1, f.element), true);
  const result = f.runtime.resolve(1, 2, 1, f.event, 1);
  assert.equal(result.dx, 2);
  assert.equal(result.dy, 1);
  assert.equal(result.guides.length, 0);
});

test('distance feedback measures the real gap, reuses nodes, and disappears on Ctrl or overlap', () => {
  const f = fixture();
  f.runtime.begin(1, f.element);
  for (let index = 0; index < 8; index++) f.runtime.resolve(1, 122, 31, f.event, 1);
  const distance = [...f.nodes].find(node => node.dataset.pdfSnapDistance === 'x');
  assert.ok(distance);
  assert.equal(distance.dataset.distancePt, '109');
  assert.equal(distance.firstChild.textContent, '109 pt');
  assert.equal(distance.style.top, '91px');
  assert.equal(distance.style.height, '109px');
  assert.equal(f.created(), 3, 'one guide, one measurement and one label are pooled');
  f.runtime.resolve(1, 122, 31, { ...f.event, altKey: true }, 1);
  assert.equal(f.nodes.size, 0);
  f.runtime.resolve(1, 122, 31, f.event, 1);
  assert.equal(f.created(), 3);
  assert.equal(distance.parentNode != null, true);
  f.runtime.resolve(1, 122, 165, f.event, 1);
  assert.equal(distance.parentNode, null, 'overlapping objects have no gap label');
  f.runtime.end(1);
  assert.equal(f.nodes.size, 0);
});

test('page-edge distance labels stay inside the sheet without pointer-frame layout reads', () => {
  const f = fixture();
  f.runtime.begin(1, f.element);
  f.runtime.resolve(1, -29, 31, f.event, 1);
  const distance = [...f.nodes].find(node => node.dataset.pdfSnapDistance === 'x');
  assert.ok(distance);
  assert.equal(distance.style.left, '0px');
  assert.equal(distance.firstChild.style.left, '38px');
  f.runtime.resolve(1, 418, 31, f.event, 1);
  assert.equal(distance.style.left, '500px');
  assert.equal(distance.firstChild.style.left, '-38px');
  f.runtime.end(1);
  assert.equal(f.nodes.size, 0);
});

test('control bounds are captured once and translated with the resolved preview', () => {
  const f = fixture();
  let controlReads = 0;
  f.element.querySelectorAll = () => [{ getBoundingClientRect: () => {
    controlReads++;
    return { left: 120, top: 10, width: 44, height: 44 };
  } }];
  f.runtime.begin(1, f.element);
  for (let index = 0; index < 5; index++) f.runtime.resolve(1, 122, 31, f.event, 1);
  assert.equal(controlReads, 1);
  assert.equal(f.reads(), 1);
  f.runtime.end(1);
});

test('a scrolled page cannot place distance feedback behind the viewport toolbar', () => {
  const f = fixture();
  f.surface.closest = () => ({ getBoundingClientRect: () => ({ left: 0, top: 80, right: 500, bottom: 500 }) });
  f.runtime.begin(1, f.element);
  f.runtime.resolve(1, -29, 100, f.event, 1);
  const distance = [...f.nodes].find(node => node.dataset.pdfSnapDistance === 'x');
  assert.ok(distance);
  const centerY = parseFloat(distance.style.top) + parseFloat(distance.firstChild.style.top);
  assert.ok(centerY - 13 >= 80);
  assert.ok(centerY + 13 <= 500);
});
