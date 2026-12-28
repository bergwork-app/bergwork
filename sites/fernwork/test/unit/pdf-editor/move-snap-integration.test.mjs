import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interactionDraftRuntime } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/draft-runtime.js';
import { moveSnapRuntime } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/move-snap-runtime.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/atomic-drag-gesture.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/page-drop-target.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/pdf-drag-session.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/ui/text-item.jsx', import.meta.url), 'utf8').replace(/^export /gmu, '');
// Umbau U5b2: TextItem's move (one of the dispatch statements) lives in interaction/text-item-drag.js.
const moveSources = shell + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/text-item-drag.js', import.meta.url), 'utf8');

test('actual drag arming starts snap once for moves and never for resize handles', () => {
  const start = shell.indexOf('function armPdfDrag(');
  const end = shell.indexOf('\nfunction ', start + 1);
  assert.ok(start >= 0 && end > start);
  const calls = [];
  const atomicArms = [];
  const arm = new Function('interactionDraftRuntime', 'moveSnapRuntime', 'shouldArmDrag', 'beginCrossPageElementDrag', 'window', 'setAtomicDragGesture',
    `${shell.slice(start, end)}; return armPdfDrag;`)(
    { begin: (...args) => calls.push(['draft', ...args]) },
    { begin: (...args) => calls.push(['snap', ...args]) },
    () => true, () => null, { clearTimeout: () => {} },
    (drag, usesComposition) => atomicArms.push({ drag, usesComposition }),
  );
  const element = { closest: () => null, setPointerCapture: () => {} };
  const drag = { element };
  assert.equal(arm(drag, { pointerId: 1 }), true);
  assert.equal(arm(drag, { pointerId: 1 }), true);
  assert.deepEqual(calls, [['draft', 1, element, { logicalRect: null, move: true }], ['snap', 1, element]]);
  assert.deepEqual(atomicArms, [{ drag, usesComposition: false }]);
  calls.length = 0;
  assert.equal(arm({ element, handle: 'se' }, { pointerId: 2 }), true);
  assert.deepEqual(calls, [['draft', 2, element, { logicalRect: null, move: false }]]);
  assert.equal(atomicArms.length, 2);
});

// Umbau U5f: TextEditObject moves with TextItem's handlers (interaction/text-item-drag.js), so its own dispatch statement
// (one of the seven, a resize branch) is gone: six, five of them with a resize branch.
test('all six actual move dispatch statements use resolved delta; five resize branches stay raw', () => {
  const lines = moveSources.split('\n').filter(line => line.includes('const { dx, dy } =') && line.includes('moveSnapRuntime.resolve'));
  assert.equal(lines.length, 6);
  assert.equal(lines.filter(line => line.includes('drag.handle ?')).length, 5);
  assert.ok(!moveSources.includes('constrainMoveDelta(rawDx, rawDy, event.shiftKey)'));
  for (const line of lines) {
    let calls = 0;
    const dispatch = new Function('drag', 'moveSnapRuntime', 'event', 'rawDx', 'rawDy', 'layoutZoom', `${line}; return { dx, dy };`);
    const runtime = { resolve(id, dx, dy, event, zoom) {
      calls++;
      assert.deepEqual([id, dx, dy, event.altKey, event.shiftKey, zoom], [7, 12, 19, true, false, 2]);
      return { dx: 11, dy: 18 };
    } };
    const event = { pointerId: 7, altKey: true, shiftKey: false };
    assert.deepEqual(dispatch({}, runtime, event, 12, 19, 2), { dx: 11, dy: 18 });
    assert.equal(calls, 1);
    if (line.includes('drag.handle ?')) {
      assert.deepEqual(dispatch({ handle: 'se' }, runtime, event, 12, 19, 2), { dx: 12, dy: 19 });
      assert.equal(calls, 1);
    }
  }
});

test('actual draft completion removes guides on both commit and cancellation, even after overlay unmount', () => {
  for (const commit of [true, false]) {
    const nodes = new Set();
    const surface = {
      ownerDocument: { createElement: () => {
        const node = { dataset: {}, style: {}, setAttribute() {}, remove() { nodes.delete(node); } };
        return node;
      } },
      append: node => nodes.add(node),
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 500, bottom: 600 }),
    };
    const unregister = moveSnapRuntime.register(surface, () => ({
      enabled: true, pageRect: { x: 0, y: 0, w: 500, h: 600 }, selectedIds: ['moving'],
      items: () => [{ id: 'moving', rect: { x: 10, y: 20, w: 30, h: 40 } }],
    }));
    assert.equal(moveSnapRuntime.begin(5, { closest: () => surface }), true);
    moveSnapRuntime.resolve(5, 241, 1, { clientX: 260, clientY: 50 }, 1);
    assert.ok(nodes.size);
    // No corresponding overlay draft after an unmount: cleanup still belongs
    // to the pointer ID, not the existence of an InteractionDraftRuntime entry.
    interactionDraftRuntime.end(5, { commit });
    assert.equal(nodes.size, 0);
    assert.equal(moveSnapRuntime.end(5), false);
    unregister();
  }
});
