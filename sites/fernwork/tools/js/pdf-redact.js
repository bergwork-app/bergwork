/**
 * Fernwork — PDF Tools — Redaction
 *
 * Phase 6: True redaction via flatten-and-rasterise. Drawing a black
 * rectangle in the Edit tab is purely cosmetic — the underlying text
 * remains in the PDF stream. Real redaction must remove the original
 * content.
 *
 * Strategy:
 *   1. User drags rectangles on a per-page overlay canvas.
 *   2. On export, each page is rendered to a canvas at user-chosen DPI,
 *      black rectangles are filled over redacted areas, and the result
 *      is embedded as a PNG in a fresh PDF.
 *   3. Output is non-text-selectable — that is the security property.
 */

/* global PDFLib, pdfjsLib */

import { showToast } from '../../assets/toast.js';

/**
 * Mount the redaction tool on the existing edit canvas.
 *
 * @param {object} opts
 * @param {HTMLElement} opts.canvasWrap          #edit-canvas-wrap
 * @param {HTMLCanvasElement} opts.canvas        #edit-canvas (the rendered page)
 * @param {HTMLCanvasElement} opts.redactCanvas  #pdf-redact-canvas (overlay)
 * @param {() => { docIndex: number, pageIndex: number, rotation: number, sessionPageIndex: number } | null} opts.getActivePageRef
 * @param {() => Array<{docIndex:number, pageIndex:number, rotation:number}>} opts.getAllPages
 *        Ordered list of pages in the export session.
 * @param {() => Map<number, Uint8Array>} opts.getDocBytes
 *        Map of docIndex → bytes (or function returning bytes by docIndex).
 */
