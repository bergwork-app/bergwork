/**
 * Fernwork — Word engine as a headless document converter.
 *
 * The WordCraft engine (packages/office-editor/rust/word, WordDoc) opens DOCX, ODT, RTF, HTML, Markdown and plain
 * text and saves by extension: PDF (real, searchable text with embedded font subsets), DOCX, ODT, RTF, HTML, Markdown,
 * text. It runs in the Office worker (tools/vendor/office/office-worker.js, protocol in
 * packages/office-editor/src/runtime/office-worker.js); the runtime (≈ 20 MB, 5.7 MB brotli) is fetched only when a
 * document is converted, then cached by the service worker. One worker serves every conversion of the page.
 *
 *   const { bytes } = await convertWithWordEngine({ name: 'notes.md', bytes, target: 'pdf', onProgress });
 */

const OFFICE_BASE = '/tools/vendor/office/';
const FONT_BASE = '/tools/vendor/pdf-tools/fallback-fonts/';

// Document fonts with a metric-compatible free face (same widths, so lines break as in Word); the engine draws every
// other missing family with its own fallback (Source Sans 3, Source Serif 4, JetBrains Mono).
const FACES = ['Regular', 'Bold', 'Italic', 'BoldItalic'];
const family = (prefix) => FACES.map((face) => `latin/${prefix}-${face}.ttf`);
const METRIC_SUBSTITUTES = {
  calibri: family('Carlito'),
  cambria: family('Caladea'),
  arial: family('LiberationSans'),
  helvetica: family('LiberationSans'),
  'arial narrow': family('LiberationSansNarrow'),
  'times new roman': family('LiberationSerif'),
  times: family('LiberationSerif'),
  'courier new': family('LiberationMono'),
  courier: family('LiberationMono'),
  georgia: family('Gelasio'),
};
// Scripts the engine's own fonts do not cover: their font is added when the document has such characters.
const SCRIPT_FONTS = [
  [/[⺀-鿿가-힯豈-﫿＀-￯]/u, 'NotoSansSC-Regular.ttf'],
  [/[ऀ-ॿ]/u, 'NotoSansDevanagari-Variable.ttf'],
  [/[←-⯿]/u, 'latin/DejaVuSans.ttf'],
];

// Sources that carry no page setup: they are laid out on A4.
const PAGELESS = new Set(['md', 'html', 'txt']);

let engine = null; // Promise<{ call(op, args, transfer?), worker }>
const addedFonts = new Set();

function startEngine(onProgress) {
  const worker = new Worker(new URL(`${OFFICE_BASE}office-worker.js`, location.href), { type: 'module', name: 'convert-word' });
  const pending = new Map();
  let seq = 0;
  const failAll = (message) => {
    for (const { reject } of pending.values()) reject(Object.assign(new Error(message), { trap: true }));
    pending.clear();
  };
  worker.onmessage = (event) => {
    const m = event.data;
    if (!m || m.event) return;
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.resolve(m.r);
    else p.reject(Object.assign(new Error(m.error), { trap: !!m.trap }));
  };
  worker.onerror = (event) => failAll(`The document engine stopped: ${event?.message || 'error'}`);
  const call = (op, args = {}, transfer = []) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, op, args }, transfer);
  });
  return (async () => {
    const response = await fetch(`${OFFICE_BASE}runtime-manifest.json`);
    const word = response.ok ? (await response.json()).apps?.word : null;
    if (!word) throw new Error('The document engine is not available in this build.');
    onProgress?.(`Loading the document engine (${(word.bytes / 1048576 / 3.5).toFixed(1)} MB)…`);
    const url = (file) => new URL(OFFICE_BASE + file, location.href).href;
    await call('init', { app: 'word', js: url(word.js), wasm: url(word.wasm) });
    return { call, worker };
  })();
}

function stopEngine() {
  const current = engine;
  engine = null;
  addedFonts.clear();
  current?.then(({ worker }) => worker.terminate(), () => {});
}

async function addFonts(call, files) {
  let added = 0;
  for (const file of files) {
    if (addedFonts.has(file)) continue;
    addedFonts.add(file);
    const response = await fetch(FONT_BASE + file).catch(() => null);
    if (!response?.ok) continue;
    const bytes = await response.arrayBuffer();
    await call('addFont', { bytes }, [bytes]);
    added += 1;
  }
  return added;
}

/**
 * Converts one document with the Word engine.
 * @param {{ name: string, bytes: ArrayBuffer | Uint8Array | string, target: string, onProgress?: (label: string) => void }} options
 *   `name` carries the source format as its extension (notes.md, letter.docx …); `target` is the output extension.
 * @returns {Promise<{ bytes: ArrayBuffer, pages: number }>}
 */
export async function convertWithWordEngine({ name, bytes, target, onProgress }) {
  if (!engine) {
    engine = startEngine(onProgress);
    engine.catch(() => { engine = null; });
  }
  const { call } = await engine;
  const source = String(name).split('.').pop().toLowerCase();
  const input = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes).slice();
  try {
    onProgress?.('Laying out the document…');
    let { info } = await call('open', { name, bytes: input.buffer }, [input.buffer]);
    if (PAGELESS.has(source)) info = await call('call', { method: 'run', args: ['layout.size', JSON.stringify({ name: 'A4' })], after: ['info'] }).then((r) => r.info);
    // Fonts: metric-compatible faces for the families the document names, and a face for scripts outside Latin.
    const { missing = [] } = await call('call', { method: 'run', args: ['font.missing', '{}'] });
    const files = missing.flatMap((entry) => METRIC_SUBSTITUTES[String(entry.font).toLowerCase()] || []);
    const text = new TextDecoder().decode((await call('save', { name: 'probe.txt' })).bytes);
    for (const [pattern, file] of SCRIPT_FONTS) if (pattern.test(text)) files.push(file);
    if (await addFonts(call, files)) info = await call('call', { method: 'relayout' });
    onProgress?.(`Writing ${target.toUpperCase()}…`);
    const out = await call('save', { name: `document.${target}` });
    return { bytes: out.bytes, pages: info?.pages?.length || 0 };
  } catch (error) {
    // A panic poisons the WASM instance: the next conversion starts a fresh worker.
    if (error?.trap) stopEngine();
    throw error;
  }
}
