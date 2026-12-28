import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  canStartDeferredPageInspection,
  hasTopologyPreservingReplacementProof,
  isStalePageReinspection,
  pageReinspectionDelay,
  requiresImmediateCommittedPageInspection,
  SERIES_PAGE_REINSPECTION_DELAYS_MS,
} from '../../../../../packages/pdf-editor/src/pdf-editor/rendering/post-commit-inspection.js';

const proved = {
  diagnostics: { timing: { topologyPreservingTextReplacementPages: [2] } },
};

test('only an exact worker topology proof defers an epoch-changing page inspection', () => {
  assert.equal(hasTopologyPreservingReplacementProof(proved, 2), true);
  assert.equal(hasTopologyPreservingReplacementProof(proved, 1), false);
  assert.equal(hasTopologyPreservingReplacementProof({}, 2), false);

  assert.equal(requiresImmediateCommittedPageInspection({
    crossesPages: false,
    nested: false,
    committedPageEpoch: 4,
    inspectedPageEpoch: 3,
    result: proved,
    pageIndex: 2,
  }), false);
  assert.equal(requiresImmediateCommittedPageInspection({
    crossesPages: false,
    nested: false,
    committedPageEpoch: 4,
    inspectedPageEpoch: 3,
    result: {},
    pageIndex: 2,
  }), true);
});

test('cross-page and nested edits remain blocking even with topology diagnostics', () => {
  for (const input of [
    { crossesPages: true, nested: false },
    { crossesPages: false, nested: true },
  ]) {
    assert.equal(requiresImmediateCommittedPageInspection({
      ...input,
      committedPageEpoch: 4,
      inspectedPageEpoch: 3,
      result: proved,
      pageIndex: 2,
    }), true);
  }
});

test('deferred inspection waits for current visible coverage and an idle queue', () => {
  const ready = {
    currentRevision: 7,
    coverage: { revision: 7, required: true, covered: true },
    schedulerRunning: 0,
    schedulerQueued: 0,
    pendingCommitCount: 0,
  };
  assert.equal(canStartDeferredPageInspection(ready), true);
  assert.equal(canStartDeferredPageInspection({ ...ready, coverage: { ...ready.coverage, covered: false } }), false);
  assert.equal(canStartDeferredPageInspection({ ...ready, coverage: { ...ready.coverage, revision: 6 } }), false);
  assert.equal(canStartDeferredPageInspection({ ...ready, schedulerRunning: 1 }), false);
  assert.equal(canStartDeferredPageInspection({ ...ready, schedulerQueued: 1 }), false);
  assert.equal(canStartDeferredPageInspection({ ...ready, pendingCommitCount: 1 }), false);
  assert.equal(canStartDeferredPageInspection({ ...ready, coverage: { revision: 6, required: false, covered: false } }), true);
});

test('a lone commit is read back after 150 ms, a series of commits on the page keeps the 600 ms debounce', () => {
  assert.deepEqual(pageReinspectionDelay({ now: 10_000, previousCommitAt: undefined, previousReadbackPending: false }),
    { series: false, delay: 150 });
  assert.deepEqual(pageReinspectionDelay({ now: 10_000, previousCommitAt: 8_900, previousReadbackPending: false }),
    { series: false, delay: 150 }, 'more than a second of quiet starts over');
  assert.deepEqual(pageReinspectionDelay({ now: 10_000, previousCommitAt: 9_300, previousReadbackPending: false }),
    { series: true, delay: 600 });
  assert.deepEqual(pageReinspectionDelay({ now: 10_000, previousCommitAt: 5_000, previousReadbackPending: true }),
    { series: true, delay: 600 }, 'a commit while the previous readback is still pending belongs to the series');
  assert.equal(pageReinspectionDelay({ now: 0, previousCommitAt: null, previousReadbackPending: false, attempt: 1 }).delay,
    1_200, 'a retry keeps its extension');
  assert.equal(pageReinspectionDelay({ now: 0, previousCommitAt: null, previousReadbackPending: false, attempt: 2 }).delay,
    2_400);
});

test('a readback that a commit overtook is stale', () => {
  const current = { superseded: false, startedRevision: 4, currentRevision: 4, pendingCommitCount: 0 };
  assert.equal(isStalePageReinspection(current), false);
  assert.equal(isStalePageReinspection({ ...current, superseded: true }), true);
  assert.equal(isStalePageReinspection({ ...current, pendingCommitCount: 1 }), true);
  assert.equal(isStalePageReinspection({ ...current, currentRevision: 5 }), true);
});

const reinspectionSource = (() => {
  const runtimeSource = readFileSync(new URL(
    '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js', import.meta.url), 'utf8')
    .replace(/\r\n/gu, '\n');
  const start = runtimeSource.indexOf('export function scheduleLivePageReinspection(');
  const end = runtimeSource.indexOf('\n}\n', start);
  assert.ok(start >= 0 && end > start, 'could not extract scheduleLivePageReinspection');
  return runtimeSource.slice(start, end + 2).replace(/^export /u, '');
})();

