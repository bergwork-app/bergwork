import assert from 'node:assert/strict';
import test from 'node:test';
import { FFmpegSession, isCancellation } from '../../../tools/js/converters/ffmpeg-session.js';

test('reuses one loaded FFmpeg runtime across sequential jobs', async () => {
  let creates = 0;
  const runtime = { ffmpeg: { terminate() {} }, fetchFile() {} };
  const session = new FFmpegSession(async () => {
    creates++;
    return runtime;
  });
  assert.equal(await session.run('video', null, async value => value), runtime);
  assert.equal(await session.run('audio', null, async value => value), runtime);
  assert.equal(creates, 1);
});

test('cancellation terminates and discards the active runtime', async () => {
  let creates = 0;
  let rejectExec;
  const session = new FFmpegSession(async () => {
    creates++;
    return {
      ffmpeg: {
        exec: () => new Promise((resolve, reject) => { rejectExec = reject; }),
        terminate: () => rejectExec?.(new DOMException('Conversion cancelled', 'AbortError')),
      },
    };
  });
  const running = session.run('video', null, runtime => runtime.ffmpeg.exec());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await session.cancel('video'), true);
  await assert.rejects(running, error => isCancellation(error));
  await session.run('audio', null, async () => {});
  assert.equal(creates, 2);
});

test('rejects overlapping media jobs instead of corrupting the virtual filesystem', async () => {
  let finish;
  const session = new FFmpegSession(async () => ({ ffmpeg: { terminate() {} } }));
  const first = session.run('video', null, () => new Promise(resolve => { finish = resolve; }));
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(session.run('audio', null, async () => {}), /already running/);
  finish();
  await first;
});

test('cancel runs job cancel handlers for engines without a terminable runtime', async () => {
  const session = new FFmpegSession(async () => ({ engine: 'webcodecs' }));
  let rejectConversion;
  let handlerCalls = 0;
  const running = session.run('video', null, (_runtime, job) => new Promise((resolve, reject) => {
    rejectConversion = reject;
    job.onCancel(() => {
      handlerCalls++;
      rejectConversion(Object.assign(new Error('Conversion has been canceled.'), { name: 'ConversionCanceledError' }));
    });
  }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await session.cancel('video'), true);
  assert.equal(handlerCalls, 1);
  await assert.rejects(running, error => isCancellation(error));
});