export function mountRedactor(opts) {
  const { canvasWrap, canvas, redactCanvas, getActivePageRef, getAllPages, getDocBytes } = opts;

  let enabled = false;
  /** Map of sessionPageIndex → Array of {x,y,w,h} in PDF user space. */
  const boxesByPage = new Map();
  let drawing = null;

  function setEnabled(on) {
    enabled = !!on;
    if (canvasWrap) canvasWrap.classList.toggle('redact-active', enabled);
    if (enabled) {
      sizeOverlay();
      redraw();
    } else {
      const ctx = redactCanvas?.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, redactCanvas.width, redactCanvas.height);
    }
  }
  function isEnabled() { return enabled; }

  function sizeOverlay() {
    if (!redactCanvas || !canvas) return;
    redactCanvas.width = canvas.width;
    redactCanvas.height = canvas.height;
    redactCanvas.style.width = canvas.style.width || canvas.getBoundingClientRect().width + 'px';
    redactCanvas.style.height = canvas.style.height || canvas.getBoundingClientRect().height + 'px';
  }

  function redraw() {
    if (!enabled || !redactCanvas) return;
    sizeOverlay();
    const ctx = redactCanvas.getContext('2d');
    ctx.clearRect(0, 0, redactCanvas.width, redactCanvas.height);
    const ref = getActivePageRef ? getActivePageRef() : null;
    if (!ref) return;
    const list = boxesByPage.get(ref.sessionPageIndex) || [];
    ctx.fillStyle = 'rgba(0,0,0,0.85)';
    for (const b of list) {
      const r = pdfBoxToCanvas(b);
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }
    if (drawing) {
      ctx.strokeStyle = '#ff0000';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(drawing.x0, drawing.y0, drawing.x - drawing.x0, drawing.y - drawing.y0);
      ctx.setLineDash([]);
    }
  }

  function canvasPointFromEvent(ev) {
    const rect = redactCanvas.getBoundingClientRect();
    const sx = redactCanvas.width / rect.width;
    const sy = redactCanvas.height / rect.height;
    return { x: (ev.clientX - rect.left) * sx, y: (ev.clientY - rect.top) * sy };
  }

  function pdfBoxToCanvas(box) {
    // Box in PDF user space: x,y are bottom-left, w/h positive.
    // Our canvas is rendered at scale; recover scale from canvas vs page.
    // We don't have page height directly here, so we stored canvas-relative
    // coords too. To keep things simple, we store boxes in canvas pixel space
    // captured at the time of draw, and re-apply on render at the same scale.
    return { x: box.cx, y: box.cy, w: box.cw, h: box.ch };
  }

  redactCanvas?.addEventListener('mousedown', (ev) => {
    if (!enabled) return;
    if (ev.button !== 0) return;
    const p = canvasPointFromEvent(ev);
    drawing = { x0: p.x, y0: p.y, x: p.x, y: p.y };
    redraw();
  });
  redactCanvas?.addEventListener('mousemove', (ev) => {
    if (!enabled || !drawing) return;
    const p = canvasPointFromEvent(ev);
    drawing.x = p.x; drawing.y = p.y;
    redraw();
  });
  window.addEventListener('mouseup', () => {
    if (!drawing) return;
    const x = Math.min(drawing.x0, drawing.x);
    const y = Math.min(drawing.y0, drawing.y);
    const w = Math.abs(drawing.x - drawing.x0);
    const h = Math.abs(drawing.y - drawing.y0);
    drawing = null;
    if (w < 4 || h < 4) { redraw(); return; }
    const ref = getActivePageRef ? getActivePageRef() : null;
    if (!ref) { redraw(); return; }
    const list = boxesByPage.get(ref.sessionPageIndex) || [];
    list.push({ cx: x, cy: y, cw: w, ch: h });
    boxesByPage.set(ref.sessionPageIndex, list);
    redraw();
    notifyChange();
  });

  function clearActive() {
    const ref = getActivePageRef ? getActivePageRef() : null;
    if (!ref) return;
    boxesByPage.delete(ref.sessionPageIndex);
    redraw();
    notifyChange();
  }
  function clearAll() { boxesByPage.clear(); redraw(); notifyChange(); }

  function totalBoxCount() {
    let n = 0;
    for (const list of boxesByPage.values()) n += list.length;
    return n;
  }

  let onChangeFn = null;
  function onChange(fn) { onChangeFn = fn; if (fn) fn({ count: totalBoxCount() }); }
  function notifyChange() { if (onChangeFn) onChangeFn({ count: totalBoxCount() }); }

  /**
   * Export a redacted PDF. Each page is rendered to a canvas at the chosen
   * DPI, black-fills marked regions, then embedded as a PNG into a fresh PDF.
   * @param {{ dpi?: number }} [exportOpts]
   * @returns {Promise<Uint8Array>}
   */
  async function exportRedacted(exportOpts = {}) {
    const dpi = Math.max(72, Math.min(300, exportOpts.dpi || 150));
    const allPages = getAllPages ? getAllPages() : [];
    if (!allPages.length) throw new Error('No pages to export');

    const out = await PDFLib.PDFDocument.create();
    const pdfCache = new Map();
    async function getPdf(docIndex) {
      if (pdfCache.has(docIndex)) return pdfCache.get(docIndex);
      const bytes = (typeof getDocBytes === 'function') ? getDocBytes(docIndex) : null;
      if (!bytes) throw new Error('No bytes for doc ' + docIndex);
      const pdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
      pdfCache.set(docIndex, pdf);
      return pdf;
    }

    for (let si = 0; si < allPages.length; si++) {
      const p = allPages[si];
      const pdf = await getPdf(p.docIndex);
      const page = await pdf.getPage(p.pageIndex + 1);
      const rotation = ((p.rotation || 0) % 360 + 360) % 360;
      const scale = dpi / 72;
      const viewport = page.getViewport({ scale, rotation });
      const cv = document.createElement('canvas');
      cv.width = Math.ceil(viewport.width);
      cv.height = Math.ceil(viewport.height);
      const ctx = cv.getContext('2d');
      await page.render({ canvasContext: ctx, viewport }).promise;
      // Apply redaction boxes (stored in edit-canvas pixel space; scale to DPI canvas).
      const boxes = boxesByPage.get(si) || [];
      if (boxes.length) {
        // We need the ratio between this DPI canvas and the edit canvas the
        // boxes were drawn on. Edit canvas is at scale 1.5 (72dpi base).
        // ratio = (DPI / 72) / 1.5 = DPI / 108
        const editScale = 1.5;
        const ratio = scale / editScale;
        ctx.fillStyle = '#000000';
        for (const b of boxes) {
          ctx.fillRect(b.cx * ratio, b.cy * ratio, b.cw * ratio, b.ch * ratio);
        }
      }
      const dataUrl = cv.toDataURL('image/png');
      const png = await out.embedPng(dataUrl);
      const newPage = out.addPage([viewport.width / scale * 1, viewport.height / scale * 1]);
      // Re-set page size in PDF points (pixels / scale).
      newPage.setSize(viewport.width / scale, viewport.height / scale);
      newPage.drawImage(png, { x: 0, y: 0, width: viewport.width / scale, height: viewport.height / scale });
    }

    for (const pdf of pdfCache.values()) await pdf.destroy().catch(() => {});
    return await out.save();
  }

  // Refresh overlay sizing when canvas re-renders.
  function onPageRendered() {
    if (!enabled) return;
    sizeOverlay();
    redraw();
  }

  return {
    setEnabled,
    isEnabled,
    clearActive,
    clearAll,
    totalBoxCount,
    onChange,
    exportRedacted,
    onPageRendered,
    getBoxesByPage: () => boxesByPage,
  };
}

