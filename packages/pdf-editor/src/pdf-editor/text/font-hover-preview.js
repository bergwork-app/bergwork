// PDFium draws the font list's hovered face over the selected line (PDF-A15 rest, interne Notiz/
// font-hover-preview-jumps-on-choose.md). The browser drew it before, in its own font with the line left out of the
// raster; after the click that picture stayed until PDFium's was up and the glyphs changed once more (a jump).
//
// Now the hovered face is the command the click on it commits (the shell's `fieldsFor`: commitTextProperty or
// uploadTextFont's text command, gesture STYLE), run by the text editor's frame route on the worker's copy of the
// document and drawn into overlays over the tiles (pdfium-text-edit-preview.js). A chosen face keeps that picture until
// the page has painted the commit, so preview, click and commit show the same glyphs. Where PDFium cannot draw it (no
// live page, Form-local or unbound text, a refused write) there is no preview: no browser picture that would jump.
import { libraryFontIdFromOption } from '../interaction/bundled-font-library.js';
import { createPdfiumTextEditPreview } from './pdfium-text-edit-preview.js';

function offscreenDisabled() {
  try {
    return window.localStorage?.getItem('oo-pdf-text-edit-offscreen') === 'off';
  } catch {
    return false;
  }
}

// A face that needs its font file first (a bundled library face) is fetched only once the pointer rests on it.
export const FONT_HOVER_FETCH_REST_MS = 120;
// Leaving an entry without a face (the list's own row, a gap) ends the preview after this, so passing over one between
// two faces does not flash the line.
export const FONT_HOVER_END_MS = 160;
// A chosen face whose commit has not changed the revision by then (refused, or not a change) gives the line back.
export const FONT_HOVER_HOLD_MS = 8000;

/**
 * Listens for the font list's `oo-pdf-font-hover` events (detail: `value` the option, `hold` for the chosen one,
 * `now` to end at once) and draws the hovered face with PDFium. Returns `{ dispose, targetChanged }`.
 *
 * - `target()` → `{ key }` for the selected line of this page (null when there is none or it is edited);
 * - `fieldsFor(value)` → the render request (`{ op: 'render', reflow: true, frame, textLike, text }`) for that face,
 *   or null (async); `needsFetch(value)`: a font file must be fetched first (sent once the pointer rests);
 * - `request(payload)` → the worker's answer (the page's textEditPreview);
 * - `layer()`, `rasters()`, `scale()`, `zoom()`, `anchor()` as for createPdfiumTextEditPreview;
 * - `holdUntilPainted(done)` → `{ cancel }`: ends with `done` once the page painted a revision newer than now.
 */
