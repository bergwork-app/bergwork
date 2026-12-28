import assert from 'node:assert/strict';
import test from 'node:test';
import { InteractionDraftRuntime } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/draft-runtime.js';

function element() {
  return {
    style: { left: '10px', top: '20px', width: '8px', height: '8px',
      transform: '', transformOrigin: '' },
    dataset: {},
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 8, height: 8 }),
  };
}

function zoomElement(surface, x, y, w = 24, h = 24) {
  return {
    style: { left: `${x * surface.pdfPageZoom}px`, top: `${y * surface.pdfPageZoom}px`,
      width: `${w * surface.pdfPageZoom}px`, height: `${h * surface.pdfPageZoom}px`,
      transform: '', transformOrigin: '' },
    dataset: {},
    closest: selector => selector === '.oo-pdf-page-surface' ? surface : null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h }),
  };
}

test('unsettled draft signal covers active and released holds until settlement', () => {
  const runtime = new InteractionDraftRuntime();
  const node = element();
  assert.equal(runtime.hasUnsettledDrafts(), false);
  runtime.begin(100, node);
  assert.equal(runtime.hasUnsettledDrafts(), true);
  const hold = runtime.end(100, { commit: true });
  assert.equal(runtime.hasUnsettledDrafts(), true);
  hold.accept();
  assert.equal(runtime.hasUnsettledDrafts(), false);
});

test('single rect rollback after zoom restores page geometry including zero and tiny sizes', () => {
  const runtime = new InteractionDraftRuntime();
  const surface = { pdfPageZoom: 1 };
  const node = zoomElement(surface, 0, -2, 2, 3);
  node.style.width = '8px';
  node.style.height = '8px';
  runtime.begin(101, node, { logicalRect: { x: 0, y: -2, w: 2, h: 3 } });
  runtime.updateRect(101, { x: 60, y: 10, w: 12, h: 14 }, 1);
  surface.pdfPageZoom = 4;
  runtime.end(101, { commit: false });
  assert.deepEqual([node.style.left, node.style.top, node.style.width, node.style.height],
    ['0px', '-8px', '8px', '12px']);
  assert.equal(node.dataset.pdfDraftOwner, undefined);
});

for (const order of ['successor-first', 'predecessor-first']) {
  test(`rejected predecessor and cancelled multi successor restore P0 at live zoom: ${order}`, () => {
    const runtime = new InteractionDraftRuntime();
    const surface = { pdfPageZoom: 1 };
    const first = zoomElement(surface, 0, 10);
    const second = zoomElement(surface, 288, 138);
    runtime.begin(102, first, { logicalRect: { x: 0, y: 10, w: 24, h: 24 } });
    runtime.updateRect(102, { x: 70, y: 10, w: 24, h: 24 }, 1);
    const predecessor = runtime.end(102, { commit: true });
    surface.pdfPageZoom = 2;
    first.style.left = '140px'; // A's optimistic P1 is now displayed at z1.
    second.style.left = '576px';
    const positionalRects = new Map([
      [first, { x: 70, y: 10, w: 24, h: 24 }],
      [second, { x: 288, y: 138, w: 24, h: 24 }],
    ]);
    runtime.begin(103, [first, second], { positionalRects });
    runtime.updateTranslation(103, 20, 5, 2);
    surface.pdfPageZoom = 3;
    // React repaints dimensions for the new zoom; the draft changed only
    // positions, so rollback must leave these current dimensions untouched.
    second.style.width = '72px';
    second.style.height = '72px';
    if (order === 'predecessor-first') predecessor.restore();
    runtime.end(103, { commit: false });
    if (order === 'successor-first') predecessor.restore();
    assert.deepEqual([first.style.left, first.style.top, first.style.width, first.style.height],
      ['0px', '30px', '72px', '72px']);
    assert.deepEqual([second.style.left, second.style.top, second.style.width, second.style.height],
      ['864px', '414px', '72px', '72px']);
    assert.equal(first.dataset.pdfDraftOwner, undefined);
    assert.equal(second.dataset.pdfDraftOwner, undefined);
  });
}

