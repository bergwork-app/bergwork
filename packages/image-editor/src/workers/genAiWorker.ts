/// <reference lib="webworker" />

import { tryUpscaleGpu } from './upscaleGpu';
import { cpuReady, ort } from './ortCpu';
import { colourClearPixels } from '../core/genai/clear';
import { accumulateTile, aiTiles, evenTile, extractRgba, finishTiles, upscaleTiles } from '../core/genai/tiling';
import { blendRgba, lanczosRgba } from '../core/genai/resample';
import type { GenAiStage, GenAiWorkerRequest, GenAiWorkerResponse } from './genAiProtocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const cancelled = new Set<number>();
let session: ort.InferenceSession | null = null, modelUrl = '';
let backend: 'webgpu' | 'wasm' = 'wasm';

function post(message: GenAiWorkerResponse, transfers: Transferable[] = []): void { scope.postMessage(message, transfers); }
function progress(id: number, stage: GenAiStage, value: number): void { post({ id, type: 'progress', stage, value, backend }); }

async function load(url: string, id: number, upscale: boolean): Promise<ort.InferenceSession> {
  if (session && modelUrl === url) return session;
  progress(id, 'loading-model', 0);
  await cpuReady(upscale);
  await session?.release(); session = null;
  session = await ort.InferenceSession.create(url, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  modelUrl = url; progress(id, 'loading-model', 1); return session;
}

async function runTile(current: ort.InferenceSession, feeds: ort.InferenceSession.OnnxValueMapType,
  read: (output: ort.Tensor) => Uint8Array): Promise<Uint8Array> {
  let values: ort.InferenceSession.OnnxValueMapType = {};
  try {
    values = await current.run(feeds);
    return read(values.result ?? values[current.outputNames[0]!]!);
  } finally {
    for (const tensor of [...Object.values(feeds), ...Object.values(values)]) tensor.dispose();
  }
}

async function upscale(request: Extract<GenAiWorkerRequest, { op: 'upscale' }>): Promise<void> {
  validate(request.rgba, request.width, request.height);
  progress(request.id, 'loading-model', 0);
  // A change of scale needs a different model and a fresh GPU probe.
  if (session && modelUrl !== request.modelUrl) { await session.release(); session = null; }
  const gpu = session || request.singleThread ? null : await tryUpscaleGpu(request.modelUrl, request.scale);
  backend = gpu ? 'webgpu' : 'wasm';
  // A warm CPU session and a successful GPU probe skip load()'s ready notification.
  if (gpu || session) progress(request.id, 'loading-model', 1);
  try { await processUpscale(request, gpu); }
  finally { gpu?.stop(); }
}

async function processUpscale(request: Extract<GenAiWorkerRequest, { op: 'upscale' }>,
  gpu: Awaited<ReturnType<typeof tryUpscaleGpu>>): Promise<void> {
  const scale = request.scale, outputWidth = request.width * scale, outputHeight = request.height * scale;
  const clear = colourClearPixels(request.rgba, request.width, request.height);
  const tiles = gpu ? aiTiles(request.width, request.height, 128, 16) : upscaleTiles(request.width, request.height, scale);
  const sums = new Float32Array(outputWidth * outputHeight * 4), weights = new Float32Array(outputWidth * outputHeight);
  let inferenceMs = 0;
  for (let index = 0; index < tiles.length; index++) {
    if (cancelled.has(request.id)) return;
    const tile = tiles[index]!, rgba = extractRgba(request.rgba, request.width, tile);
    const fed = scale === 2 ? evenTile(rgba, tile.width, tile.height) : { rgba, width: tile.width, height: tile.height };
    const input = rgbaToNchwRgb(fed.rgba, fed.width, fed.height);
    let started = performance.now();
    const rgb = await gpu?.run(input, fed.width, fed.height);
    const width = tile.width * scale, height = tile.height * scale;
    const convert = (data: Float32Array) =>
      nchwFloatToRgba(data, lanczosRgba(rgba, tile.width, tile.height, width, height), width, height, fed.width * scale, fed.height * scale);
    let result: Uint8Array;
    if (rgb) result = convert(rgb);
    else {
      gpu = null; backend = 'wasm';
      const loaded = await load(request.modelUrl, request.id, !request.singleThread);
      started = performance.now();
      const inputName = loaded.inputNames[0]; if (!inputName) throw new Error('Real-ESRGAN has no input tensor.');
      result = await runTile(loaded, {
        [inputName]: new ort.Tensor('float32', input, [1, 3, fed.height, fed.width]),
      }, output => {
        if (!output || !(output.data instanceof Float32Array)) throw new Error('Real-ESRGAN returned an unexpected tensor.');
        const outputScale = Math.round(Number(output.dims.at(-1)) / fed.width);
        if (outputScale !== scale) throw new Error(`Real-ESRGAN returned ${outputScale}× pixels for a ${scale}× request.`);
        return convert(output.data);
      });
    }
    inferenceMs += performance.now() - started;
    accumulateTile(sums, weights, outputWidth, result, tile, scale);
    progress(request.id, 'processing', (index + 1) / tiles.length);
  }
  gpu?.stop();
  progress(request.id, 'assembling', 0);
  const ai = finishTiles(sums, weights);
  const baseline = lanczosRgba(request.rgba, request.width, request.height, outputWidth, outputHeight);
  const result = blendRgba(baseline, ai, request.strength);
  if (clear) for (let i = 0; i < result.length; i += 4) if (!result[i + 3]) result.fill(0, i, i + 3);
  progress(request.id, 'assembling', 1);
  post({ id: request.id, type: 'result', rgba: result, width: outputWidth, height: outputHeight, backend, inferenceMs }, [result.buffer]);
}

// A shared worker runs one session at a time, including the handover after device loss.
let queue = Promise.resolve();
scope.onmessage = (event: MessageEvent<GenAiWorkerRequest>) => {
  const request = event.data;
  if (request.op === 'cancel') { cancelled.add(request.id); return; }
  cancelled.delete(request.id);
  queue = queue.then(() => {
    backend = 'wasm';
    if (!cancelled.has(request.id)) return upscale(request);
  }).catch((error: unknown) => {
    if (!cancelled.has(request.id)) post({ id: request.id, type: 'error', error: error instanceof Error ? error.message : String(error) });
  }).finally(() => cancelled.delete(request.id));
};

function validate(rgba: Uint8Array, width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || rgba.length !== width * height * 4) {
    throw new RangeError('Invalid RGBA image.');
  }
}

function rgbaToNchwRgb(rgba: Uint8Array, width: number, height: number): Float32Array<ArrayBuffer> {
  const length = width * height, output = new Float32Array(length * 3);
  for (let i = 0; i < length; i++) for (let c = 0; c < 3; c++) output[c * length + i] = rgba[i * 4 + c]! / 255;
  return output;
}

/** `rgb` may be larger than the wanted `width` × `height` on the right and at the bottom (`evenTile`). */
function nchwFloatToRgba(rgb: Float32Array, alpha: Uint8Array, width: number, height: number, rgbWidth: number, rgbHeight: number): Uint8Array {
  const plane = rgbWidth * rgbHeight, output = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const from = y * rgbWidth + x, to = (y * width + x) * 4;
    for (let c = 0; c < 3; c++) output[to + c] = Math.max(0, Math.min(255, Math.round(rgb[c * plane + from]! * 255)));
    output[to + 3] = alpha[to + 3]!;
  }
  return output;
}
