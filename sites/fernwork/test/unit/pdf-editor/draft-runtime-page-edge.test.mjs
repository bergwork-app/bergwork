// The draft runtime keeps an upright object's handles to the page while a gesture moves it (page-edge-grips-last):
// the room to each page edge (--oo-pdf-room-*) and the set of shown handles (data-page-edge) follow every frame, and a
// rolled-back gesture puts React's values back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { InteractionDraftRuntime } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/draft-runtime.js';
import { pageRoomStyle, visibleResizeHandles } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/object-handle-styles.js';

const PAGE = { width: 600, height: 800, rotation: 0 };

function fakeStyle(values) {
  const props = new Map();
  return {
    ...values,
    transform: 'none',
    transformOrigin: '',
    getPropertyValue: name => props.get(name) ?? '',
    setProperty: (name, value) => props.set(name, String(value)),
  };
}

function handle(name, pageEdge) {
  const classList = Object.assign(['oo-pdf-resize', name], { contains(token) { return this.includes(token); } });
  return { classList, dataset: { pageEdge }, hasPointerCapture: () => false };
}

/** An object as the shell renders it: box, room vars, the four corners with their page-edge state. */
function fakeObject(box) {
  const style = fakeStyle({ left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
  for (const [name, value] of Object.entries(pageRoomStyle(box, PAGE, 1))) style.setProperty(name, value);
  const shown = new Set(visibleResizeHandles(['nw', 'ne', 'se', 'sw'], box, PAGE, 1));
  const children = ['nw', 'ne', 'se', 'sw'].map(name => handle(name, shown.has(name) ? 'shown' : 'hidden'));
  return {
    style,
    dataset: {},
    children,
    closest: () => null,
    getBoundingClientRect: () => ({ left: box.left, top: box.top, width: box.width, height: box.height }),
  };
}

const room = element => Object.fromEntries(['left', 'top', 'right', 'bottom']
  .map(side => [`--oo-pdf-room-${side}`, element.style.getPropertyValue(`--oo-pdf-room-${side}`)]));
const shownHandles = element => element.children.filter(node => node.dataset.pageEdge === 'shown')
  .map(node => node.classList[1]);

test('a held move towards the right edge and back: the room and the shown corners follow each frame', () => {
  const runtime = new InteractionDraftRuntime();
  const element = fakeObject({ left: 400, top: 300, width: 20, height: 20 });
  assert.deepEqual(shownHandles(element), ['nw', 'ne', 'se', 'sw']);
  runtime.begin(1, element);
  // As far past the edge as a move goes: half of the object on the page.
  runtime.updateTranslation(1, 190, 0);
  assert.deepEqual(room(element), pageRoomStyle({ left: 590, top: 300, width: 20, height: 20 }, PAGE, 1));
  assert.deepEqual(room(element)['--oo-pdf-room-right'], '-10px');
  assert.deepEqual(shownHandles(element), visibleResizeHandles(['nw', 'ne', 'se', 'sw'],
    { left: 590, top: 300, width: 20, height: 20 }, PAGE, 1));
  assert.deepEqual(shownHandles(element), ['nw', 'sw']);
  // Back on the page within the same gesture.
  runtime.updateTranslation(1, -100, 0);
  assert.deepEqual(room(element), pageRoomStyle({ left: 300, top: 300, width: 20, height: 20 }, PAGE, 1));
  assert.deepEqual(shownHandles(element), ['nw', 'ne', 'se', 'sw']);
});

test('a move that starts at the edge and goes back into the page shows the far corners again', () => {
  const runtime = new InteractionDraftRuntime();
  const element = fakeObject({ left: 590, top: 300, width: 20, height: 20 });
  assert.deepEqual(shownHandles(element), ['nw', 'sw']);
  runtime.begin(2, element, { positionalRects: new Map([[element, { x: 590, y: 300, w: 20, h: 20 }]]) });
  runtime.updateTranslation(2, -200, 40);
  assert.equal(element.style.left, '390px');
  assert.deepEqual(room(element), pageRoomStyle({ left: 390, top: 340, width: 20, height: 20 }, PAGE, 1));
  assert.deepEqual(shownHandles(element), ['nw', 'ne', 'se', 'sw']);
});

test('a resize towards the bottom edge pulls the room in; a rolled-back gesture restores React\'s values', () => {
  const runtime = new InteractionDraftRuntime();
  const element = fakeObject({ left: 100, top: 700, width: 80, height: 60 });
  const before = room(element);
  runtime.begin(3, element);
  runtime.updateRect(3, { x: 100, y: 700, w: 80, h: 140 }, 1);
  assert.equal(room(element)['--oo-pdf-room-bottom'], '-40px');
  assert.equal(room(element)['--oo-pdf-room-top'], '700px');
  runtime.end(3, { commit: false });
  assert.deepEqual(room(element), before);
  assert.deepEqual(shownHandles(element), ['nw', 'ne', 'se', 'sw']);
});

test('the handle being pulled stays shown even where it would touch another one', () => {
  const runtime = new InteractionDraftRuntime();
  const element = fakeObject({ left: 300, top: 300, width: 40, height: 40 });
  const se = element.children.find(node => node.classList[1] === 'se');
  se.hasPointerCapture = id => id === 4;
  runtime.begin(4, element);
  // Shrunk to a sliver: the corners crowd each other.
  runtime.updateRect(4, { x: 300, y: 300, w: 2, h: 2 }, 1);
  assert.ok(shownHandles(element).includes('se'));
});

test('an element without room values (turned shape, text) is left as it is', () => {
  const runtime = new InteractionDraftRuntime();
  const element = { style: fakeStyle({ left: '10px', top: '10px', width: '20px', height: '20px' }), dataset: {}, children: [],
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 20, height: 20 }) };
  runtime.begin(5, element);
  runtime.updateTranslation(5, 5000, 0);
  assert.equal(element.style.getPropertyValue('--oo-pdf-room-right'), '');
});

