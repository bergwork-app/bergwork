/**
 * The Office worker: one instance per open document. It loads the WASM runtime of one app (Word: WordDoc, Sheets:
 * SheetsDoc, Slides: SlidesDoc) from the URLs the client passes, holds the document and answers the client's calls.
 * Contract of the engine API: docs/office/PLAN.md § Shell API. The client (client.js) owns recovery: a WASM panic
 * (RuntimeError "unreachable") poisons this instance, so the worker only reports `trap: true` and the client starts a
 * new one.
 *
 * Protocol (postMessage): request {id, op, args} -> reply {id, ok: true, r, ms} | {id, ok: false, error, trap}
 *   init    {app, js, wasm}                      -> {loadMs}   (import the glue, fetch + compile the module)
 *   open    {name, bytes, password}              -> {info}     (constructor; frees a previous document)
 *   blank   {name, locale}                       -> {info}
 *   call    {method, args, after, band, ro}      -> JSON result of a string-returning method (info, run, runIme,
 *                                                  commands, pointer, caret, cells, …); `after` ["caret","info","layout"]
 *                                                  adds those results ({result, caret, info, layout}) in the same round
 *                                                  trip. `band` {scale, dark, prev} (Word, after a run): the worker also
 *                                                  paints the band around the caret/selection with renderArea and
 *                                                  returns it as `band` {page, y, h, bitmap, w, ph} when the layout
 *                                                  (lines per page) did not change, else `layoutChanged: true`.
 *   addFont {bytes}                              -> {count}     (static addFont: the font joins the engine's database)
 *   catalog {}                                   -> the static catalog() as JSON
 *   render  {page, scale, dark, area?}           -> {bitmap, w, h}  (ImageBitmap, transferred)
 *   save    {name}                               -> {bytes}        (ArrayBuffer, transferred)
 */
const CLASS = { word: 'WordDoc', sheets: 'SheetsDoc', slides: 'SlidesDoc' };

let Doc = null;
let doc = null;
/** Lines per page after the last banded edit: a banded edit repaints only its lines while this stays the same. */
let lastSig = null;

/** A panic in Rust becomes WebAssembly.RuntimeError ("unreachable"); after it the instance must not be used again. */
export function isTrap(error) {
  if (typeof WebAssembly !== 'undefined' && error instanceof WebAssembly.RuntimeError) return true;
  return error?.name === 'RuntimeError'
    || /unreachable|memory access out of bounds|recursive use of an object|null pointer passed to rust/i.test(String(error?.message || error));
}

function parse(text) {
  return typeof text === 'string' ? JSON.parse(text) : text;
}

async function bitmapOf(packed) {
  const n = packed.length;
  const view = new DataView(packed.buffer, packed.byteOffset, n);
  const w = view.getUint32(n - 8, true);
  const h = view.getUint32(n - 4, true);
  const pixels = new Uint8ClampedArray(packed.buffer, packed.byteOffset, w * h * 4);
  return { bitmap: await createImageBitmap(new ImageData(pixels, w, h)), w, h };
}

/** Lines per page (and the first block on it): same value = nothing below the edit moved. */
function signature() {
  const layout = parse(doc.run('document.layout', '{}'));
  return layout.pages.map((p) => `${p.lines}:${p.firstBlock}`).join(',');
}

function boundsOf(state) {
  if (!state) return null;
  const rects = state.selection?.length ? state.selection.map((r) => ({ page: r.page, top: r.y, bottom: r.y + r.h })) : [];
  if (!rects.length && state.caret) rects.push({ page: state.caret.page, top: state.caret.top, bottom: state.caret.top + state.caret.height });
  if (!rects.length || rects.some((r) => r.page !== rects[0].page)) return null;
  return { page: rects[0].page, top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)) };
}

/** The changed band: from the caret/selection before and after the edit, a little taller, on whole pixel rows. */
async function paintBand({ scale, dark, prev }, out) {
  const now = boundsOf(out.caret);
  const before = prev && prev.page === now?.page ? prev : null;
  if (!now) return null;
  const page = out.info.pages[now.page];
  const pad = 3;
  const top = Math.max(0, Math.min(now.top, before?.top ?? now.top) - pad);
  const bottom = Math.min(page.h, Math.max(now.bottom, before?.bottom ?? now.bottom) + pad);
  const py0 = Math.floor(top * scale);
  const py1 = Math.max(py0 + 1, Math.ceil(bottom * scale));
  const packed = doc.renderArea(now.page, 0, py0 / scale, page.w, (py1 - py0) / scale, scale, !!dark);
  const { bitmap, w, h } = await bitmapOf(packed);
  return { page: now.page, py: py0, bitmap, w, ph: h };
}

