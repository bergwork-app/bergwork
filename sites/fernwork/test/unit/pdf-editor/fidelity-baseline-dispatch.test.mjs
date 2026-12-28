import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import {
  EngineErrorCode,
  EngineRequestType,
  PDF_ENGINE_PROTOCOL_VERSION,
  createEngineRequest,
  createEngineResponse,
  parseEngineRequest,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';

const workerPath = path.resolve(import.meta.dirname, '../../../../../packages/pdf-editor/src/pdfium-worker.js');

function sourceBetween(source, startMarker, endMarker) {
  source = source.replace(/\r\n/g, '\n');
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `Could not extract ${startMarker}.`);
  return source.slice(start, end);
}

function extractDispatchSource(workerSource) {
  return [
    sourceBetween(
      workerSource,
      'function fidelityBaselineWorkerIdle()',
      '\n\nfunction createFidelityBaselineIdentity(',
    ),
    sourceBetween(
      workerSource,
      'function startQueuedFidelityBaselineWarmupIfIdle(',
      '\n\nfunction cancelFidelityBaselineWarmup(',
    ),
    sourceBetween(
      workerSource,
      'function noteFidelityBaselineRequestArrival(',
      '\n\nfunction finishFidelityBaselineRequestArrival(',
    ),
    sourceBetween(
      workerSource,
      'function finishFidelityBaselineRequestArrival(',
      '\n\nfunction resumeFidelityBaselineWarmup(',
    ),
    sourceBetween(
      workerSource,
      'function resumeFidelityBaselineWarmup(',
      '\n\nasync function deflateFidelityBaselineBytes(',
    ),
    sourceBetween(
      workerSource,
      'const recentWorkerRequests = [];',
      '\n\nasync function handleEngineProtocolMessage(',
    ),
    sourceBetween(
      workerSource,
      'async function handleEngineProtocolMessage(',
      "\n\nself.addEventListener('message'",
    ),
  ].join('\n\n');
}

function successfulResponse(request, result = {}) {
  return createEngineResponse({
    request,
    ok: true,
    sessionId: request.sessionId || 'opened-session',
    revision: request.revision ?? 0,
    result,
  });
}

function createRuntime(dispatchSource) {
  const engineSessions = new Map();
  const events = [];
  const messages = [];
  const timers = [];
  const warmCalls = [];
  const contentWarmCalls = [];
  const scheduledWarmupSteps = [];
  const control = {
    execute: async (_pdfium, request) => ({
      response: successfulResponse(request),
      transfer: [],
    }),
  };
  const pdfium = { identity: 'controlled-pdfium' };
  const workerSelf = {
    postMessage(message, transfer = []) {
      events.push({ type: 'post', requestId: message.requestId });
      messages.push({ message, transfer });
    },
  };
  const fakeSetTimeout = (callback, delay = 0) => {
    events.push({ type: 'timer', delay });
    timers.push({ callback, delay });
    return timers.length;
  };
  const startFidelityBaselineWarmup = (...args) => {
    events.push({ type: 'warm' });
    warmCalls.push(args);
  };
  const scheduleFidelityBaselineWarmupStep = (...args) => {
    scheduledWarmupSteps.push(args);
  };
  const scheduleContentProbeWarmup = (...args) => {
    contentWarmCalls.push(args);
    return false;
  };
  const load = new Function(
    'EngineRequestType',
    'EngineErrorCode',
    'PDF_ENGINE_PROTOCOL_VERSION',
    'parseEngineRequest',
    'createEngineResponse',
    'engineSessions',
    'self',
    'setTimeout',
    'loadPdfium',
    'executeEngineSessionRequest',
    'startFidelityBaselineWarmup',
    'fidelityBaselineIdentityCurrent',
    'scheduleFidelityBaselineWarmupStep',
    'requestedFontResourceHashes',
    'resolveTextCommitPolicy',
    'initializeComplexTextShaper',
    'ensureDefaultFontResources',
    'scheduleContentProbeWarmup',
    'DEFAULT_WASM_URL',
    `let activeFidelityBaselineWarmup = null;
     let queuedFidelityBaselineWarmup = null;
     let cachedFidelityBaselineSession = null;
     let fidelityBaselineCacheUseCount = 0;
     let fidelityBaselineGlobalArrivalCount = 0;
     ${dispatchSource}
     return {
       handleEngineProtocolMessage,
       getGlobalArrivalCount: () => fidelityBaselineGlobalArrivalCount,
       setActiveWarmup: state => { activeFidelityBaselineWarmup = state; },
     };`,
  );
  const helpers = load(
    EngineRequestType,
    EngineErrorCode,
    PDF_ENGINE_PROTOCOL_VERSION,
    parseEngineRequest,
    createEngineResponse,
    engineSessions,
    workerSelf,
    fakeSetTimeout,
    async () => pdfium,
    (loadedPdfium, request) => control.execute(loadedPdfium, request),
    startFidelityBaselineWarmup,
    identity => engineSessions.get(identity?.session?.id) === identity?.session,
    scheduleFidelityBaselineWarmupStep,
    () => [],
    () => ({ requiresShaping: false }),
    async () => {},
    async () => {},
    scheduleContentProbeWarmup,
    '/controlled/pdfium.wasm',
  );
  const createSession = ({ id = 'session-a', warm = true } = {}) => ({
    id,
    pageIds: [`${id}:page-0`],
    warmFidelityBaselineEnabled: warm,
    fidelityBaselineWarmup: null,
    fidelityBaselineArrivalCount: 0,
    pending: 0,
  });
  return {
    control,
    engineSessions,
    events,
    helpers,
    messages,
    pdfium,
    scheduledWarmupSteps,
    timers,
    warmCalls,
    contentWarmCalls,
    createSession,
  };
}

