/**
 * Background removal, main-thread side.
 *
 * 1. Downscale the source to the model's square input on a canvas.
 * 2. Run the model in a dedicated worker (oo-background-removal-worker.js),
 *    which owns ONNX Runtime, the model download and its cache.
 * 3. Upscale the matte to the original size with the browser's high-quality
 *    smoothing and apply it with a `destination-in` composite, so no
 *    full-resolution per-pixel JS loop or extra full-size buffer is needed.
 *    Output is an RGBA PNG at the source's resolution.
 *
 * Cancelling terminates the worker; the next run starts a fresh one (the
 * model then comes from the browser cache). An idle worker is dropped after a
 * minute, because the larger model holds several hundred megabytes.
 */

import { hasBrowserModel } from '../../../../../packages/image-editor/src/platform/browserHost';
import { alphaToMaskRgba, backgroundProgress } from './background-removal-core.js';
import { backgroundModel } from './background-removal-models.js';

export { formatMegabytes } from './background-removal-core.js';
export { backgroundModel } from './background-removal-models.js';

const IDLE_MS = 60_000;

/** True when "Best quality" starts without a download. */
export function bestModelIsHere() {
  return hasBrowserModel(backgroundModel('best'));
}

/** Best quality needs about 2.5 GB. Safari and Firefox do not report memory, so phones there count as small. */
export function hasLittleMemory() {
  const memory = navigator.deviceMemory ?? (matchMedia('(pointer: coarse)').matches ? 0 : 8);
  return memory < 4;
}

let idleTimer = 0;
let worker = null;
let nextId = 1;
const pending = new Map();

function abortError(message = 'Background removal cancelled') {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

function rejectAll(error) {
  for (const job of pending.values()) job.reject(error);
  pending.clear();
}

function getWorker() {
  clearTimeout(idleTimer);
  if (worker) return worker;
  worker = new Worker(new URL('./oo-background-removal-worker.js', import.meta.url), {
    type: 'module',
    name: 'fernwork-background-removal',
  });
  worker.onmessage = (event) => {
    const message = event.data || {};
    const job = pending.get(message.id);
    if (!job) return;
    if (message.type !== 'progress') idleTimer = setTimeout(terminateWorker, IDLE_MS);
    if (message.type === 'progress') {
      job.onProgress?.(backgroundProgress(message.phase, message.fraction, message.detail));
    } else if (message.type === 'result') {
      pending.delete(message.id);
      job.resolve(message);
    } else if (message.type === 'error') {
      pending.delete(message.id);
      job.reject(new Error(message.message || 'Background removal failed'));
    }
  };
  worker.onerror = (event) => {
    event.preventDefault?.();
    rejectAll(new Error(event.message || 'The background removal worker could not start.'));
    terminateWorker();
  };
  return worker;
}

function terminateWorker() {
  clearTimeout(idleTimer);
  worker?.terminate();
  worker = null;
}

/** Abort a running removal. Safe to call when nothing is running. */
export function cancelBackgroundRemoval() {
  if (!pending.size && !worker) return;
  rejectAll(abortError());
  terminateWorker();
}

function runModel(rgba, model, onProgress, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const id = nextId++;
    pending.set(id, { resolve, reject, onProgress });
    signal?.addEventListener('abort', cancelBackgroundRemoval, { once: true });
    getWorker().postMessage({ type: 'run', id, model, rgba }, [rgba.buffer]);
  });
}

function createCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function sourceSize(source) {
  const width = source.naturalWidth || source.videoWidth || source.width;
  const height = source.naturalHeight || source.videoHeight || source.height;
  if (!width || !height) throw new Error('The image has no pixels.');
  return { width, height };
}

/**
 * @param {CanvasImageSource} source image at its original resolution
 * @param {{ onProgress?: (p: {label: string, value: number}) => void, signal?: AbortSignal,
 *           target?: HTMLCanvasElement, quality?: 'fast' | 'best' }} [options]
 *   `target` may be the canvas `source` was drawn on; it is then masked in
 *   place instead of allocating a second full-size canvas.
 * @returns {Promise<Blob>} RGBA PNG
 */
export async function removeImageBackground(source, options = {}) {
  const { onProgress, signal } = options;
  const model = backgroundModel(options.quality || 'fast');
  const { width, height } = sourceSize(source);
  onProgress?.(backgroundProgress('start'));

  const size = model.inputSize;
  const inputCanvas = createCanvas(size, size);
  const inputCtx = inputCanvas.getContext('2d', { willReadFrequently: true });
  inputCtx.imageSmoothingEnabled = true;
  inputCtx.imageSmoothingQuality = 'high';
  // Transparent areas are read as black by the model, like a flattened image.
  inputCtx.fillStyle = '#000';
  inputCtx.fillRect(0, 0, size, size);
  inputCtx.drawImage(source, 0, 0, size, size);
  const rgba = new Uint8Array(inputCtx.getImageData(0, 0, size, size).data.buffer);

  const { alpha } = await runModel(rgba, model, onProgress, signal);
  if (signal?.aborted) throw abortError();

  onProgress?.(backgroundProgress('compose'));
  const maskCanvas = inputCanvas; // reuse the square buffer
  const maskPixels = alphaToMaskRgba(alpha);
  inputCtx.clearRect(0, 0, size, size);
  inputCtx.putImageData(new ImageData(maskPixels, size, size), 0, 0);

  const target = options.target && options.target.width === width && options.target.height === height
    ? options.target
    : createCanvas(width, height);
  const ctx = target.getContext('2d');
  if (target !== options.target) ctx.drawImage(source, 0, 0, width, height);
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(maskCanvas, 0, 0, size, size, 0, 0, width, height);
  ctx.restore();
  maskCanvas.width = 1;
  maskCanvas.height = 1;

  return new Promise((resolve, reject) => {
    target.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('The browser could not encode the transparent PNG.'));
    }, 'image/png');
  });
}
