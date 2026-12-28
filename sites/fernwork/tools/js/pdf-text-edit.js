/**
 * Fernwork — PDF Tools — Inline Text Editor
 *
 * Implements click-to-edit existing PDF text via the CrabPDF pattern:
 *   1. pdf.js getTextContent() extracts text items in viewport space
 *   2. An invisible <span> layer overlays the rendered canvas
 *   3. Double-click swaps a span for an inline <input>; mousedown on a
 *      selected span starts a drag-to-move
 *   4. On commit, pdf-lib whites out the original region and redraws the
 *      new string (with optional highlight + underline) at the new position
 *
 * Coordinate model:
 *   textItems are stored in **canonical PDF space** (origin bottom-left, y-up,
 *   unscaled). Canvas/CSS pixel coords are derived from the live viewport
 *   transform when rendering spans.
 *
 * Phases implemented:
 *   1. modify-mode toggle, span layer, inline input, applyEdit, undo/redo
 *   2. drag-to-move, smart whiteout (pixel sampling), format toolbar
 *      (font/size/color/highlight/underline), TTF upload via fontkit
 *   3. find & replace
 *   4. split fragment (selection-based item split)
 *   5. multi-line group editing (cluster-based textarea)
 */

/* global PDFLib, pdfjsLib, fontkit */

import { showToast } from '../../assets/toast.js';
import { icon } from '../../assets/icons.js';

const UNDO_LIMIT = 50;

/** Map font family family name + bold/italic to a pdf-lib StandardFonts key. */
const STANDARD_FONT_MAP = {
  'helvetica': { regular: 'Helvetica', bold: 'HelveticaBold', italic: 'HelveticaOblique', boldItalic: 'HelveticaBoldOblique' },
  'times':     { regular: 'TimesRoman', bold: 'TimesRomanBold', italic: 'TimesRomanItalic', boldItalic: 'TimesRomanBoldItalic' },
  'courier':   { regular: 'Courier', bold: 'CourierBold', italic: 'CourierOblique', boldItalic: 'CourierBoldOblique' },
};

/**
 * @typedef {object} TextItem
 * @property {string} id
 * @property {string} str
 * @property {number} pdfX
 * @property {number} pdfY            baseline y in PDF user space
 * @property {number} pdfW
 * @property {number} pdfH
 * @property {number} fontSize
 * @property {string} fontFamily
 * @property {string} color
 * @property {string} backgroundColor pure-white default; sampled from canvas in Phase 2
 * @property {boolean} bold
 * @property {boolean} italic
 * @property {boolean} highlight
 * @property {string} highlightColor
 * @property {boolean} underline
 * @property {number} rotation
 * @property {number} pageIndex
 * @property {number} pdfDocIndex
 * @property {boolean} fromOcr
 * @property {number} confidence
 */