export function installFontHoverPreview({
  target, fieldsFor, needsFetch = () => false, request, layer, rasters, scale, zoom, anchor, holdUntilPainted,
  offscreen, log = null, eventTarget = typeof window !== 'undefined' ? window : null,
}) {
  if (!eventTarget) return { dispose() {}, targetChanged() {}, active: false };
  const state = {
    preview: null,
    key: '',
    // The face of the last request sent, and the one PDFium drew last.
    sentValue: '',
    drawnValue: '',
    token: 0,
    restTimer: 0,
    endTimer: 0,
    hold: null,
    fields: null,
  };
  const clearTimers = () => {
    window.clearTimeout(state.restTimer);
    window.clearTimeout(state.endTimer);
    state.restTimer = 0;
    state.endTimer = 0;
  };
  const end = () => {
    clearTimers();
    state.token += 1;
    state.hold?.cancel('ended');
    state.hold = null;
    const preview = state.preview;
    state.preview = null;
    state.key = '';
    state.sentValue = '';
    state.drawnValue = '';
    state.fields = null;
    if (!preview) return;
    preview.close();
    preview.clear();
  };
  const previewFor = key => {
    if (state.preview && state.key === key) return state.preview;
    end();
    const node = layer();
    if (!node) return null;
    state.key = key;
    const preview = createPdfiumTextEditPreview({
      editId: `font-hover:${key}:${Date.now()}`,
      request: async payload => {
        const value = payload.fontHoverValue;
        const { fontHoverValue: _value, ...rest } = payload;
        const result = await request(rest);
        if (state.preview === preview && result?.supported && !result.superseded && payload.op === 'render') {
          state.drawnValue = value;
        }
        return result;
      },
      layer: node,
      rasters,
      anchor,
      reach: 64,
      scale,
      zoom,
      // Diagnostics as the text editor's: localStorage `oo-pdf-text-edit-offscreen` = `off` draws on the main thread.
      ...(offscreen === false || offscreenDisabled() ? { offscreen: false } : {}),
      // One picture per face, not a key per draft: a dense page may take longer than a key may.
      slowKeyMs: Infinity,
      // PDFium cannot draw this line so (a refused write, a turned page): no preview rather than a browser one.
      onUnsupported: () => { if (state.preview === preview) end(); },
      draftFields: () => state.fields,
      // The entry itself (the preview stamps its frame times on it afterwards), marked as the font list's.
      log: entry => { entry.fontHover = true; log?.(entry); },
    });
    state.preview = preview;
    return preview;
  };
  const show = async value => {
    const token = (state.token += 1);
    const line = target();
    if (!line) { end(); return; }
    const fields = await fieldsFor(value);
    if (token !== state.token) return;
    if (!fields) {
      // Nothing PDFium can draw for this face: the line shows as it is.
      if (state.preview) end();
      return;
    }
    const preview = previewFor(line.key);
    if (!preview) return;
    const { op: _op, text = '', ...rest } = fields;
    state.sentValue = value;
    state.fields = { ...rest, fontHoverValue: value };
    // `update` sends `{ op: 'render', text }` with the draft fields: the commit's command for the face, the line.
    preview.update(text);
  };
  const hover = event => {
    const detail = event.detail || {};
    const value = String(detail.value || '');
    if (detail.hold === true) {
      clearTimers();
      // The chosen face: its picture stays until the page painted the commit (only when it is the one PDFium drew).
      if (!state.preview || !value || state.drawnValue !== value || state.sentValue !== value) { end(); return; }
      state.hold?.cancel('successor');
      const preview = state.preview;
      state.hold = holdUntilPainted(() => {
        if (state.preview !== preview) return;
        state.hold = null;
        end();
      });
      return;
    }
    if (state.hold) return;
    clearTimers();
    if (!value) {
      state.token += 1;
      if (detail.now) end();
      else state.endTimer = window.setTimeout(end, FONT_HOVER_END_MS);
      return;
    }
    if (value === state.sentValue && state.preview) return;
    if (needsFetch(value)) {
      state.token += 1;
      state.restTimer = window.setTimeout(() => { void show(value); }, FONT_HOVER_FETCH_REST_MS);
    } else {
      void show(value);
    }
  };
  eventTarget.addEventListener('oo-pdf-font-hover', hover);
  return {
    dispose() {
      eventTarget.removeEventListener('oo-pdf-font-hover', hover);
      end();
    },
    // The selected line changed or the page was re-rendered under another revision: a held face stays (its commit is
    // that change), anything else ends.
    targetChanged() {
      if (state.hold) return;
      const line = target();
      if (!line || line.key !== state.key) end();
    },
    get active() { return !!state.preview; },
  };
}

// The page's effect (PdfPageContent): only refs, no closure of the render (scope-free-callback guard). `contextRef`
// holds the page's current target, fields, request, rasters, scale, zoom, anchor and hold (set in its render).
export function fontHoverPreviewEffect({ contextRef, layerRef, controllerRef }) {
  const context = () => contextRef.current;
  const controller = installFontHoverPreview({
    target: () => context()?.target() || null,
    fieldsFor: async value => (await context()?.fieldsFor(value)) || null,
    needsFetch: value => Boolean(libraryFontIdFromOption(value)),
    request: ({ textLike = {}, ...payload }) => context()?.request(textLike, payload) ??
      { supported: false, reason: 'unmounted' },
    layer: () => layerRef.current,
    rasters: () => context()?.rasters() || [],
    scale: () => context()?.scale(),
    zoom: () => context()?.zoom(),
    anchor: () => context()?.anchor() || null,
    holdUntilPainted: done => context()?.holdUntilPainted(done) || (done('unmounted'), { cancel() {} }),
    log: entry => (window.__fernworkTextEditPreviewLog ||= []).push(entry),
  });
  controllerRef.current = controller;
  return () => {
    controller.dispose();
    if (controllerRef.current === controller) controllerRef.current = null;
  };
}
