/**
 * Runs Data tab conversions in data-convert-worker.js, one at a time: starting a new one stops the one before (its
 * worker is terminated, so a large file stops at once instead of finishing in the background).
 *
 *   const { out, lines, bytes } = await runDataConversion({ text, src, dst, options, onProgress: ({ stage, fraction }) => … });
 *
 * A stopped conversion rejects with an AbortError. Without module workers it runs on the main thread.
 */
import { countLines } from './delimited-data.js';
import { parseFormat, serializeFormat } from './data-formats-core.js';

const counted = (out) => ({ out, lines: countLines(out), bytes: new Blob([out]).size });

let worker = null;
let busy = null; // { id, reject }
let seq = 0;

function stopBusy() {
  if (!busy) return;
  busy.reject(new DOMException('The conversion was replaced by a newer one.', 'AbortError'));
  busy = null;
  worker?.terminate();
  worker = null;
}

export async function runDataConversion({ text, src, dst, options = {}, onProgress }) {
  stopBusy();
  if (!worker) {
    try {
      worker = new Worker(new URL('./data-convert-worker.js', import.meta.url), { type: 'module', name: 'data-convert' });
    } catch {
      return counted(await serializeFormat(await parseFormat(text, src, options), dst, options));
    }
  }
  const id = ++seq;
  const current = worker;
  return new Promise((resolve, reject) => {
    busy = { id, reject };
    current.onmessage = (event) => {
      const m = event.data;
      if (m.id !== id) return;
      if (m.progress) { onProgress?.(m.progress); return; }
      busy = null;
      if (m.error) reject(Object.assign(new Error(m.error.message), { name: m.error.name }));
      else resolve({ out: m.out, lines: m.lines, bytes: m.bytes });
    };
    current.onerror = (event) => {
      if (busy?.id !== id) return;
      busy = null;
      worker = null;
      current.terminate();
      reject(new Error(event?.message || 'The data converter stopped.'));
    };
    current.postMessage({ id, text, src, dst, options });
  });
}
