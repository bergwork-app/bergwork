import { ModelWorker } from './modelWorker';
import type { BackgroundSettings } from '../core/subject/maskProcessing';
import type { SubjectModel } from '../core/subject/models';
import type { SubjectStage, SubjectTiming, SubjectWorkerRequest, SubjectWorkerResponse } from './subjectProtocol';

export interface SubjectInferenceResult {
  readonly mask: Uint8Array;
  readonly timing: SubjectTiming;
  readonly componentCount: number;
}
export interface SubjectProgress {
  readonly stage: SubjectStage;
  readonly progress: number;
  readonly downloadedBytes?: number;
  readonly totalBytes?: number | null;
}

export class SubjectInferenceError extends Error {
  constructor(message: string) { super(message); this.name = 'SubjectInferenceError'; }
}

let nextId = 1;

/** One module worker owns the lazy model session and its most recent full-size raw masks. */
export class SubjectInferenceClient {
  private readonly runtime = new ModelWorker<SubjectWorkerResponse>(
    () => new Worker(new URL('./subjectWorker.ts', import.meta.url), { type: 'module' }));

  infer(cacheKey: string, rgba: Uint8Array, width: number, height: number, settings: BackgroundSettings,
    refinementLimit: number, model: SubjectModel,
    resolvedModel: { readonly bytes: Uint8Array; readonly cacheHit: boolean; readonly resolveMs: number },
    progress?: (value: SubjectProgress) => void, signal?: AbortSignal,
    reload?: () => Promise<{ rgba: Uint8Array; modelBytes: Uint8Array }>): Promise<SubjectInferenceResult> {
    const id = nextId++;
    return this.runtime.run('infer', id, async (worker, retry) => {
      // The editor can regenerate the pixels and reopen the cached model. Transfer even on the first
      // attempt so a 100 MP layer and a large model do not need a second contiguous allocation.
      const inputs = retry && reload ? await reload() : { rgba, modelBytes: resolvedModel.bytes };
      const request: SubjectWorkerRequest = { op: 'infer', id, cacheKey, model, ...inputs,
        modelCacheHit: resolvedModel.cacheHit, modelResolveMs: resolvedModel.resolveMs,
        width, height, settings, refinementLimit };
      worker.postMessage(request, reload || retry ? [inputs.rgba.buffer, inputs.modelBytes.buffer] : []);
    }, message => progress?.(asProgress(message)), signal).catch(inferenceError);
  }

  refine(cacheKey: string, settings: BackgroundSettings, refinementLimit: number,
    progress?: (value: SubjectProgress) => void, signal?: AbortSignal): Promise<SubjectInferenceResult> {
    const request: SubjectWorkerRequest = { op: 'refine', id: nextId++, cacheKey, settings, refinementLimit };
    return this.runtime.run('refine', request.id, worker => worker.postMessage(request),
      message => progress?.(asProgress(message)), signal).catch(inferenceError);
  }

  cancelAll(): void { this.runtime.destroy(); }
  destroy(): void { this.runtime.destroy(); }
}

function asProgress(message: Extract<SubjectWorkerResponse, { type: 'progress' }>): SubjectProgress {
  return { stage: message.stage, progress: message.progress, downloadedBytes: message.downloadedBytes,
    totalBytes: message.totalBytes };
}

function inferenceError(error: Error): never {
  if (error.name === 'AbortError') throw error;
  throw new SubjectInferenceError(error.message);
}

export const subjectInference = new SubjectInferenceClient();
