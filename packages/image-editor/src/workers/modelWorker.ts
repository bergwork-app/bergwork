const START_MS = 45_000;
const RETRY_START_MS = 3 * 60_000;
// A single CPU tile already takes 35–40 s on our test machines. Allow for slower hardware.
const COMPUTE_MS = 10 * 60_000;

type Reply =
  | { id: number; type: 'progress'; stage: string; value?: number; progress?: number }
  | { id: number; type: 'result' }
  | { id: number; type: 'error'; error: string };
type Operation = 'upscale' | 'select' | 'infer' | 'refine';
type Post = (worker: Worker, retry: boolean) => void | Promise<void>;
type Progress<M> = (message: Extract<M, { type: 'progress' }>) => void;
type Result<M> = Extract<M, { type: 'result' }>;

interface Job<M> {
  readonly id: number;
  readonly op: Operation;
  readonly post: Post;
  readonly progress?: Progress<M>;
  readonly resolve: (message: Result<M>) => void;
  readonly reject: (error: Error) => void;
  retry: boolean;
}

function aborted(): Error {
  return new DOMException('Local AI was cancelled.', 'AbortError');
}

/** One lazy worker per model family. Only the active job transfers pixels or starts a timer. */
export class ModelWorker<M extends Reply> {
  private worker: Worker | null = null;
  private watchdog?: ReturnType<typeof setTimeout>;
  private idle?: ReturnType<typeof setTimeout>;
  private readonly queue = new Map<number, Job<M>>();

  constructor(private readonly create: () => Worker, private readonly idleMs?: number) {}

  run(op: Operation, id: number, post: Post, progress?: Progress<M>, signal?: AbortSignal): Promise<Result<M>> {
    if (signal?.aborted) return Promise.reject(aborted());
    clearTimeout(this.idle);
    return new Promise((resolve, reject) => {
      const abort = () => {
        const active = this.active?.id === id;
        this.queue.delete(id);
        reject(aborted());
        if (!active) return;
        // A superseded refinement still needs the worker's cached raw mask for the next preview.
        if (op === 'refine') this.worker?.postMessage({ op: 'cancel', id });
        else this.stop();
        this.dispatch();
      };
      this.queue.set(id, { id, op, post, progress, retry: false,
        resolve: value => { signal?.removeEventListener('abort', abort); resolve(value); },
        reject: error => { signal?.removeEventListener('abort', abort); reject(error); } });
      signal?.addEventListener('abort', abort, { once: true });
      if (this.queue.size === 1) this.dispatch();
    });
  }

  get warm(): boolean { return this.worker !== null && this.queue.size === 0; }

  private get active(): Job<M> | undefined { return this.queue.values().next().value; }

  private stop(): void {
    clearTimeout(this.watchdog);
    clearTimeout(this.idle);
    this.worker?.terminate();
    this.worker = null;
  }

  destroy(): void {
    this.stop();
    for (const job of this.queue.values()) job.reject(aborted());
    this.queue.clear();
  }

  private dispatch(): void {
    const job = this.active;
    if (!job) return;
    try {
      if (!this.worker) {
        const worker = this.worker = this.create();
        worker.onmessage = (event: MessageEvent<M>) => {
          if (worker === this.worker) this.receive(event.data);
        };
        worker.onerror = worker.onmessageerror = () => {
          if (worker === this.worker) this.fail(new Error('The local-AI worker stopped unexpectedly.'));
        };
      }
      this.watch(job, false);
      const worker = this.worker;
      job.post(worker, job.retry)?.catch(error => {
        if (this.worker === worker && this.active === job) this.fail(error);
      });
    } catch (error) { this.fail(error instanceof Error ? error : new Error(String(error))); }
  }

  private watch(job: Job<M>, ready: boolean): void {
    clearTimeout(this.watchdog);
    if (job.op === 'refine') return; // Local mask refinement loads no model.
    const startup = job.retry ? RETRY_START_MS : START_MS;
    this.watchdog = setTimeout(() => {
      if (job.retry) {
        const error = !ready ? 'The model took too long to load. Restart the app and try again.'
          : job.op === 'upscale' ? 'Upscaling stopped responding. Try a smaller picture.'
          : 'Processing stopped responding. Restart the app and try again.';
        this.fail(new Error(error));
        return;
      }
      this.stop();
      job.retry = true;
      this.dispatch();
    }, ready ? COMPUTE_MS : startup);
  }

  private fail(error: Error): void {
    this.stop();
    const job = this.active;
    if (!job) return;
    this.queue.delete(job.id);
    job.reject(error);
    this.dispatch();
  }

  private receive(message: M): void {
    const job = this.active;
    if (!job || job.id !== message.id) return;
    if (message.type === 'progress') {
      this.watch(job, message.stage !== 'loading-model' || (message.value ?? message.progress) === 1);
      job.progress?.(message as Extract<M, { type: 'progress' }>);
      return;
    }
    if (message.type === 'error') { this.fail(new Error(message.error)); return; }
    clearTimeout(this.watchdog);
    this.queue.delete(job.id);
    job.resolve(message as Result<M>);
    if (job.retry && job.op === 'upscale') this.stop();
    if (this.active) this.dispatch();
    else if (this.worker && this.idleMs) this.idle = setTimeout(() => this.stop(), this.idleMs);
  }
}
