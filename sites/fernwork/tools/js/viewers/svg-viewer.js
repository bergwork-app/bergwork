/**
 * Fernwork — SVG Viewer
 *
 * Features:
 *   - Zoom (wheel around cursor) and pan (drag)
 *   - Reset / fit-to-view
 *   - Toggle checkered dark / light background (to inspect SVGs with
 *     transparent backgrounds)
 *   - Source side-by-side view with a live editor — edits re-render on input
 *   - Download as SVG / PNG (rasterized at user-chosen scale)
 *
 * No external libraries: SVG is injected directly into the DOM, wrapped in
 * a pan/zoom <g> transform. DOMPurify is used when rendering untrusted SVG to
 * strip <script> tags and event handlers.
 */

import { createDropzone } from '../../../assets/dropzone.js';
import { saveViewerFile, loadViewerFile, clearViewerFile, showViewerSpinner, hideViewerSpinner, bootstrapViewerWithRestore } from '../../../assets/viewer-session.js';
import { showToast } from '../../../assets/toast.js';
import { downloadBlob, readFileAsText, loadScript, debounce } from '../../../assets/utils.js';
import { frameHtml, mountFrame, btnHtml, zoomHtml, mirrorButtons, formatInt, dropMessage, wheelZoomFactor } from './geo-frame.js';
import { ViewerFileError, viewerFileErrorMessage } from './viewer-errors.js';
import { viewBoxFromSize } from './svg-size.js';

const PURIFY_URL = new URL('../../vendor/viewers/dompurify-3.4.15.min.js', import.meta.url).href;