// The scheduler with a hand clock and timers, an idle render queue and a recorded worker.
function harness() {
  let now = 1_000;
  const timers = new Map();
  let nextTimer = 1;
  const window = {
    setTimeout: (callback, delay) => { const id = nextTimer++; timers.set(id, { callback, at: now + delay, delay }); return id; },
    clearTimeout: id => { timers.delete(id); },
  };
  const performance = { now: () => now };
  const schedule = new Function('window', 'performance', 'canStartDeferredPageInspection',
    'isStalePageReinspection', 'pageReinspectionDelay', 'SERIES_PAGE_REINSPECTION_DELAYS_MS',
    `${reinspectionSource}\nreturn scheduleLivePageReinspection;`)(window, performance, canStartDeferredPageInspection,
    isStalePageReinspection, pageReinspectionDelay, SERIES_PAGE_REINSPECTION_DELAYS_MS);
  const calls = [];
  const published = [];
  const runtime = {
    engine: { revision: 1 },
    pendingCommits: new Set(),
    pageReinspectionTimers: new Map(),
    pageInspections: new Map(),
    publishPageInspection: (pageId, inspection) => {
      published.push(inspection.label);
      runtime.pageInspections.set(pageId, inspection);
      return inspection;
    },
    ensurePageInspection: (page, pageIndex, options) => {
      const call = { revision: runtime.engine.revision, options };
      call.promise = new Promise(resolve => {
        call.answer = label => resolve(options.publish(page.id, { label, objects: [] }));
      });
      calls.push(call);
      return call.promise;
    },
  };
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const advance = async ms => {
    const until = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].callback();
      await flush();
    }
    now = until;
  };
  // A commit on the page answers (revision + 1) and schedules the page's readback.
  const commitStarts = () => {
    const pending = {};
    runtime.pendingCommits.add(pending);
    return () => {
      runtime.engine.revision += 1;
      const readback = schedule(runtime, page);
      runtime.pendingCommits.delete(pending);
      return readback;
    };
  };
  const commit = () => commitStarts()();
  return { runtime, timers, calls, published, advance, commit, commitStarts, flush };
}

const page = { id: 'page-1', sourceIndex: 0 };

test('rule: after quiet the readback starts 150 ms after the commit answer', async () => {
  const h = harness();
  void h.commit();
  assert.deepEqual([...h.timers.values()].map(timer => timer.delay), [150]);
  await h.advance(149);
  assert.equal(h.calls.length, 0);
  await h.advance(1);
  assert.equal(h.calls.length, 1, 'one readback at 150 ms');
  h.calls[0].answer('A');
  await h.flush();
  assert.deepEqual(h.published, ['A']);

  // After more than a second of quiet the next lone commit gets 150 ms again.
  await h.advance(1_200);
  void h.commit();
  assert.deepEqual([...h.timers.values()].map(timer => timer.delay), [150]);
});

test('rule: a series keeps 600 ms, reads the page once after its last commit, and costs at most one early readback',
  async () => {
    const h = harness();
    void h.commit();
    await h.advance(150);
    assert.equal(h.calls.length, 1, 'the first commit after quiet starts its readback early');
    h.calls[0].answer('early');
    await h.flush();
    // Nine more commits every 300 ms (arrow keys): each answer within a second of the previous one.
    const delays = [];
    for (let index = 0; index < 9; index += 1) {
      await h.advance(150);
      void h.commit();
      delays.push(...[...h.timers.values()].map(timer => timer.delay));
    }
    assert.deepEqual(delays, Array(9).fill(600));
    assert.equal(h.calls.length, 1, 'no readback inside the series');
    await h.advance(600);
    assert.equal(h.calls.length, 2, 'once after the series');
    h.calls[1].answer('final');
    await h.flush();
    assert.deepEqual(h.published, ['early', 'final']);
  });

test('rule: a commit during a running readback drops its result and the page is read once after the series',
  async () => {
    const h = harness();
    const first = h.commit();
    await h.advance(150);
    assert.equal(h.calls.length, 1);
    // The next commit is queued behind the running readback in the worker and answers after it.
    const answerSecond = h.commitStarts();
    h.calls[0].answer('stale');
    await h.flush();
    assert.deepEqual(h.published, [], 'a readback with a commit in flight is not published');
    await h.advance(200);
    void answerSecond();
    assert.equal(await first, undefined, 'the superseded task settles without an inspection');
    assert.deepEqual([...h.timers.values()].map(timer => timer.delay), [600], 'the second commit is a series');
    await h.advance(599);
    assert.equal(h.calls.length, 1, 'no second readback while the series runs');
    await h.advance(1);
    assert.equal(h.calls.length, 2, 'read again exactly once');
    assert.equal(h.calls[1].revision, h.runtime.engine.revision);
    h.calls[1].answer('fresh');
    await h.flush();
    assert.deepEqual(h.published, ['fresh']);
    await h.advance(5_000);
    assert.equal(h.calls.length, 2);
  });

test('rule: a superseding commit waits for the readback still in the worker, never two at once', async () => {
  const h = harness();
  void h.commit();
  await h.advance(150);
  assert.equal(h.calls.length, 1);
  // The commit answers while the readback still runs (e.g. it went between its portions).
  void h.commit();
  await h.advance(600);
  assert.equal(h.calls.length, 1, 'the superseding readback waits for the running one');
  h.calls[0].answer('stale');
  await h.flush();
  await h.flush();
  assert.equal(h.calls.length, 2, 'then starts right away');
  assert.deepEqual(h.published, []);
  h.calls[1].answer('fresh');
  await h.flush();
  assert.deepEqual(h.published, ['fresh']);
});

test('rule: a readback overtaken by a commit that schedules nothing for the page is read once more', async () => {
  const h = harness();
  const readback = h.commit();
  await h.advance(150);
  // A commit on another page lands while this page's readback runs.
  h.runtime.engine.revision += 1;
  h.calls[0].answer('stale');
  await h.flush();
  assert.deepEqual(h.published, []);
  await h.advance(599);
  assert.equal(h.calls.length, 1);
  await h.advance(1);
  assert.equal(h.calls.length, 2);
  h.calls[1].answer('fresh');
  assert.equal((await readback).label, 'fresh');
  assert.deepEqual(h.published, ['fresh']);
});