export function mountTextEditor(opts) {
  const {
    canvasWrap,
    canvas,
    textLayer,
    getActivePageRef,
    getActivePdfBytes,
    setActivePdfBytes,
    requestRerender,
  } = opts;

  let enabled = false;
  let textItems = /** @type {TextItem[]} */ ([]);
  let spans = /** @type {HTMLElement[]} */ ([]);
  let lastViewport = /** @type {any} */ (null);
  let editingIndex = -1;
  let selectedIndex = -1;

  /** Custom uploaded font: { name, bytes } */
  let customFont = null;

  /** Current default formatting (applied to the next edit/format change). */
  const defaults = {
    fontFamily: 'Helvetica',
    bold: false,
    italic: false,
    color: '#000000',
    highlight: false,
    highlightColor: '#fff59d',
    underline: false,
  };

  const undoStack = [];
  const redoStack = [];

  // Drag state
  let dragState = null;

  /**
   * Per-page list of regions we've whited-out via applyEdit/applyEditMove.
   * pdf-lib's whiteout is just a coloured rectangle drawn over the original
   * text — the underlying text stream is untouched, so the next call to
   * pdf.js `getTextContent()` re-discovers the original glyphs and we end
   * up rendering a "ghost" span at the old position. We track those regions
   * here and filter them out of the extraction result on each refresh so
   * the editor UI doesn't show the ghost. The regions are kept in PDF
   * user space, scoped per page index, and reset when the active page
   * changes (so undo/redo behaves predictably).
   * Map<pageIndex, Array<{x, y, w, h}>>
   */
  const phantomRegions = new Map();
  let phantomActivePage = -1;

  function addPhantom(pageIndex, x, y, w, h, str) {
    if (!phantomRegions.has(pageIndex)) phantomRegions.set(pageIndex, []);
    phantomRegions.get(pageIndex).push({ x, y, w, h, str: str || null });
  }

  function isInsidePhantom(pageIndex, it) {
    const list = phantomRegions.get(pageIndex);
    if (!list || !list.length) return false;
    const cx = it.pdfX + it.pdfW / 2;
    const cy = it.pdfY + it.pdfH / 2;
    for (const r of list) {
      if (cx < r.x || cx > r.x + r.w) continue;
      if (cy < r.y - r.h * 0.2 || cy > r.y + r.h * 1.2) continue;
      // If the phantom remembers what string used to live here, only ghost
      // items that actually contain that string. Otherwise (e.g. a move,
      // where the source position is now empty) ghost any text we find.
      if (r.str && !it.str.includes(r.str) && !r.str.includes(it.str)) continue;
      return true;
    }
    return false;
  }

  // ── Public API ──────────────────────────────────────────────────────

  function setEnabled(on) {
    enabled = !!on;
    if (canvasWrap) canvasWrap.classList.toggle('text-edit-active', enabled);
    if (!enabled) {
      clearSpans();
      hideFormatToolbar();
    }
    onUndoStateChanged();
  }

  function isEnabled() { return enabled; }

  function clearSpans() {
    if (textLayer) textLayer.innerHTML = '';
    spans = [];
    editingIndex = -1;
    selectedIndex = -1;
  }

  // ── Refresh / extract ───────────────────────────────────────────────

  let _refreshInflight = null;
  let _refreshPending = false;
  async function refreshTextLayer() {
    if (_refreshInflight) {
      _refreshPending = true;
      try { await _refreshInflight; } catch { /* ignore */ }
      if (_refreshPending) { /* fall through to do another */ } else return;
    }
    _refreshPending = false;
    _refreshInflight = (async () => {
      try { await _doRefresh(); }
      finally { _refreshInflight = null; }
      if (_refreshPending) { _refreshPending = false; await refreshTextLayer(); }
    })();
    return _refreshInflight;
  }

  async function _doRefresh() {
    clearSpans();
    if (!enabled) return;
    if (!textLayer) return;
    const ref = getActivePageRef ? getActivePageRef() : null;
    if (!ref) return;
    const bytes = getActivePdfBytes ? getActivePdfBytes() : null;
    if (!bytes) return;

    try {
      const pdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
      const page = await pdf.getPage(ref.pageIndex + 1);
      const rotation = ((ref.rotation || 0) % 360 + 360) % 360;
      // Store extracted items in canonical, unrotated PDF space. Rotation
      // belongs to the live viewport projection below; folding it into the
      // stored coordinates pushes 90°/270° spans outside the canvas.
      const extractionViewport = page.getViewport({ scale: 1, rotation: 0 });
      lastViewport = page.getViewport({ scale: 1, rotation });

      const tc = await page.getTextContent({ disableCombineTextItems: false });
      const pageHeightPdf = page.view[3] - page.view[1];

      textItems = tc.items
        .filter(it => it.str && it.str.length)
        .map((it, i) => itemFromPdfJs(it, extractionViewport, pageHeightPdf, ref, i))
        // Drop items inside regions we previously whited out — they are
        // "ghosts" of moved/edited fragments still present in the PDF's
        // text stream beneath the whiteout rectangle.
        .filter((it) => !isInsidePhantom(ref.pageIndex, it));

      // Reset cached page tracker so a page switch can clear stale phantoms.
      if (phantomActivePage !== ref.pageIndex) phantomActivePage = ref.pageIndex;

      // Phase 2: sample background colour for each item.
      sampleBackgroundColors();

      renderSpans();
      await pdf.destroy();
    } catch (err) {
      console.warn('[pdf-text-edit] extract failed:', err);
    }
    onUndoStateChanged();
  }

  function inferRenderScale() {
    if (!canvas) return 1.5;
    const baseW = parseFloat(canvas.dataset.baseWidth || '0');
    if (!baseW) return 1.5;
    return canvas.width / baseW || 1.5;
  }

  /**
   * CSS pixels on screen per 1 PDF user unit. This is the only scaling
   * factor needed when projecting PDF coords onto the live canvas — it
   * already accounts for the host's render scale, devicePixelRatio, and
   * any preview-zoom CSS resizing.
   */
  function pdfToCssPx() {
    if (!canvas || !lastViewport) return 1;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width) return 1;
    // lastViewport was created at scale=1, so its width/height equal the
    // PDF page dimensions in user units (with rotation applied).
    const pageWidthPdf = lastViewport.width / (lastViewport.scale || 1);
    if (!pageWidthPdf) return 1;
    return rect.width / pageWidthPdf;
  }

  /** Canvas physical pixels per 1 PDF user unit (used for canvas pixel sampling). */
  function pdfToCanvasPx() {
    if (!canvas || !lastViewport) return 1;
    const pageWidthPdf = lastViewport.width / (lastViewport.scale || 1);
    if (!pageWidthPdf) return 1;
    return canvas.width / pageWidthPdf;
  }

  function projectPdfRect(it, scale = pdfToCssPx()) {
    if (!lastViewport) return { left: 0, top: 0, width: 0, height: 0 };
    const rect = lastViewport.convertToViewportRectangle([
      it.pdfX,
      it.pdfY,
      it.pdfX + it.pdfW,
      it.pdfY + it.pdfH,
    ]);
    return {
      left: Math.min(rect[0], rect[2]) * scale,
      top: Math.min(rect[1], rect[3]) * scale,
      width: Math.abs(rect[2] - rect[0]) * scale,
      height: Math.abs(rect[3] - rect[1]) * scale,
    };
  }

  function cssDeltaToPdf(dx, dy) {
    if (!lastViewport) return { x: dx, y: -dy };
    const scale = pdfToCssPx() || 1;
    const start = lastViewport.convertToPdfPoint(0, 0);
    const end = lastViewport.convertToPdfPoint(dx / scale, dy / scale);
    return { x: end[0] - start[0], y: end[1] - start[1] };
  }

  function itemFromPdfJs(it, viewport, pageHeightPdf, ref, i) {
    const tx = pdfjsLib.Util.transform(viewport.transform, it.transform);
    const canvasX = tx[4];
    const canvasY = tx[5];
    const fontHeightPx = Math.abs(tx[3]);
    const widthPx = (it.width || 0) * viewport.scale;
    const renderScale = viewport.scale;
    const pdfX = canvasX / renderScale;
    const pdfY = pageHeightPdf - canvasY / renderScale;
    const pdfW = widthPx / renderScale;
    const pdfH = fontHeightPx / renderScale;
    const fname = String(it.fontName || 'Helvetica');
    return {
      id: `t${ref.docIndex}-${ref.pageIndex}-${i}`,
      str: it.str,
      pdfX, pdfY, pdfW, pdfH,
      fontSize: pdfH,
      fontFamily: classifyFontFamily(fname),
      bold: /bold/i.test(fname),
      italic: /italic|oblique/i.test(fname),
      color: '#000000',
      backgroundColor: '#ffffff',
      highlight: false,
      highlightColor: '#fff59d',
      underline: false,
      rotation: 0,
      pageIndex: ref.pageIndex,
      pdfDocIndex: ref.docIndex,
      fromOcr: false,
      confidence: 100,
    };
  }

  function classifyFontFamily(name) {
    const n = String(name || '').toLowerCase();
    if (n.includes('courier') || n.includes('mono')) return 'Courier';
    if (n.includes('times') || n.includes('serif')) return 'Times';
    return 'Helvetica';
  }

  // ── Phase 2.2: Smart whiteout via background sampling ───────────────
  // Sample 4 corners just outside each item's bbox on the rendered canvas
  // and pick the median to estimate the local background. Falls back to
  // pure white if sampling is unreliable.
  function sampleBackgroundColors() {
    if (!canvas || !textItems.length) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    const scale = pdfToCanvasPx();

    for (const it of textItems) {
      const box = projectPdfRect(it, scale);
      const cx = Math.round(box.left);
      const cyTop = Math.round(box.top);
      const cw = Math.round(Math.max(box.width, it.fontSize * 0.5 * scale));
      const ch = Math.round(box.height);
      // Sample two short strips above and below the bbox (outside the text).
      const margin = Math.max(2, Math.round(ch * 0.25));
      const stripH = Math.max(1, Math.round(ch * 0.4));
      const samples = [];
      tryStrip(ctx, cx, cyTop - margin - stripH, cw, stripH, samples);
      tryStrip(ctx, cx, cyTop + ch + margin, cw, stripH, samples);
      it.backgroundColor = pickBackground(samples) || '#ffffff';
    }
  }

  function tryStrip(ctx, x, y, w, h, out) {
    try {
      if (w <= 0 || h <= 0) return;
      x = Math.max(0, x); y = Math.max(0, y);
      if (x + w > ctx.canvas.width) w = ctx.canvas.width - x;
      if (y + h > ctx.canvas.height) h = ctx.canvas.height - y;
      if (w <= 0 || h <= 0) return;
      const data = ctx.getImageData(x, y, w, h).data;
      // Down-sample: take every Nth pixel.
      const step = Math.max(4, Math.floor(data.length / 256 / 4) * 4);
      for (let i = 0; i + 3 < data.length; i += step) {
        const a = data[i + 3];
        if (a < 200) continue;
        out.push([data[i], data[i + 1], data[i + 2]]);
      }
    } catch { /* tainted canvas / OOB — fall through */ }
  }

  function pickBackground(samples) {
    if (!samples.length) return null;
    // Pick the median per channel — robust against outliers (text antialias
    // pixels accidentally sampled). Avoid using `||` after parseInt: use
    // explicit Number.isNaN to handle 0 correctly.
    const r = medianChannel(samples, 0);
    const g = medianChannel(samples, 1);
    const b = medianChannel(samples, 2);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return rgbToHex(r, g, b);
  }

  function medianChannel(arr, ch) {
    const v = arr.map(x => x[ch]).sort((a, b) => a - b);
    if (!v.length) return NaN;
    return v[Math.floor(v.length / 2)];
  }

  function rgbToHex(r, g, b) {
    const toHex = (n) => {
      const x = Math.max(0, Math.min(255, Math.round(n)));
      const s = x.toString(16);
      return s.length === 1 ? '0' + s : s;
    };
    return '#' + toHex(r) + toHex(g) + toHex(b);
  }

  function hexToRgb01(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return [1, 1, 1];
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255];
  }

  // ── Span rendering ──────────────────────────────────────────────────

  function renderSpans() {
    if (!textLayer) return;
    textLayer.innerHTML = '';
    spans = [];
    if (!textItems.length || !canvas) return;

    const rect = canvas.getBoundingClientRect();
    const wrapRect = canvasWrap.getBoundingClientRect();
    textLayer.style.width = rect.width + 'px';
    textLayer.style.height = rect.height + 'px';
    textLayer.style.left = (rect.left - wrapRect.left + canvasWrap.scrollLeft) + 'px';
    textLayer.style.top = (rect.top - wrapRect.top + canvasWrap.scrollTop) + 'px';

    textItems.forEach((it, i) => {
      const span = document.createElement('span');
      span.className = 'pdf-text-span';
      if (it.fromOcr) span.classList.add('from-ocr');
      if (it.fromOcr && typeof it.confidence === 'number' && it.confidence < 70) {
        span.classList.add('low-confidence');
      }
      span.dataset.idx = String(i);
      span.textContent = it.str;
      const box = projectPdfRect(it);
      const fhCss = Math.min(box.width, box.height) || it.pdfH * pdfToCssPx();
      span.style.left = box.left + 'px';
      span.style.top = box.top + 'px';
      span.style.fontSize = fhCss + 'px';
      span.style.fontFamily = mapFontFamily(it.fontFamily);
      span.style.fontWeight = it.bold ? '700' : '400';
      span.style.fontStyle = it.italic ? 'italic' : 'normal';
      span.style.lineHeight = fhCss + 'px';
      span.style.height = box.height + 'px';
      span.style.width = box.width + 'px';
      textLayer.appendChild(span);
      spans.push(span);

      span.addEventListener('dblclick', (ev) => {
        ev.preventDefault();
        beginEdit(i);
      });
      span.addEventListener('mousedown', (ev) => {
        if (ev.button !== 0) return;
        if (ev.detail === 2) return; // dblclick path
        selectItem(i);
        startDrag(i, ev);
      });
    });
  }

  function reflowTextLayer() {
    if (!enabled || editingIndex >= 0) return;
    renderSpans();
  }

  function cssScale() {
    if (!canvas) return 1;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !canvas.width) return 1;
    return rect.width / canvas.width;
  }

  function pdfPageHeightFor(ref) {
    if (!lastViewport) return null;
    const scale = lastViewport.scale || 1;
    return lastViewport.height / scale;
  }

  function mapFontFamily(family) {
    const n = String(family || '').toLowerCase();
    if (n.includes('courier')) return 'Courier, monospace';
    if (n.includes('times')) return '"Times New Roman", Times, serif';
    return 'Helvetica, Arial, sans-serif';
  }

  // ── Selection + format toolbar ──────────────────────────────────────

  function selectItem(i) {
    selectedIndex = i;
    spans.forEach((s, k) => s.classList.toggle('selected', k === i));
    showFormatToolbarFor(i);
  }

  let formatToolbarEl = null;
  function ensureFormatToolbar() {
    if (formatToolbarEl) return formatToolbarEl;
    const host = canvasWrap?.parentElement;
    if (!host) return null;
    const wrap = document.createElement('div');
    wrap.className = 'pdf-text-format-toolbar';
    wrap.innerHTML = `
      <select data-act="font" title="Font family">
        <option value="Helvetica">Helvetica</option>
        <option value="Times">Times</option>
        <option value="Courier">Courier</option>
        <option value="Custom" disabled>Custom</option>
      </select>
      <input type="number" data-act="size" min="4" max="200" step="0.5" title="Size (pt)" style="width:60px;">
      <button type="button" data-act="bold" title="Bold"><b>B</b></button>
      <button type="button" data-act="italic" title="Italic"><i>I</i></button>
      <button type="button" data-act="underline" title="Underline"><u>U</u></button>
      <input type="color" data-act="color" title="Text colour">
      <button type="button" data-act="highlight" title="Highlight">${icon('highlighter')}</button>
      <input type="color" data-act="highlight-color" title="Highlight colour" value="#fff59d">
      <label class="pdf-text-format-ttf" title="Upload TTF/OTF font (used for next edit)">
        <span>Font…</span>
        <input type="file" accept=".ttf,.otf,font/ttf,font/otf" hidden>
      </label>
      <button type="button" data-act="delete" title="Delete (whiteout)">${icon('trash-2')}</button>
    `;
    host.appendChild(wrap);
    formatToolbarEl = wrap;
    wrap.addEventListener('click', onToolbarClick);
    wrap.addEventListener('change', onToolbarChange);
    wrap.addEventListener('input', onToolbarChange);
    return wrap;
  }

  function showFormatToolbarFor(i) {
    const it = textItems[i];
    if (!it) return;
    const tb = ensureFormatToolbar();
    if (!tb) return;
    tb.classList.add('visible');
    tb.dataset.idx = String(i);
    tb.querySelector('[data-act="font"]').value = (it.fontFamily || 'Helvetica');
    tb.querySelector('[data-act="size"]').value = it.fontSize.toFixed(1);
    tb.querySelector('[data-act="bold"]').classList.toggle('active', !!it.bold);
    tb.querySelector('[data-act="italic"]').classList.toggle('active', !!it.italic);
    tb.querySelector('[data-act="underline"]').classList.toggle('active', !!it.underline);
    tb.querySelector('[data-act="color"]').value = it.color || '#000000';
    tb.querySelector('[data-act="highlight"]').classList.toggle('active', !!it.highlight);
    tb.querySelector('[data-act="highlight-color"]').value = it.highlightColor || '#fff59d';
    if (customFont) {
      const sel = tb.querySelector('[data-act="font"]');
      sel.querySelector('option[value="Custom"]').disabled = false;
      sel.querySelector('option[value="Custom"]').textContent = 'Custom: ' + customFont.name;
    }
  }

  function hideFormatToolbar() {
    if (formatToolbarEl) formatToolbarEl.classList.remove('visible');
  }

  function onToolbarClick(ev) {
    const btn = ev.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const idx = Number(formatToolbarEl?.dataset.idx ?? -1);
    if (idx < 0) return;
    const it = textItems[idx];
    if (!it) return;
    if (act === 'bold') { it.bold = !it.bold; void applyEdit(idx, it.str); }
    else if (act === 'italic') { it.italic = !it.italic; void applyEdit(idx, it.str); }
    else if (act === 'underline') { it.underline = !it.underline; void applyEdit(idx, it.str); }
    else if (act === 'highlight') { it.highlight = !it.highlight; void applyEdit(idx, it.str); }
    else if (act === 'delete') { void applyEdit(idx, ''); }
  }

  function onToolbarChange(ev) {
    const tgt = ev.target;
    const act = tgt?.dataset?.act;
    const idx = Number(formatToolbarEl?.dataset.idx ?? -1);
    if (idx < 0 || !act) {
      // TTF upload (input is unnamed).
      if (tgt && tgt.type === 'file' && tgt.files?.[0]) {
        void loadCustomFont(tgt.files[0]);
      }
      return;
    }
    const it = textItems[idx];
    if (!it) return;
    if (act === 'font') { it.fontFamily = tgt.value === 'Custom' ? 'Custom' : tgt.value; void applyEdit(idx, it.str); }
    else if (act === 'size') {
      const v = parseFloat(tgt.value);
      if (!Number.isNaN(v) && v >= 4 && v <= 200) { it.fontSize = v; void applyEdit(idx, it.str); }
    }
    else if (act === 'color') { it.color = tgt.value; void applyEdit(idx, it.str); }
    else if (act === 'highlight-color') { it.highlightColor = tgt.value; if (it.highlight) void applyEdit(idx, it.str); }
  }

  async function loadCustomFont(file) {
    try {
      await ensureFontkit();
      const bytes = new Uint8Array(await file.arrayBuffer());
      customFont = { name: file.name, bytes };
      showToast('Custom font loaded: ' + file.name, 'success');
      if (formatToolbarEl) {
        const sel = formatToolbarEl.querySelector('[data-act="font"]');
        sel.querySelector('option[value="Custom"]').disabled = false;
        sel.querySelector('option[value="Custom"]').textContent = 'Custom: ' + file.name;
      }
    } catch (err) {
      showToast('Font load failed: ' + (err?.message || err), 'error');
    }
  }

  // ── Phase 2.1: Drag-to-move ─────────────────────────────────────────

  function startDrag(i, ev) {
    const it = textItems[i];
    if (!it) return;
    const span = spans[i];
    if (!span) return;
    const startX = ev.clientX;
    const startY = ev.clientY;
    const origLeft = parseFloat(span.style.left) || 0;
    const origTop = parseFloat(span.style.top) || 0;
    const origPdfX = it.pdfX;
    const origPdfY = it.pdfY;
    let moved = false;

    dragState = { i, startX, startY, origLeft, origTop, origPdfX, origPdfY };

    const onMove = (e) => {
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      span.style.left = (origLeft + dx) + 'px';
      span.style.top = (origTop + dy) + 'px';
      span.classList.add('dragging');
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      span.classList.remove('dragging');
      if (!moved || !dragState) { dragState = null; return; }
      const delta = cssDeltaToPdf(
        parseFloat(span.style.left) - origLeft,
        parseFloat(span.style.top) - origTop,
      );
      it.pdfX = origPdfX + delta.x;
      it.pdfY = origPdfY + delta.y;
      dragState = null;
      // Apply: same string, new position. applyEdit handles both whiteout
      // at original location (we stored it via undo snapshot of textItems
      // which still has the prior coords).
      void applyEditMove(i, origPdfX, origPdfY, it.pdfX, it.pdfY);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  async function applyEditMove(i, oldX, oldY, newX, newY) {
    const it = textItems[i];
    if (!it) return;
    const bytes = getActivePdfBytes ? getActivePdfBytes() : null;
    if (!bytes) return;
    try {
      pushUndo({ bytes, items: cloneItems(textItems) });
      const doc = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
      if (customFont) doc.registerFontkit(getFontkit());
      const page = doc.getPages()[it.pageIndex];
      if (!page) throw new Error('Page not found');
      // Whiteout the old location.
      const oldItem = { ...it, pdfX: oldX, pdfY: oldY };
      whiteoutItem(page, oldItem);
      // Register the old bbox as a phantom so the next text-layer refresh
      // doesn't show a ghost span at the original position.
      addPhantom(it.pageIndex, oldX - 1, oldY - 1, Math.max(it.pdfW, it.fontSize * 0.5) + 2, it.pdfH + 2, it.str);
      // Draw at the new location.
      const font = await pickPdfFont(doc, it);
      drawItemContent(page, { ...it, pdfX: newX, pdfY: newY }, font);
      const out = await doc.save();
      await setActivePdfBytes(out);
      await requestRerender();
    } catch (err) {
      console.error('[pdf-text-edit] move failed:', err);
      showToast('Move failed: ' + (err?.message || err), 'error');
      undoStack.pop();
      onUndoStateChanged();
    }
  }

  // ── Inline editing ──────────────────────────────────────────────────

  function beginEdit(i) {
    if (i < 0 || i >= textItems.length) return;
    const span = spans[i];
    if (!span) return;
    if (editingIndex !== -1) commitEditingInput(false);
    editingIndex = i;
    selectItem(i);
    span.classList.add('editing');

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'pdf-text-input';
    input.value = textItems[i].str;
    input.style.left = span.style.left;
    input.style.top = span.style.top;
    input.style.fontSize = span.style.fontSize;
    input.style.fontFamily = span.style.fontFamily;
    input.style.fontWeight = span.style.fontWeight;
    input.style.fontStyle = span.style.fontStyle;
    input.style.lineHeight = span.style.lineHeight;
    input.style.height = span.style.height;
    const minW = parseFloat(span.style.minWidth || '0') || 60;
    input.style.minWidth = Math.max(minW, 40) + 'px';
    input.style.width = Math.max(minW + 60, 80) + 'px';

    // Phase 4: Split selection button hovering above the input.
    const splitBtn = document.createElement('button');
    splitBtn.type = 'button';
    splitBtn.className = 'pdf-text-split-btn';
    splitBtn.textContent = 'Split';
    splitBtn.title = 'Split this fragment at the current text selection';
    splitBtn.style.left = span.style.left;
    splitBtn.style.top = (parseFloat(span.style.top) - 22) + 'px';

    textLayer.appendChild(input);
    textLayer.appendChild(splitBtn);
    input.focus();
    input.select();

    let committed = false;
    let suppressBlur = false;
    const finish = (commit) => {
      if (committed) return;
      committed = true;
      input.removeEventListener('keydown', onKey);
      input.removeEventListener('blur', onBlur);
      splitBtn.removeEventListener('mousedown', onSplitMouseDown);
      splitBtn.removeEventListener('click', onSplit);
      input.remove();
      splitBtn.remove();
      span.classList.remove('editing');
      if (commit) {
        const newStr = input.value;
        if (newStr !== textItems[i].str) {
          void applyEdit(i, newStr);
        }
      }
      if (editingIndex === i) editingIndex = -1;
    };

    const onKey = (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
      else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
    };
    const onBlur = () => { if (suppressBlur) { suppressBlur = false; return; } finish(true); };
    const onSplitMouseDown = () => { suppressBlur = true; };
    const onSplit = () => {
      const selStart = input.selectionStart ?? 0;
      const selEnd = input.selectionEnd ?? 0;
      if (selStart === selEnd) {
        showToast('Select part of the text in the box first', 'info');
        input.focus();
        return;
      }
      finish(false);
      splitItem(i, selStart, selEnd);
    };
    input.addEventListener('keydown', onKey);
    input.addEventListener('blur', onBlur);
    splitBtn.addEventListener('mousedown', onSplitMouseDown);
    splitBtn.addEventListener('click', onSplit);
  }

  function commitEditingInput(commit) {
    if (editingIndex === -1) return;
    const input = textLayer.querySelector('input.pdf-text-input');
    if (input) {
      if (commit) input.dispatchEvent(new Event('blur'));
      else input.remove();
    }
    editingIndex = -1;
  }

  // ── pdf-lib write path ──────────────────────────────────────────────

  let _fontkitInstance = null;
  async function ensureFontkit() {
    if (_fontkitInstance) return _fontkitInstance;
    if (typeof fontkit !== 'undefined') { _fontkitInstance = fontkit; return _fontkitInstance; }
    if (typeof window !== 'undefined' && window.fontkit) { _fontkitInstance = window.fontkit; return _fontkitInstance; }
    // Lazy-load the UMD bundle from a CDN. It assigns to window.fontkit.
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/@pdf-lib/fontkit@1.1.1/dist/fontkit.umd.min.js';
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('Failed to load fontkit'));
      document.head.appendChild(s);
    });
    if (window.fontkit) { _fontkitInstance = window.fontkit; return _fontkitInstance; }
    throw new Error('fontkit not available after load');
  }
  function getFontkit() {
    if (_fontkitInstance) return _fontkitInstance;
    if (typeof fontkit !== 'undefined') { _fontkitInstance = fontkit; return _fontkitInstance; }
    if (typeof window !== 'undefined' && window.fontkit) { _fontkitInstance = window.fontkit; return _fontkitInstance; }
    throw new Error('fontkit not available');
  }

  /** Pick a pdf-lib font for the given item, embedding the custom TTF if requested. */
  async function pickPdfFont(doc, it) {
    if (it.fontFamily === 'Custom' && customFont) {
      try {
        doc.registerFontkit(getFontkit());
        return await doc.embedFont(customFont.bytes);
      } catch (err) {
        console.warn('Custom font embed failed, falling back:', err);
      }
    }
    const family = (it.fontFamily || 'Helvetica').toLowerCase();
    const map = STANDARD_FONT_MAP[family.includes('times') ? 'times' : family.includes('courier') ? 'courier' : 'helvetica'];
    const variant = it.bold && it.italic ? 'boldItalic' : it.bold ? 'bold' : it.italic ? 'italic' : 'regular';
    const key = map[variant] || map.regular;
    return await doc.embedFont(PDFLib.StandardFonts[key]);
  }

  function whiteoutItem(page, it) {
    const pad = 1;
    const x = it.pdfX - pad;
    const y = it.pdfY - pad;
    const w = Math.max(it.pdfW, it.fontSize * 0.5) + pad * 2;
    const h = it.pdfH + pad * 2;
    const [r, g, b] = hexToRgb01(it.backgroundColor || '#ffffff');
    page.drawRectangle({ x, y, width: w, height: h, color: PDFLib.rgb(r, g, b) });
  }

  function drawItemContent(page, it, font) {
    if (!it.str || it.str.length === 0) return;
    const [tr, tg, tb] = hexToRgb01(it.color || '#000000');
    // Highlight (drawn before text).
    if (it.highlight) {
      const [hr, hg, hb] = hexToRgb01(it.highlightColor || '#fff59d');
      page.drawRectangle({
        x: it.pdfX - 1,
        y: it.pdfY - 1,
        width: estimateRenderedWidth(it, font) + 2,
        height: it.fontSize * 1.2 + 2,
        color: PDFLib.rgb(hr, hg, hb),
      });
    }
    page.drawText(it.str, {
      x: it.pdfX,
      y: it.pdfY,
      size: it.fontSize,
      font,
      color: PDFLib.rgb(tr, tg, tb),
    });
    if (it.underline) {
      const w = estimateRenderedWidth(it, font);
      const thickness = Math.max(0.5, it.fontSize * 0.06);
      page.drawLine({
        start: { x: it.pdfX, y: it.pdfY - thickness * 1.5 },
        end: { x: it.pdfX + w, y: it.pdfY - thickness * 1.5 },
        thickness,
        color: PDFLib.rgb(tr, tg, tb),
      });
    }
  }

  function estimateRenderedWidth(it, font) {
    try {
      if (font && typeof font.widthOfTextAtSize === 'function') {
        return font.widthOfTextAtSize(it.str || '', it.fontSize);
      }
    } catch { /* ignore */ }
    return (it.str?.length || 0) * it.fontSize * 0.5;
  }

  async function applyEdit(itemIndex, newStr) {
    const it = textItems[itemIndex];
    if (!it) return;
    const bytes = getActivePdfBytes ? getActivePdfBytes() : null;
    if (!bytes) { showToast('No active PDF to edit', 'error'); return; }
    try {
      pushUndo({ bytes, items: cloneItems(textItems) });
      const doc = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
      const page = doc.getPages()[it.pageIndex];
      if (!page) throw new Error('Page not found');
      whiteoutItem(page, it);
      // The original glyphs are still in the PDF text stream — register a
      // phantom so the refreshed text-layer extraction skips them.
      addPhantom(it.pageIndex, it.pdfX - 1, it.pdfY - 1, Math.max(it.pdfW, it.fontSize * 0.5) + 2, it.pdfH + 2, it.str);
      const font = await pickPdfFont(doc, it);
      drawItemContent(page, { ...it, str: newStr }, font);
      const out = await doc.save();
      await setActivePdfBytes(out);
      // estimateRenderedWidth returns a value in PDF user units (matches
      // pdfX/pdfY storage). No further division is needed.
      textItems[itemIndex] = { ...it, str: newStr, pdfW: estimateRenderedWidth({ ...it, str: newStr }, font) };
      await requestRerender();
    } catch (err) {
      console.error('[pdf-text-edit] applyEdit failed:', err);
      showToast('Edit failed: ' + (err?.message || err), 'error');
      undoStack.pop();
      onUndoStateChanged();
    }
  }

  function inferRenderScaleSafe() { try { return inferRenderScale() || 1.5; } catch { return 1.5; } }

  function cloneItems(arr) { return arr.map(x => ({ ...x })); }

  // ── Phase 4: Split fragment ─────────────────────────────────────────

  function splitItem(i, selStart, selEnd) {
    const it = textItems[i];
    if (!it) return;
    const s = it.str;
    if (selStart < 0 || selEnd > s.length || selStart >= selEnd) return;
    const before = s.slice(0, selStart);
    const middle = s.slice(selStart, selEnd);
    const after = s.slice(selEnd);
    const totalLen = Math.max(1, s.length);
    const beforeW = (it.pdfW * before.length) / totalLen;
    const middleW = (it.pdfW * middle.length) / totalLen;
    const afterW = (it.pdfW * after.length) / totalLen;
    const fresh = [];
    let cursorX = it.pdfX;
    if (before.length) { fresh.push({ ...it, id: it.id + '-a', str: before, pdfX: cursorX, pdfW: beforeW }); cursorX += beforeW; }
    fresh.push({ ...it, id: it.id + '-b', str: middle, pdfX: cursorX, pdfW: middleW });
    cursorX += middleW;
    if (after.length) fresh.push({ ...it, id: it.id + '-c', str: after, pdfX: cursorX, pdfW: afterW });
    textItems.splice(i, 1, ...fresh);
    renderSpans();
    showToast('Fragment split — edit each piece independently', 'info');
  }

  // ── Phase 5: Multi-line group editing ───────────────────────────────

  /** Cluster items by y-band into groups (one per line/paragraph). */
  function clusterItems() {
    if (!textItems.length) return [];
    const sorted = textItems
      .map((it, idx) => ({ idx, it }))
      .sort((a, b) => b.it.pdfY - a.it.pdfY);
    const groups = [];
    let cur = null;
    for (const { idx, it } of sorted) {
      const yBand = it.fontSize * 0.6;
      if (cur && Math.abs(cur.lineY - it.pdfY) < yBand) {
        cur.indices.push(idx);
        cur.bbox = unionBbox(cur.bbox, itemBbox(it));
      } else {
        cur = { lineY: it.pdfY, indices: [idx], bbox: itemBbox(it) };
        groups.push(cur);
      }
    }
    return groups;
  }

  function itemBbox(it) { return { x0: it.pdfX, y0: it.pdfY, x1: it.pdfX + it.pdfW, y1: it.pdfY + it.pdfH }; }
  function unionBbox(a, b) { return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) }; }

  /** Begin a group edit: open a textarea sized to the cluster bbox. */
  function beginGroupEdit(group) {
    const box = projectPdfRect({
      pdfX: group.bbox.x0,
      pdfY: group.bbox.y0,
      pdfW: group.bbox.x1 - group.bbox.x0,
      pdfH: group.bbox.y1 - group.bbox.y0,
    });
    const ta = document.createElement('textarea');
    ta.className = 'pdf-text-input pdf-text-group-input';
    ta.value = group.indices.map(i => textItems[i].str).join(' ');
    ta.style.left = box.left + 'px';
    ta.style.top = box.top + 'px';
    ta.style.width = Math.max(box.width, 100) + 'px';
    ta.style.height = Math.max(box.height, 30) + 'px';
    textLayer.appendChild(ta);
    ta.focus();
    ta.select();
    const finish = (commit) => {
      ta.remove();
      if (!commit) return;
      const lines = ta.value.split('\n');
      // Distribute lines across grouped indices in document order.
      const ordered = [...group.indices].sort((a, b) => textItems[a].pdfX - textItems[b].pdfX);
      void applyGroupCommit(ordered, lines);
    };
    ta.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); finish(true); }
      else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
    });
    ta.addEventListener('blur', () => finish(true));
  }

  async function applyGroupCommit(indices, lines) {
    // Trivial mapping: first line -> first index, etc. Extra lines append to last; missing lines blank.
    const ops = [];
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      const newStr = i < lines.length ? lines[i] : '';
      ops.push({ idx, newStr });
    }
    for (const op of ops) await applyEdit(op.idx, op.newStr);
  }

  // ── Phase 3: Find & Replace ─────────────────────────────────────────

  function findMatches(query, opts = {}) {
    if (!query) return [];
    const ref = getActivePageRef ? getActivePageRef() : null;
    const out = [];
    const flags = 'g' + (opts.caseSensitive ? '' : 'i');
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = opts.wholeWord ? `\\b${escaped}\\b` : escaped;
    const re = new RegExp(pattern, flags);
    textItems.forEach((it, idx) => {
      let m; re.lastIndex = 0;
      while ((m = re.exec(it.str)) !== null) {
        out.push({ idx, indexInText: m.index, length: m[0].length, preview: it.str, pageIndex: ref?.pageIndex ?? it.pageIndex });
        if (m[0].length === 0) re.lastIndex++;
      }
    });
    return out;
  }

  async function replaceMatch(match, replacement) {
    const it = textItems[match.idx];
    if (!it) return false;
    const newStr = it.str.slice(0, match.indexInText) + replacement + it.str.slice(match.indexInText + match.length);
    await applyEdit(match.idx, newStr);
    return true;
  }

  async function replaceAll(query, replacement, opts = {}) {
    const matches = findMatches(query, opts);
    // Group by item idx; replace in reverse offset order so earlier offsets stay valid.
    const byItem = new Map();
    for (const m of matches) {
      if (!byItem.has(m.idx)) byItem.set(m.idx, []);
      byItem.get(m.idx).push(m);
    }
    let count = 0;
    for (const [idx, list] of byItem) {
      list.sort((a, b) => b.indexInText - a.indexInText);
      const it = textItems[idx];
      if (!it) continue;
      let s = it.str;
      for (const m of list) {
        s = s.slice(0, m.indexInText) + replacement + s.slice(m.indexInText + m.length);
        count++;
      }
      await applyEdit(idx, s);
    }
    return count;
  }

  function highlightMatch(match) {
    const span = spans[match.idx];
    if (!span) return;
    span.classList.add('flash');
    span.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => span.classList.remove('flash'), 1200);
  }

  // ── Phase 7 hooks: OCR integration ──────────────────────────────────

  /**
   * Replace current page's textItems with OCR words. Each word becomes a
   * TextItem with fromOcr=true so existing edit machinery works against
   * scanned pages.
   * @param {Array<{text:string, bbox:{x0:number,y0:number,x1:number,y1:number}, confidence:number, pageIndex:number}>} words
   */
  function ingestOcrWords(words, ref) {
    if (!ref || !words?.length) return;
    const pageHeightPdf = pdfPageHeightFor(ref);
    if (!pageHeightPdf) return;
    // Tesseract returns canvas-pixel bboxes; we passed in scale=2 in OCR;
    // caller is expected to convert to PDF user space and pass values directly.
    textItems = words
      .filter(w => w.pageIndex === ref.pageIndex)
      .map((w, i) => ({
        id: `ocr-${ref.docIndex}-${ref.pageIndex}-${i}`,
        str: w.text,
        pdfX: w.bbox.x0,
        pdfY: w.bbox.y0,
        pdfW: w.bbox.x1 - w.bbox.x0,
        pdfH: w.bbox.y1 - w.bbox.y0,
        fontSize: w.bbox.y1 - w.bbox.y0,
        fontFamily: 'Helvetica',
        bold: false, italic: false,
        color: '#000000', backgroundColor: '#ffffff',
        highlight: false, highlightColor: '#fff59d', underline: false,
        rotation: 0,
        pageIndex: ref.pageIndex, pdfDocIndex: ref.docIndex,
        fromOcr: true, confidence: w.confidence ?? 0,
      }));
    renderSpans();
  }

  function lowConfidenceItems(threshold = 70) {
    return textItems
      .map((it, idx) => ({ idx, it }))
      .filter(({ it }) => it.fromOcr && (it.confidence ?? 100) < threshold);
  }

  function setOcrBoxesVisible(on) {
    if (!textLayer) return;
    textLayer.classList.toggle('show-ocr-boxes', !!on);
  }

  // ── Undo / redo ─────────────────────────────────────────────────────

  function pushUndo(snapshot) {
    undoStack.push(snapshot);
    while (undoStack.length > UNDO_LIMIT) undoStack.shift();
    redoStack.length = 0;
    onUndoStateChanged();
  }

  async function undo() {
    if (!undoStack.length) return false;
    const cur = getActivePdfBytes ? getActivePdfBytes() : null;
    const snap = undoStack.pop();
    if (cur) redoStack.push({ bytes: cur, items: cloneItems(textItems) });
    await setActivePdfBytes(snap.bytes);
    textItems = cloneItems(snap.items);
    await requestRerender();
    onUndoStateChanged();
    return true;
  }

  async function redo() {
    if (!redoStack.length) return false;
    const cur = getActivePdfBytes ? getActivePdfBytes() : null;
    const snap = redoStack.pop();
    if (cur) undoStack.push({ bytes: cur, items: cloneItems(textItems) });
    await setActivePdfBytes(snap.bytes);
    textItems = cloneItems(snap.items);
    await requestRerender();
    onUndoStateChanged();
    return true;
  }

  function canUndo() { return undoStack.length > 0; }
  function canRedo() { return redoStack.length > 0; }

  let undoStateListener = null;
  function onUndoStateChanged() {
    if (undoStateListener) {
      try { undoStateListener({ canUndo: canUndo(), canRedo: canRedo(), enabled }); }
      catch { /* ignore */ }
    }
  }
  function onUndoStateChange(fn) { undoStateListener = fn; onUndoStateChanged(); }

  return {
    refreshTextLayer,
    reflowTextLayer,
    setEnabled,
    isEnabled,
    undo,
    redo,
    canUndo,
    canRedo,
    onUndoStateChange,
    // Phase 2
    selectItem,
    loadCustomFont,
    // Phase 3
    findMatches,
    replaceMatch,
    replaceAll,
    highlightMatch,
    // Phase 4
    splitItem,
    // Phase 5
    clusterItems,
    beginGroupEdit,
    // Phase 7
    ingestOcrWords,
    lowConfidenceItems,
    setOcrBoxesVisible,
    // Inspection
    getTextItems: () => textItems,
    /**
     * Log canvas/layer/span geometry to the console — useful when the
     * user reports misaligned hover boxes. Shows the first few items so
     * the discrepancy between PDF coords, computed CSS coords and the
     * actual rendered DOM rect is obvious.
     */
    dumpDiagnostics() {
      try {
        const cRect = canvas?.getBoundingClientRect();
        const wRect = canvasWrap?.getBoundingClientRect();
        const lRect = textLayer?.getBoundingClientRect();
        const scale = pdfToCssPx();
        const ref = getActivePageRef ? getActivePageRef() : null;
        const ph = ref ? pdfPageHeightFor(ref) : null;
        const sample = textItems.slice(0, 5).map((it, i) => {
          const span = spans[i];
          const sr = span?.getBoundingClientRect();
          return {
            str: it.str.slice(0, 25),
            pdfX: +it.pdfX.toFixed(2),
            pdfY: +it.pdfY.toFixed(2),
            pdfW: +it.pdfW.toFixed(2),
            pdfH: +it.pdfH.toFixed(2),
            cssLeft: span?.style.left,
            cssTop: span?.style.top,
            domL: sr ? +sr.left.toFixed(1) : null,
            domT: sr ? +sr.top.toFixed(1) : null,
            domW: sr ? +sr.width.toFixed(1) : null,
          };
        });
        // eslint-disable-next-line no-console
        console.log('[pdf-text-edit] diagnostics', {
          canvas: cRect && { left: cRect.left, top: cRect.top, w: cRect.width, h: cRect.height,
            pxW: canvas.width, pxH: canvas.height,
            baseW: canvas.dataset.baseWidth, baseH: canvas.dataset.baseHeight,
            styleW: canvas.style.width, styleH: canvas.style.height },
          wrap: wRect && { left: wRect.left, top: wRect.top, scrollL: canvasWrap.scrollLeft, scrollT: canvasWrap.scrollTop },
          layer: lRect && { left: lRect.left, top: lRect.top, w: lRect.width, h: lRect.height,
            styleLeft: textLayer.style.left, styleTop: textLayer.style.top,
            styleW: textLayer.style.width, styleH: textLayer.style.height },
          pdfToCssPx: +scale.toFixed(4),
          pageHeightPdf: ph,
          itemCount: textItems.length,
          firstItems: sample,
        });
      } catch (err) {
        console.warn('[pdf-text-edit] dumpDiagnostics failed:', err);
      }
    },
  };
}