export function initSvgViewer(containerId) {
  const c = document.getElementById(containerId);
  if (!c) return;

  c.innerHTML = frameHtml({
    id: 'svg',
    label: 'SVG',
    fileIcon: 'image',
    dropAttrs: 'id="svgv-drop" class="gv-empty hidden"',
    shellAttrs: 'id="svgv-shell" class="gv-frame fw-workbench dv-frame svgv-frame hidden"',
    tools: `
      ${btnHtml({ id: 'svgv-source', icon: 'code-xml', label: 'Source', title: 'Show and edit the SVG source', pressed: false, cls: 'gv-hide-mobile' })}
      ${btnHtml({ id: 'svgv-bg-light', icon: 'contrast', label: 'Light background', title: 'Light checkerboard background to inspect transparency', pressed: false, cls: 'gv-hide-mobile' })}`,
    end: `${btnHtml({ icon: 'download', label: 'Export', title: 'Export', attrs: 'data-export aria-haspopup="menu" aria-expanded="false"', cls: 'gv-export' })}`,
    stage: `<div class="svgv-canvas-wrap" id="svgv-canvas-wrap"></div>${zoomHtml({ value: '100 %' })}`,
    inspector: `<div class="svgv-source" id="svgv-source-pane"><textarea id="svgv-source-edit" spellcheck="false" aria-label="SVG source"></textarea></div>`,
    inspectorTitle: 'Source',
    status: `<span class="fw-statusbar__item gv-mono" id="svgv-status" aria-live="off"></span>`,
    bottom: [
      { id: 'source', icon: 'code-xml', label: 'Source', panel: 'inspector' },
      { id: 'bg', icon: 'contrast', label: 'Background', pressed: 'false', attrs: 'data-mirror="#svgv-bg-light"' },
    ],
  });

  const shell = c.querySelector('#svgv-shell');
  const dropEl = c.querySelector('#svgv-drop');
  const wrap = c.querySelector('#svgv-canvas-wrap');
  const sourcePane = c.querySelector('#svgv-source-pane');
  const sourceEdit = c.querySelector('#svgv-source-edit');
  const statusEl = c.querySelector('#svgv-status');
  const zoomLabel = c.querySelector('.gv-zoom__value');
  zoomLabel.id = 'svgv-zoom-level';
  const sourceBtn = c.querySelector('#svgv-source');
  const bgBtn = c.querySelector('#svgv-bg-light');
  let frame = null;
  frame = mountFrame(c, {
    viewerId: 'svg',
    onClose: () => closeFile(),
    onPanelsChanged: () => syncSourceButton(),
    exportItems: () => [
      { group: 'Vector', items: [
        { label: 'SVG', icon: 'file-code', sub: `${currentName} · as shown${sourceEdited ? ', with your source edits' : ''}`, id: 'svgv-download-svg', onSelect: () => downloadSvg() },
      ] },
      { group: 'PNG image', items: [1, 2, 4, 8].map((scale) => ({
        label: `PNG ${scale}×`, icon: 'image', sub: `${pngName()} · ${pngSize(scale)}`, id: `svgv-download-png-${scale}`, onSelect: () => void downloadPng(scale),
      })) },
    ],
  });
  frame.setPanel('inspector', false);
  mirrorButtons(c);
  function syncSourceButton() {
    if (!frame) return;
    sourceBtn.setAttribute('aria-pressed', String(frame.isPanelOpen('inspector')));
    if (frame.isPanelOpen('inspector')) sourceEdit.value = currentSvg;
  }
  const pngName = () => currentName.replace(/\.svg$/i, '') + '.png';
  function viewBoxSize() {
    const svgEl = wrap.querySelector('svg');
    const vb = svgEl?.getAttribute('viewBox');
    if (vb) { const parts = vb.split(/[\s,]+/).map(Number); return { w: parts[2], h: parts[3] }; }
    return { w: svgEl?.clientWidth || 0, h: svgEl?.clientHeight || 0 };
  }
  function pngSize(scale) {
    const { w, h } = viewBoxSize();
    return w && h ? `${formatInt(w * scale)} × ${formatInt(h * scale)} px` : `${scale}× size`;
  }
  let sourceEdited = false;

  let currentName = 'image.svg';
  let currentSvg = '';
  let viewScale = 1, viewX = 0, viewY = 0;
  let purifyReady = false;

  async function ensurePurify() {
    if (purifyReady) return;
    await loadScript(PURIFY_URL);
    purifyReady = true;
  }

  /** Throws a readable ViewerFileError for empty, malformed or non-SVG markup, before the stage is touched. */
  function assertSvgMarkup(rawSvg) {
    if (!String(rawSvg || '').trim()) throw new ViewerFileError('the file is empty.');
    const parsed = new DOMParser().parseFromString(rawSvg, 'image/svg+xml');
    const parseError = parsed.getElementsByTagName('parsererror')[0];
    if (parseError) {
      const line = parseError.textContent.match(/line (\d+)/)?.[1];
      throw new ViewerFileError(`it is not valid SVG markup${line ? ` (error on line ${line})` : ''}.`);
    }
    if (parsed.documentElement?.localName !== 'svg') throw new ViewerFileError('it is not an SVG image.');
  }

  /** No viewBox and no usable width/height: frame what is drawn (needs the stage visible, getBBox is 0 when hidden). */
  function fitViewBoxToContent(svgEl) {
    if (!svgEl || svgEl.getAttribute('viewBox')) return;
    try {
      const box = svgEl.getBBox();
      if (box.width > 0 && box.height > 0) svgEl.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
    } catch { /* not rendered yet */ }
  }

  async function renderSvg(rawSvg, { keepView = false } = {}) {
    assertSvgMarkup(rawSvg);
    await ensurePurify();
    const clean = window.DOMPurify.sanitize(rawSvg, {
      USE_PROFILES: { svg: true, svgFilters: true },
      ADD_TAGS: ['use'],
      FORBID_TAGS: ['script'],
      FORBID_ATTR: ['onload', 'onclick', 'onmouseover', 'onmouseout', 'onerror']
    });
    // DOMPurify with svg profile returns the sanitized SVG as a string
    const holder = document.createElement('div');
    holder.innerHTML = clean;
    const svgEl = holder.querySelector('svg');
    if (!svgEl) throw new ViewerFileError('it contains nothing that can be shown safely.');
    if (!svgEl.querySelector('*')) throw new ViewerFileError('it contains nothing to draw.');
    wrap.replaceChildren(...holder.childNodes);
    // Force responsive sizing. Without a viewBox the browser would fall back to 300 × 150 and crop the drawing,
    // so width/height become the viewBox first.
    if (!svgEl.getAttribute('viewBox')) {
      const viewBox = viewBoxFromSize(svgEl.getAttribute('width'), svgEl.getAttribute('height'));
      if (viewBox) svgEl.setAttribute('viewBox', viewBox);
    }
    svgEl.removeAttribute('width');
    svgEl.removeAttribute('height');
    fitViewBoxToContent(svgEl);
    svgEl.style.maxWidth = '100%';
    svgEl.style.maxHeight = '100%';
    svgEl.style.transformOrigin = 'center center';
    // Edits in the source keep the zoom and pan (they reset the view on every keystroke); a new file fits.
    if (keepView) applyTransform(); else fitView();
    updateStatus(svgEl);
  }

  function fitView() {
    viewScale = 1; viewX = 0; viewY = 0;
    applyTransform();
  }
  function applyTransform() {
    const svgEl = wrap.querySelector('svg');
    if (!svgEl) return;
    svgEl.style.transform = `translate(${viewX}px, ${viewY}px) scale(${viewScale})`;
    // Panning stops while a strip of the image is still on screen: dragging it out of the stage lost it for good.
    const r = svgEl.getBoundingClientRect();
    const w = wrap.getBoundingClientRect();
    if (!r.width || !w.width) return;
    const keepX = Math.min(48, r.width / 2), keepY = Math.min(48, r.height / 2);
    let dx = 0, dy = 0;
    if (r.right < w.left + keepX) dx = w.left + keepX - r.right; else if (r.left > w.right - keepX) dx = w.right - keepX - r.left;
    if (r.bottom < w.top + keepY) dy = w.top + keepY - r.bottom; else if (r.top > w.bottom - keepY) dy = w.bottom - keepY - r.top;
    if (dx || dy) {
      viewX += dx; viewY += dy;
      if (panStart) { panStart.x -= dx; panStart.y -= dy; }
      svgEl.style.transform = `translate(${viewX}px, ${viewY}px) scale(${viewScale})`;
    }
  }
  /** Zoom by `factor` around a point given relative to the stage centre (buttons and keys: the centre itself). */
  function zoomBy(factor, mx = 0, my = 0) {
    const newScale = Math.max(0.05, Math.min(40, viewScale * factor));
    viewX = mx - (mx - viewX) * (newScale / viewScale);
    viewY = my - (my - viewY) * (newScale / viewScale);
    viewScale = newScale;
    applyTransform();
    const svgEl = wrap.querySelector('svg');
    if (svgEl) updateStatus(svgEl);
  }

  function updateStatus(svgEl) {
    const vb = svgEl.getAttribute('viewBox');
    const [w, h] = vb ? vb.split(/[\s,]+/).slice(2).map(Number) : [svgEl.clientWidth, svgEl.clientHeight];
    const sz = new Blob([currentSvg]).size;
    statusEl.textContent = `${formatInt(w)} × ${formatInt(h)} · ${(sz / 1024).toFixed(1)} KB`;
    zoomLabel.textContent = `${Math.round(viewScale * 100)} %`;
  }

  // Pan and zoom (manipulate CSS transform on the top-level <svg>)
  wrap.addEventListener('wheel', (e) => {
    if (!wrap.querySelector('svg')) return;
    e.preventDefault();
    const rect = wrap.getBoundingClientRect();
    const mx = e.clientX - rect.left - rect.width / 2;
    const my = e.clientY - rect.top - rect.height / 2;
    zoomBy(wheelZoomFactor(e), mx, my);
  }, { passive: false });

  let panning = false, panStart = null, panPointerId = null;
  wrap.addEventListener('pointerdown', (e) => {
    if (!wrap.querySelector('svg')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.pointerType !== 'mouse' && e.isPrimary === false) return;
    panning = true;
    panPointerId = e.pointerId;
    panStart = { x: e.clientX - viewX, y: e.clientY - viewY };
    try { wrap.setPointerCapture?.(e.pointerId); } catch {}
    wrap.style.cursor = 'grabbing';
    e.preventDefault();
  });
  wrap.addEventListener('pointermove', (e) => {
    if (!panning) return;
    if (e.pointerId !== panPointerId) return;
    e.preventDefault();
    viewX = e.clientX - panStart.x;
    viewY = e.clientY - panStart.y;
    applyTransform();
  });
  const stopPan = (e) => {
    if (panPointerId != null && e.pointerId !== panPointerId) return;
    panning = false;
    panPointerId = null;
    wrap.style.cursor = '';
  };
  wrap.addEventListener('pointerup', stopPan);
  wrap.addEventListener('pointercancel', stopPan);

  const fitAndStatus = () => { fitView(); const s = wrap.querySelector('svg'); if (s) updateStatus(s); };
  c.querySelector('.gv-zoom [data-zoom="fit"]').addEventListener('click', fitAndStatus);
  // Around the stage centre (they zoomed around the image's own centre, so a panned image slid away).
  const svgZoomIn = () => zoomBy(1.2);
  const svgZoomOut = () => zoomBy(1 / 1.2);
  c.querySelector('.gv-zoom [data-zoom="in"]').addEventListener('click', svgZoomIn);
  c.querySelector('.gv-zoom [data-zoom="out"]').addEventListener('click', svgZoomOut);

  // Ctrl + / - / 0 keyboard shortcuts (gated to when an SVG is loaded so
  // we don't hijack browser-zoom elsewhere).
  document.addEventListener('keydown', (e) => {
    if (!wrap.querySelector('svg') || !frame.isActive()) return;
    if (!(e.ctrlKey || e.metaKey)) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (e.key === '+' || e.key === '=' || e.key === 'Add') { e.preventDefault(); svgZoomIn(); }
    else if (e.key === '-' || e.key === 'Subtract')        { e.preventDefault(); svgZoomOut(); }
    else if (e.key === '0')                                { e.preventDefault(); fitView(); const s = wrap.querySelector('svg'); if (s) updateStatus(s); }
  });

  // Pinch-to-zoom. Same pattern as the DXF/PDF viewers: two-finger delta
  // drives a scale factor anchored on the gesture midpoint so the zoom
  // "stays under the fingers".
  let pinchDist = null;
  let pinchCenter = null;
  const tdist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const tcenter = (t) => {
    const r = wrap.getBoundingClientRect();
    return {
      x: (t[0].clientX + t[1].clientX) / 2 - r.left - r.width / 2,
      y: (t[0].clientY + t[1].clientY) / 2 - r.top - r.height / 2,
    };
  };
  wrap.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2 && wrap.querySelector('svg')) {
      panning = false;
      panPointerId = null;
      pinchDist = tdist(e.touches);
      pinchCenter = tcenter(e.touches);
      e.preventDefault();
    }
  }, { passive: false });
  wrap.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2 && pinchDist != null) {
      e.preventDefault();
      const nd = tdist(e.touches);
      if (nd > 0) {
        zoomBy(nd / pinchDist, pinchCenter.x, pinchCenter.y);
        pinchDist = nd;
        pinchCenter = tcenter(e.touches);
      }
    }
  }, { passive: false });
  const pinchEnd = (e) => { if (e.touches.length < 2) pinchDist = null; };
  wrap.addEventListener('touchend', pinchEnd);
  wrap.addEventListener('touchcancel', pinchEnd);

  bgBtn.addEventListener('click', () => {
    const on = bgBtn.getAttribute('aria-pressed') !== 'true';
    bgBtn.setAttribute('aria-pressed', String(on));
    wrap.classList.toggle('svgv-bg-light', on);
  });

  sourceBtn.addEventListener('click', () => {
    frame.setPanel('inspector', !frame.isPanelOpen('inspector'));
    if (frame.isPanelOpen('inspector')) sourceEdit.focus({ preventScroll: true });
  });

  const onEdit = debounce(async () => {
    currentSvg = sourceEdit.value;
    sourceEdited = true;
    try {
      await renderSvg(currentSvg, { keepView: true });
    } catch (_) { /* ignored — user is mid-edit */ }
  }, 250);
  sourceEdit.addEventListener('input', onEdit);

  function downloadSvg() {
    if (!currentSvg) return;
    downloadBlob(new Blob([currentSvg], { type: 'image/svg+xml' }), currentName);
  }

  async function downloadPng(scale = 2) {
    const svgEl = wrap.querySelector('svg');
    if (!svgEl) return;
    try {
      // Rasterise a copy at the target size (crisp, and never the 300 × 150 fallback of a size-less <svg>).
      const copy = svgEl.cloneNode(true);
      copy.removeAttribute('style');
      const [, , boxW, boxH] = (svgEl.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
      if (boxW > 0 && boxH > 0) {
        copy.setAttribute('width', String(Math.round(boxW * scale)));
        copy.setAttribute('height', String(Math.round(boxH * scale)));
      }
      const serialized = new XMLSerializer().serializeToString(copy);
      const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
      const vb = svgEl.getAttribute('viewBox');
      let w, h;
      if (vb) { const parts = vb.split(/[\s,]+/).map(Number); w = parts[2]; h = parts[3]; }
      else { w = img.naturalWidth; h = img.naturalHeight; }
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((b) => downloadBlob(b, currentName.replace(/\.svg$/i, '') + '.png'), 'image/png');
    } catch (err) {
      console.error('[svg-viewer] PNG export failed', err);
      showToast('PNG export failed — maybe external references blocked?', 'error');
    }
  }

  function closeFile() {
    shell.classList.add('hidden');
    dropEl.classList.remove('hidden');
    wrap.innerHTML = '';
    currentSvg = '';
    sourceEdit.value = '';
    sourceEdited = false;
    frame.closeSheet();
    frame.setPanel('inspector', false);
    statusEl.textContent = '';
    frame.setFile('');
    clearViewerFile('svg');
  }

  async function openSvgFile(file, { silent = false } = {}) {
    const text = await readFileAsText(file);
    const previous = { name: currentName, svg: currentSvg };
    currentName = file.name;
    currentSvg = text;
    try {
      await renderSvg(currentSvg);
    } catch (err) {
      // A broken file leaves the drawing that was open (or the drop zone) as it was.
      currentName = previous.name;
      currentSvg = previous.svg;
      throw err;
    }
    sourceEdit.value = currentSvg;
    sourceEdited = false;
    dropEl.classList.add('hidden');
    shell.classList.remove('hidden');
    frame.setFile(file.name, file.size);
    const svgEl = wrap.querySelector('svg');
    if (svgEl && !svgEl.getAttribute('viewBox')) {
      fitViewBoxToContent(svgEl);
      updateStatus(svgEl);
    }
    if (!silent) {
      // no success toast originally — keep parity
    }
  }

  createDropzone(dropEl, {
    message: dropMessage(),
    accept: ['.svg'],
    acceptLabel: 'SVG (.svg)',
    multiple: false,
    viewerId: 'svg',
    onFiles: async (files) => {
      try {
        await openSvgFile(files[0]);
        saveViewerFile('svg', files[0]);
      } catch (err) {
        console.error('[svg-viewer] load failed', err);
        showToast(viewerFileErrorMessage(err, { fileName: files[0]?.name, format: 'SVG' }), 'error');
      }
    }
  });

  // Rehydrate any previously loaded SVG. Dropzone starts hidden in
  // markup so we never flash the empty state before the restore.
  void bootstrapViewerWithRestore({
    viewerId: 'svg',
    dropEl,
    shell,
    label: 'Loading SVG viewer…',
    restoreLabel: 'Restoring SVG…',
    restore: (file) => openSvgFile(file, { silent: true }),
  });
}