test('plain translation rollback preserves current zoom geometry while clearing its transform', () => {
  const runtime = new InteractionDraftRuntime();
  const surface = { pdfPageZoom: 1 };
  const node = zoomElement(surface, 10, 20);
  runtime.begin(104, node);
  runtime.updateTranslation(104, 30, 10, 1);
  surface.pdfPageZoom = 2;
  Object.assign(node.style, { left: '20px', top: '40px', width: '48px', height: '48px' });
  runtime.end(104, { commit: false });
  assert.deepEqual([node.style.left, node.style.top, node.style.width, node.style.height,
    node.style.transform], ['20px', '40px', '48px', '48px', '']);
});

test('multi-page begin captures each page zoom once and preserves mixed-page rollback', () => {
  const runtime = new InteractionDraftRuntime();
  const firstSurface = { pdfPageZoom: 1 };
  const secondSurface = { pdfPageZoom: 2 };
  for (const surface of [firstSurface, secondSurface]) {
    surface.contains = node => node.surface === surface;
  }
  const nodes = [
    zoomElement(firstSurface, 10, 20), zoomElement(firstSurface, 30, 40),
    zoomElement(secondSurface, 50, 60), zoomElement(secondSurface, 70, 80),
  ];
  const closestCalls = [0, 0, 0, 0];
  nodes.forEach((node, index) => {
    node.surface = index < 2 ? firstSurface : secondSurface;
    const closest = node.closest;
    node.closest = selector => { closestCalls[index] += 1; return closest(selector); };
  });
  const positionalRects = new Map(nodes.map((node, index) => [node,
    { x: 10 + index * 20, y: 20 + index * 20, w: 24, h: 24 }]));
  runtime.begin(105, nodes, { positionalRects });
  assert.deepEqual(closestCalls, [1, 0, 1, 0],
    'same-page members reuse the surface found for their first member');
  runtime.updateTranslation(105, 12, 5, 1);
  firstSurface.pdfPageZoom = 3;
  secondSurface.pdfPageZoom = 4;
  runtime.end(105, { commit: false });
  assert.deepEqual(nodes.map(node => [node.style.left, node.style.top]), [
    ['30px', '60px'], ['90px', '120px'], ['200px', '240px'], ['280px', '320px'],
  ]);
});

test('newer logical dimensions survive a delayed predecessor accept', () => {
  const runtime = new InteractionDraftRuntime();
  const node = element();
  runtime.begin(1, node);
  runtime.updateRect(1, { x: 10, y: 20, w: 59, h: 61 }, 0.1);
  const first = runtime.end(1, { commit: true });
  runtime.begin(2, node);
  runtime.updateRect(2, { x: 15, y: 25, w: 55, h: 57 }, 0.1);
  first.accept();
  assert.equal(node.dataset.pdfDraftWidth, '55');
  assert.equal(node.dataset.pdfDraftHeight, '57');
  assert.equal(node.dataset.interactionDraft, 'active');
  const second = runtime.end(2, { commit: false });
  // A was accepted: its geometry is now model-owned, not an unresolved
  // predecessor draft token that B's rollback may resurrect.
  assert.equal(node.dataset.pdfDraftWidth, undefined);
  assert.equal(node.dataset.pdfDraftHeight, undefined);
  assert.deepEqual([node.style.width, node.style.height], ['8px', '8px']);
  second.restore(); // rollback is idempotent
  first.accept();
  assert.equal(node.dataset.pdfDraftWidth, undefined);
});

test('predecessor rejection cannot overwrite an active successor', () => {
  const runtime = new InteractionDraftRuntime();
  const node = element();
  runtime.begin(1, node);
  runtime.updateRect(1, { x: 10, y: 20, w: 59, h: 61 }, 0.1);
  const first = runtime.end(1, { commit: true });
  runtime.begin(2, node);
  runtime.updateRect(2, { x: 15, y: 25, w: 55, h: 57 }, 0.1);
  first.restore();
  assert.equal(node.style.left, '1.5px');
  assert.equal(node.dataset.pdfDraftWidth, '55');
  assert.equal(node.dataset.interactionDraft, 'active');
  runtime.end(2, { commit: false });
});

