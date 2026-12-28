/**
 * Data tab worker: parses and writes one conversion off the main thread (data-formats-core.js), so a large CSV or JSON
 * file never freezes the page. Protocol: {id, text, src, dst, options} -> {id, progress: {stage, fraction}}* then
 * {id, out, lines, bytes} | {id, error: {name, message}}. The page stops a conversion by terminating the worker.
 */
import { countLines } from './delimited-data.js';
import { parseFormat, serializeFormat } from './data-formats-core.js';

self.onmessage = async (event) => {
  const { id, text, src, dst, options } = event.data;
  let lastReport = 0;
  const report = (stage, fraction) => {
    const now = performance.now();
    if (now - lastReport < 100 && fraction < 1) return;
    lastReport = now;
    self.postMessage({ id, progress: { stage, fraction } });
  };
  try {
    report('parse', 0);
    const data = await parseFormat(text, src, { ...options, onProgress: (fraction) => report('parse', fraction) });
    report('write', 0);
    const out = await serializeFormat(data, dst, options);
    // Counted here, not on the page: for a large result that took the page about a second.
    self.postMessage({ id, out, lines: countLines(out), bytes: new TextEncoder().encode(out).length });
  } catch (error) {
    self.postMessage({ id, error: { name: error?.name || 'Error', message: String(error?.message || error) } });
  }
};
