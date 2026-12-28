import { ModelWorker } from './modelWorker';
import type { GenAiStage, GenAiWorkerRequest, GenAiWorkerResponse } from './genAiProtocol';

export interface GenAiResult {
  readonly rgba: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly backend: 'webgpu' | 'wasm';
  readonly inferenceMs: number;
}

type Progress = (stage: GenAiStage, value: number, backend: 'webgpu' | 'wasm') => void;

let nextId = 1;

/** Lazy ONNX worker for Upscale. It is not constructed until an already-resolved local model is run. */
export class GenAiClient {
  private readonly runtime = new ModelWorker<GenAiWorkerResponse>(
    () => new Worker(new URL('./genAiWorker.ts', import.meta.url), { type: 'module' }), 20_000);

  upscale(modelUrl: string, rgba: Uint8Array, width: number, height: number, scale: 2 | 4, strength: number,
    progress?: Progress, signal?: AbortSignal): Promise<GenAiResult> {
    return this.start({ op: 'upscale', id: nextId++, modelUrl, rgba, width, height, scale, strength }, progress, signal);
  }

  destroy(): void { this.runtime.destroy(); }

  private start(request: Exclude<GenAiWorkerRequest, { op: 'cancel' }>, progress?: Progress,
    signal?: AbortSignal): Promise<GenAiResult> {
    return this.runtime.run(request.op, request.id, (worker, retry) => {
      // Keep the original until the last attempt.
      worker.postMessage(retry ? { ...request, singleThread: true } : request, retry ? [request.rgba.buffer] : []);
    }, message => progress?.(message.stage, message.value, message.backend), signal);
  }
}

export const genAiInference = new GenAiClient();