test('DOM-painted group members use one positional move through optimistic commit', () => {
  const runtime = new InteractionDraftRuntime();
  const frame = element();
  const comment = element();
  comment.style.transform = 'rotate(12deg)';
  const base = new Map([[frame, { x: 10, y: 20 }], [comment, { x: 30, y: 40 }]]);
  runtime.begin(1, [frame, comment], { positionalRects: base });
  runtime.updateTranslation(1, 24, -12, 2);
  assert.deepEqual([frame.style.left, frame.style.top], ['44px', '28px']);
  assert.deepEqual([comment.style.left, comment.style.top], ['84px', '68px']);
  assert.equal(comment.style.transform, 'rotate(12deg)');
  const first = runtime.end(1, { commit: true });
  // React's synchronous optimistic geometry is exactly the same position.
  frame.style.left = '44px';
  comment.style.left = '84px';
  first.accept();
  assert.equal(frame.style.left, '44px');
  assert.equal(comment.style.left, '84px');
  assert.equal(comment.style.transform, 'rotate(12deg)');
});

test('positional rollback and delayed predecessor cannot clobber a newer move', () => {
  const runtime = new InteractionDraftRuntime();
  const comment = element();
  runtime.begin(1, comment, { positionalRects: new Map([[comment, { x: 10, y: 20 }]]) });
  runtime.updateTranslation(1, 15, 5, 1);
  const first = runtime.end(1, { commit: true });
  runtime.begin(2, comment, { positionalRects: new Map([[comment, { x: 25, y: 25 }]]) });
  runtime.updateTranslation(2, 8, 6, 1);
  first.restore();
  first.accept();
  assert.deepEqual([comment.style.left, comment.style.top], ['33px', '31px']);
  const second = runtime.end(2, { commit: false });
  second.restore();
  assert.deepEqual([comment.style.left, comment.style.top], ['10px', '20px']);
  assert.equal(comment.dataset.pdfDraftOwner, undefined);
});

test('two rejected pending moves restore P0 in either settlement order', () => {
  for (const order of ['first-second', 'second-first']) {
    const runtime = new InteractionDraftRuntime();
    const comment = element();
    runtime.begin(1, comment, { positionalRects: new Map([[comment, { x: 10, y: 20 }]]) });
    runtime.updateTranslation(1, 15, 5, 1);
    const first = runtime.end(1, { commit: true });
    runtime.begin(2, comment, { positionalRects: new Map([[comment, { x: 25, y: 25 }]]) });
    runtime.updateTranslation(2, 8, 6, 1);
    const second = runtime.end(2, { commit: true });
    if (order === 'first-second') { first.restore(); second.restore(); }
    else { second.restore(); first.restore(); }
    assert.deepEqual([comment.style.left, comment.style.top], ['10px', '20px'], order);
    assert.equal(comment.dataset.pdfDraftOwner, undefined, order);
  }
});

test('accepted predecessor stays canonical when its rejected successor rolls back', () => {
  const runtime = new InteractionDraftRuntime();
  const comment = element();
  runtime.begin(1, comment, { positionalRects: new Map([[comment, { x: 10, y: 20 }]]) });
  runtime.updateTranslation(1, 15, 5, 1);
  const first = runtime.end(1, { commit: true });
  runtime.begin(2, comment, { positionalRects: new Map([[comment, { x: 25, y: 25 }]]) });
  runtime.updateTranslation(2, 8, 6, 1);
  const second = runtime.end(2, { commit: true });
  first.accept();
  second.restore();
  assert.deepEqual([comment.style.left, comment.style.top], ['25px', '25px']);
  assert.equal(comment.dataset.pdfDraftOwner, undefined);
});

test('accepted predecessor does not resurrect an old translation on successor rollback', () => {
  const runtime = new InteractionDraftRuntime();
  const node = element();
  node.style.transform = 'rotate(12deg)';
  runtime.begin(1, node);
  runtime.updateTranslation(1, 15, 5);
  const first = runtime.end(1, { commit: true });
  runtime.begin(2, node);
  runtime.updateTranslation(2, 8, 6);
  const second = runtime.end(2, { commit: true });
  first.accept();
  second.restore();
  assert.equal(node.style.transform, 'rotate(12deg)');
  assert.equal(node.dataset.pdfDraftOwner, undefined);
});
