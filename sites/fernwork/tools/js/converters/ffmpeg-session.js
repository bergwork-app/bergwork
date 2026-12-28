export class FFmpegSession {
  constructor(createRuntime) {
    this.createRuntime = createRuntime;
    this.runtime = null;
    this.runtimePromise = null;
    this.activeJob = null;
    this.generation = 0;
  }

  async getRuntime(updateProgress) {
    if (this.runtime) {
      updateProgress?.(0.88, 'Using loaded FFmpeg engine');
      return this.runtime;
    }
    if (!this.runtimePromise) {
      const generation = this.generation;
      this.runtimePromise = this.createRuntime(updateProgress)
        .then((runtime) => {
          if (generation === this.generation) this.runtime = runtime;
          return runtime;
        })
        .catch((error) => {
          if (generation === this.generation) this.runtimePromise = null;
          throw error;
        });
    } else {
      updateProgress?.(0.12, 'Waiting for FFmpeg engine');
    }
    return this.runtimePromise;
  }

  async run(owner, updateProgress, task) {
    if (this.activeJob) throw new Error('Another media conversion is already running');
    const job = {
      owner,
      cancelled: false,
      cancelHandlers: [],
      throwIfCancelled() {
        if (this.cancelled) throw cancellationError();
      },
      // Lets engines without a terminable runtime (e.g. a WebCodecs
      // conversion) stop their in-flight work when the job is cancelled.
      onCancel(handler) {
        this.cancelHandlers.push(handler);
      },
    };
    this.activeJob = job;
    try {
      const runtime = await this.getRuntime(updateProgress);
      job.throwIfCancelled();
      return await task(runtime, job);
    } finally {
      if (this.activeJob === job) this.activeJob = null;
    }
  }

  async cancel(owner) {
    if (!this.activeJob || this.activeJob.owner !== owner) return false;
    const job = this.activeJob;
    job.cancelled = true;
    await Promise.all(job.cancelHandlers.map(async (handler) => {
      try { await handler(); } catch {}
    }));
    await this.dispose();
    return true;
  }

  async dispose() {
    const pending = this.runtimePromise;
    this.generation++;
    this.runtime = null;
    this.runtimePromise = null;
    if (!pending) return;
    try {
      const runtime = await pending;
      await runtime.ffmpeg?.terminate?.();
    } catch {}
  }
}

export function cancellationError() {
  return new DOMException('Conversion cancelled', 'AbortError');
}

export function isCancellation(error) {
  return error?.name === 'AbortError'
    || error?.name === 'ConversionCanceledError'
    || /cancell?ed|terminated/i.test(String(error?.message || error));
}
