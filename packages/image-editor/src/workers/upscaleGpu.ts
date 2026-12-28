/** The caller owns the source and accumulated pixels. Terminating this child frees the entire GPU runtime. */
export async function tryUpscaleGpu(modelUrl: string, scale: number) {
  if (!navigator.gpu || typeof Worker === 'undefined') return null;
  let worker: Worker;
  try { worker = new Worker(new URL('./upscaleGpuWorker.ts', import.meta.url), { type: 'module' }); }
  catch { return null; }

  let stopped = false;
  function stop() {
    if (!stopped) worker.terminate();
    stopped = true;
  }
  function send(message: unknown, timeout: number): Promise<true | Float32Array | null> {
    if (stopped) return Promise.resolve(null);
    return new Promise(resolve => {
      const fail = () => { clearTimeout(timer); stop(); resolve(null); };
      const timer = setTimeout(fail, timeout);
      worker.onerror = event => { event.preventDefault(); fail(); };
      worker.onmessageerror = fail;
      worker.onmessage = ({ data }) => {
        if (data !== true && !(data instanceof Float32Array)) { fail(); return; }
        clearTimeout(timer);
        resolve(data);
      };
      // Keep input on the parent side to retry just this tile if the device disappears.
      try { worker.postMessage(message); } catch { fail(); }
    });
  }

  if (await send({ modelUrl, scale }, 30_000) !== true) { stop(); return null; }
  return {
    stop,
    async run(input: Float32Array, width: number, height: number) {
      const result = await send({ input, width, height }, 90_000);
      if (result instanceof Float32Array && result.length === width * height * 3 * scale ** 2) return result;
      stop();
      return null;
    },
  };
}