test('a move lifted out of the page clip (wholly beside it) keeps every handle at its corner', () => {
  const runtime = new InteractionDraftRuntime();
  const element = fakeObject({ left: 590, top: 300, width: 20, height: 20 });
  let lifted = false;
  element.closest = selector => (lifted && selector.includes('is-cross-drag-source') ? {} : null);
  runtime.begin(6, element);
  runtime.updateTranslation(6, 200, 0);
  assert.deepEqual(shownHandles(element), []);
  // trackDropPage lifts the clip after the frame was written and refreshes the handles.
  lifted = true;
  assert.equal(runtime.refreshPageEdges(6), true);
  assert.equal(element.style.getPropertyValue('--oo-pdf-room-right'), '999px');
  assert.deepEqual(shownHandles(element), ['nw', 'ne', 'se', 'sw']);
});

test('released elsewhere than the last frame (the grab area), the accepted gesture takes the room from the box it has now', () => {
  const runtime = new InteractionDraftRuntime();
  const element = fakeObject({ left: 300, top: 300, width: 20, height: 20 });
  runtime.begin(7, element, { positionalRects: new Map([[element, { x: 300, y: 300, w: 20, h: 20 }]]) });
  // The last frame: wholly beside the page (clip on in this fake): no handle shows.
  runtime.updateTranslation(7, 400, 0);
  assert.deepEqual(shownHandles(element), []);
  const draft = runtime.end(7, { commit: true });
  // The release keeps half of it on the page; React writes left, but not data-page-edge (its value did not change).
  element.style.left = '590px';
  draft.accept();
  assert.deepEqual(room(element), pageRoomStyle({ left: 590, top: 300, width: 20, height: 20 }, PAGE, 1));
  assert.deepEqual(shownHandles(element), ['nw', 'sw']);
});
