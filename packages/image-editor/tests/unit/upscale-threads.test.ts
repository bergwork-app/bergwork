import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock('onnxruntime-web/wasm');
  vi.resetModules();
});

it.each([
  [true, true, true, 4], [true, true, false, 1], [false, true, true, 1], [true, false, true, 1],
] as const)('uses bounded CPU threads only with isolation %s, shared memory %s and upscaling %s', async (isolated, shared, upscale, threads) => {
  const env = { wasm: { numThreads: 0 } };
  vi.doMock('onnxruntime-web/wasm', () => ({ env }));
  vi.stubGlobal('navigator', { hardwareConcurrency: 16 });
  vi.stubGlobal('crossOriginIsolated', isolated);
  if (!shared) vi.stubGlobal('SharedArrayBuffer', undefined);
  const { cpuReady } = await import('../../src/workers/ortCpu');
  await cpuReady(upscale);
  expect(env.wasm.numThreads).toBe(threads);
});

it('reuses the current worker for a second upscale', async () => {
  const events: string[] = [];
  class WorkerDouble {
    onmessage!: (event: { data: unknown }) => void;
    constructor() { events.push('start'); }
    postMessage({ id, op }: { id: number; op: string }) {
      events.push(op);
      this.onmessage({ data: { id, type: 'result' } });
    }
    terminate() { events.push('stop'); }
  }
  vi.stubGlobal('Worker', WorkerDouble);
  const { GenAiClient } = await import('../../src/workers/genAiClient');
  const client = new GenAiClient();
  try {
    await client.upscale('photo', new Uint8Array(4), 1, 1, 2, 1);
    await client.upscale('photo', new Uint8Array(4), 1, 1, 2, 1);
    expect(events).toEqual(['start', 'upscale', 'upscale']);
  } finally { client.destroy(); }
});

it('stays on one CPU thread in an isolated Windows worker', async () => {
  const env = { wasm: { numThreads: 0 } };
  vi.doMock('onnxruntime-web/wasm', () => ({ env }));
  vi.stubGlobal('navigator', { hardwareConcurrency: 8, platform: 'Win32' });
  vi.stubGlobal('crossOriginIsolated', true);
  const { cpuReady } = await import('../../src/workers/ortCpu');
  await cpuReady(true);
  expect(env.wasm.numThreads).toBe(1);
});

async function watchedClient() {
  const { GenAiClient } = await import('../../src/workers/genAiClient');
  const workers: FakeWorker[] = [];
  class FakeWorker {
    onmessage!: (event: { data: unknown }) => void;
    terminate = vi.fn();
    request!: { id: number; rgba: Uint8Array; singleThread?: boolean };
    constructor() { workers.push(this); }
    postMessage(request: FakeWorker['request'], transfer: ArrayBuffer[] = []) {
      this.request = structuredClone(request, { transfer });
    }
    send(type: string, value = 0, stage = 'loading-model') {
      this.onmessage({ data: { id: this.request.id, type, value, stage, backend: 'wasm', width: 2 } });
    }
  }
  vi.stubGlobal('Worker', FakeWorker);
  vi.useFakeTimers();
  const client = new GenAiClient();
  const run = (signal?: AbortSignal) => client.upscale('photo', Uint8Array.of(10, 20, 30, 255), 1, 1, 2, 1, undefined, signal);
  return { workers, client, run };
}

it('restarts a silent upscale once on a fresh single CPU thread with the original pixels', async () => {
  const { workers, client, run } = await watchedClient();
  try {
    const result = run().catch(error => error);
    workers[0]!.send('progress');
    workers[0]!.request.rgba[0] = 77;
    vi.advanceTimersByTime(44_999);
    expect(workers).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(workers[0]!.terminate).toHaveBeenCalledOnce();
    expect(workers[1]!.request.singleThread).toBe(true);
    expect([...workers[1]!.request.rgba]).toEqual([10, 20, 30, 255]);
    workers[0]!.send('error'); // A late message from the terminated worker must not settle the retry.
    workers[1]!.send('result');
    await expect(result).resolves.toMatchObject({ width: 2 });
    vi.advanceTimersByTime(60_000);
    expect(workers).toHaveLength(2);
  } finally { client.destroy(); }
});

it('stops with a readable error after the retry stalls, then accepts a new picture', async () => {
  const { workers, client, run } = await watchedClient();
  try {
    const result = run().catch(error => error);
    vi.advanceTimersByTime(45_000 + 179_999);
    expect(workers[1]!.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(workers).toHaveLength(2);
    expect(workers[1]!.terminate).toHaveBeenCalledOnce();
    expect((await result).message).toContain('Restart the app');
    const next = run();
    workers[2]!.send('result');
    await expect(next).resolves.toMatchObject({ width: 2 });
  } finally { client.destroy(); }
});

it('times silence, not total work or queue time, and never restarts a cancelled picture', async () => {
  const { workers, client, run } = await watchedClient();
  try {
    const abort = new AbortController();
    const first = run().catch(error => error), second = run(abort.signal).catch(error => error);
    vi.advanceTimersByTime(40_000);
    workers[0]!.send('progress', 1);
    vi.advanceTimersByTime(40_000);
    workers[0]!.send('progress', 0.5, 'processing');
    vi.advanceTimersByTime(40_000);
    expect(workers).toHaveLength(1);
    workers[0]!.send('result');
    expect(await first).toMatchObject({ width: 2 });
    vi.advanceTimersByTime(44_999);
    abort.abort();
    expect((await second).name).toBe('AbortError');
    vi.advanceTimersByTime(100_000);
    expect(workers).toHaveLength(1);
  } finally { client.destroy(); }
});

it('allows a slow CPU tile after the runtime reports ready, but still limits silence', async () => {
  const { workers, client, run } = await watchedClient();
  try {
    const result = run().catch(error => error);
    workers[0]!.send('progress', 1);
    vi.advanceTimersByTime(120_000);
    expect(workers[0]!.terminate).not.toHaveBeenCalled();
    workers[0]!.send('progress', 0.25, 'processing');
    vi.advanceTimersByTime(599_999);
    expect(workers).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(workers[1]!.request.singleThread).toBe(true);
    workers[1]!.send('progress', 1);
    vi.advanceTimersByTime(120_000);
    workers[1]!.send('result');
    expect(await result).toMatchObject({ width: 2 });
  } finally { client.destroy(); }
});

it('suggests a smaller picture only if the retry stalled while computing a tile', async () => {
  const { workers, client, run } = await watchedClient();
  try {
    const result = run().catch(error => error);
    vi.advanceTimersByTime(45_000);
    workers[1]!.send('progress', 1);
    vi.advanceTimersByTime(600_000);
    expect((await result).message).toContain('smaller picture');
    expect(workers).toHaveLength(2);
  } finally { client.destroy(); }
});

it('cancels the active retry without losing the next document or leaving a watchdog', async () => {
  const { workers, client, run } = await watchedClient();
  try {
    const abort = new AbortController();
    const first = run(abort.signal).catch(error => error);
    const second = run();
    vi.advanceTimersByTime(45_000);
    abort.abort();
    expect((await first).name).toBe('AbortError');
    expect(workers[1]!.terminate).toHaveBeenCalledOnce();
    expect(workers[2]!.request.singleThread).toBeUndefined();
    expect([...workers[2]!.request.rgba]).toEqual([10, 20, 30, 255]);
    workers[2]!.send('result');
    await expect(second).resolves.toMatchObject({ width: 2 });
    vi.advanceTimersByTime(600_000);
    expect(workers).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  } finally { client.destroy(); }
});