const ops = {
  async init({ app, js, wasm }) {
    const started = performance.now();
    const name = CLASS[app];
    if (!name) throw new Error(`unknown Office app: ${app}`);
    const mod = await import(/* @vite-ignore */ js);
    await mod.default({ module_or_path: wasm });
    Doc = mod[name];
    if (!Doc) throw new Error(`runtime for ${app} does not export ${name}`);
    return { loadMs: performance.now() - started };
  },
  async open({ name, bytes, password }) {
    // Construct first: a file that fails to open leaves the open document in place.
    const next = new Doc(name, new Uint8Array(bytes), password ?? undefined);
    if (doc) { try { doc.free(); } catch { /* already gone */ } }
    doc = next;
    lastSig = null;
    return { info: parse(doc.info()) };
  },
  async blank({ name, locale }) {
    if (doc) { try { doc.free(); } catch { /* already gone */ } doc = null; }
    doc = Doc.blank(name, locale || 'en-US');
    lastSig = null;
    return { info: parse(doc.info()) };
  },
  async call({ method, args = [], after, band, ro }) {
    let before = null;
    const t0 = performance.now();
    if (band) before = lastSig ?? signature();
    const t1 = performance.now();
    const result = parse(doc[method](...args));
    const t2 = performance.now();
    if (!band && !ro && (method === 'run' || method === 'runIme')) lastSig = null;
    if (!after?.length && !band) return result;
    const out = { result };
    if (after?.includes('caret') || band) out.caret = parse(doc.caret());
    if (after?.includes('info') || band) out.info = parse(doc.info());
    if (after?.includes('layout')) out.layout = parse(doc.run('document.layout', '{}'));
    if (band) {
      const t3 = performance.now();
      lastSig = signature();
      const t4 = performance.now();
      out.layoutChanged = lastSig !== before;
      if (!out.layoutChanged) out.band = await paintBand(band, out);
      // Where the time went (ms): signature before, the command, caret + info, signature after, the band.
      out.t = [t1 - t0, t2 - t1, t3 - t2, t4 - t3, performance.now() - t4].map((v) => Math.round(v * 10) / 10);
    }
    return out;
  },
  async addFont({ bytes }) {
    return { count: Doc.addFont(new Uint8Array(bytes)) };
  },
  async catalog() {
    return parse(Doc.catalog());
  },
  async render({ page, scale, dark, area }) {
    const packed = area
      ? doc.renderArea(page, area.x, area.y, area.w, area.h, scale, !!dark)
      : doc.render(page, scale, !!dark);
    const { bitmap, w, h } = await bitmapOf(packed);
    return { bitmap, w, h };
  },
  async save({ name }) {
    const bytes = doc.save(name);
    // wasm-bindgen hands out a copy, so its buffer can be transferred as is.
    const copy = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
    return { bytes: copy.buffer };
  },
};

if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined') {
  self.onmessage = async (event) => {
    const { id, op, args } = event.data;
    const t0 = performance.now();
    try {
      if (!ops[op]) throw new Error(`unknown op: ${op}`);
      const r = await ops[op](args || {});
      const transfer = [];
      if (r?.bitmap) transfer.push(r.bitmap);
      if (r?.band?.bitmap) transfer.push(r.band.bitmap);
      if (r?.bytes) transfer.push(r.bytes);
      self.postMessage({ id, ok: true, r, ms: performance.now() - t0 }, transfer);
      // Requests the engine queued for the front end (open a dialog, scroll to the caret …): delivered as an event
      // after the reply, so callers keep their result shapes. Without them a command like Insert › Chart did nothing.
      if (op === 'call' && typeof doc?.takeUiRequests === 'function') {
        const requests = parse(doc.takeUiRequests());
        if (requests?.length) self.postMessage({ event: 'ui', requests });
      }
    } catch (error) {
      self.postMessage({ id, ok: false, error: String(error?.message || error), name: error?.name, trap: isTrap(error) });
    }
  };
}
