import { ModelWorker } from './modelWorker';
import type { ObjectSelectionInference } from '../core/objectSelect/selection';
import type { ObjectPrompt, ObjectSelectResult, ObjectSelectStage } from '../core/objectSelect/types';
import type { ObjectSelectWorkerRequest, ObjectSelectWorkerResponse } from './objectSelectProtocol';

let nextId = 1;

/** Lazy worker: construction and model loading happen only after explicit UI enablement and a prompt. */
export class ObjectSelectClient implements ObjectSelectionInference {
  private readonly runtime = new ModelWorker<ObjectSelectWorkerResponse>(
    () => new Worker(new URL('./objectSelectWorker.ts', import.meta.url), { type: 'module' }), 20_000);

  get warm(): boolean { return this.runtime.warm; }

  select(cacheKey: string, rgba: Uint8Array, width: number, height: number, prompts: readonly ObjectPrompt[],
    modelUrls: { readonly encoder: string; readonly decoder: string },
    progress?: (stage: ObjectSelectStage, value: number) => void, signal?: AbortSignal,
    reloadPixels?: () => Uint8Array): Promise<ObjectSelectResult> {
    const id = nextId++;
    return this.runtime.run('select', id, (worker, retry) => {
      const pixels = retry && reloadPixels ? reloadPixels() : rgba;
      const request: ObjectSelectWorkerRequest = { op: 'select', id, cacheKey, rgba: pixels, width, height,
        prompts, modelUrls, singleThread: retry };
      worker.postMessage(request, reloadPixels || retry ? [pixels.buffer] : []);
    }, message => progress?.(message.stage, message.value), signal).then(message => message.result);
  }

  destroy(): void { this.runtime.destroy(); }
}

export const objectSelectInference = new ObjectSelectClient();