/**
 * Render a download-trigger UI for redacted PDFs (DPI input + button).
 * Helper that callers can drop into a section body.
 */
export function renderRedactControls(host, redactor, getDownloadName) {
  if (!host) return;
  host.innerHTML = `
    <div class="flex items-center gap-3 mb-2 flex-wrap">
      <label class="checkbox" style="margin:0;">
        <input type="checkbox" id="redact-mode-toggle">
        <span>Enable redaction mode</span>
      </label>
      <div style="flex:1;"></div>
      <button class="btn btn-ghost btn-sm" id="redact-clear-page">Clear page</button>
      <button class="btn btn-ghost btn-sm" id="redact-clear-all">Clear all</button>
    </div>
    <p class="text-xs text-tertiary" id="redact-status">Off. Toggle on, then drag rectangles over content to redact.</p>
    <div class="flex items-center gap-3 mt-3 flex-wrap">
      <label class="text-xs">
        Render DPI
        <input type="number" id="redact-dpi" value="150" min="72" max="300" style="width:70px;">
      </label>
      <button class="btn btn-primary btn-sm" id="redact-export">Export redacted PDF</button>
    </div>
    <div class="warning-banner mt-3" style="font-size:12px;">
      <strong>True redaction.</strong> The exported PDF is rasterised — original text is destroyed,
      the document is no longer text-selectable, and OCR cannot recover the redacted regions.
      Cosmetic black boxes added in <em>Add Content</em> do <strong>not</strong> remove text and are not safe for confidential data.
    </div>
  `;
  const toggle = host.querySelector('#redact-mode-toggle');
  const status = host.querySelector('#redact-status');
  const clearPage = host.querySelector('#redact-clear-page');
  const clearAll = host.querySelector('#redact-clear-all');
  const dpiEl = host.querySelector('#redact-dpi');
  const exportBtn = host.querySelector('#redact-export');

  redactor.onChange(({ count }) => {
    if (status) {
      status.textContent = redactor.isEnabled()
        ? `On — ${count} redaction box${count === 1 ? '' : 'es'} marked. Drag on the preview to add more.`
        : `Off. ${count} redaction box${count === 1 ? '' : 'es'} marked.`;
    }
  });

  toggle?.addEventListener('change', () => redactor.setEnabled(toggle.checked));
  clearPage?.addEventListener('click', () => redactor.clearActive());
  clearAll?.addEventListener('click', () => redactor.clearAll());
  exportBtn?.addEventListener('click', async () => {
    try {
      exportBtn.disabled = true;
      showToast('Rasterising and redacting…', 'info');
      const dpi = parseInt(dpiEl?.value || '150', 10) || 150;
      const bytes = await redactor.exportRedacted({ dpi });
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = (typeof getDownloadName === 'function' ? getDownloadName() : 'redacted.pdf');
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('Redacted PDF saved', 'success');
    } catch (e) {
      showToast('Export failed: ' + (e?.message || e), 'error');
    } finally {
      exportBtn.disabled = false;
    }
  });
}
