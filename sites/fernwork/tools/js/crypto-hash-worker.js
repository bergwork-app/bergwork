importScripts(
  '../vendor/hash-wasm/md5.umd.min.js',
  '../vendor/hash-wasm/sha1.umd.min.js',
  '../vendor/hash-wasm/sha256.umd.min.js',
  '../vendor/hash-wasm/sha384.umd.min.js',
  '../vendor/hash-wasm/sha512.umd.min.js',
);

const factories = {
  MD5: () => hashwasm.createMD5(),
  'SHA-1': () => hashwasm.createSHA1(),
  'SHA-256': () => hashwasm.createSHA256(),
  'SHA-384': () => hashwasm.createSHA384(),
  'SHA-512': () => hashwasm.createSHA512(),
};

let activeJob = null;

self.addEventListener('message', async event => {
  if (event.data?.type === 'cancel') {
    if (activeJob?.id === event.data.jobId) activeJob.cancelled = true;
    return;
  }
  if (event.data?.type !== 'hash') return;

  const { blob, jobId } = event.data;
  const names = event.data.algorithms || Object.keys(factories);
  const job = { id: jobId, cancelled: false };
  activeJob = job;
  try {
    const hashers = await Promise.all(names.map(name => factories[name]()));
    const reader = blob.stream().getReader();
    let processed = 0;
    let lastPercent = -1;
    while (true) {
      if (job.cancelled) {
        await reader.cancel();
        self.postMessage({ type: 'cancelled', jobId });
        return;
      }
      const { done, value } = await reader.read();
      if (done) break;
      for (const hasher of hashers) hasher.update(value);
      processed += value.byteLength;
      const percent = blob.size ? Math.floor(processed / blob.size * 100) : 100;
      if (percent !== lastPercent) {
        lastPercent = percent;
        self.postMessage({ type: 'progress', jobId, processed, total: blob.size, percent });
      }
    }
    const hashes = Object.fromEntries(names.map((name, index) => [name, hashers[index].digest('hex')]));
    self.postMessage({ type: 'done', jobId, hashes });
  } catch (error) {
    self.postMessage({ type: 'error', jobId, message: error?.message || String(error) });
  } finally {
    if (activeJob === job) activeJob = null;
  }
});
