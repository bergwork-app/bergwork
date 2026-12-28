import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/atomic-drag-gesture.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/native-drag-composition.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
const start = source.indexOf('function atomicGenerationFault(');
// Umbau U5b3: the adapter ends interaction/atomic-drag-gesture.js; the slice ends with attemptAtomicGenerationSwitch.
const end = source.indexOf('\n}\n', source.indexOf('function attemptAtomicGenerationSwitch(', start)) + 2;
assert.ok(start >= 0 && end > start, 'atomic adapter remains extractable');

function adapter() {
  const window = {};
  const repaints = [];
  const logs = [];
  const run = new Function('window', 'performance', 'console', 'notifyAtomicPageRepaint',
    `${source.slice(start, end)}; return attemptAtomicGenerationSwitch;`)(
    window, { now: () => 123 }, { error: (...args) => logs.push(args) },
    (_runtime, pages) => repaints.push(pages));
  return { run, window, repaints, logs };
}

function runtime({ visibleFlip = () => true, offscreen = false,
  offscreenFlip = () => true, generationShown = () => true } = {}) {
  const plan = { pages: [{ pageId: 'source', revision: 2, coverageKey: 'source@2' }],
    dismissHoldIds: ['hold-1'] };
  const ended = [];
  const terminalled = [];
  const releaseTerminalled = [];
  const gate = {
    planSwitches: () => [plan], applySwitch: () => plan,
    generationShown,
    terminalPage: (pageId, code) => terminalled.push({ pageId, code }),
  };
  const result = {
    engine: { revision: 2 }, atomicGeneration: gate,
    atomicPageViews: new Map([['source', { canFlip: () => true, flip: visibleFlip }]]),
    atomicOverviewViews: offscreen ? new Map([['destination', {
      expectedRenderKey: 'destination@2', canFlip: () => true, flip: offscreenFlip,
    }]]) : new Map(),
    atomicHoldPages: new Map([['hold-1', offscreen ? ['source', 'destination'] : ['source']]]),
    atomicHoldHandles: new Map([['hold-1', { end: reason => ended.push(reason) }]]),
    atomicWithheldPages: new Set(), atomicShownCoverageKeys: new Map(),
    releaseHandoff: { terminal: (pageId, code) => releaseTerminalled.push({ pageId, code }) },
  };
  return { result, ended, terminalled, releaseTerminalled };
}

test('a visible flip failure terminals the affected hold without marking it painted', () => {
  const harness = adapter();
  const state = runtime({ visibleFlip: () => false });
  assert.doesNotThrow(() => harness.run(state.result));
  assert.deepEqual(state.ended, []);
  assert.deepEqual(state.terminalled, [{ pageId: 'source', code: 'flip-failed' }]);
  assert.deepEqual(state.releaseTerminalled, state.terminalled);
  assert.equal(harness.window.__fernworkPdfAtomicFault.code, 'flip-failed');
});

test('a regressive offscreen overview report fails closed before hold dismissal', () => {
  const harness = adapter();
  const state = runtime({ offscreen: true, generationShown: () => false });
  assert.doesNotThrow(() => harness.run(state.result));
  assert.deepEqual(state.ended, []);
  assert.deepEqual(state.terminalled.map(entry => entry.pageId), ['source', 'destination']);
  assert.equal(harness.window.__fernworkPdfAtomicFault.code, 'offscreen-overview-flip-failed');
});

test('a thrown preflight is diagnosed and never applies the proposed switch', () => {
  const harness = adapter();
  const state = runtime();
  state.result.atomicPageViews.get('source').canFlip = () => { throw new Error('raster slot absent'); };
  state.result.atomicGeneration.applySwitch = () => { throw new Error('must not apply'); };
  assert.doesNotThrow(() => harness.run(state.result));
  assert.deepEqual(state.ended, []);
  assert.equal(harness.window.__fernworkPdfAtomicFault.code, 'preflight-error');
  assert.match(harness.window.__fernworkPdfAtomicFault.detail, /raster slot absent/u);
});

test('an all-offscreen overview flip failure never marks the hold painted', () => {
  const harness = adapter();
  const state = runtime();
  const plan = { pages: ['source'], revision: 2, dismissHoldIds: ['hold-1'] };
  state.result.atomicGeneration.planSwitches = () => [];
  state.result.atomicGeneration.planOffscreenHolds = () => [plan];
  state.result.atomicGeneration.dismissOffscreenHolds = () => plan;
  state.result.atomicOverviewViews.set('source', {
    expectedRenderKey: 'source@2', canFlip: () => true, flip: () => false,
  });
  assert.doesNotThrow(() => harness.run(state.result));
  assert.deepEqual(state.ended, []);
  assert.deepEqual(state.terminalled, [{ pageId: 'source', code: 'offscreen-flip-failed' }]);
  assert.equal(harness.window.__fernworkPdfAtomicFault.code, 'offscreen-flip-failed');
});
