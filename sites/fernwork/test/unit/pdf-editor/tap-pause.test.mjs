// A double tap belongs to the object its first tap hit (phone-double-tap-opens-no-line).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDoubleTap } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/tap-pause.js';

const line = (writing = false) => {
  const node = { isConnected: true, writing, closest: () => node, contains: other => other === node, querySelector: () => (node.writing ? {} : null) };
  return node;
};
function setup() {
  const opened = []; const waiting = [];
  const taps = createDoubleTap({ open: (node, point) => opened.push([node, point.clientX]), later: task => waiting.push(task) });
  const at = (target, x, timeStamp, more = {}) => ({ target, clientX: x, clientY: 100, timeStamp, pointerType: 'touch', isPrimary: true, ...more });
  const tap = (target, x, time, slip = 0) => { taps.press(at(target, x, time)); taps.release(at(target, x + slip, time + 40)); };
  const settle = () => { while (waiting.length) waiting.shift()(); };
  return { taps, tap, opened, settle };
}
const click = (target, isTrusted = true) => {
  const event = { target, isTrusted, stopped: false, stopImmediatePropagation() { event.stopped = true; }, preventDefault() {} };
  return event;
};

test('two quick taps open the first line, also where the page moved and the second one hit something else', () => {
  const { tap, opened, settle } = setup();
  const [first, other] = [line(), line()];
  tap(first, 50, 1000);
  tap(other, 52, 1160);
  settle();
  assert.deepEqual(opened, [[first, 50]]);
});

test('the browser\'s own double click on the line is enough; one on something else is held back', () => {
  const { taps, tap, opened, settle } = setup();
  const [first, other] = [line(), line()];
  tap(first, 50, 1000); tap(first, 50, 1160);
  const own = click(first);
  taps.doubleClick(own);
  settle();
  assert.equal(own.stopped, false);
  assert.deepEqual(opened, []);

  tap(first, 50, 3000); tap(other, 50, 3160);
  const wrong = click(other);
  taps.doubleClick(wrong);
  settle();
  assert.equal(wrong.stopped, true);
  assert.deepEqual(opened, [[first, 50]]);
});

test('two slow taps, two taps apart, a swipe, a mouse and taps while the line is written open nothing', () => {
  const { taps, tap, opened, settle } = setup();
  const node = line();
  tap(node, 50, 1000); tap(node, 50, 1500);
  tap(node, 50, 3000); tap(node, 120, 3160);
  tap(node, 50, 5000); tap(node, 50, 5160, 40);
  for (const time of [7000, 7100]) {
    taps.press({ target: node, clientX: 50, clientY: 100, timeStamp: time, pointerType: 'mouse', isPrimary: true });
    taps.release({ target: node, clientX: 50, clientY: 100, timeStamp: time + 20, pointerType: 'mouse' });
  }
  const written = line(true);
  tap(written, 50, 9000); tap(written, 50, 9160);
  settle();
  assert.deepEqual(opened, []);
});

test('a press the editor gives again once the page is ready is no second tap', () => {
  const { taps, tap, opened, settle } = setup();
  const node = line();
  tap(node, 50, 1000);
  const again = { target: node, clientX: 50, clientY: 100, timeStamp: 1060, pointerType: 'touch', isPrimary: true, isTrusted: false };
  taps.press(again); taps.release(again);
  settle();
  assert.deepEqual(opened, []);
  tap(node, 50, 1200); // the finger's own second tap still counts
  settle();
  assert.deepEqual(opened, [[node, 50]]);
});

test('a line that is written in already, or is gone, is not opened again', () => {
  const { tap, opened, settle } = setup();
  const [writing, gone] = [line(), line()];
  tap(writing, 50, 1000); tap(writing, 50, 1160);
  writing.writing = true;
  settle();
  tap(gone, 50, 3000); tap(gone, 50, 3160);
  gone.isConnected = false;
  settle();
  assert.deepEqual(opened, []);
});

test('the page moves after a tap, not while a finger is down and not after a drag', async t => {
  const listeners = {};
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 10_000;
  t.mock.method(performance, 'now', () => now);
  globalThis.window = { addEventListener: (type, then) => { (listeners[type] ||= []).push(then); }, setTimeout, clearTimeout };
  try {
    const { afterTap } = await import('../../../../../packages/pdf-editor/src/pdf-editor/interaction/tap-pause.js?with-window');
    const fire = (type, x) => { for (const then of listeners[type]) then({ pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: x, clientY: 0, timeStamp: now, target: null }); };
    const pass = ms => { for (let i = 0; i < ms; i += 10) { now += 10; t.mock.timers.tick(10); } };
    const ran = [];
    const start = name => { afterTap(() => ran.push(`${name}: page`), { movesPage: true }); afterTap(() => ran.push(`${name}: card`)); };

    fire('pointerdown', 0); fire('pointerup', 0); start('tap');
    pass(300); assert.deepEqual(ran.splice(0), []);
    pass(50); assert.deepEqual(ran.splice(0), ['tap: page', 'tap: card']);

    fire('pointerdown', 0); fire('pointerup', 0); start('held');
    pass(100); fire('pointerdown', 0); pass(1000);
    assert.deepEqual(ran.splice(0), [], 'nothing under the finger');
    fire('pointerup', 0); pass(400);
    assert.deepEqual(ran.splice(0), ['held: page', 'held: card']);

    fire('pointerdown', 0); fire('pointerup', 0); start('dragged');
    pass(100); fire('pointerdown', 0); fire('pointermove', 30); pass(500); fire('pointerup', 30); pass(400);
    assert.deepEqual(ran.splice(0), ['dragged: card']);

    fire('pointerdown', 0); fire('pointerup', 0); start('swiped');
    pass(100); fire('pointerdown', 0); fire('pointercancel', 0); pass(400);
    assert.deepEqual(ran.splice(0), ['swiped: card']);
  } finally { delete globalThis.window; }
});
