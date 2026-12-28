// Pendel2 (heap): a page's visual hints that change nothing set nothing, and the update handed to React holds no more
// of the hints than the documents do (React keeps worked-out updates queued until the next render).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hintsAdoptingPage, mergePageVisualHints, sameVisualHint, setPageVisualHints,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/page-visual-hints.js';

const runs = () => [{ text: 'Zeile 1', x: 10, y: 20 }, { text: 'Zeile 2', x: 10, y: 40 }];
const docsWith = scenePage => [
  { id: 'other', scene: { pages: {} } },
  { id: 'd1', scene: { pages: { p1: scenePage } } },
];

// What React's state hook does with an update when no other update waits: it works it out at once and keeps it
// queued with that result (also when nothing changed, then without a render); a later render takes the result.
function eagerStateHook(initial) {
  const hook = { state: initial, queue: [], sets: 0 };
  hook.setDocs = action => {
    const eagerState = action(hook.state);
    hook.queue.push({ action, eagerState });
    if (eagerState !== hook.state) hook.sets += 1;
  };
  return hook;
}

// The same when other updates wait: React works it out in its next render.
function waitingStateHook(initial) {
  const hook = { state: initial, queue: [] };
  hook.setDocs = action => { hook.queue.push({ action }); };
  // React keeps the worked-out updates in the previous fiber's base queue until the next render.
  hook.render = () => {
    for (const update of hook.queue) hook.state = update.action(hook.state);
    hook.kept = hook.queue;
    hook.queue = [];
  };
  return hook;
}

test('pendel2: hints equal to the page by content keep the same documents', () => {
  const docs = docsWith({ textRuns: runs(), textIndexStatus: 'ready' });
  assert.equal(mergePageVisualHints(docs, 'd1', 'p1', { textRuns: runs(), textIndexStatus: 'ready' }), docs);
  assert.ok(sameVisualHint({ blocks: [1] }, { blocks: [1] }));
  assert.ok(!sameVisualHint(runs(), runs().slice(1)));
});

test('pendel2: a no-op sets nothing and the queued update holds no hints', () => {
  const docs = docsWith({ textRuns: runs(), textIndexStatus: 'ready' });
  const hook = eagerStateHook(docs);
  const hints = { textRuns: runs(), textIndexStatus: 'ready' };
  assert.equal(setPageVisualHints(hook.setDocs, 'd1', 'p1', hints), false);
  assert.equal(hook.sets, 0);
  assert.equal(hook.queue[0].eagerState, docs);
  // Called again (React's double call in development) the update gives the documents back unchanged: it no longer
  // knows the hints.
  const later = docsWith({});
  assert.equal(hook.queue[0].action(later), later);
});

test('pendel2: changed hints are set once and kept by the page', () => {
  const docs = docsWith({ textIndexStatus: 'pending' });
  const hook = eagerStateHook(docs);
  const textRuns = runs();
  assert.equal(setPageVisualHints(hook.setDocs, 'd1', 'p1', { textRuns, textIndexStatus: 'ready' }), true);
  assert.equal(hook.sets, 1);
  const next = hook.queue[0].eagerState;
  assert.equal(next[0], docs[0]);
  assert.equal(next[1].scene.pages.p1.textRuns, textRuns);
  assert.equal(next[1].scene.pages.p1.textIndexStatus, 'ready');
});

test('pendel2: with updates waiting the hints stay until the render works them out', () => {
  const hook = waitingStateHook(docsWith({ textIndexStatus: 'pending' }));
  // An update queued before the hints (say an Undo that restored the page's older scene).
  hook.setDocs(docs => docs.map(doc => (doc.id === 'd1' ? { ...doc, scene: { pages: { p1: { textIndexStatus: 'pending' } } } } : doc)));
  const textRuns = runs();
  assert.equal(setPageVisualHints(hook.setDocs, 'd1', 'p1', { textRuns, textIndexStatus: 'ready' }), null);
  hook.render();
  assert.equal(hook.state[1].scene.pages.p1.textRuns, textRuns);
  assert.equal(hook.state[1].scene.pages.p1.textIndexStatus, 'ready');
});

test('pendel2: an update worked out in the render keeps the page\'s objects, not the copies read again', () => {
  const pageRuns = runs();
  const docs = docsWith({ textRuns: pageRuns, textIndexStatus: 'ready' });
  const hook = waitingStateHook(docs);
  hook.setDocs(current => current);
  const again = runs();
  assert.equal(setPageVisualHints(hook.setDocs, 'd1', 'p1', { textRuns: again, textIndexStatus: 'ready' }), null);
  hook.render();
  assert.equal(hook.state, docs);
  // The kept update gives the same result on another state and holds the page's runs: a probe state that has no
  // such page receives the page's runs object, not the copy.
  const probe = docsWith({});
  const result = hook.kept[1].action(probe);
  assert.equal(result[1].scene.pages.p1.textRuns, pageRuns);
  assert.notEqual(result[1].scene.pages.p1.textRuns, again);
});

test('pendel2: hints adopting the page replace only values equal by content', () => {
  const pageRuns = runs();
  const docs = docsWith({ textRuns: pageRuns, textIndexStatus: 'ready' });
  const hints = { textRuns: runs(), textIndexStatus: 'failed', fonts: [] };
  const adopted = hintsAdoptingPage(docs, 'd1', 'p1', hints);
  assert.equal(adopted.textRuns, pageRuns);
  assert.equal(adopted.textIndexStatus, 'failed');
  assert.equal(adopted.fonts, hints.fonts);
  const same = { textIndexStatus: 'failed' };
  assert.equal(hintsAdoptingPage(docs, 'd1', 'p1', same), same);
});