function request(type, {
  requestId = `request-${type}`,
  sessionId = type === EngineRequestType.OPEN_SESSION ? null : 'session-a',
  revision = type === EngineRequestType.OPEN_SESSION ? null : 0,
  payload = {},
} = {}) {
  return createEngineRequest({ requestId, type, sessionId, revision, payload });
}

test('actual worker dispatch controls fidelity baseline warmup', { timeout: 120_000 }, async t => {
  const dispatchSource = extractDispatchSource(await readFile(workerPath, 'utf8'));

  await t.test('successful non-tiled render schedules warmup after posting its response', async () => {
    const runtime = createRuntime(dispatchSource);
    const session = runtime.createSession();
    runtime.engineSessions.set(session.id, session);
    const render = request(EngineRequestType.RENDER, {
      payload: { pageIndex: 0, jobId: 'overview-render', tile: null },
    });
    runtime.control.execute = async (_pdfium, parsed) => {
      runtime.events.push({ type: 'execute', requestId: parsed.requestId });
      return { response: successfulResponse(parsed), transfer: [] };
    };

    await runtime.helpers.handleEngineProtocolMessage(render);

    assert.deepEqual(runtime.events.map(event => event.type), ['execute', 'post', 'timer']);
    assert.equal(runtime.warmCalls.length, 0, 'Warmup must remain deferred after the response.');
    assert.equal(runtime.timers.length, 1);
    runtime.timers[0].callback();
    assert.equal(runtime.warmCalls.length, 1);
    assert.equal(runtime.warmCalls[0][0], runtime.pdfium);
    assert.equal(runtime.warmCalls[0][1], session);
    assert.equal(runtime.warmCalls[0][2], 0);
    assert.equal(runtime.helpers.getGlobalArrivalCount(), 0);
  });

  await t.test('only first-page inspection among other dispatch outcomes schedules the content verdict', async t => {
    const cases = [
      {
        name: 'tiled render',
        type: EngineRequestType.RENDER,
        payload: { pageIndex: 0, jobId: 'tile-render', tile: { x: 0, y: 0, width: 10, height: 10 } },
        warm: true,
      },
      {
        name: 'failed render',
        type: EngineRequestType.RENDER,
        payload: { pageIndex: 0, jobId: 'failed-render', tile: null },
        warm: true,
        fail: true,
      },
      { name: 'inspection', type: EngineRequestType.INSPECT_PAGE, warm: true, contentWarm: true },
      { name: 'open session', type: EngineRequestType.OPEN_SESSION, warm: true },
      {
        name: 'opted-out session',
        type: EngineRequestType.RENDER,
        payload: { pageIndex: 0, jobId: 'opted-out-render', tile: null },
        warm: false,
      },
    ];
    for (const scenario of cases) {
      await t.test(scenario.name, async () => {
        const runtime = createRuntime(dispatchSource);
        if (scenario.type !== EngineRequestType.OPEN_SESSION) {
          const session = runtime.createSession({ warm: scenario.warm });
          runtime.engineSessions.set(session.id, session);
        }
        runtime.control.execute = async (_pdfium, parsed) => {
          if (scenario.fail) {
            const error = new Error('controlled render failure');
            error.code = EngineErrorCode.PDFIUM_FAILURE;
            throw error;
          }
          return { response: successfulResponse(parsed), transfer: [] };
        };
        const dispatched = request(scenario.type, { payload: scenario.payload || {} });

        await runtime.helpers.handleEngineProtocolMessage(dispatched);

        assert.equal(runtime.timers.length, scenario.contentWarm ? 1 : 0);
        runtime.timers[0]?.callback();
        assert.equal(runtime.contentWarmCalls.length, scenario.contentWarm ? 1 : 0);
        assert.equal(runtime.warmCalls.length, 0);
        assert.equal(runtime.helpers.getGlobalArrivalCount(), 0);
        assert.equal(runtime.messages.length, 1);
        assert.equal(runtime.messages[0].message.ok, !scenario.fail);
      });
    }
  });

  await t.test('concurrent sessionless OPEN arrivals balance globally across an error', async () => {
    const runtime = createRuntime(dispatchSource);
    const activeSession = runtime.createSession({ id: 'active-session' });
    const activeState = {
      identity: { session: activeSession },
      paused: false,
      cancelled: false,
      finished: false,
    };
    activeSession.fidelityBaselineWarmup = activeState;
    runtime.engineSessions.set(activeSession.id, activeSession);
    runtime.helpers.setActiveWarmup(activeState);
    const gates = new Map();
    runtime.control.execute = (_pdfium, parsed) => new Promise((resolve, reject) => {
      gates.set(parsed.requestId, { parsed, resolve, reject });
    });
    const first = runtime.helpers.handleEngineProtocolMessage(request(EngineRequestType.OPEN_SESSION, {
      requestId: 'open-fails',
    }));
    const second = runtime.helpers.handleEngineProtocolMessage(request(EngineRequestType.OPEN_SESSION, {
      requestId: 'open-succeeds',
    }));
    while (gates.size < 2) await Promise.resolve();

    assert.equal(runtime.helpers.getGlobalArrivalCount(), 2);
    assert.equal(activeState.paused, true);
    gates.get('open-fails').reject(Object.assign(new Error('controlled open failure'), {
      code: EngineErrorCode.PDFIUM_FAILURE,
    }));
    await first;
    assert.equal(runtime.helpers.getGlobalArrivalCount(), 1);
    assert.equal(activeState.paused, true);
    assert.equal(runtime.scheduledWarmupSteps.length, 0);

    const successful = gates.get('open-succeeds').parsed;
    gates.get('open-succeeds').resolve({
      response: successfulResponse(successful),
      transfer: [],
    });
    await second;

    assert.equal(runtime.helpers.getGlobalArrivalCount(), 0);
    assert.equal(activeState.paused, false);
    assert.equal(runtime.scheduledWarmupSteps.length, 1);
    assert.equal(runtime.messages.length, 2);
    assert.deepEqual(
      runtime.messages.map(entry => entry.message.ok).sort(),
      [false, true],
    );
    assert.equal(runtime.timers.length, 0);
  });
});
