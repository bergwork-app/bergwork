import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_BACKGROUND_SETTINGS } from '../../src/core/subject/maskProcessing';
import { GenAiClient } from '../../src/workers/genAiClient';
import { ObjectSelectClient } from '../../src/workers/objectSelectClient';
import { SubjectInferenceClient } from '../../src/workers/subjectClient';
import { modelThreadCount } from '../../src/workers/modelThreads';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('never starts nested model threads on Windows, even with isolation', () => {
  vi.stubGlobal('navigator', { platform: 'Win32', hardwareConcurrency: 8 });
  expect(modelThreadCount(true, 8)).toBe(1);
});

function start(op: 'select' | 'infer' | 'upscale', signal?: AbortSignal) {
  const workers: Stub[] = [];
  class Stub {
    terminate = vi.fn();
    onmessage!: (event: { data: unknown }) => void;
    request!: { id: number; rgba: Uint8Array; singleThread?: boolean };
    constructor() { workers.push(this); }
    postMessage(request: Stub['request'], transfer: ArrayBuffer[] = []) {
      this.request = structuredClone(request, { transfer });
    }
    send(type: string, value = 0) {
      this.onmessage({ data: { id: this.request.id, type, stage: 'loading-model', value, progress: value,
        result: { width: 1 }, mask: Uint8Array.of(255), width: 1 } });
    }
  }
  vi.stubGlobal('Worker', Stub);
  vi.useFakeTimers();
  const objects = new ObjectSelectClient(), subjects = new SubjectInferenceClient(), images = new GenAiClient();
  const rgba = Uint8Array.of(1, 2, 3, 255);
  const task = op === 'select'
    ? objects.select('key', rgba, 1, 1, [], { encoder: 'e', decoder: 'd' }, undefined, signal)
    : op === 'infer'
      ? subjects.infer('key', rgba, 1, 1, DEFAULT_BACKGROUND_SETTINGS, 1400, 'fast',
        { bytes: Uint8Array.of(4), cacheHit: true, resolveMs: 1 }, undefined, signal)
      : images.upscale('model', rgba, 1, 1, 2, 1, undefined, signal);
  return { workers, result: task.catch(error => error), close() { objects.destroy(); subjects.destroy(); images.destroy(); } };
}

for (const op of ['select', 'infer', 'upscale'] as const) {
  it(op + ' retries a silent load once with intact pixels and a longer deadline', async () => {
    const { workers, result, close } = start(op);
    try {
      workers[0]!.send('progress');
      vi.advanceTimersByTime(45_000);
      expect(workers[0]!.terminate).toHaveBeenCalledOnce();
      expect(workers[1]!.request.rgba).toEqual(Uint8Array.of(1, 2, 3, 255));
      if (op === 'select') expect(workers[1]!.request.singleThread).toBe(true);
      workers[0]!.send('result');
      vi.advanceTimersByTime(179_999);
      expect(workers[1]!.terminate).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(workers).toHaveLength(2);
      expect(workers[1]!.terminate).toHaveBeenCalledOnce();
      expect((await result).message).toContain('Restart the app');
    } finally { close(); }
  });

  it(op + ' allows a slow calculation and cancels without restarting', async () => {
    const abort = new AbortController();
    const { workers, result, close } = start(op, abort.signal);
    try {
      workers[0]!.send('progress', 1);
      vi.advanceTimersByTime(120_000);
      expect(workers[0]!.terminate).not.toHaveBeenCalled();
      abort.abort();
      expect((await result).name).toBe('AbortError');
      vi.advanceTimersByTime(600_000);
      expect(workers[0]!.terminate).toHaveBeenCalledOnce();
      expect(workers).toHaveLength(1);
    } finally { close(); }
  });
}

it('keeps object embeddings for quick corrections, then releases the worker after 20 seconds of rest', async () => {
  const { workers, result, close } = start('select');
  try {
    vi.advanceTimersByTime(20_000);
    workers[0]!.send('result');
    await result;
    vi.advanceTimersByTime(19_999);
    expect(workers[0]!.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(workers[0]!.terminate).toHaveBeenCalledOnce();
  } finally { close(); }
});
