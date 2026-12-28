/**
 * Fernwork — PDF Tools
 * Organize tab: fully functional (merge, split, reorder, delete, rotate)
 * Other tabs: UI present, core features
 */

import { createDropzone } from '../../assets/dropzone.js';
import { showToast } from '../../assets/toast.js';
import { formatFileSize, downloadBlob, uid, readFileAsArrayBuffer, loadScript } from '../../assets/utils.js';
import { mountTextEditor } from './pdf-text-edit.js?v=20260531l';
import { mountRedactor, renderRedactControls } from './pdf-redact.js?v=20260531l';
import { showViewerSpinner, hideViewerSpinner } from '../../assets/viewer-session.js';
import { icon } from '../../assets/icons.js';
import { storageVersion } from '../../assets/app-version.js';

// Globals from CDN script tags
const pdfjsLib = window.pdfjsLib;
const PDFLib = window.PDFLib;

const PDF_SESSION_STORAGE_KEY = 'fernwork_pdf_session_v2';
const LEGACY_PDF_SESSION_STORAGE_KEY = 'onlineoffice_pdf_session_v2';
const PDF_SESSION_SCHEMA_VERSION = 3;
const PDF_SESSION_APP_VERSION = storageVersion('pdfSession');
const PDF_SPLIT_WIDTH_STORAGE_KEY = 'fernwork_pdf_split_width_pct';

// Bootstrap gate: when set, `syncPdfSessionUI` keeps the empty dropzone
// hidden so the user doesn't see it flash before `tryRestorePdfSession`
// rehydrates the session. Init flips this to false once restore is done.
let pdfBootstrapPending = false;

function normalizeRotation(deg) {
  return ((deg % 360) + 360) % 360;
}

/** Scale viewport so width fits target — rotation must match final render (fixes wrong orientation / squashing). */
function getViewportForSessionPage(pdfPage, targetMaxWidthPx, userRotationDeg) {
  const rot = normalizeRotation(userRotationDeg);
  const base = pdfPage.getViewport({ scale: 1, rotation: rot });
  const maxW = Math.max(120, targetMaxWidthPx);
  const scale = maxW / Math.max(base.width, 0.01);
  return pdfPage.getViewport({ scale, rotation: rot });
}

/** One PDF.js document per uploaded file — avoids reload on every page flip / tool switch */
const pdfJsDocCache = new Map();

async function getPdfJsDocument(pdfDocIndex) {
  if (pdfJsDocCache.has(pdfDocIndex)) return pdfJsDocCache.get(pdfDocIndex);
  const doc = pdfDocs[pdfDocIndex];
  if (!doc?.bytes) throw new Error('Missing PDF');
  const p = pdfjsLib.getDocument({ data: doc.bytes.slice() }).promise;
  pdfJsDocCache.set(pdfDocIndex, p);
  return p;
}

async function destroyPdfJsCache() {
  const pending = [...pdfJsDocCache.values()];
  pdfJsDocCache.clear();
  for (const prom of pending) {
    try {
      const pdf = await prom;
      await pdf.destroy();
    } catch { /* ignore */ }
  }
}

/** Drop a single document's pdf.js cache entry so the next render reloads
 *  fresh bytes. Used after inline text edits mutate `pdfDocs[i].bytes`. */
async function invalidatePdfJsDocCache(pdfDocIndex) {
  const prom = pdfJsDocCache.get(pdfDocIndex);
  if (!prom) return;
  pdfJsDocCache.delete(pdfDocIndex);
  try {
    const pdf = await prom;
    await pdf.destroy();
  } catch { /* ignore */ }
}

// ─── Shared feature helpers ─────────────────────────────────────────

/** Parse "1-3, 5, 7-10" → sorted unique 0-indexed page indices within bounds of `total`. */
function parsePageRange(input, total) {
  const indices = new Set();
  if (!input || !input.trim()) {
    for (let i = 0; i < total; i++) indices.add(i);
    return [...indices].sort((a, b) => a - b);
  }
  for (const part of input.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.includes('-')) {
      const [s, e] = trimmed.split('-').map(n => parseInt(n.trim(), 10));
      if (!Number.isNaN(s) && !Number.isNaN(e)) {
        const lo = Math.min(s, e), hi = Math.max(s, e);
        for (let i = lo; i <= hi; i++) indices.add(i - 1);
      }
    } else {
      const n = parseInt(trimmed, 10);
      if (!Number.isNaN(n)) indices.add(n - 1);
    }
  }
  return [...indices].filter(i => i >= 0 && i < total).sort((a, b) => a - b);
}

/** #RRGGBB → {r,g,b} in 0..1. */
function hexToRgb01(hex) {
  const h = (hex || '#000000').replace('#', '').padEnd(6, '0');
  return {
    r: parseInt(h.slice(0, 2), 16) / 255,
    g: parseInt(h.slice(2, 4), 16) / 255,
    b: parseInt(h.slice(4, 6), 16) / 255
  };
}

/** pdf-lib rgb() helper from hex. */
function pdfRgbFromHex(hex) {
  const { r, g, b } = hexToRgb01(hex);
  return PDFLib.rgb(r, g, b);
}

function dataUrlToBytes(dataUrl) {
  const comma = String(dataUrl || '').indexOf(',');
  if (comma < 0) return new Uint8Array();
  const binary = atob(String(dataUrl).slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function mimeFromDataUrl(dataUrl) {
  const match = String(dataUrl || '').match(/^data:([^;,]+)/);
  return match ? match[1].toLowerCase() : '';
}

/** Build an output PDF from current session (pages + rotations), ready for mutation. */
async function buildOutputPdfFromSession() {
  const outPdf = await PDFLib.PDFDocument.create();
  const srcDocs = new Map();
  for (const page of pages) {
    let srcPdf = srcDocs.get(page.pdfDocIndex);
    if (!srcPdf) {
      srcPdf = await PDFLib.PDFDocument.load(pdfDocs[page.pdfDocIndex].bytes, { ignoreEncryption: true });
      srcDocs.set(page.pdfDocIndex, srcPdf);
    }
    const [copied] = await outPdf.copyPages(srcPdf, [page.pageIndex]);
    if (page.rotation) copied.setRotation(PDFLib.degrees(page.rotation));
    outPdf.addPage(copied);
  }
  return outPdf;
}

/** Roman numeral helper for page numbering. */
function toRoman(n, lower = false) {
  if (n <= 0) return String(n);
  const map = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
    [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']
  ];
  let result = '';
  let v = n;
  for (const [val, sym] of map) {
    while (v >= val) { result += sym; v -= val; }
  }
  return lower ? result.toLowerCase() : result;
}

/** Simple SVG string → PNG bytes for stamps. */
async function svgStringToPngBytes(svgStr, width, height) {
  const blob = new Blob([svgStr], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(img, 0, 0, width, height);
    const dataBlob = await new Promise(r => canvas.toBlob(r, 'image/png'));
    return new Uint8Array(await dataBlob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Broadcast to every tab that session data changed (multi-tab consumers listen). */
function emitPdfSessionChanged() {
  try {
    window.dispatchEvent(new CustomEvent('pdf-session-changed'));
  } catch { /* ignore */ }
}

// ─── Multi-document tabs (like VS Code) ─────────────────────────────
/** @type {{ id: string, title: string, pdfDocs: unknown[], pages: unknown[], selectedIds: string[], previewFocusIndex: number, lastClickedIndex: number, pdfWorkbenchView: string }[]} */
let pdfDocuments = [];
let activeDocumentId = null;

function computeDocumentTitle() {
  if (!pdfDocs.length) return 'Untitled';
  if (pdfDocs.length === 1) return pdfDocs[0].name;
  return `${pdfDocs[0].name} (+${pdfDocs.length - 1})`;
}

function takeActiveSnapshot() {
  if (!activeDocumentId) return;
  const d = pdfDocuments.find(x => x.id === activeDocumentId);
  if (!d) return;
  d.pdfDocs = pdfDocs;
  d.pages = pages;
  d.selectedIds = pages.filter(p => p.selected).map(p => p.id);
  d.previewFocusIndex = previewFocusIndex;
  d.lastClickedIndex = lastClickedIndex;
  d.pdfWorkbenchView = pdfWorkbenchView;
  d.title = computeDocumentTitle();
}

function applySnapshot(doc) {
  pdfDocs = doc.pdfDocs;
  pages = doc.pages;
  selectedPages = new Set(doc.selectedIds || []);
  pages.forEach(p => { p.selected = selectedPages.has(p.id); });
  previewFocusIndex = doc.previewFocusIndex ?? 0;
  lastClickedIndex = doc.lastClickedIndex ?? -1;
  pdfWorkbenchView = doc.pdfWorkbenchView || 'document';
}

async function ensureThumbsForCurrentPages() {
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (p.thumbDataUrl) continue;
    const pdf = await getPdfJsDocument(p.pdfDocIndex);
    const page = await pdf.getPage(p.pageIndex + 1);
    const scale = 150 / page.getViewport({ scale: 1 }).width;
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    p.thumbDataUrl = canvas.toDataURL('image/jpeg', 0.7);
  }
}

function escapeTabLabel(s) {
  const d = document.createElement('div');
  d.textContent = s || '';
  return d.innerHTML;
}

function renderPdfDocumentTabs() {
  const inner = document.getElementById('pdf-doc-tabs-inner');
  if (!inner) return;
  inner.innerHTML = pdfDocuments.map(d => {
    const label = (d.title || 'Untitled').length > 28 ? `${(d.title || 'Untitled').slice(0, 26)}…` : (d.title || 'Untitled');
    const active = d.id === activeDocumentId;
    return `
      <button type="button" role="tab" class="pdf-doc-tab${active ? ' active' : ''}" data-doc-id="${d.id}" title="${escapeTabLabel(d.title || 'Untitled')}" aria-selected="${active}">
        <span class="pdf-doc-tab-label">${escapeTabLabel(label)}</span>
        <span class="pdf-doc-tab-close" data-doc-id="${d.id}" role="button" tabindex="0" title="Close document" aria-label="Close">&times;</span>
      </button>`;
  }).join('');
}

function initDocumentTabDelegation() {
  const bar = document.querySelector('.pdf-doc-tab-bar');
  if (!bar || bar.dataset.delegation === '1') return;
  bar.dataset.delegation = '1';
  bar.addEventListener('click', e => {
    const closeEl = e.target.closest('.pdf-doc-tab-close');
    if (closeEl) {
      e.preventDefault();
      e.stopPropagation();
      void closeDocument(closeEl.dataset.docId);
      return;
    }
    const tab = e.target.closest('.pdf-doc-tab[data-doc-id]');
    if (tab && !e.target.closest('.pdf-doc-tab-close')) {
      void switchToDocument(tab.dataset.docId);
    }
  });
}

async function switchToDocument(id) {
  if (id === activeDocumentId) return;
  takeActiveSnapshot();
  activeDocumentId = id;
  const doc = pdfDocuments.find(x => x.id === id);
  if (!doc) return;
  applySnapshot(doc);
  await destroyPdfJsCache();
  invalidatePreviewRenderCache();
  await ensureThumbsForCurrentPages();
  renderThumbnails();
  renderPdfDocumentTabs();
  syncPdfSessionUI();
  void updatePdfPreviewMode();
  persistPdfSession();
}

async function closeDocument(id) {
  takeActiveSnapshot();
  const idx = pdfDocuments.findIndex(d => d.id === id);
  if (idx < 0) return;
  pdfDocuments.splice(idx, 1);
  if (activeDocumentId !== id) {
    renderPdfDocumentTabs();
    persistPdfSession();
    return;
  }
  await destroyPdfJsCache();
  if (pdfDocuments.length === 0) {
    activeDocumentId = null;
    pdfDocs = [];
    pages = [];
    selectedPages.clear();
    previewFocusIndex = 0;
    lastClickedIndex = -1;
    invalidatePreviewRenderCache();
    const grid = document.getElementById('pdf-thumb-grid');
    if (grid) grid.innerHTML = '';
    const preview = document.getElementById('pdf-preview-area');
    if (preview) {
      preview.innerHTML = '<span class="text-tertiary text-sm">Load a PDF — the live preview updates as you edit.</span>';
    }
    renderPdfDocumentTabs();
    syncPdfSessionUI();
    persistPdfSession();
    return;
  }
  const next = pdfDocuments[Math.min(idx, pdfDocuments.length - 1)];
  activeDocumentId = next.id;
  applySnapshot(next);
  invalidatePreviewRenderCache();
  await ensureThumbsForCurrentPages();
  renderThumbnails();
  renderPdfDocumentTabs();
  syncPdfSessionUI();
  void updatePdfPreviewMode();
  persistPdfSession();
}

async function createNewDocumentFromFiles(files) {
  if (!files?.length) return;
  takeActiveSnapshot();
  await destroyPdfJsCache();
  invalidatePreviewRenderCache();

  const newId = uid();
  const shell = {
    id: newId,
    title: '',
    pdfDocs: [],
    pages: [],
    selectedIds: [],
    previewFocusIndex: 0,
    lastClickedIndex: -1,
    pdfWorkbenchView: 'document'
  };
  pdfDocuments.push(shell);
  activeDocumentId = newId;
  pdfDocs = shell.pdfDocs;
  pages = shell.pages;
  selectedPages.clear();
  previewFocusIndex = 0;
  lastClickedIndex = -1;
  pdfWorkbenchView = 'document';

  const grid = document.getElementById('pdf-thumb-grid');
  if (grid) grid.innerHTML = '';
  const preview = document.getElementById('pdf-preview-area');
  if (preview) {
    preview.innerHTML = '<span class="text-tertiary text-sm">Load a PDF — the live preview updates as you edit.</span>';
  }

  await ingestPdfFiles(files);
  takeActiveSnapshot();
  const d = pdfDocuments.find(x => x.id === newId);
  if (d) d.title = computeDocumentTitle();

  if (!pages.length) {
    await closeDocument(newId);
    showToast('Could not load PDF', 'error');
    return;
  }

  renderPdfDocumentTabs();
  syncPdfSessionUI();
  void updatePdfPreviewMode();
  persistPdfSession();
  if (d?.title) showToast(`Opened — ${d.title}`, 'success');
}

function uint8ToBase64(u8) {
  const CHUNK = 0x8000;
  let str = '';
  for (let i = 0; i < u8.length; i += CHUNK) {
    str += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
  }
  return btoa(str);
}

function base64ToUint8(b64) {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

function persistPdfSession() {
  takeActiveSnapshot();
  if (pdfDocuments.length === 0) {
    try {
      sessionStorage.removeItem(PDF_SESSION_STORAGE_KEY);
      sessionStorage.removeItem(LEGACY_PDF_SESSION_STORAGE_KEY);
    } catch { /* ignore */ }
    return;
  }
  try {
    const payload = {
      version: PDF_SESSION_SCHEMA_VERSION,
      appVersion: PDF_SESSION_APP_VERSION,
      activeDocumentId,
      documents: pdfDocuments.map(d => ({
        id: d.id,
        title: d.title,
        workbenchView: d.pdfWorkbenchView,
        previewFocusIndex: d.previewFocusIndex,
        lastClickedIndex: d.lastClickedIndex,
        selectedIds: d.selectedIds,
        pdfDocs: d.pdfDocs.map(doc => ({
          name: doc.name,
          b64: uint8ToBase64(doc.bytes instanceof Uint8Array ? doc.bytes : new Uint8Array(doc.bytes))
        })),
        pages: d.pages.map(p => ({
          pdfDocIndex: p.pdfDocIndex,
          pageIndex: p.pageIndex,
          rotation: p.rotation,
          selected: p.selected,
          sourceName: p.sourceName
        }))
      }))
    };
    sessionStorage.setItem(PDF_SESSION_STORAGE_KEY, JSON.stringify(payload));
  } catch (e) {
    console.warn('Could not persist PDF session (storage full?)', e);
  }
}

function readCompatiblePdfSessionRaw() {
  let raw = '';
  try {
    raw = sessionStorage.getItem(PDF_SESSION_STORAGE_KEY) || sessionStorage.getItem(LEGACY_PDF_SESSION_STORAGE_KEY) || '';
  } catch {
    return '';
  }
  if (!raw) return '';
  try {
    const data = JSON.parse(raw);
    if (data.version === PDF_SESSION_SCHEMA_VERSION && data.appVersion === PDF_SESSION_APP_VERSION) {
      return raw;
    }
  } catch { /* stale or corrupt session */ }
  try {
    sessionStorage.removeItem(PDF_SESSION_STORAGE_KEY);
    sessionStorage.removeItem(LEGACY_PDF_SESSION_STORAGE_KEY);
  } catch { /* ignore */ }
  return '';
}

/** Restore session after page reload */
async function tryRestorePdfSession() {
  const raw = readCompatiblePdfSessionRaw();
  if (!raw) return false;
  try {
    const data = JSON.parse(raw);

    if (data.version === PDF_SESSION_SCHEMA_VERSION
      && data.appVersion === PDF_SESSION_APP_VERSION
      && data.documents?.length) {
      pdfDocuments = [];
      for (const rawDoc of data.documents) {
        const pdfDocsLocal = rawDoc.pdfDocs.map(d => ({
          name: d.name,
          bytes: base64ToUint8(d.b64)
        }));
        const pagesLocal = [];
        for (const sp of rawDoc.pages) {
          pagesLocal.push({
            id: uid(),
            pdfDocIndex: sp.pdfDocIndex,
            pageIndex: sp.pageIndex,
            rotation: sp.rotation || 0,
            selected: !!sp.selected,
            sourceName: sp.sourceName || '',
            thumbDataUrl: ''
          });
        }
        const sel = rawDoc.selectedIds || pagesLocal.filter(p => p.selected).map(p => p.id);
        pdfDocuments.push({
          id: rawDoc.id,
          title: rawDoc.title || 'Untitled',
          pdfDocs: pdfDocsLocal,
          pages: pagesLocal,
          selectedIds: sel,
          previewFocusIndex: rawDoc.previewFocusIndex ?? 0,
          lastClickedIndex: rawDoc.lastClickedIndex ?? -1,
          pdfWorkbenchView: rawDoc.workbenchView === 'add' ? 'document' : (rawDoc.workbenchView || 'document')
        });
      }
      activeDocumentId = data.activeDocumentId && pdfDocuments.some(d => d.id === data.activeDocumentId)
        ? data.activeDocumentId
        : pdfDocuments[0].id;
      const active = pdfDocuments.find(d => d.id === activeDocumentId) || pdfDocuments[0];
      activeDocumentId = active.id;
      applySnapshot(active);
      await ensureThumbsForCurrentPages();
      return true;
    }
    return false;
  } catch (e) {
    console.warn('PDF session restore failed', e);
    try {
      sessionStorage.removeItem(PDF_SESSION_STORAGE_KEY);
    } catch { /* ignore */ }
    return false;
  }
}

// ─── State ──────────────────────────────────────────────────────────
let pages = [];       // { id, pdfBytes, pageIndex, rotation, selected, thumbUrl }
let pdfDocs = [];     // raw ArrayBuffer of each uploaded PDF
let selectedPages = new Set();
let previewPage = null;
/** Index shown in main preview / preview nav (0-based) */
let previewFocusIndex = 0;

/** Skip redundant PDF re-render when only the sidebar tool changes (same page + dimensions) */
let lastPreviewRenderKey = '';
let lastPreviewContainerWidth = -1;
/** After Edit tab, force one full preview draw when returning to page list */
let lastSidebarToolWasEdit = false;

function previewRenderKey(pageIdx) {
  const p = pages[pageIdx];
  if (!p) return '';
  return `${p.id}:${p.rotation}:${pages.length}`;
}

function invalidatePreviewRenderCache() {
  lastPreviewRenderKey = '';
  lastPreviewContainerWidth = -1;
}

/** Per-document UI mode (persisted); legacy 'add' is normalized to 'document'. */
let pdfWorkbenchView = 'document';

/** Set by initEditTab — refreshes edit canvas when switching to Edit */
let refreshEditPreview = () => {};
// Edit-tab exposes its page index through these closures so the shared
// preview chrome (prev / next / page label above the canvas) can drive it
// without knowing about the edit tab's internal `editPage` variable.
let editGoToPage = () => 0;
let editGetPage = () => 0;
let reflowInlineTextLayer = () => {};
// Sign-tab does the same dance: the right-hand sign panel used to have
// its own Prev / Next buttons but they were redundant — page navigation
// already happens via the shared preview chrome on the left. These
// closures let `goPreviewRelative` drive the sign tab's `sigPage` state
// (so a placement always lands on the page actually being shown) and
// let `showPreview` notify the sign tab when it should re-overlay
// signature markers on the freshly-rendered canvas.
let signGoToPage = () => 0;
let signGetPage = () => 0;
let signOnPreviewRendered = () => {};

function setWorkbenchView(view) {
  pdfWorkbenchView = view === 'add' ? 'document' : (view || 'document');
  const tabs = document.querySelectorAll('#pdf-tool-column .tab-content');
  const split = document.getElementById('pdf-workbench-split');

  if (!pdfDocuments.length || !pages.length) return;

  tabs.forEach(t => t.classList.remove('pdf-panel-hidden'));
  if (split) split.classList.remove('pdf-workbench--add');

  persistPdfSession();
}

/** Session chrome: empty dropzone vs. doc tabs (+ split tools) */
function syncPdfSessionUI() {
  const dropEmpty = document.getElementById('pdf-drop-empty');
  const chromeLoaded = document.getElementById('pdf-chrome-loaded');
  const wb = document.getElementById('pdf-workbench');

  const hasSession = pdfDocuments.length > 0;
  const hasPages = pages.length > 0;

  if (!hasSession && pdfDocs.length > 0) {
    pdfDocs = [];
    selectedPages.clear();
  }

  // While bootstrap is pending we suppress dropzone reveal so the
  // spinner overlay can own the screen until restore decides whether
  // there's something to bring back. Without this gate, the empty
  // drag-and-drop UI would flash for 200–600 ms on every navigation
  // back to the PDF tools.
  if (dropEmpty) dropEmpty.classList.toggle('hidden', hasSession || pdfBootstrapPending);
  if (chromeLoaded) chromeLoaded.classList.toggle('hidden', !hasSession);
  if (wb) wb.classList.toggle('hidden', !hasSession);

  if (!hasSession) {
    pdfWorkbenchView = 'document';
    const preview = document.getElementById('pdf-preview-area');
    if (preview) {
      preview.innerHTML = '<span class="text-tertiary text-sm">Load a PDF — the live preview updates as you edit.</span>';
    }
    document.querySelectorAll('#pdf-tool-column .tab-content').forEach(t => t.classList.remove('pdf-panel-hidden'));
    document.getElementById('pdf-workbench-split')?.classList.remove('pdf-workbench--add');
  }

  if (hasSession && hasPages) {
    setWorkbenchView(pdfWorkbenchView);
  }
}

/** Clear session state without toast — close all documents */
async function resetSessionQuiet() {
  await destroyPdfJsCache();
  invalidatePreviewRenderCache();
  lastSidebarToolWasEdit = false;

  pdfDocuments = [];
  activeDocumentId = null;
  pages = [];
  pdfDocs = [];
  selectedPages.clear();
  previewPage = null;
  lastClickedIndex = -1;
  previewFocusIndex = 0;

  const grid = document.getElementById('pdf-thumb-grid');
  if (grid) grid.innerHTML = '';
  const preview = document.getElementById('pdf-preview-area');
  if (preview) {
    preview.innerHTML = '<span class="text-tertiary text-sm">Load a PDF — the live preview updates as you edit.</span>';
  }

  const tabEdit = document.getElementById('tab-edit');
  if (tabEdit) {
    tabEdit.querySelector('#edit-no-pdf')?.classList.remove('hidden');
    tabEdit.querySelector('#edit-workspace')?.classList.add('hidden');
  }

  syncPdfSessionUI();
  renderPdfDocumentTabs();
  persistPdfSession();
  updatePreviewChrome(-1);
}

async function clearPdfSession() {
  await resetSessionQuiet();
  showToast('All documents closed', 'info');
}

function initPdfPreviewNav() {
  document.getElementById('pdf-preview-prev')?.addEventListener('click', () => void goPreviewRelative(-1));
  document.getElementById('pdf-preview-next')?.addEventListener('click', () => void goPreviewRelative(1));

  document.getElementById('pdf-zoom-in')?.addEventListener('click', () => setPreviewZoom(previewZoom + PREVIEW_ZOOM_STEP));
  document.getElementById('pdf-zoom-out')?.addEventListener('click', () => setPreviewZoom(previewZoom - PREVIEW_ZOOM_STEP));
  document.getElementById('pdf-zoom-label')?.addEventListener('dblclick', () => setPreviewZoom(1));

  // Ctrl / Cmd keyboard zoom. Scoped: only when focus is inside the PDF tools
  // page (so the shortcut doesn't fight the browser's native page zoom on
  // unrelated tabs). Also ignores when a text input / contenteditable has focus.
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const key = e.key;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (key === '+' || key === '=' || key === 'Add') {
      e.preventDefault();
      setPreviewZoom(previewZoom + PREVIEW_ZOOM_STEP);
    } else if (key === '-' || key === 'Subtract') {
      e.preventDefault();
      setPreviewZoom(previewZoom - PREVIEW_ZOOM_STEP);
    } else if (key === '0') {
      e.preventDefault();
      setPreviewZoom(1);
    } else if (key === '[') {
      // Page navigation aliases that don't collide with browser defaults.
      e.preventDefault();
      void goPreviewRelative(-1);
    } else if (key === ']') {
      e.preventDefault();
      void goPreviewRelative(1);
    }
  });

  // Ctrl + mouse wheel over the preview pane → zoom, anchored on the
  // cursor so the part of the page the user is pointing at stays under
  // the cursor while zooming. Matches the DXF / SVG viewer behaviour.
  const pane = document.getElementById('pdf-preview-pane');
  pane?.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1 + PREVIEW_ZOOM_STEP : 1 / (1 + PREVIEW_ZOOM_STEP);
    setPreviewZoomAnchored(previewZoom * factor, e.clientX, e.clientY);
  }, { passive: false });

  // Touch pinch-to-zoom anchored on the pinch midpoint. Single-finger
  // touches fall through so users can still scroll / swipe the preview.
  if (pane) {
    let pinchStartDist = null;
    let pinchStartZoom = 1;
    let pinchMid = null;
    const touchDist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const touchMidpoint = (t) => ({
      x: (t[0].clientX + t[1].clientX) / 2,
      y: (t[0].clientY + t[1].clientY) / 2,
    });
    pane.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        pinchStartDist = touchDist(e.touches);
        pinchStartZoom = previewZoom;
        pinchMid = touchMidpoint(e.touches);
        e.preventDefault();
      }
    }, { passive: false });
    pane.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2 && pinchStartDist != null) {
        e.preventDefault();
        const cur = touchDist(e.touches);
        if (cur > 0) {
          pinchMid = touchMidpoint(e.touches);
          setPreviewZoomAnchored(pinchStartZoom * (cur / pinchStartDist), pinchMid.x, pinchMid.y);
        }
      }
    }, { passive: false });
    const endPinch = (e) => {
      if (e.touches.length < 2) { pinchStartDist = null; pinchMid = null; }
    };
    pane.addEventListener('touchend', endPinch);
    pane.addEventListener('touchcancel', endPinch);
  }

  // ── Mouse drag to pan the zoomed page ───────────────────────────
  //   - Left mouse button drag pans (canvas has no selectable text)
  //   - Middle mouse button drag pans
  //   - Space + left also pans with a "grab" cursor as a power-user
  //     shortcut matching the other viewers
  //
  //   The pane wrapper has `overflow: hidden` (it hosts the edit
  //   overlays in absolute-positioned layers), so scrolling needs to
  //   happen on the inner `#pdf-preview-area` element. We still listen
  //   for pointer events on the pane itself so the whole card is
  //   draggable, including the margin around the canvas.
  const area = document.getElementById('pdf-preview-area');
  if (pane && area) {
    let panning = null;
    let spaceHeld = false;
    let pointerInside = false;
    pane.addEventListener('pointerenter', () => { pointerInside = true; });
    pane.addEventListener('pointerleave', () => { pointerInside = false; });
    const updateCursor = () => {
      if (panning)      pane.style.cursor = 'grabbing';
      else if (spaceHeld) pane.style.cursor = 'grab';
      else              pane.style.cursor = '';
    };
    pane.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse') return;
      if (!(e.button === 0 || e.button === 1)) return;
      // Leave clicks on controls (nav buttons, overlays, links) alone.
      const t = e.target;
      if (t && t.closest && t.closest('button, a, input, select, textarea, [contenteditable=""], [contenteditable="true"]')) return;
      // Don't hijack clicks on the inline-edit text layer or redact overlay —
      // those have their own gesture handlers (double-click to edit, drag to
      // move/redact). Calling preventDefault here would suppress the
      // synthesized mousedown/mouseup/dblclick events those rely on.
      if (t && t.closest && t.closest('#pdf-text-layer, #pdf-redact-canvas')) return;
      e.preventDefault();
      panning = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
      try { pane.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      updateCursor();
    });
    pane.addEventListener('pointermove', (e) => {
      if (!panning || e.pointerId !== panning.pointerId) return;
      const dx = e.clientX - panning.x;
      const dy = e.clientY - panning.y;
      panning.x = e.clientX;
      panning.y = e.clientY;
      area.scrollLeft -= dx;
      area.scrollTop  -= dy;
    });
    const endPan = (e) => {
      if (!panning) return;
      if (e && e.pointerId !== panning.pointerId) return;
      try { pane.releasePointerCapture(panning.pointerId); } catch (_) { /* ignore */ }
      panning = null;
      updateCursor();
    };
    pane.addEventListener('pointerup', endPan);
    pane.addEventListener('pointercancel', endPan);
    pane.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
    pane.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    document.addEventListener('keydown', (e) => {
      if (e.code !== 'Space') return;
      if (!pointerInside) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (!spaceHeld) {
        spaceHeld = true;
        e.preventDefault();
        updateCursor();
      }
    });
    document.addEventListener('keyup', (e) => {
      if (e.code !== 'Space') return;
      if (spaceHeld) { spaceHeld = false; updateCursor(); }
    });
    window.addEventListener('blur', () => {
      if (spaceHeld) { spaceHeld = false; updateCursor(); }
    });
  }
}

/** Set a new zoom while keeping the PDF point currently under
 *  (clientX, clientY) anchored under the cursor. `clientX` / `clientY`
 *  are viewport coordinates (what pointer / touch events report).
 *
 *  We sample the canvas's on-screen position before and after the
 *  zoom change, then slide the scroll container by the same amount
 *  the anchor point moved so it lands back under the cursor. Works
 *  for both wheel-zoom and pinch-zoom without caring about paddings,
 *  scrollbar widths or the canvas centering rules in CSS. */
function setPreviewZoomAnchored(z, clientX, clientY) {
  const area = document.getElementById('pdf-preview-area');
  const canvas = area?.querySelector('canvas');
  if (!area || !canvas) { setPreviewZoom(z); return; }
  const next = Math.max(PREVIEW_ZOOM_MIN, Math.min(PREVIEW_ZOOM_MAX, Math.round(z * 100) / 100));
  if (next === previewZoom) return;

  const before = canvas.getBoundingClientRect();
  const rx = before.width > 0 ? (clientX - before.left) / before.width : 0.5;
  const ry = before.height > 0 ? (clientY - before.top) / before.height : 0.5;

  setPreviewZoom(next);

  const after = canvas.getBoundingClientRect();
  const dx = (after.left + rx * after.width) - clientX;
  const dy = (after.top + ry * after.height) - clientY;
  area.scrollLeft += dx;
  area.scrollTop  += dy;
}

// ── Preview zoom state ──────────────────────────────────────────────
const PREVIEW_ZOOM_STEP = 0.1;
const PREVIEW_ZOOM_MIN = 0.4;
const PREVIEW_ZOOM_MAX = 4.0;
let previewZoom = 1;

function setPreviewZoom(z) {
  previewZoom = Math.max(PREVIEW_ZOOM_MIN, Math.min(PREVIEW_ZOOM_MAX, Math.round(z * 100) / 100));
  const label = document.getElementById('pdf-zoom-label');
  if (label) label.textContent = Math.round(previewZoom * 100) + '%';
  applyPreviewZoom();
  scheduleSharpRerender();
}

// Debounced re-render: a CSS-only zoom blurs the canvas once we push
// past ~1.1×, since the bitmap was rasterized at the original scale.
// After the user stops zooming we kick off a pdf.js re-render at the
// current zoom level so the result stays crisp (PDF is vector-based).
let sharpRerenderTimer = null;
function scheduleSharpRerender() {
  if (sharpRerenderTimer) clearTimeout(sharpRerenderTimer);
  sharpRerenderTimer = setTimeout(() => {
    sharpRerenderTimer = null;
    const canvas = document.querySelector('#pdf-preview-area canvas');
    const rendered = canvas ? parseFloat(canvas.dataset.renderedZoom || '1') : 1;
    // Only re-render when we meaningfully drifted from what's on
    // screen — avoids churning the canvas for tiny trackpad wheels.
    if (Math.abs(previewZoom - rendered) < 0.05) return;
    if (previewFocusIndex == null || previewFocusIndex < 0) return;
    void showPreview(previewFocusIndex, { force: true });
  }, 160);
}

/** Re-applies the current zoom by setting explicit CSS width/height on
 *  the preview canvases. This approach is more reliable than the `zoom`
 *  property (which historically has quirks with canvas + `max-width`) and
 *  more straightforward than `transform: scale` (which would need extra
 *  wrapper math to size scrollbars). The overlay's `overlayCoords` helper
 *  already derives pixel positions from `getBoundingClientRect`, so the
 *  edit-tool cursors stay pixel-accurate at any zoom.
 *
 *  We capture the "base" CSS size (the natural rendered size at zoom=1)
 *  on the canvas's dataset at render time, then multiply by the current
 *  zoom here. */
function applyPreviewZoom() {
  const orgCanvas = document.querySelector('#pdf-preview-area canvas:not(.sig-overlay)');
  if (orgCanvas) {
    const bw = parseFloat(orgCanvas.dataset.baseWidth) || orgCanvas.offsetWidth || orgCanvas.width;
    // Always set an explicit CSS width so the on-screen size stays
    // `baseWidth * previewZoom` regardless of the pixel density the
    // canvas was rasterised at. `max-width: none` lets the canvas
    // grow beyond the container so the preview area can scroll when
    // zoomed in, which is what panning relies on.
    orgCanvas.style.maxWidth = 'none';
    orgCanvas.style.width = (bw * previewZoom) + 'px';
    orgCanvas.style.height = 'auto';

    // Keep the sign overlay (if any) glued exactly on top of the page
    // canvas. Without this the placement markers would drift relative
    // to the bitmap as the user zooms, which is the original "signature
    // moves on zoom" bug. The overlay's pixel buffer (.width/.height)
    // never changes — only its CSS box does — so we don't lose the
    // ghost / marker drawing while resizing.
    const sigOverlay = document.querySelector('#pdf-preview-area canvas.sig-overlay');
    if (sigOverlay) {
      sigOverlay.style.width = (bw * previewZoom) + 'px';
      sigOverlay.style.height = orgCanvas.style.height || 'auto';
      // Snap the absolute-positioned overlay back over the canvas in
      // case scrolling / zoom changed the canvas's offset within
      // pdf-preview-area's flex/centering layout.
      sigOverlay.style.top = orgCanvas.offsetTop + 'px';
      sigOverlay.style.left = orgCanvas.offsetLeft + 'px';
    }
  }
  const editCanvas = document.getElementById('edit-canvas');
  const editOverlay = document.getElementById('edit-overlay');
  if (editCanvas && editOverlay) {
    const bw = parseFloat(editCanvas.dataset.baseWidth) || editCanvas.width;
    const bh = parseFloat(editCanvas.dataset.baseHeight) || editCanvas.height;
    const w = bw * previewZoom;
    const h = bh * previewZoom;
    // Defeat the global `img, video, canvas { max-width: 100% }` rule
    // (assets/style.css). Without `maxWidth: none` the browser caps the
    // canvas's width at the wrap's content-box width but we still set
    // `height = bh * previewZoom`, which produces a vertical stretch
    // once the zoomed width tries to exceed the wrap. Same fix as the
    // organize canvas above. The `#edit-canvas-wrap` has `overflow:
    // auto` so the page scrolls horizontally instead, which is what
    // we actually want at zoom > 1.
    editCanvas.style.maxWidth = 'none';
    editOverlay.style.maxWidth = 'none';
    editCanvas.style.width = w + 'px';
    editCanvas.style.height = h + 'px';
    editOverlay.style.width = w + 'px';
    editOverlay.style.height = h + 'px';
  }
  requestAnimationFrame(() => reflowInlineTextLayer());
}

function initPdfSplitResizer() {
  const split = document.getElementById('pdf-workbench-split');
  const handle = document.getElementById('pdf-splitter');
  if (!split || !handle) return;

  try {
    const v = localStorage.getItem(PDF_SPLIT_WIDTH_STORAGE_KEY);
    if (v != null) {
      const n = parseFloat(v);
      if (!Number.isNaN(n)) split.style.setProperty('--pdf-preview-width-pct', String(Math.min(85, Math.max(22, n))));
    }
  } catch { /* ignore */ }

  let dragPointerId = null;
  // Detect mobile/landscape: in the stacked mobile layout the split runs
  // vertically (rows) instead of side-by-side, and we need to set a height
  // percentage rather than a width percentage.
  const isStacked = () => getComputedStyle(split).flexDirection === 'column';

  const setFromClient = (clientX, clientY) => {
    const rect = split.getBoundingClientRect();
    if (isStacked()) {
      if (rect.height < 40) return;
      const pct = ((clientY - rect.top) / rect.height) * 100;
      const clamped = Math.min(80, Math.max(20, pct));
      split.style.setProperty('--pdf-preview-height-pct', String(clamped));
    } else {
      if (rect.width < 40) return;
      const pct = ((clientX - rect.left) / rect.width) * 100;
      const clamped = Math.min(85, Math.max(22, pct));
      split.style.setProperty('--pdf-preview-width-pct', String(clamped));
    }
  };

  handle.style.touchAction = 'none';

  handle.addEventListener('pointerdown', e => {
    e.preventDefault();
    dragPointerId = e.pointerId;
    try { handle.setPointerCapture(dragPointerId); } catch { /* ignore */ }
    document.body.classList.add('pdf-splitter-dragging');
  });

  handle.addEventListener('pointermove', e => {
    if (dragPointerId === null || e.pointerId !== dragPointerId) return;
    setFromClient(e.clientX, e.clientY);
  });

  const endDrag = e => {
    if (dragPointerId === null) return;
    if (e && e.pointerId !== dragPointerId) return;
    try { handle.releasePointerCapture(dragPointerId); } catch { /* ignore */ }
    dragPointerId = null;
    document.body.classList.remove('pdf-splitter-dragging');
    try {
      const cs = getComputedStyle(split);
      const val = parseFloat(cs.getPropertyValue('--pdf-preview-width-pct'));
      if (!Number.isNaN(val)) localStorage.setItem(PDF_SPLIT_WIDTH_STORAGE_KEY, String(val));
    } catch { /* ignore */ }
  };
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
  handle.addEventListener('lostpointercapture', () => { dragPointerId = null; });

  handle.addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const cs = getComputedStyle(split);
    let cur = parseFloat(cs.getPropertyValue('--pdf-preview-width-pct'));
    if (Number.isNaN(cur)) cur = 50;
    cur += e.key === 'ArrowLeft' ? -2 : 2;
    const next = Math.min(85, Math.max(22, cur));
    split.style.setProperty('--pdf-preview-width-pct', String(next));
    try {
      localStorage.setItem(PDF_SPLIT_WIDTH_STORAGE_KEY, String(next));
    } catch { /* ignore */ }
  });
}

/** Refit preview when split width changes (e.g. drag splitter) */
function initPreviewResizeReflow() {
  const pane = document.getElementById('pdf-preview-pane');
  if (!pane || typeof ResizeObserver === 'undefined') return;
  let t;
  const ro = new ResizeObserver(() => {
    clearTimeout(t);
    t = setTimeout(() => {
      if (!pages.length) return;
      const tabId = window.location.hash.replace('#', '') || 'organize';
      if (tabId === 'edit' || tabId === 'redact') return;
      void showPreview(previewFocusIndex);
    }, 150);
  });
  ro.observe(pane);
}

/** Show / hide a full-cover spinner over the preview pane while an
 *  async render is running. Switching tabs (Organize ⇄ Edit) on a
 *  multi-page PDF or jumping to a different document used to leave the
 *  preview area blank for hundreds of milliseconds while pdf.js
 *  rasterized — long enough that users assumed the click did nothing
 *  and tapped again. We re-use the `.viewer-spinner-overlay` styles
 *  the file viewers already use so the look stays consistent.
 *
 *  Idempotent: repeated `show` calls don't stack overlays. The 80ms
 *  delay before showing avoids a visible flash on cache-hit renders
 *  that complete in a single frame. */
let pdfPreviewSpinnerEl = null;
let pdfPreviewSpinnerTimer = null;
function showPdfPreviewSpinner() {
  if (pdfPreviewSpinnerTimer) return;
  pdfPreviewSpinnerTimer = setTimeout(() => {
    pdfPreviewSpinnerTimer = null;
    const pane = document.getElementById('pdf-preview-pane');
    if (!pane || pdfPreviewSpinnerEl) return;
    const el = document.createElement('div');
    el.className = 'viewer-spinner-overlay';
    el.innerHTML = `
      <div class="viewer-spinner-inner">
        <div class="spinner spinner-lg"></div>
        <span>Loading…</span>
      </div>
    `;
    pane.appendChild(el);
    pdfPreviewSpinnerEl = el;
  }, 80);
}
function hidePdfPreviewSpinner() {
  if (pdfPreviewSpinnerTimer) { clearTimeout(pdfPreviewSpinnerTimer); pdfPreviewSpinnerTimer = null; }
  if (pdfPreviewSpinnerEl) { pdfPreviewSpinnerEl.remove(); pdfPreviewSpinnerEl = null; }
}

/** After hash / tool switch: show edit canvas or shared document preview */
async function updatePdfPreviewMode() {

  const layerOrg = document.getElementById('pdf-preview-layer-organize');
  const layerEdit = document.getElementById('pdf-preview-layer-edit');
  if (!layerOrg || !layerEdit) return;

  const tabId = window.location.hash.replace('#', '') || 'organize';
  const isEdit = tabId === 'edit' || tabId === 'redact';

  layerOrg.classList.toggle('hidden', isEdit);
  layerEdit.classList.toggle('hidden', !isEdit);

  const label = document.getElementById('pdf-preview-label');
  if (label) label.textContent = isEdit ? (tabId === 'redact' ? 'Redact preview' : 'Edit preview') : 'Document preview';

  if (!pages.length) {
    updatePreviewChrome(-1);
    return;
  }

  showPdfPreviewSpinner();
  try {
    const targetIdx = stablePreviewIndex();
    if (isEdit) {
      invalidatePreviewRenderCache();
      lastSidebarToolWasEdit = true;
      // refreshEditPreview is sync from this caller's perspective but
      // the actual canvas rasterisation runs on the next animation
      // frame — yield once so the spinner gets a paint cycle.
      refreshEditPreview(targetIdx);
      await new Promise(r => requestAnimationFrame(() => r()));
      return;
    }

    if (lastSidebarToolWasEdit) {
      lastSidebarToolWasEdit = false;
      await showPreview(targetIdx, { force: true });
      return;
    }

    await showPreview(targetIdx);
  } finally {
    hidePdfPreviewSpinner();
  }
}

/** After session data changes (upload, reorder, rotate, …) — refresh the visible preview */
async function updatePdfPreviewAfterSessionChange() {
  if (!pages.length) return;
  const tabId = window.location.hash.replace('#', '') || 'organize';
  if (tabId === 'edit' || tabId === 'redact') {
    refreshEditPreview(stablePreviewIndex());
    return;
  }
  await showPreview(stablePreviewIndex());
}

function stablePreviewIndex() {
  if (!pages.length) return -1;
  return Math.max(0, Math.min(pages.length - 1, previewFocusIndex || 0));
}

function updatePreviewChrome(pageIdx) {
  const prev = document.getElementById('pdf-preview-prev');
  const next = document.getElementById('pdf-preview-next');
  const label = document.getElementById('pdf-preview-page-label');
  if (!prev || !next || !label) return;
  if (!pages.length || pageIdx < 0) {
    prev.disabled = true;
    next.disabled = true;
    label.textContent = '— / —';
    return;
  }
  prev.disabled = pageIdx <= 0;
  next.disabled = pageIdx >= pages.length - 1;
  label.textContent = `${pageIdx + 1} / ${pages.length}`;
}

async function goPreviewRelative(delta) {
  if (!pages.length) return;
  const tabId = window.location.hash.replace('#', '') || 'organize';
  // In the Edit tab, prev/next drive the edit canvas, not the organize selection.
  if (tabId === 'edit' || tabId === 'redact') {
    const current = editGetPage();
    const next = editGoToPage(current + delta);
    updatePreviewChrome(next);
    return;
  }
  // Sign tab also has its own "current page" state for placements — the
  // shared chrome drives it the same way. signGoToPage() handles the
  // reflowed rendering + marker re-overlay itself.
  if (tabId === 'sign') {
    const current = signGetPage();
    const next = await signGoToPage(current + delta);
    updatePreviewChrome(next);
    return;
  }
  let idx = previewFocusIndex + delta;
  idx = Math.max(0, Math.min(pages.length - 1, idx));
  pages.forEach(p => { p.selected = false; });
  selectedPages.clear();
  pages[idx].selected = true;
  selectedPages.add(pages[idx].id);
  lastClickedIndex = idx;
  syncThumbGridSelection();
  await showPreview(idx, { force: true });
}

/** Update selection rings without rebuilding thumbnails (avoids right pane “flash”) */
function syncThumbGridSelection() {
  const grid = document.getElementById('pdf-thumb-grid');
  if (!grid) return;
  grid.querySelectorAll('.page-thumb').forEach((el, i) => {
    const p = pages[i];
    if (!p) return;
    el.classList.toggle('selected', !!p.selected);
  });
}

function initPdfSession() {
  const dropEmpty = document.getElementById('pdf-drop-empty');
  if (!dropEmpty) return;

  createDropzone(dropEmpty, {
    accept: ['.pdf'],
    acceptLabel: 'PDF',
    multiple: true,
    viewerId: 'pdf',
    onFiles: files => void createNewDocumentFromFiles(files),
    message: 'Drag & drop PDFs here or <span class="dropzone-browse">browse</span> — opens in a new document tab'
  });

  const newDocBtn = document.getElementById('pdf-tab-new-doc');
  const newDocInput = document.getElementById('pdf-new-doc-input');
  newDocBtn?.addEventListener('click', () => {
    newDocInput?.click();
  });
  newDocInput?.addEventListener('change', () => {
    // Snapshot the FileList into an array *before* resetting the input —
    // clearing input.value empties the live FileList and would otherwise
    // race with the async ingestion below.
    const files = newDocInput.files ? [...newDocInput.files] : [];
    newDocInput.value = '';
    if (files.length) void createNewDocumentFromFiles(files);
  });

  document.getElementById('pdf-session-clear')?.addEventListener('click', () => {
    if (pdfDocuments.length === 0) return;
    void clearPdfSession();
  });
}

// ═══════════════════════════════════════════════════════════════════
// ORGANIZE TAB (Fully functional)
// ═══════════════════════════════════════════════════════════════════

function initOrganizeTab() {
  const container = document.getElementById('tab-organize');
  container.innerHTML = `
    <section class="pdf-organize-block">
      <div class="pdf-pane-label">Pages</div>
      <p class="text-xs text-secondary pdf-help-line">Drag to reorder · click to select · Shift+click range</p>
      <div class="pdf-thumb-strip-wrap">
        <div id="pdf-thumb-grid" class="thumbnail-grid pdf-thumb-grid-inner"></div>
      </div>
    </section>

    <section class="pdf-organize-block pdf-append-block">
      <div class="pdf-pane-label">Append PDF pages</div>
      <p class="text-xs text-secondary pdf-help-line">Add pages from another file to the <em>end</em> of this session — does not replace the open document.</p>
      <div id="pdf-drop-append" class="pdf-append-drop"></div>
    </section>

    <section class="pdf-organize-block pdf-organize-actions">
      <div class="pdf-pane-label">Organize</div>
      <div class="pdf-tool-toolbar">
        <div class="pdf-toolbar-group">
          <button type="button" class="btn btn-ghost btn-sm" id="pdf-select-all">Select all</button>
          <button type="button" class="btn btn-ghost btn-sm" id="pdf-deselect-all">Deselect all</button>
          <button type="button" class="btn btn-ghost btn-sm inline-icon-label" id="pdf-rotate-selected-cw" title="Rotate selected pages 90° clockwise">${icon('rotate-cw')} Rotate selected</button>
          <button type="button" class="btn btn-ghost btn-sm inline-icon-label" id="pdf-rotate-all-cw" title="Rotate all pages 90° clockwise">${icon('rotate-cw')} Rotate all</button>
          <button type="button" class="btn btn-danger btn-sm" id="pdf-delete-selected" title="Delete selected pages">Delete</button>
          <button type="button" class="btn btn-ghost btn-sm" id="pdf-duplicate" title="Duplicate selected">Duplicate</button>
        </div>
        <div class="pdf-toolbar-spacer"></div>
        <button type="button" class="btn btn-primary btn-sm" id="pdf-download-result">Download result</button>
      </div>

      <div class="pdf-split-inner">
        <h4 class="pdf-split-heading">Split / extract</h4>
        <div class="pdf-split-row">
          <input type="text" class="pdf-split-input" id="pdf-split-range" placeholder="e.g. 1-3, 5, 7-10" autocomplete="off">
          <button type="button" class="btn btn-secondary btn-sm" id="pdf-split-btn">Extract by range</button>
        </div>
        <p class="text-xs text-tertiary pdf-split-hint">Comma-separated page numbers or ranges (1-based)</p>
        <div class="pdf-split-row mt-2">
          <button type="button" class="btn btn-secondary btn-sm" id="pdf-extract-selected">Extract selected pages</button>
          <button type="button" class="btn btn-ghost btn-sm" id="pdf-split-each">Split into single pages (ZIP)</button>
        </div>
      </div>
    </section>

    <section class="pdf-organize-block">
      <div class="pdf-pane-label">PDF ↔ Images</div>
      <p class="text-xs text-secondary pdf-help-line">Export this document as an image ZIP, or drop images to build a new PDF.</p>
      <div class="pdf-split-row mb-2">
        <button type="button" class="btn btn-secondary btn-sm" id="pdf-export-images-png">Export pages → PNG ZIP</button>
        <button type="button" class="btn btn-secondary btn-sm" id="pdf-export-images-jpg">Export pages → JPG ZIP</button>
      </div>
      <div id="pdf-drop-images" class="pdf-append-drop"></div>
      <div class="flex gap-2 mt-2 flex-wrap" id="pdf-images-queue-bar" style="display:none;">
        <span class="text-sm text-secondary" id="pdf-images-queue-count">0 image(s) queued</span>
        <button type="button" class="btn btn-primary btn-sm" id="pdf-images-build">Build PDF from images</button>
        <button type="button" class="btn btn-ghost btn-sm" id="pdf-images-clear">Clear queue</button>
      </div>
    </section>
  `;

  createDropzone(document.getElementById('pdf-drop-append'), {
    accept: ['.pdf', '.png', '.jpg', '.jpeg', '.webp'],
    acceptLabel: 'PDF, PNG, JPG, WebP',
    multiple: true,
    onFiles: handleSessionAppend,
    message: 'Drop PDFs or images to append pages — or <span class="dropzone-browse">browse</span>',
    showPrivacy: true,
    pastePriority: 20,
  });

  bindPdfThumbGrid();

  // Event bindings
  document.getElementById('pdf-select-all').addEventListener('click', () => {
    pages.forEach(p => { p.selected = true; selectedPages.add(p.id); });
    renderThumbnails();
    void updatePdfPreviewAfterSessionChange();
  });

  document.getElementById('pdf-deselect-all').addEventListener('click', () => {
    pages.forEach(p => p.selected = false);
    selectedPages.clear();
    renderThumbnails();
    void updatePdfPreviewAfterSessionChange();
  });

  document.getElementById('pdf-rotate-selected-cw').addEventListener('click', () => rotatePages('selected'));
  document.getElementById('pdf-rotate-all-cw').addEventListener('click', () => rotatePages('all'));

  document.getElementById('pdf-delete-selected').addEventListener('click', () => {
    if (selectedPages.size === 0) { showToast('Select pages to delete', 'info'); return; }
    const count = selectedPages.size;
    pages = pages.filter(p => !selectedPages.has(p.id));
    selectedPages.clear();
    renderThumbnails();
    syncPdfSessionUI();
    persistPdfSession();
    showToast(`Deleted ${count} page(s)`, 'success');
    void updatePdfPreviewAfterSessionChange();
  });

  document.getElementById('pdf-duplicate').addEventListener('click', () => {
    if (selectedPages.size === 0) { showToast('Select pages to duplicate', 'info'); return; }
    const dupes = [];
    pages.forEach(p => {
      if (selectedPages.has(p.id)) {
        dupes.push({ ...p, id: uid(), selected: false });
      }
    });
    // Insert duplicates after the last selected page
    const lastIdx = pages.reduce((acc, p, i) => selectedPages.has(p.id) ? i : acc, -1);
    pages.splice(lastIdx + 1, 0, ...dupes);
    selectedPages.clear();
    pages.forEach(p => p.selected = false);
    renderThumbnails();
    persistPdfSession();
    showToast(`Duplicated ${dupes.length} page(s)`, 'success');
    void updatePdfPreviewAfterSessionChange();
  });

  document.getElementById('pdf-download-result').addEventListener('click', downloadResult);

  document.getElementById('pdf-split-btn').addEventListener('click', splitPages);
  document.getElementById('pdf-extract-selected').addEventListener('click', extractSelectedPages);
  document.getElementById('pdf-split-each').addEventListener('click', splitIntoSinglePagesZip);

  document.getElementById('pdf-export-images-png').addEventListener('click', () => exportPagesAsImagesZip('png'));
  document.getElementById('pdf-export-images-jpg').addEventListener('click', () => exportPagesAsImagesZip('jpg'));

  initImagesToPdfDropzone();
}

function rotatePages(scope) {
  const targets = scope === 'all'
    ? pages
    : pages.filter((page) => selectedPages.has(page.id));
  if (!targets.length) {
    showToast('Select pages to rotate', 'info');
    return;
  }
  targets.forEach((page) => {
    page.rotation = (page.rotation + 90) % 360;
  });
  renderThumbnails();
  persistPdfSession();
  showToast(`Rotated ${targets.length} page(s)`, 'success');
  void updatePdfPreviewAfterSessionChange();
}

/** Extract selected pages to a downloadable PDF (T1-3). */
async function extractSelectedPages() {
  if (pages.length === 0) { showToast('No pages loaded', 'info'); return; }
  const selected = pages.map((p, i) => p.selected ? i : -1).filter(i => i >= 0);
  if (!selected.length) { showToast('Select at least one page (click to select)', 'info'); return; }
  try {
    showToast(`Extracting ${selected.length} page(s)…`, 'info');
    const outPdf = await PDFLib.PDFDocument.create();
    const srcCache = new Map();
    for (const idx of selected) {
      const page = pages[idx];
      let src = srcCache.get(page.pdfDocIndex);
      if (!src) {
        src = await PDFLib.PDFDocument.load(pdfDocs[page.pdfDocIndex].bytes, { ignoreEncryption: true });
        srcCache.set(page.pdfDocIndex, src);
      }
      const [copied] = await outPdf.copyPages(src, [page.pageIndex]);
      if (page.rotation) copied.setRotation(PDFLib.degrees(page.rotation));
      outPdf.addPage(copied);
    }
    const bytes = await outPdf.save();
    downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'extracted-selection.pdf');
    showToast(`Extracted ${selected.length} page(s)`, 'success');
  } catch (e) {
    showToast('Extract failed: ' + e.message, 'error');
  }
}

/** Split current session into one PDF per page, ZIP them. */
async function splitIntoSinglePagesZip() {
  if (pages.length === 0) { showToast('No pages loaded', 'info'); return; }
  try {
    showToast('Splitting…', 'info');
    await loadScript('https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js');
    const zip = new JSZip();
    const srcCache = new Map();
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      let src = srcCache.get(page.pdfDocIndex);
      if (!src) {
        src = await PDFLib.PDFDocument.load(pdfDocs[page.pdfDocIndex].bytes, { ignoreEncryption: true });
        srcCache.set(page.pdfDocIndex, src);
      }
      const outPdf = await PDFLib.PDFDocument.create();
      const [copied] = await outPdf.copyPages(src, [page.pageIndex]);
      if (page.rotation) copied.setRotation(PDFLib.degrees(page.rotation));
      outPdf.addPage(copied);
      const bytes = await outPdf.save();
      zip.file(`page-${String(i + 1).padStart(3, '0')}.pdf`, bytes);
    }
    const blob = await zip.generateAsync({ type: 'blob' });
    downloadBlob(blob, 'split-pages.zip');
    showToast(`Split into ${pages.length} file(s)`, 'success');
  } catch (e) {
    showToast('Split failed: ' + e.message, 'error');
  }
}

/** Export each page as PNG or JPG into a ZIP (T2-8). */
async function exportPagesAsImagesZip(format /* 'png'|'jpg' */) {
  if (pages.length === 0) { showToast('No pages loaded', 'info'); return; }
  try {
    showToast(`Rendering pages as ${format.toUpperCase()}…`, 'info');
    await loadScript('https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js');
    const zip = new JSZip();
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      const pdf = await getPdfJsDocument(page.pdfDocIndex);
      const pdfPage = await pdf.getPage(page.pageIndex + 1);
      const rot = normalizeRotation(page.rotation);
      const viewport = pdfPage.getViewport({ scale: 2, rotation: rot });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      const mime = format === 'png' ? 'image/png' : 'image/jpeg';
      const blob = await new Promise(r => canvas.toBlob(r, mime, format === 'png' ? undefined : 0.88));
      const name = `page-${String(i + 1).padStart(3, '0')}.${format}`;
      zip.file(name, new Uint8Array(await blob.arrayBuffer()));
    }
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    downloadBlob(zipBlob, `pages-${format}.zip`);
    showToast(`Exported ${pages.length} image(s)`, 'success');
  } catch (e) {
    showToast('Export failed: ' + e.message, 'error');
  }
}

/** Queue state for "images → PDF" builder. */
const imagesToPdfQueue = [];

function initImagesToPdfDropzone() {
  const dz = document.getElementById('pdf-drop-images');
  if (!dz || dz.dataset.bound === '1') return;
  dz.dataset.bound = '1';
  createDropzone(dz, {
    accept: ['.png', '.jpg', '.jpeg', '.webp'],
    acceptLabel: 'PNG, JPG, WebP',
    multiple: true,
    onFiles: files => {
      imagesToPdfQueue.push(...files);
      updateImagesQueueBar();
      showToast(`${files.length} image(s) added`, 'success');
    },
    message: 'Drop images (PNG/JPG) to build a new PDF — or <span class="dropzone-browse">browse</span>'
  });

  document.getElementById('pdf-images-clear')?.addEventListener('click', () => {
    imagesToPdfQueue.length = 0;
    updateImagesQueueBar();
  });
  document.getElementById('pdf-images-build')?.addEventListener('click', buildPdfFromImageQueue);
  updateImagesQueueBar();
}

function updateImagesQueueBar() {
  const bar = document.getElementById('pdf-images-queue-bar');
  const count = document.getElementById('pdf-images-queue-count');
  if (!bar) return;
  bar.style.display = imagesToPdfQueue.length ? '' : 'none';
  if (count) count.textContent = `${imagesToPdfQueue.length} image(s) queued`;
}

async function buildPdfFromImageQueue() {
  if (!imagesToPdfQueue.length) { showToast('Add images first', 'info'); return; }
  try {
    showToast('Building PDF…', 'info');
    const pdfBytes = await imagesToPdfBytes(imagesToPdfQueue);
    downloadBlob(new Blob([pdfBytes], { type: 'application/pdf' }), 'images-to-pdf.pdf');
    showToast(`PDF built from ${imagesToPdfQueue.length} image(s)`, 'success');
    imagesToPdfQueue.length = 0;
    updateImagesQueueBar();
  } catch (e) {
    showToast('Build failed: ' + e.message, 'error');
  }
}

async function imagesToPdfBytes(files) {
  const outPdf = await PDFLib.PDFDocument.create();
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let img;
    try {
      if (/\.(jpe?g)$/i.test(file.name)) {
        img = await outPdf.embedJpg(bytes);
      } else {
        img = await outPdf.embedPng(bytes);
      }
    } catch {
      // WebP and uncommon clipboard encodings go through the browser decoder.
      const url = URL.createObjectURL(file);
      try {
        const el = await new Promise((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = reject;
          im.src = url;
        });
        const canvas = document.createElement('canvas');
        canvas.width = el.naturalWidth;
        canvas.height = el.naturalHeight;
        canvas.getContext('2d').drawImage(el, 0, 0);
        const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.92));
        img = await outPdf.embedJpg(new Uint8Array(await blob.arrayBuffer()));
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    const page = outPdf.addPage([img.width, img.height]);
    page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
  }
  return outPdf.save();
}

function isImageFile(file) {
  return /^image\//i.test(file.type) || /\.(?:png|jpe?g|webp)$/i.test(file.name);
}

async function handleSessionAppend(files) {
  for (const file of files) {
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
      await ingestPdfFiles([file]);
      continue;
    }
    if (!isImageFile(file)) continue;
    try {
      showToast(`Converting ${file.name} to PDF page…`, 'info');
      const bytes = await imagesToPdfBytes([file]);
      const name = `${file.name.replace(/\.[^.]+$/, '') || 'image'}.pdf`;
      await ingestPdfFiles([new File([bytes], name, { type: 'application/pdf' })]);
    } catch (error) {
      showToast(`Failed to append ${file.name}: ${error.message}`, 'error');
    }
  }
  if (pages.length) showToast(`${pages.length} page(s) in session`, 'success');
}

/** Append pages from uploaded file(s) to the current session */
async function ingestPdfFiles(files) {
  const LOAD_TIMEOUT_MS = 20000;
  for (const file of files) {
    let addedDocIndex = -1;
    let loadingTask = null;
    let timeoutId = null;
    try {
      showToast(`Loading ${file.name}…`, 'info');
      const arrayBuf = await readFileAsArrayBuffer(file);
      const bytes = new Uint8Array(arrayBuf);
      pdfDocs.push({ name: file.name, bytes });
      addedDocIndex = pdfDocs.length - 1;

      loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
      const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error(`load timed out after ${LOAD_TIMEOUT_MS / 1000}s (file may be malformed)`)),
          LOAD_TIMEOUT_MS
        );
      });
      const pdf = await Promise.race([loadingTask.promise, timeoutPromise]);
      clearTimeout(timeoutId);
      timeoutId = null;

      for (let i = 0; i < pdf.numPages; i++) {
        const page = await pdf.getPage(i + 1);
        const scale = 150 / page.getViewport({ scale: 1 }).width;
        const viewport = page.getViewport({ scale });

        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport }).promise;

        pages.push({
          id: uid(),
          pdfDocIndex: pdfDocs.length - 1,
          pageIndex: i,
          rotation: 0,
          selected: false,
          thumbDataUrl: canvas.toDataURL('image/jpeg', 0.7),
          sourceName: file.name
        });
      }

      pdf.destroy();
    } catch (e) {
      if (timeoutId) clearTimeout(timeoutId);
      if (loadingTask) {
        try { loadingTask.destroy(); } catch { /* ignore */ }
      }
      // Roll back the pdfDocs entry so we don't leave a ghost doc with 0 pages.
      if (addedDocIndex === pdfDocs.length - 1 && addedDocIndex >= 0) {
        const orphanPages = pages.some(p => p.pdfDocIndex === addedDocIndex);
        if (!orphanPages) pdfDocs.pop();
      }
      showToast(`Failed to load ${file.name}: ${e.message}`, 'error');
    }
  }

  renderThumbnails();
  pdfWorkbenchView = 'document';
  syncPdfSessionUI();
  persistPdfSession();
  emitPdfSessionChanged();
  void updatePdfPreviewAfterSessionChange();
}

let lastClickedIndex = -1;

/** Thumbnail grid interactions (bound once — innerHTML is replaced by renderThumbnails only) */
function bindPdfThumbGrid() {
  const grid = document.getElementById('pdf-thumb-grid');
  if (!grid || grid.dataset.bound === '1') return;
  grid.dataset.bound = '1';

  let dragIdx = null;

  grid.addEventListener('click', (e) => {
    const thumb = e.target.closest('.page-thumb');
    if (!thumb) return;
    const idx = parseInt(thumb.dataset.index, 10);
    const page = pages[idx];
    if (!page) return;

    if (e.shiftKey && lastClickedIndex >= 0) {
      const start = Math.min(lastClickedIndex, idx);
      const end = Math.max(lastClickedIndex, idx);
      for (let i = start; i <= end; i++) {
        pages[i].selected = true;
        selectedPages.add(pages[i].id);
      }
    } else if (e.ctrlKey || e.metaKey) {
      page.selected = !page.selected;
      page.selected ? selectedPages.add(page.id) : selectedPages.delete(page.id);
    } else {
      pages.forEach(p => { p.selected = false; });
      selectedPages.clear();
      page.selected = true;
      selectedPages.add(page.id);
    }
    lastClickedIndex = idx;

    syncThumbGridSelection();

    void showPreview(idx);
  });

  grid.addEventListener('dragstart', (e) => {
    const thumb = e.target.closest('.page-thumb');
    if (!thumb) return;
    dragIdx = parseInt(thumb.dataset.index, 10);
    thumb.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  });

  grid.addEventListener('dragover', (e) => {
    e.preventDefault();
    const thumb = e.target.closest('.page-thumb');
    if (thumb) {
      grid.querySelectorAll('.page-thumb').forEach(el => el.classList.remove('drag-over'));
      thumb.classList.add('drag-over');
    }
  });

  grid.addEventListener('dragleave', (e) => {
    const thumb = e.target.closest('.page-thumb');
    if (thumb) thumb.classList.remove('drag-over');
  });

  grid.addEventListener('drop', (e) => {
    e.preventDefault();
    const thumb = e.target.closest('.page-thumb');
    if (!thumb || dragIdx === null) return;
    const dropIdx = parseInt(thumb.dataset.index, 10);
    if (dragIdx === dropIdx) return;

    const [moved] = pages.splice(dragIdx, 1);
    pages.splice(dropIdx, 0, moved);
    dragIdx = null;
    renderThumbnails();
    persistPdfSession();
    showToast('Page reordered', 'success');
    void updatePdfPreviewAfterSessionChange();
  });

  grid.addEventListener('dragend', () => {
    grid.querySelectorAll('.page-thumb').forEach(el => {
      el.classList.remove('dragging', 'drag-over');
    });
    dragIdx = null;
  });

  // ── Touch drag-and-drop ─────────────────────────────────────────
  // The HTML5 `dragstart`/`drop` handlers above don't fire on touch
  // (iOS Safari never fires them; mobile Chrome only with hacks). So
  // we run a parallel long-press-to-drag implementation for fingers.
  //
  // Flow:
  //   1. Touch a thumb and hold for ~350ms without moving much →
  //      enter drag mode (haptic feedback if available, lift the
  //      thumb visually with the same `.dragging` class).
  //   2. While dragging: each touchmove looks up the thumb under the
  //      finger via `elementFromPoint` and toggles `.drag-over` so
  //      the user sees the drop target.
  //   3. On touchend: same reorder logic the desktop drop handler
  //      uses, then refresh and persist.
  //   4. If the user moves significantly before the long-press fires,
  //      we abort and let the normal scroll / click behaviour run.
  const LONG_PRESS_MS = 350;
  const MOVE_TOLERANCE_PX = 10; // movement before long-press fires aborts drag
  let touchTimer = null;
  let touchDragIdx = null;
  let touchStart = null; // { x, y, thumb }

  const cancelTouchTimer = () => {
    if (touchTimer) { clearTimeout(touchTimer); touchTimer = null; }
  };
  const clearTouchDragVisuals = () => {
    grid.querySelectorAll('.page-thumb').forEach(el => {
      el.classList.remove('dragging', 'drag-over');
    });
  };

  grid.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { cancelTouchTimer(); return; }
    const t = e.touches[0];
    const thumb = t.target.closest?.('.page-thumb');
    if (!thumb) return;
    touchStart = { x: t.clientX, y: t.clientY, thumb };
    touchDragIdx = null;
    cancelTouchTimer();
    touchTimer = setTimeout(() => {
      touchTimer = null;
      touchDragIdx = parseInt(thumb.dataset.index, 10);
      thumb.classList.add('dragging');
      // Best-effort haptic so users know drag mode is engaged.
      // `navigator.vibrate` is a no-op on iOS but supported on Android.
      try { navigator.vibrate?.(15); } catch { /* ignore */ }
    }, LONG_PRESS_MS);
  }, { passive: true });

  grid.addEventListener('touchmove', (e) => {
    if (!touchStart) return;
    const t = e.touches[0];

    // Long-press has not fired yet — if the finger moved more than the
    // tolerance, treat this as a scroll / scroll-cancel and abort.
    if (touchDragIdx == null) {
      const dx = t.clientX - touchStart.x;
      const dy = t.clientY - touchStart.y;
      if (Math.hypot(dx, dy) > MOVE_TOLERANCE_PX) {
        cancelTouchTimer();
        touchStart = null;
      }
      return;
    }

    // Drag is active — block page scroll while the finger moves.
    e.preventDefault();
    const target = document.elementFromPoint(t.clientX, t.clientY);
    const thumbUnder = target?.closest?.('.page-thumb');
    grid.querySelectorAll('.page-thumb.drag-over').forEach(el => {
      if (el !== thumbUnder) el.classList.remove('drag-over');
    });
    if (thumbUnder && thumbUnder !== touchStart.thumb) {
      thumbUnder.classList.add('drag-over');
    }
  }, { passive: false });

  const onTouchEnd = (e) => {
    cancelTouchTimer();
    if (touchDragIdx == null) {
      touchStart = null;
      return;
    }
    // Find the drop target — touchend has no `touches` for the lifted
    // finger, so use the last `changedTouches` entry instead.
    const t = e.changedTouches?.[0];
    let dropIdx = null;
    if (t) {
      const target = document.elementFromPoint(t.clientX, t.clientY);
      const thumbUnder = target?.closest?.('.page-thumb');
      if (thumbUnder) dropIdx = parseInt(thumbUnder.dataset.index, 10);
    }
    const fromIdx = touchDragIdx;
    touchDragIdx = null;
    touchStart = null;
    clearTouchDragVisuals();

    if (dropIdx != null && dropIdx !== fromIdx && Number.isFinite(dropIdx)) {
      const [moved] = pages.splice(fromIdx, 1);
      pages.splice(dropIdx, 0, moved);
      renderThumbnails();
      persistPdfSession();
      showToast('Page reordered', 'success');
      void updatePdfPreviewAfterSessionChange();
    }
  };
  grid.addEventListener('touchend', onTouchEnd);
  grid.addEventListener('touchcancel', () => {
    cancelTouchTimer();
    touchDragIdx = null;
    touchStart = null;
    clearTouchDragVisuals();
  });
}

function renderThumbnails() {
  const grid = document.getElementById('pdf-thumb-grid');
  if (!grid) return;

  grid.innerHTML = pages.map((p, i) => `
    <div class="page-thumb ${p.selected ? 'selected' : ''}"
         data-id="${p.id}" data-index="${i}" draggable="true">
      <div class="page-check">✓</div>
      <canvas style="width:100px;max-height:140px;transform:rotate(${p.rotation}deg);"></canvas>
      <span class="page-num">${i + 1}</span>
    </div>
  `).join('');

  grid.querySelectorAll('.page-thumb').forEach((el, i) => {
    const canvas = el.querySelector('canvas');
    const ctx = canvas.getContext('2d');
    const img = new Image();
    img.onload = () => {
      canvas.width = img.width;
      canvas.height = img.height;
      ctx.drawImage(img, 0, 0);
    };
    img.src = pages[i].thumbDataUrl;
  });
}

async function showPreview(pageIdx, opts = {}) {
  const { force = false } = opts;
  const previewArea = document.getElementById('pdf-preview-area');
  const page = pages[pageIdx];
  if (!page || !previewArea) return;

  const key = previewRenderKey(pageIdx);
  const widthRounded = Math.round(previewArea.clientWidth || 0);
  if (
    !force &&
    key === lastPreviewRenderKey &&
    pageIdx === previewFocusIndex &&
    widthRounded === lastPreviewContainerWidth
  ) {
    updatePreviewChrome(pageIdx);
    return;
  }

  previewFocusIndex = pageIdx;

  const pdf = await getPdfJsDocument(page.pdfDocIndex);
  const pdfPage = await pdf.getPage(page.pageIndex + 1);

  const baseMaxW = Math.min(720, Math.max(280, previewArea.clientWidth || 480));
  // Render at `baseMaxW * previewZoom` pixels so a 2× zoom produces
  // twice the bitmap density — PDF is vector, re-rasterizing at the
  // current zoom keeps strokes and text razor-sharp.
  const renderZoom = Math.max(1, previewZoom); // no point rendering smaller than 1×
  const targetW = baseMaxW * renderZoom;
  const viewport = getViewportForSessionPage(pdfPage, targetW, page.rotation);

  // Page width / height in PDF points (= 1/72"), needed by tools that
  // accept point-sized inputs (e.g. signature width "140 pt") so they
  // can convert points → on-screen pixels at the current zoom.
  // `pdfPage.getViewport({scale:1})` returns the unscaled viewport in
  // points, but already accounting for rotation, which is exactly what
  // we need since the rendered canvas is in the same rotated frame.
  const baseViewport = pdfPage.getViewport({ scale: 1, rotation: normalizeRotation(page.rotation) });

  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  canvas.style.borderRadius = 'var(--radius-sm)';
  const ctx = canvas.getContext('2d');
  await pdfPage.render({ canvasContext: ctx, viewport }).promise;

  previewArea.innerHTML = '';
  previewArea.appendChild(canvas);

  const info = document.createElement('div');
  info.className = 'text-xs text-secondary mt-2';
  info.textContent = `From: ${page.sourceName} · Session rotation: ${page.rotation}°`;
  previewArea.appendChild(info);

  // Baseline CSS width == the width at zoom 1×. `applyPreviewZoom`
  // then multiplies by `previewZoom` to set the on-screen canvas size,
  // so the canvas always renders 1 CSS px : N device px sharp.
  canvas.dataset.baseWidth = String(baseMaxW);
  canvas.dataset.baseHeight = String(baseMaxW * (viewport.height / viewport.width));
  canvas.dataset.renderedZoom = String(renderZoom);
  // Page geometry in PDF points — sign tab + future tools read these.
  canvas.dataset.pageWidthPts = String(baseViewport.width);
  canvas.dataset.pageHeightPts = String(baseViewport.height);
  canvas.dataset.pageIdx = String(pageIdx);
  applyPreviewZoom();

  updatePreviewChrome(pageIdx);

  lastPreviewRenderKey = key;
  lastPreviewContainerWidth = widthRounded;

  // Let the sign tab (if active) re-overlay its placement markers on
  // top of the freshly rendered canvas. They live as `<img>` children
  // of `pdf-preview-area` so the `innerHTML = ''` above wipes them and
  // they have to be re-created every render.
  try { signOnPreviewRendered(pageIdx); } catch { /* ignore */ }
}

async function downloadResult() {
  if (pages.length === 0) {
    showToast('No pages to save', 'error');
    return;
  }

  try {
    showToast('Building PDF…', 'info');
    const outPdf = await PDFLib.PDFDocument.create();

    for (const page of pages) {
      const srcBytes = pdfDocs[page.pdfDocIndex].bytes;
      const srcPdf = await PDFLib.PDFDocument.load(srcBytes);
      const [copiedPage] = await outPdf.copyPages(srcPdf, [page.pageIndex]);
      
      if (page.rotation) {
        copiedPage.setRotation(PDFLib.degrees(page.rotation));
      }
      
      outPdf.addPage(copiedPage);
    }

    const resultBytes = await outPdf.save();
    const blob = new Blob([resultBytes], { type: 'application/pdf' });
    downloadBlob(blob, 'output.pdf');
    showToast(`PDF saved (${formatFileSize(blob.size)})`, 'success');
  } catch (e) {
    showToast(`Failed to create PDF: ${e.message}`, 'error');
  }
}

async function splitPages() {
  const rangeInput = document.getElementById('pdf-split-range').value.trim();
  if (!rangeInput) {
    showToast('Enter page ranges (e.g. 1-3, 5, 7-10)', 'error');
    return;
  }

  // Parse ranges
  const indices = new Set();
  const parts = rangeInput.split(',');
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.includes('-')) {
      const [start, end] = trimmed.split('-').map(n => parseInt(n.trim()));
      if (!isNaN(start) && !isNaN(end)) {
        for (let i = start; i <= end; i++) indices.add(i - 1); // 0-indexed
      }
    } else {
      const n = parseInt(trimmed);
      if (!isNaN(n)) indices.add(n - 1);
    }
  }

  if (indices.size === 0) {
    showToast('No valid page numbers found', 'error');
    return;
  }

  // Filter pages that are within range
  const validIndices = [...indices].filter(i => i >= 0 && i < pages.length).sort((a, b) => a - b);

  try {
    const outPdf = await PDFLib.PDFDocument.create();
    
    for (const idx of validIndices) {
      const page = pages[idx];
      const srcBytes = pdfDocs[page.pdfDocIndex].bytes;
      const srcPdf = await PDFLib.PDFDocument.load(srcBytes);
      const [copiedPage] = await outPdf.copyPages(srcPdf, [page.pageIndex]);
      if (page.rotation) copiedPage.setRotation(PDFLib.degrees(page.rotation));
      outPdf.addPage(copiedPage);
    }

    const resultBytes = await outPdf.save();
    const blob = new Blob([resultBytes], { type: 'application/pdf' });
    downloadBlob(blob, 'extracted-pages.pdf');
    showToast(`Extracted ${validIndices.length} page(s)`, 'success');
  } catch (e) {
    showToast(`Split failed: ${e.message}`, 'error');
  }
}


// ═══════════════════════════════════════════════════════════════════
// OTHER TABS (UI present)
// ═══════════════════════════════════════════════════════════════════

/** Full annotation suite — modes: text, textbox, highlight, underline, strikethrough,
 *  rect, ellipse, line, arrow, draw, stamp, stickyNote, link. Saved to flattened PDF via pdf-lib. */
function initEditTab() {
  const c = document.getElementById('tab-edit');
  c.innerHTML = `
    <section class="edit-save-bar" id="edit-save-bar">
      <button class="btn btn-primary edit-save-btn" id="edit-apply-download" title="Save your modifications and annotations into a new PDF file">
        <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
          <polyline points="17 21 17 13 7 13 7 21"/>
          <polyline points="7 3 7 8 15 8"/>
        </svg>
        <span>Save Modified PDF</span>
      </button>
    </section>

    <section class="edit-section" id="edit-modify-section">
      <header class="edit-section-header">
        <div class="edit-section-title-row">
          <h3 class="edit-section-title">${icon('pencil')} Modify Content</h3>
          <span class="edit-section-help-wrap">
            <button type="button" class="edit-section-help-btn" aria-label="How to use Modify Content">?</button>
            <div class="edit-section-tip" role="tooltip">
              <p><strong>On — double-click any text in the preview.</strong> Press <kbd>Enter</kbd> to commit, <kbd>Esc</kbd> to cancel.</p>
              <p><em>Tips:</em> click a span to select &amp; show the format toolbar; drag to move; double-click to edit.</p>
              <p>The <strong>Split</strong> button inside the editor splits a fragment at the current text selection. Hold <kbd>Ctrl</kbd>+<kbd>Enter</kbd> inside a multi-line group editor to commit. Group edits do not reflow text.</p>
              <p>Use <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> to undo and redo.</p>
            </div>
          </span>
        </div>
        <p class="edit-section-sub">Change text that already exists in the PDF.</p>
      </header>
      <div id="edit-modify-body" class="edit-section-body">
        <div class="flex items-center gap-3 mb-2 flex-wrap">
          <label class="checkbox" style="margin:0;">
            <input type="checkbox" id="edit-text-mode-toggle">
            <span>Enable click-to-edit</span>
          </label>
          <label class="checkbox" style="margin:0;" title="Show an outline around every detected text item so you can verify alignment.">
            <input type="checkbox" id="edit-text-show-boxes">
            <span>Show all boxes</span>
          </label>
          <div style="flex:1;"></div>
          <button class="btn btn-ghost btn-sm" id="edit-text-undo" disabled title="Undo (Ctrl+Z)">↶ Undo</button>
          <button class="btn btn-ghost btn-sm" id="edit-text-redo" disabled title="Redo (Ctrl+Shift+Z)">↷ Redo</button>
        </div>
        <p class="text-xs text-tertiary" id="edit-text-status">Off. Toggle on, then double-click any text in the preview.</p>
      </div>
    </section>

    <section class="edit-section" id="edit-add-section">
      <header class="edit-section-header">
        <div class="edit-section-title-row">
          <h3 class="edit-section-title">${icon('plus')} Add Content</h3>
          <span class="edit-section-help-wrap">
            <button type="button" class="edit-section-help-btn" aria-label="How to use Add Content">?</button>
            <div class="edit-section-tip" role="tooltip">
              <p>Pick a tool below (text, shape, highlight, draw, stamp, sticky note, link), tweak its options in the bar that appears, then click or drag on the page to place it.</p>
              <p>Existing PDF text is not modified — content is overlaid as a new annotation layer.</p>
            </div>
          </span>
        </div>
        <p class="edit-section-sub">Overlay new text, shapes, highlights, drawings, stamps and links.</p>
      </header>
      <div id="edit-add-body" class="edit-section-body">
    <div class="flex gap-2 mb-3 flex-wrap">
      <button class="btn btn-secondary btn-sm" id="edit-select-mode" title="Select and move placed objects">${icon('mouse-pointer-2')} Select</button>
      <button class="btn btn-primary btn-sm active" data-mode="text" title="Add text">${icon('type')} Text</button>
      <button class="btn btn-secondary btn-sm" data-mode="image" title="Add image">${icon('image')} Image</button>
      <button class="btn btn-secondary btn-sm" data-mode="textbox" title="Box (rectangle frame)">${icon('square')} Box</button>
      <button class="btn btn-secondary btn-sm" data-mode="highlight" title="Highlight">${icon('highlighter')} Highlight</button>
      <button class="btn btn-secondary btn-sm" data-mode="underline" title="Underline">U̲ Underline</button>
      <button class="btn btn-secondary btn-sm" data-mode="strikethrough" title="Strikethrough">S̶ Strike</button>
      <button class="btn btn-secondary btn-sm" data-mode="rect" title="Rectangle">${icon('square')} Rect</button>
      <button class="btn btn-secondary btn-sm" data-mode="ellipse" title="Ellipse">${icon('circle')} Ellipse</button>
      <button class="btn btn-secondary btn-sm" data-mode="line" title="Line">${icon('minus')} Line</button>
      <button class="btn btn-secondary btn-sm" data-mode="arrow" title="Arrow">${icon('arrow-right')} Arrow</button>
      <button class="btn btn-secondary btn-sm" data-mode="draw" title="Freehand">${icon('pencil')} Draw</button>
      <button class="btn btn-secondary btn-sm" data-mode="stamp" title="Stamp">${icon('stamp')} Stamp</button>
      <button class="btn btn-secondary btn-sm" data-mode="stickyNote" title="Sticky note">${icon('sticky-note')} Note</button>
      <button class="btn btn-secondary btn-sm" data-mode="link" title="Add hyperlink">${icon('link')} Link</button>
    </div>

    <div id="edit-text-opts" class="edit-opts-panel">
      <div class="flex items-center gap-3 mb-3 flex-wrap" style="padding:var(--sp-3);background:var(--bg);border-radius:var(--radius);border:1px solid var(--border-light);">
        <input type="text" id="edit-text-input" placeholder="Type text, then click on the page…" style="flex:1;min-width:200px;">
        <input type="number" id="edit-font-size" value="14" min="6" max="72" style="width:70px;" title="Font size">
        <input type="color" id="edit-text-color" value="#1E1E1E" title="Text color" style="width:40px;height:32px;padding:2px;border:1px solid var(--border-color);border-radius:4px;">
        <select id="edit-font-family" style="width:130px;">
          <option value="Helvetica">Helvetica</option>
          <option value="Courier">Courier</option>
          <option value="Times-Roman">Times Roman</option>
        </select>
      </div>
    </div>


    <div id="edit-image-opts" class="hidden edit-opts-panel">
      <div class="flex items-center gap-3 mb-3 flex-wrap" style="padding:var(--sp-3);background:var(--bg);border-radius:var(--radius);border:1px solid var(--border-light);">
        <button class="btn btn-secondary btn-sm" type="button" id="edit-image-pick">${icon('folder-open')} Choose image</button>
        <input type="file" id="edit-image-file" class="sr-only" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/svg+xml,image/*" tabindex="-1" aria-hidden="true">
        <span class="text-sm text-secondary" id="edit-image-status">Choose an image, then click on the page.</span>
        <span class="text-sm text-secondary">Width:</span>
        <input type="number" id="edit-image-width" value="180" min="8" max="3000" step="1" style="width:90px;" title="Initial image width in canvas pixels">
        <span class="text-sm text-secondary">Opacity:</span>
        <input type="range" id="edit-image-opacity" min="5" max="100" value="100" style="width:100px;">
      </div>
    </div>


    <div id="edit-highlight-opts" class="hidden edit-opts-panel">
      <div class="flex items-center gap-3 mb-3" style="padding:var(--sp-3);background:var(--bg);border-radius:var(--radius);border:1px solid var(--border-light);">
        <span class="text-sm text-secondary">Color:</span>
        <input type="color" id="edit-hl-color" value="#FFFF00" style="width:40px;height:32px;padding:2px;border:1px solid var(--border-color);border-radius:4px;">
        <span class="text-sm text-secondary">Opacity:</span>
        <input type="range" id="edit-hl-opacity" min="10" max="80" value="40" style="width:100px;">
      </div>
    </div>

    <div id="edit-underline-opts" class="hidden edit-opts-panel">
      <div class="flex items-center gap-3 mb-3" style="padding:var(--sp-3);background:var(--bg);border-radius:var(--radius);border:1px solid var(--border-light);">
        <span class="text-sm text-secondary">Drag across words to underline. Color:</span>
        <input type="color" id="edit-underline-color" value="#D32F2F" style="width:40px;height:32px;padding:2px;border:1px solid var(--border-color);border-radius:4px;">
      </div>
    </div>

    <div id="edit-strike-opts" class="hidden edit-opts-panel">
      <div class="flex items-center gap-3 mb-3" style="padding:var(--sp-3);background:var(--bg);border-radius:var(--radius);border:1px solid var(--border-light);">
        <span class="text-sm text-secondary">Drag across words to strike. Color:</span>
        <input type="color" id="edit-strike-color" value="#D32F2F" style="width:40px;height:32px;padding:2px;border:1px solid var(--border-color);border-radius:4px;">
      </div>
    </div>

    <div id="edit-shape-opts" class="hidden edit-opts-panel">
      <div class="flex items-center gap-3 mb-3 flex-wrap" style="padding:var(--sp-3);background:var(--bg);border-radius:var(--radius);border:1px solid var(--border-light);">
        <span class="text-sm text-secondary">Stroke:</span>
        <input type="color" id="edit-shape-stroke" value="#D32F2F" style="width:40px;height:32px;padding:2px;border:1px solid var(--border-color);border-radius:4px;">
        <span class="text-sm text-secondary">Fill:</span>
        <input type="color" id="edit-shape-fill" value="#D32F2F" style="width:40px;height:32px;padding:2px;border:1px solid var(--border-color);border-radius:4px;">
        <label class="checkbox" style="margin:0;"><input type="checkbox" id="edit-shape-fill-on"> Fill</label>
        <span class="text-sm text-secondary">Width:</span>
        <input type="range" id="edit-shape-width" min="1" max="10" value="2" style="width:100px;">
      </div>
    </div>

    <div id="edit-draw-opts" class="hidden edit-opts-panel">
      <div class="flex items-center gap-3 mb-3" style="padding:var(--sp-3);background:var(--bg);border-radius:var(--radius);border:1px solid var(--border-light);">
        <span class="text-sm text-secondary">Stroke color:</span>
        <input type="color" id="edit-draw-color" value="#D32F2F" style="width:40px;height:32px;padding:2px;border:1px solid var(--border-color);border-radius:4px;">
        <span class="text-sm text-secondary">Width:</span>
        <input type="range" id="edit-draw-width" min="1" max="10" value="2" style="width:100px;">
      </div>
    </div>

    <div id="edit-stamp-opts" class="hidden edit-opts-panel">
      <div class="flex items-center gap-3 mb-3 flex-wrap" style="padding:var(--sp-3);background:var(--bg);border-radius:var(--radius);border:1px solid var(--border-light);">
        <span class="text-sm text-secondary">Stamp:</span>
        <select id="edit-stamp-preset" style="width:170px;">
          <option value="APPROVED">APPROVED</option>
          <option value="CONFIDENTIAL">CONFIDENTIAL</option>
          <option value="DRAFT">DRAFT</option>
          <option value="REVIEWED">REVIEWED</option>
          <option value="VOID">VOID</option>
          <option value="PAID">PAID</option>
          <option value="FINAL">FINAL</option>
          <option value="URGENT">URGENT</option>
        </select>
        <span class="text-sm text-secondary">Click on page to place.</span>
      </div>
    </div>

    <div id="edit-note-opts" class="hidden edit-opts-panel">
      <div class="flex items-center gap-3 mb-3 flex-wrap" style="padding:var(--sp-3);background:var(--bg);border-radius:var(--radius);border:1px solid var(--border-light);">
        <input type="text" id="edit-note-text" placeholder="Sticky note text…" style="flex:1;min-width:200px;">
        <span class="text-sm text-secondary">Click on page to place.</span>
      </div>
    </div>

    <div id="edit-link-opts" class="hidden edit-opts-panel">
      <div class="flex items-center gap-3 mb-3 flex-wrap" style="padding:var(--sp-3);background:var(--bg);border-radius:var(--radius);border:1px solid var(--border-light);">
        <input type="url" id="edit-link-url" placeholder="https://example.com" style="flex:1;min-width:240px;">
        <span class="text-sm text-secondary">Drag a rectangle over target text/region.</span>
      </div>
    </div>

    <div id="edit-no-pdf" class="empty-state" style="padding:var(--sp-8);">
      <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="margin:0 auto var(--sp-3);opacity:0.3;"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
      <h3>PDF Editor</h3>
      <p class="text-secondary">Import a PDF using the drop zone above, then switch here to add annotations. The preview is on the left.</p>
    </div>

    <div id="edit-workspace" class="hidden">
      <div class="flex items-center gap-3 mb-3 flex-wrap">
        <span class="text-sm text-secondary">Page <strong id="edit-page-num">1</strong> of <span id="edit-page-count">1</span> (use the preview's ← / → or Ctrl+[ / Ctrl+]). With no tool selected (or after pressing <kbd>ESC</kbd>) you can drag placed annotations to reposition them, and <kbd>Delete</kbd> the selected one.</span>
        <div style="flex:1;"></div>
        <button class="btn btn-ghost btn-sm" id="edit-undo">Undo</button>
      </div>
    </div>
      </div>
    </section>

    <section class="edit-section" id="edit-find-section">
      <header class="edit-section-header">
        <div class="edit-section-title-row">
          <h3 class="edit-section-title">${icon('search')} Find &amp; Replace</h3>
          <span class="edit-section-help-wrap">
            <button type="button" class="edit-section-help-btn" aria-label="How to use Find &amp; Replace">?</button>
            <div class="edit-section-tip" role="tooltip">
              <p>Type the search term and the replacement, then click <strong>Find</strong> to preview matches or <strong>Replace all</strong> to apply.</p>
              <p>Optional flags: <strong>Case</strong> (case-sensitive), <strong>Whole word</strong> (skip partial matches inside larger words).</p>
              <p>Replacements are applied per text fragment — each visual line is treated independently.</p>
            </div>
          </span>
        </div>
        <p class="edit-section-sub">Search and replace text across the document.</p>
      </header>
      <div id="edit-find-body" class="edit-section-body pdf-find-replace pdf-find-replace--inline">
        <div class="row">
          <input type="text" id="edit-find-query" placeholder="Find…" autocomplete="off">
          <input type="text" id="edit-find-replace-with" placeholder="Replace with…" autocomplete="off">
        </div>
        <div class="row">
          <label class="checkbox text-xs" style="margin:0;">
            <input type="checkbox" id="edit-find-case"> <span>Case</span>
          </label>
          <label class="checkbox text-xs" style="margin:0;">
            <input type="checkbox" id="edit-find-word"> <span>Whole word</span>
          </label>
          <div style="flex:1;"></div>
          <button class="btn btn-ghost btn-sm" id="edit-find-find">Find</button>
          <button class="btn btn-ghost btn-sm" id="edit-find-replace-one" disabled>Replace</button>
          <button class="btn btn-primary btn-sm" id="edit-find-replace-all">Replace all</button>
        </div>
        <div class="results" id="edit-find-results" aria-live="polite"></div>
      </div>
    </section>
  `;

  let editMode = 'text';
  let editPage = 0;
  /** Inline text editor handle (mounted later in this function). */
  let textEditor = null;
  let redactor = null;
  // annotation shape: { pageIdx, type, data }
  //   text         : { text, x, y, fontSize, fontFamily, color }
  //   textbox      : { text, x, y, w, h, fontSize, fontFamily, color, borderColor }
  //   highlight    : { x, y, w, h, color, opacity }
  //   underline    : { x, y, w, color }
  //   strikethrough: { x, y, w, color }
  //   rect / ellipse: { x, y, w, h, stroke, fill?, strokeWidth }
  //   line / arrow : { x1, y1, x2, y2, stroke, strokeWidth }
  //   draw         : { path, color, width }
  //   image        : { src, mime, name, x, y, w, h, opacity }
  //   stamp        : { label, x, y, w, h }
  //   stickyNote   : { text, x, y }
  //   link         : { x, y, w, h, url }
  let annotations = [];
  let imagePlacement = null;
  const annotationImageCache = new Map();
  let drawing = false;
  let drawPath = [];
  let shapeStart = null;
  // Hoisted out of the overlay handler block so the ESC handler can
  // also release a captured pointer when aborting an in-progress drag.
  let activePointerId = null;
  // ── Drag-to-move state for already-placed annotations ──
  // Active only when no drawing tool is selected (editMode === null),
  // so it never fights with the placement gestures. The selected
  // annotation is highlighted with a solid outline; click empty space
  // (or hit ESC) to deselect.
  let annDragState = null;     // { idx, lastX, lastY, pointerId }
  let annSelectedIdx = -1;     // index into annotations for outline rendering

  const modeButtons = c.querySelectorAll('[data-mode]');
  const selectModeButton = c.querySelector('#edit-select-mode');
  const panelMap = {
    text: '#edit-text-opts',
    image: '#edit-image-opts',
    // Box used to share the text-opts panel with the Text tool, which
    // meant the user's typed-but-not-yet-placed text would silently
    // end up inside any box they drew. Boxes are now pure rectangle
    // frames — they reuse the shape-opts panel (stroke / fill / width)
    // exactly like Rect.
    textbox: '#edit-shape-opts',
    highlight: '#edit-highlight-opts',
    underline: '#edit-underline-opts',
    strikethrough: '#edit-strike-opts',
    rect: '#edit-shape-opts',
    ellipse: '#edit-shape-opts',
    line: '#edit-shape-opts',
    arrow: '#edit-shape-opts',
    draw: '#edit-draw-opts',
    stamp: '#edit-stamp-opts',
    stickyNote: '#edit-note-opts',
    link: '#edit-link-opts'
  };
  // Centralized so the ESC handler below can reuse it. Pass null to
  // exit the current tool — leaves no button highlighted, hides all
  // option panels, and resets the cursor so the page-pane's pan
  // gesture can take over again.
  function setEditMode(nextMode) {
    editMode = nextMode;
    modeButtons.forEach(b => {
      const isActive = !!nextMode && b.dataset.mode === nextMode;
      b.className = isActive ? 'btn btn-primary btn-sm active' : 'btn btn-secondary btn-sm';
    });
    if (selectModeButton) {
      selectModeButton.className = nextMode === null ? 'btn btn-primary btn-sm active' : 'btn btn-secondary btn-sm';
    }
    c.querySelectorAll('.edit-opts-panel').forEach(p => p.classList.add('hidden'));
    if (nextMode) {
      const panelSel = panelMap[nextMode];
      if (panelSel) c.querySelector(panelSel)?.classList.remove('hidden');
      // Picking up a drawing tool ends any move-drag / selection so
      // the next click can't accidentally drag a previously-grabbed
      // annotation instead of starting a fresh shape.
      if (annSelectedIdx !== -1 || annDragState) {
        annSelectedIdx = -1;
        annDragState = null;
        redrawAnnotations();
      }
    }
    const overlayEl = document.getElementById('edit-overlay');
    if (overlayEl) {
      if (!nextMode) {
        // No tool selected: hand the cursor back to the pane so the
        // user gets the pan/grab affordance instead of crosshair.
        overlayEl.style.cursor = '';
      } else {
        overlayEl.style.cursor =
          nextMode === 'text' || nextMode === 'stamp' || nextMode === 'stickyNote'
            ? 'text'
            : 'crosshair';
      }
    }
  }

  modeButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      setEditMode(btn.dataset.mode);
    });
  });
  selectModeButton?.addEventListener('click', () => setEditMode(null));

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('Could not read image'));
      reader.readAsDataURL(file);
    });
  }

  function loadAnnotationImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not decode image'));
      img.src = src;
    });
  }

  async function fileToImagePlacement(file) {
    const originalSrc = await readFileAsDataUrl(file);
    const originalMime = (file.type || mimeFromDataUrl(originalSrc) || '').toLowerCase();
    const img = await loadAnnotationImage(originalSrc);
    let src = originalSrc;
    let mime = originalMime;

    if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/jpg') {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, img.naturalWidth || img.width || 1);
      canvas.height = Math.max(1, img.naturalHeight || img.height || 1);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      src = canvas.toDataURL('image/png');
      mime = 'image/png';
    }

    return {
      src,
      mime: mime === 'image/jpg' ? 'image/jpeg' : mime,
      name: file.name || 'image',
      width: img.naturalWidth || img.width || 1,
      height: img.naturalHeight || img.height || 1
    };
  }

  const imagePickButton = c.querySelector('#edit-image-pick');
  const imageFileInput = c.querySelector('#edit-image-file');
  const imageStatus = c.querySelector('#edit-image-status');
  imagePickButton?.addEventListener('click', () => imageFileInput?.click());
  imageFileInput?.addEventListener('change', async () => {
    const file = imageFileInput.files?.[0];
    if (!file) return;
    try {
      if (imageStatus) imageStatus.textContent = 'Loading image...';
      imagePlacement = await fileToImagePlacement(file);
      const widthInput = c.querySelector('#edit-image-width');
      if (widthInput) widthInput.value = String(Math.min(600, Math.max(32, Math.round(imagePlacement.width / 2))));
      if (imageStatus) imageStatus.textContent = `${imagePlacement.name} (${imagePlacement.width} x ${imagePlacement.height})`;
      setEditMode('image');
    } catch (error) {
      imagePlacement = null;
      if (imageStatus) imageStatus.textContent = 'Image could not be loaded.';
      showToast(error.message || 'Image could not be loaded', 'error');
    } finally {
      imageFileInput.value = '';
    }
  });

  // ESC exits the current edit tool. Without this, picking a tool was
  // a one-way trip: there was no way to "click on the page without
  // drawing" — and worse, with a tool active the page-pane's pan
  // gesture is suppressed (overlay stops propagation, see below), so
  // the user couldn't pan with the mouse at all in the Edit tab.
  // Also aborts any in-progress drag so a half-drawn shape isn't
  // left on the overlay.
  document.addEventListener('keydown', (e) => {
    if (!c.classList.contains('active')) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;

    // Delete / Backspace nukes the currently-selected annotation. We
    // do this BEFORE the ESC / mode-exit logic so users can press
    // Delete without first having to drop out of any active tool.
    if ((e.key === 'Delete' || e.key === 'Backspace') && annSelectedIdx >= 0 && annSelectedIdx < annotations.length) {
      annotations.splice(annSelectedIdx, 1);
      annSelectedIdx = -1;
      annDragState = null;
      redrawAnnotations();
      e.preventDefault();
      return;
    }

    if (e.key !== 'Escape') return;
    // ESC priorities: cancel a move-drag → drop the selection → exit
    // the active drawing tool. Each step is a single noticeable
    // action so the user can ESC their way back to "nothing happening".
    drawing = false;
    drawPath = [];
    shapeStart = null;
    const overlayEl = document.getElementById('edit-overlay');
    if (overlayEl && activePointerId !== null) {
      try { overlayEl.releasePointerCapture(activePointerId); } catch { /* ignore */ }
    }
    activePointerId = null;
    if (annDragState) {
      annDragState = null;
      redrawAnnotations();
      return;
    }
    if (annSelectedIdx >= 0) {
      annSelectedIdx = -1;
      redrawAnnotations();
      return;
    }
    if (editMode === null) return;
    redrawAnnotations();
    setEditMode(null);
  });

  function checkPages(pageIdx = previewFocusIndex) {
    if (pages.length > 0) {
      editPage = Math.max(0, Math.min(pages.length - 1, pageIdx || 0));
      c.querySelector('#edit-no-pdf').classList.add('hidden');
      c.querySelector('#edit-workspace').classList.remove('hidden');
      c.querySelector('#edit-page-count').textContent = pages.length;
      void renderEditPage();
    }
  }

  refreshEditPreview = checkPages;

  const observer = new MutationObserver(() => {
    if (c.classList.contains('active')) checkPages();
  });
  observer.observe(c, { attributes: true, attributeFilter: ['class'] });

  let editRenderQueue = Promise.resolve();
  let editRenderRequest = 0;
  function renderEditPage() {
    const request = ++editRenderRequest;
    editRenderQueue = editRenderQueue
      .catch(() => {})
      .then(() => request === editRenderRequest ? doRenderEditPage() : undefined);
    return editRenderQueue;
  }

  async function doRenderEditPage() {
    if (pages.length === 0) return;
    previewFocusIndex = Math.max(0, Math.min(pages.length - 1, editPage));
    editPage = previewFocusIndex;
    const page = pages[editPage];
    const pdf = await getPdfJsDocument(page.pdfDocIndex);
    const pdfPage = await pdf.getPage(page.pageIndex + 1);

    const rot = normalizeRotation(page.rotation);
    const viewport = pdfPage.getViewport({ scale: 1.5, rotation: rot });
    const canvas = document.getElementById('edit-canvas');
    const overlay = document.getElementById('edit-overlay');
    if (!canvas || !overlay) return;

    canvas.width = viewport.width;
    canvas.height = viewport.height;
    overlay.width = viewport.width;
    overlay.height = viewport.height;

    // Re-seed the zoom baseline. The edit canvas is rendered at 1.5×
    // pdf.js scale, so its natural CSS size equals its pixel dimensions.
    canvas.dataset.baseWidth = String(viewport.width);
    canvas.dataset.baseHeight = String(viewport.height);

    await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;

    redrawAnnotations();

    c.querySelector('#edit-page-num').textContent = editPage + 1;
    updatePreviewChrome(editPage);
    applyPreviewZoom();

    // Keep the inline text-edit overlay in sync with the freshly rendered page.
    // `textEditor` is mounted later in initEditTab(); first render may be earlier.
    if (textEditor && textEditor.isEnabled()) {
      void textEditor.refreshTextLayer();
    }
    if (redactor) {
      redactor.onPageRendered();
    }
  }


  function redrawAnnotations() {
    const overlay = document.getElementById('edit-overlay');
    if (!overlay) return;
    const ctx = overlay.getContext('2d');
    ctx.clearRect(0, 0, overlay.width, overlay.height);

    for (const ann of annotations) {
      if (ann.pageIdx !== editPage) continue;
      drawSingleAnnotation(ctx, ann);
    }

    // Selection outline so the user can SEE that an annotation is
    // currently grabbed / will be deleted on Delete-key. We draw it
    // last so it never gets painted over by a stack of overlapping
    // annotations.
    if (annSelectedIdx >= 0 && annotations[annSelectedIdx]?.pageIdx === editPage) {
      const bbox = annBBox(annotations[annSelectedIdx], overlay);
      if (bbox && bbox.w > 0 && bbox.h > 0) {
        ctx.save();
        ctx.strokeStyle = '#1976D2';
        ctx.lineWidth = 2;
        ctx.setLineDash([]);
        ctx.strokeRect(bbox.x - 3, bbox.y - 3, bbox.w + 6, bbox.h + 6);
        if (isResizableAnnotation(annotations[annSelectedIdx])) {
          for (const handle of resizeHandlesForBBox(bbox)) {
            ctx.fillStyle = '#FFFFFF';
            ctx.strokeStyle = '#1976D2';
            ctx.lineWidth = 1.5;
            ctx.fillRect(handle.x - 4, handle.y - 4, 8, 8);
            ctx.strokeRect(handle.x - 4, handle.y - 4, 8, 8);
          }
        }
        ctx.restore();
      }
    }
  }

  /**
   * Bounding box of an annotation in overlay-canvas pixels.
   * Used both for hit-testing (does this click land on something?)
   * and for the selection outline drawn by `redrawAnnotations`.
   *
   * For TEXT we use canvas.measureText since glyph widths vary wildly
   * by font and string — a constant-multiplier estimate would either
   * miss tall narrow strings or massively over-pad short wide ones.
   */
  function annBBox(ann, overlay) {
    if (!ann) return null;
    const d = ann.data;
    switch (ann.type) {
      case 'text': {
        const ctx = overlay?.getContext?.('2d');
        let w;
        if (ctx) {
          ctx.save();
          ctx.font = `${d.fontSize}px ${d.fontFamily}`;
          w = ctx.measureText(d.text || '').width;
          ctx.restore();
        } else {
          w = (d.text || '').length * d.fontSize * 0.55;
        }
        const h = d.fontSize * 1.2;
        // Canvas fillText draws above the baseline by ~font ascent;
        // shift y up by font size so the bbox actually covers the glyphs.
        return { x: d.x, y: d.y - d.fontSize, w, h };
      }
      case 'textbox':
      case 'rect':
      case 'ellipse':
      case 'highlight':
      case 'image':
      case 'stamp':
      case 'link':
        return { x: d.x, y: d.y, w: d.w, h: d.h };
      case 'underline':
      case 'strikethrough':
        // The on-screen line is 2px tall but we pad to 8 so it's
        // easier to grab on touch.
        return { x: d.x, y: d.y - 4, w: d.w, h: 8 };
      case 'line':
      case 'arrow': {
        const x = Math.min(d.x1, d.x2);
        const y = Math.min(d.y1, d.y2);
        const w = Math.max(2, Math.abs(d.x2 - d.x1));
        const h = Math.max(2, Math.abs(d.y2 - d.y1));
        return { x, y, w, h };
      }
      case 'draw': {
        if (!d.path?.length) return null;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const pt of d.path) {
          if (pt.x < minX) minX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y > maxY) maxY = pt.y;
        }
        const pad = (d.width || 1) / 2;
        return { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
      }
      case 'stickyNote':
        return { x: d.x, y: d.y, w: 20, h: 20 };
    }
    return null;
  }

  function isResizableAnnotation(ann) {
    return ['textbox', 'rect', 'ellipse', 'highlight', 'image', 'stamp', 'link'].includes(ann?.type);
  }

  function resizeHandlesForBBox(b) {
    return [
      { id: 'nw', x: b.x, y: b.y },
      { id: 'ne', x: b.x + b.w, y: b.y },
      { id: 'se', x: b.x + b.w, y: b.y + b.h },
      { id: 'sw', x: b.x, y: b.y + b.h }
    ];
  }

  function hitResizeHandle(px, py, ann, overlay) {
    if (!isResizableAnnotation(ann)) return null;
    const b = annBBox(ann, overlay);
    if (!b) return null;
    const hit = 9;
    for (const handle of resizeHandlesForBBox(b)) {
      if (Math.abs(px - handle.x) <= hit && Math.abs(py - handle.y) <= hit) return handle.id;
    }
    return null;
  }

  function resizeBoxData(d, handle, dx, dy, minSize = 8) {
    let left = d.x;
    let top = d.y;
    let right = d.x + d.w;
    let bottom = d.y + d.h;
    if (handle.includes('w')) left += dx;
    if (handle.includes('e')) right += dx;
    if (handle.includes('n')) top += dy;
    if (handle.includes('s')) bottom += dy;

    if (right - left < minSize) {
      if (handle.includes('w')) left = right - minSize;
      else right = left + minSize;
    }
    if (bottom - top < minSize) {
      if (handle.includes('n')) top = bottom - minSize;
      else bottom = top + minSize;
    }

    d.x = left;
    d.y = top;
    d.w = right - left;
    d.h = bottom - top;
  }

  function resizeAnnotation(ann, handle, dx, dy) {
    if (!ann || !handle || (!dx && !dy)) return;
    const d = ann.data;
    if (isResizableAnnotation(ann)) {
      resizeBoxData(d, handle, dx, dy, ann.type === 'image' ? 12 : 8);
    }
  }

  /** Walk newest first so the topmost annotation under the cursor wins. */
  function hitTestAnnotation(px, py, overlay) {
    for (let i = annotations.length - 1; i >= 0; i--) {
      const ann = annotations[i];
      if (ann.pageIdx !== editPage) continue;
      const b = annBBox(ann, overlay);
      if (!b) continue;
      // Pad the hit zone slightly so very thin shapes (1px borders,
      // hairline arrows) are still grabbable on touch devices.
      const pad = 4;
      if (px >= b.x - pad && px <= b.x + b.w + pad && py >= b.y - pad && py <= b.y + b.h + pad) return i;
    }
    return -1;
  }

  /** Translate an annotation in-place by (dx, dy). All shape types
   *  store their geometry in overlay pixel coords, so we just shift
   *  every coord-bearing field. The PDF export later converts these
   *  back to PDF points using the same `scale` factor. */
  function moveAnnotation(ann, dx, dy) {
    if (!ann || (!dx && !dy)) return;
    const d = ann.data;
    switch (ann.type) {
      case 'text':
      case 'textbox':
      case 'rect':
      case 'ellipse':
      case 'highlight':
      case 'image':
      case 'stamp':
      case 'link':
      case 'underline':
      case 'strikethrough':
      case 'stickyNote':
        d.x += dx;
        d.y += dy;
        break;
      case 'line':
      case 'arrow':
        d.x1 += dx; d.y1 += dy;
        d.x2 += dx; d.y2 += dy;
        break;
      case 'draw':
        for (const pt of d.path) { pt.x += dx; pt.y += dy; }
        break;
    }
  }

  function getCachedAnnotationImage(src) {
    if (!src) return null;
    const cached = annotationImageCache.get(src);
    if (cached) return cached;
    const img = new Image();
    img.onload = () => redrawAnnotations();
    img.src = src;
    annotationImageCache.set(src, img);
    return img;
  }

  function drawSingleAnnotation(ctx, ann) {
    const d = ann.data;
    switch (ann.type) {
      case 'text': {
        ctx.font = `${d.fontSize}px ${d.fontFamily}`;
        ctx.fillStyle = d.color;
        ctx.fillText(d.text, d.x, d.y);
        break;
      }
      case 'textbox': {
        // Pure rectangle frame — Box no longer renders any text. The
        // optional fill / stroke / width come from the shape-opts panel
        // (same controls as Rect).
        const stroke = d.stroke || d.borderColor || '#1E1E1E';
        ctx.lineWidth = d.strokeWidth || 1;
        if (d.fill) {
          ctx.fillStyle = d.fill;
          ctx.fillRect(d.x, d.y, d.w, d.h);
        }
        ctx.strokeStyle = stroke;
        ctx.strokeRect(d.x, d.y, d.w, d.h);
        break;
      }
      case 'highlight': {
        ctx.fillStyle = d.color;
        ctx.globalAlpha = d.opacity;
        ctx.fillRect(d.x, d.y, d.w, d.h);
        ctx.globalAlpha = 1;
        break;
      }
      case 'underline': {
        ctx.strokeStyle = d.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(d.x + d.w, d.y);
        ctx.stroke();
        break;
      }
      case 'strikethrough': {
        ctx.strokeStyle = d.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(d.x + d.w, d.y);
        ctx.stroke();
        break;
      }
      case 'rect': {
        ctx.lineWidth = d.strokeWidth;
        if (d.fill) {
          ctx.fillStyle = d.fill;
          ctx.fillRect(d.x, d.y, d.w, d.h);
        }
        ctx.strokeStyle = d.stroke;
        ctx.strokeRect(d.x, d.y, d.w, d.h);
        break;
      }
      case 'ellipse': {
        ctx.lineWidth = d.strokeWidth;
        ctx.beginPath();
        ctx.ellipse(
          d.x + d.w / 2, d.y + d.h / 2,
          Math.abs(d.w / 2), Math.abs(d.h / 2),
          0, 0, Math.PI * 2
        );
        if (d.fill) {
          ctx.fillStyle = d.fill;
          ctx.fill();
        }
        ctx.strokeStyle = d.stroke;
        ctx.stroke();
        break;
      }
      case 'line': {
        ctx.strokeStyle = d.stroke;
        ctx.lineWidth = d.strokeWidth;
        ctx.beginPath();
        ctx.moveTo(d.x1, d.y1);
        ctx.lineTo(d.x2, d.y2);
        ctx.stroke();
        break;
      }
      case 'arrow': {
        ctx.strokeStyle = d.stroke;
        ctx.fillStyle = d.stroke;
        ctx.lineWidth = d.strokeWidth;
        ctx.beginPath();
        ctx.moveTo(d.x1, d.y1);
        ctx.lineTo(d.x2, d.y2);
        ctx.stroke();
        const angle = Math.atan2(d.y2 - d.y1, d.x2 - d.x1);
        const head = Math.max(6, d.strokeWidth * 4);
        ctx.beginPath();
        ctx.moveTo(d.x2, d.y2);
        ctx.lineTo(d.x2 - head * Math.cos(angle - Math.PI / 6), d.y2 - head * Math.sin(angle - Math.PI / 6));
        ctx.lineTo(d.x2 - head * Math.cos(angle + Math.PI / 6), d.y2 - head * Math.sin(angle + Math.PI / 6));
        ctx.closePath();
        ctx.fill();
        break;
      }
      case 'draw': {
        ctx.strokeStyle = d.color;
        ctx.lineWidth = d.width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        if (d.path.length > 0) {
          ctx.moveTo(d.path[0].x, d.path[0].y);
          for (let i = 1; i < d.path.length; i++) ctx.lineTo(d.path[i].x, d.path[i].y);
          ctx.stroke();
        }
        break;
      }
      case 'image': {
        const img = getCachedAnnotationImage(d.src);
        ctx.save();
        ctx.globalAlpha = Math.max(0.05, Math.min(1, d.opacity ?? 1));
        if (img?.complete && img.naturalWidth > 0) {
          ctx.drawImage(img, d.x, d.y, d.w, d.h);
        } else {
          ctx.fillStyle = 'rgba(25, 118, 210, 0.08)';
          ctx.fillRect(d.x, d.y, d.w, d.h);
          ctx.strokeStyle = '#1976D2';
          ctx.strokeRect(d.x, d.y, d.w, d.h);
        }
        ctx.restore();
        break;
      }
      case 'stamp': {
        ctx.save();
        ctx.translate(d.x + d.w / 2, d.y + d.h / 2);
        ctx.rotate(-Math.PI / 12);
        ctx.strokeStyle = '#D32F2F';
        ctx.lineWidth = 3;
        ctx.strokeRect(-d.w / 2, -d.h / 2, d.w, d.h);
        ctx.font = `bold ${Math.round(d.h * 0.55)}px sans-serif`;
        ctx.fillStyle = '#D32F2F';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(d.label, 0, 0);
        ctx.restore();
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
        break;
      }
      case 'stickyNote': {
        const size = 20;
        ctx.fillStyle = '#FFE066';
        ctx.fillRect(d.x, d.y, size, size);
        ctx.strokeStyle = '#B28A00';
        ctx.lineWidth = 1;
        ctx.strokeRect(d.x, d.y, size, size);
        ctx.font = 'bold 14px sans-serif';
        ctx.fillStyle = '#5A4500';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('✎', d.x + size / 2, d.y + size / 2);
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
        break;
      }
      case 'link': {
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = '#1976D2';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(d.x, d.y, d.w, d.h);
        ctx.restore();
        break;
      }
    }
  }

  function overlayCoords(e, overlay) {
    const rect = overlay.getBoundingClientRect();
    const sx = overlay.width / rect.width;
    const sy = overlay.height / rect.height;
    return { x: (e.clientX - rect.left) * sx, y: (e.clientY - rect.top) * sy };
  }

  const overlay = document.getElementById('edit-overlay');
  if (overlay) {
    // Use pointer events so touch users can also draw, place stamps,
    // and drag shapes. Mouse events alone don't fire reliably on
    // touch devices and would leave the Edit tab unusable on mobile.
    overlay.style.touchAction = 'none';
    // `activePointerId` is hoisted up so the ESC handler can reach it
    // when cancelling an in-progress drag.
    const releaseOverlayPointer = (pointerId) => {
      try { overlay.releasePointerCapture(pointerId); } catch { /* ignore */ }
      if (activePointerId === pointerId) activePointerId = null;
    };
    const hasActiveOverlayCapture = () => {
      if (activePointerId === null) return false;
      try { return overlay.hasPointerCapture(activePointerId); } catch { return false; }
    };

    overlay.addEventListener('pointerdown', (e) => {
      // No tool selected: this is the "selection / move" mode. We
      // hit-test the placed annotations so the user can grab and drag
      // them. If the cursor isn't over an existing annotation, we let
      // the event bubble up to `pdf-preview-pane` and the user can pan
      // the page exactly like they could before.
      if (editMode === null) {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const { x, y } = overlayCoords(e, overlay);
        const selectedHandle = annSelectedIdx >= 0 ? hitResizeHandle(x, y, annotations[annSelectedIdx], overlay) : null;
        if (selectedHandle) {
          e.stopPropagation();
          e.preventDefault();
          activePointerId = e.pointerId;
          try { overlay.setPointerCapture(activePointerId); } catch { /* ignore */ }
          annDragState = { idx: annSelectedIdx, lastX: x, lastY: y, pointerId: e.pointerId, action: 'resize', handle: selectedHandle };
          overlay.style.cursor = `${selectedHandle}-resize`;
          redrawAnnotations();
          return;
        }
        const hitIdx = hitTestAnnotation(x, y, overlay);
        if (hitIdx < 0) {
          // Empty space → drop the current selection so it doesn't
          // linger as a misleading outline, then bubble for pan.
          if (annSelectedIdx !== -1) { annSelectedIdx = -1; redrawAnnotations(); }
          return;
        }
        e.stopPropagation();
        e.preventDefault();
        activePointerId = e.pointerId;
        try { overlay.setPointerCapture(activePointerId); } catch { /* ignore */ }
        const resizeHandle = hitResizeHandle(x, y, annotations[hitIdx], overlay);
        annSelectedIdx = hitIdx;
        annDragState = { idx: hitIdx, lastX: x, lastY: y, pointerId: e.pointerId, action: resizeHandle ? 'resize' : 'move', handle: resizeHandle };
        overlay.style.cursor = resizeHandle ? `${resizeHandle}-resize` : 'grabbing';
        redrawAnnotations();
        return;
      }
      if (activePointerId !== null) {
        if (hasActiveOverlayCapture()) return;
        activePointerId = null;
      }

      // CRITICAL: stop the event from reaching `pdf-preview-pane`'s
      // own pointerdown handler. That handler also calls
      // `setPointerCapture` to start panning, and because it runs
      // *after* this one (events bubble outward), its capture would
      // overwrite ours — moves and ups would then go to the pane and
      // the user could never finish their drawing. Hijacking the
      // capture order this way is exactly the bug that broke every
      // PDF edit tool after the pan-handler was switched from mouse
      // events to pointer events.
      e.stopPropagation();

      activePointerId = e.pointerId;
      try { overlay.setPointerCapture(activePointerId); } catch { /* ignore */ }
      const { x, y } = overlayCoords(e, overlay);

      if (editMode === 'text') {
        const text = c.querySelector('#edit-text-input').value;
        if (!text) { showToast('Type some text first', 'info'); releaseOverlayPointer(e.pointerId); return; }
        annotations.push({
          pageIdx: editPage,
          type: 'text',
          data: {
            text, x, y,
            fontSize: parseInt(c.querySelector('#edit-font-size').value, 10),
            fontFamily: c.querySelector('#edit-font-family').value,
            color: c.querySelector('#edit-text-color').value
          }
        });
        redrawAnnotations();
        return;
      }

      if (editMode === 'image') {
        if (!imagePlacement) {
          showToast('Choose an image first', 'info');
          imageFileInput?.click();
          releaseOverlayPointer(e.pointerId);
          return;
        }
        const requestedW = parseFloat(c.querySelector('#edit-image-width')?.value || '180');
        const opacity = parseInt(c.querySelector('#edit-image-opacity')?.value || '100', 10) / 100;
        const w = Math.max(8, Number.isFinite(requestedW) ? requestedW : 180);
        const h = Math.max(8, w * (imagePlacement.height / Math.max(1, imagePlacement.width)));
        annotations.push({
          pageIdx: editPage,
          type: 'image',
          data: {
            src: imagePlacement.src,
            mime: imagePlacement.mime,
            name: imagePlacement.name,
            x: x - w / 2,
            y: y - h / 2,
            w,
            h,
            opacity
          }
        });
        annSelectedIdx = annotations.length - 1;
        redrawAnnotations();
        releaseOverlayPointer(e.pointerId);
        setEditMode(null);
        return;
      }

      if (editMode === 'stamp') {
        const label = c.querySelector('#edit-stamp-preset').value;
        const w = 180, h = 64;
        annotations.push({
          pageIdx: editPage,
          type: 'stamp',
          data: { label, x: x - w / 2, y: y - h / 2, w, h }
        });
        redrawAnnotations();
        return;
      }

      if (editMode === 'stickyNote') {
        const text = c.querySelector('#edit-note-text').value;
        if (!text) { showToast('Enter note text first', 'info'); releaseOverlayPointer(e.pointerId); return; }
        annotations.push({
          pageIdx: editPage,
          type: 'stickyNote',
          data: { text, x, y }
        });
        redrawAnnotations();
        return;
      }

      if (editMode === 'link') {
        const url = c.querySelector('#edit-link-url').value.trim();
        if (!url) { showToast('Enter URL first', 'info'); releaseOverlayPointer(e.pointerId); return; }
      }

      if (editMode === 'draw') {
        drawing = true;
        drawPath = [{ x, y }];
        return;
      }

      shapeStart = { x, y };
      drawing = true;
    });

    overlay.addEventListener('pointermove', (e) => {
      // Drag-to-move an existing annotation (no tool selected).
      if (annDragState && e.pointerId === annDragState.pointerId) {
        const { x, y } = overlayCoords(e, overlay);
        const dx = x - annDragState.lastX;
        const dy = y - annDragState.lastY;
        annDragState.lastX = x;
        annDragState.lastY = y;
        if (annDragState.action === 'resize') {
          resizeAnnotation(annotations[annDragState.idx], annDragState.handle, dx, dy);
        } else {
          moveAnnotation(annotations[annDragState.idx], dx, dy);
        }
        redrawAnnotations();
        e.preventDefault();
        return;
      }

      // Hover affordance when no tool is selected — show a grab cursor
      // over draggable annotations so users discover the gesture.
      if (editMode === null) {
        if (e.pointerType === 'mouse') {
          const { x, y } = overlayCoords(e, overlay);
          const selectedHandle = annSelectedIdx >= 0 ? hitResizeHandle(x, y, annotations[annSelectedIdx], overlay) : null;
          if (selectedHandle) {
            overlay.style.cursor = `${selectedHandle}-resize`;
            return;
          }
          const hitIdx = hitTestAnnotation(x, y, overlay);
          overlay.style.cursor = hitIdx >= 0 ? 'grab' : '';
        }
        return;
      }

      if (!drawing) return;
      if (activePointerId !== null && e.pointerId !== activePointerId) return;
      const { x, y } = overlayCoords(e, overlay);

      if (editMode === 'draw') {
        drawPath.push({ x, y });
        redrawAnnotations();
        const ctx = overlay.getContext('2d');
        ctx.strokeStyle = c.querySelector('#edit-draw-color').value;
        ctx.lineWidth = parseInt(c.querySelector('#edit-draw-width').value, 10);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(drawPath[0].x, drawPath[0].y);
        for (let i = 1; i < drawPath.length; i++) ctx.lineTo(drawPath[i].x, drawPath[i].y);
        ctx.stroke();
        return;
      }

      if (!shapeStart) return;
      redrawAnnotations();
      const tmp = buildShapeFromDrag(editMode, shapeStart, { x, y }, c, true);
      if (tmp) drawSingleAnnotation(overlay.getContext('2d'), { pageIdx: editPage, type: tmp.type, data: tmp.data });
    });

    const finishOverlayDrag = (e) => {
      // Release a move-drag (placed-annotation drag) cleanly. We
      // intentionally check this BEFORE the `drawing` early-return
      // because move-drags don't set the `drawing` flag.
      if (annDragState && e.pointerId === annDragState.pointerId) {
        try { overlay.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
        annDragState = null;
        activePointerId = null;
        overlay.style.cursor = '';
        redrawAnnotations();
        return;
      }
      if (!drawing) {
        if (activePointerId !== null && e.pointerId === activePointerId) {
          try { overlay.releasePointerCapture(activePointerId); } catch { /* ignore */ }
          activePointerId = null;
        }
        return;
      }
      if (activePointerId !== null && e.pointerId !== activePointerId) return;
      drawing = false;
      const { x, y } = overlayCoords(e, overlay);

      if (editMode === 'draw') {
        if (drawPath.length > 1) {
          annotations.push({
            pageIdx: editPage,
            type: 'draw',
            data: {
              path: [...drawPath],
              color: c.querySelector('#edit-draw-color').value,
              width: parseInt(c.querySelector('#edit-draw-width').value, 10)
            }
          });
        }
        drawPath = [];
        redrawAnnotations();
        return;
      }

      if (!shapeStart) {
        if (activePointerId !== null && e.pointerId === activePointerId) {
          try { overlay.releasePointerCapture(activePointerId); } catch { /* ignore */ }
          activePointerId = null;
        }
        return;
      }
      const shape = buildShapeFromDrag(editMode, shapeStart, { x, y }, c, false);
      if (shape) {
        annotations.push({ pageIdx: editPage, type: shape.type, data: shape.data });
      }
      shapeStart = null;
      redrawAnnotations();
      if (activePointerId !== null && e.pointerId === activePointerId) {
        try { overlay.releasePointerCapture(activePointerId); } catch { /* ignore */ }
        activePointerId = null;
      }
    };

    overlay.addEventListener('pointerup', finishOverlayDrag);
    overlay.addEventListener('pointercancel', finishOverlayDrag);
    overlay.addEventListener('lostpointercapture', () => {
      activePointerId = null;
    });
  }

  /** Build an annotation data record from a drag start/end (for shape/highlight/underline/strike/link). */
  function buildShapeFromDrag(mode, start, end, root, preview) {
    const minX = Math.min(start.x, end.x);
    const minY = Math.min(start.y, end.y);
    const w = Math.abs(end.x - start.x);
    const h = Math.abs(end.y - start.y);
    if (preview === false && w < 2 && h < 2 && !(mode === 'line' || mode === 'arrow')) return null;

    if (mode === 'highlight') {
      return {
        type: 'highlight',
        data: {
          x: minX, y: minY, w, h,
          color: root.querySelector('#edit-hl-color').value,
          opacity: parseInt(root.querySelector('#edit-hl-opacity').value, 10) / 100
        }
      };
    }
    if (mode === 'underline' || mode === 'strikethrough') {
      const colorSel = mode === 'underline' ? '#edit-underline-color' : '#edit-strike-color';
      return {
        type: mode,
        data: {
          x: minX,
          y: end.y,
          w: Math.max(w, 2),
          color: root.querySelector(colorSel).value
        }
      };
    }
    if (mode === 'rect' || mode === 'ellipse') {
      const fillOn = root.querySelector('#edit-shape-fill-on').checked;
      return {
        type: mode,
        data: {
          x: minX, y: minY, w, h,
          stroke: root.querySelector('#edit-shape-stroke').value,
          fill: fillOn ? root.querySelector('#edit-shape-fill').value : null,
          strokeWidth: parseInt(root.querySelector('#edit-shape-width').value, 10)
        }
      };
    }
    if (mode === 'line' || mode === 'arrow') {
      return {
        type: mode,
        data: {
          x1: start.x, y1: start.y, x2: end.x, y2: end.y,
          stroke: root.querySelector('#edit-shape-stroke').value,
          strokeWidth: parseInt(root.querySelector('#edit-shape-width').value, 10)
        }
      };
    }
    if (mode === 'textbox') {
      // Box is a pure rectangle frame now — no text. Uses the same
      // shape-opts controls as Rect (stroke colour, optional fill,
      // stroke width). Kept as a separate annotation type only so that
      // any annotations a user creates today still parse correctly.
      const fillOn = root.querySelector('#edit-shape-fill-on').checked;
      return {
        type: 'textbox',
        data: {
          x: minX, y: minY, w: Math.max(w, 30), h: Math.max(h, 20),
          stroke: root.querySelector('#edit-shape-stroke').value,
          fill: fillOn ? root.querySelector('#edit-shape-fill').value : null,
          strokeWidth: parseInt(root.querySelector('#edit-shape-width').value, 10)
        }
      };
    }
    if (mode === 'link') {
      const url = root.querySelector('#edit-link-url').value.trim();
      if (!url) return null;
      return {
        type: 'link',
        data: { x: minX, y: minY, w: Math.max(w, 10), h: Math.max(h, 10), url }
      };
    }
    return null;
  }

  // Edit-mode page navigation is driven by the shared preview chrome (prev/next
  // buttons above the canvas) — see `updatePreviewChrome` and
  // `goPreviewRelative` in the main flow. They delegate to `editGoToPage` when
  // the Edit tab is active.
  editGoToPage = (pageIdx) => {
    const clamped = Math.max(0, Math.min(pages.length - 1, pageIdx));
    if (clamped !== editPage) {
      editPage = clamped;
      renderEditPage();
    }
    return clamped;
  };
  editGetPage = () => editPage;

  c.querySelector('#edit-undo').addEventListener('click', () => {
    const pageAnns = annotations.filter(a => a.pageIdx === editPage);
    if (pageAnns.length > 0) {
      annotations.splice(annotations.lastIndexOf(pageAnns[pageAnns.length - 1]), 1);
      redrawAnnotations();
      showToast('Undone', 'success');
    }
  });

  c.querySelector('#edit-apply-download').addEventListener('click', async () => {
    if (pages.length === 0) return;
    try {
      showToast('Building annotated PDF…', 'info');
      const outPdf = await buildOutputPdfFromSession();
      const scale = 1.5;
      const pdfPages = outPdf.getPages();
      const fontHelv = await outPdf.embedFont(PDFLib.StandardFonts.Helvetica);
      const fontCour = await outPdf.embedFont(PDFLib.StandardFonts.Courier);
      const fontTimes = await outPdf.embedFont(PDFLib.StandardFonts.TimesRoman);
      const fontHelvB = await outPdf.embedFont(PDFLib.StandardFonts.HelveticaBold);

      const pickFont = (name) => {
        if (name === 'Courier') return fontCour;
        if (name === 'Times-Roman') return fontTimes;
        return fontHelv;
      };

      for (let pi = 0; pi < pdfPages.length; pi++) {
        const pdfPage = pdfPages[pi];
        const { width: pw, height: ph } = pdfPage.getSize();
        const pageAnns = annotations.filter(a => a.pageIdx === pi);

        for (const ann of pageAnns) {
          await drawAnnotationOnPdfPage(outPdf, pdfPage, ann, { scale, pw, ph, pickFont, fontHelvB });
        }
      }

      const bytes = await outPdf.save();
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'annotated.pdf');
      showToast('Annotated PDF saved!', 'success');
    } catch (e) {
      showToast('Failed: ' + e.message, 'error');
    }
  });

  // ─── Inline text editor (Modify Content) ───────────────────
  textEditor = mountTextEditor({
    host: c.querySelector('#edit-modify-body'),
    canvasWrap: document.getElementById('edit-canvas-wrap'),
    canvas: document.getElementById('edit-canvas'),
    textLayer: document.getElementById('pdf-text-layer'),
    getActivePageRef: () => {
      const p = pages[editPage];
      if (!p) return null;
      return { docIndex: p.pdfDocIndex, pageIndex: p.pageIndex, rotation: p.rotation || 0 };
    },
    getActivePdfBytes: () => {
      const p = pages[editPage];
      if (!p) return null;
      return pdfDocs[p.pdfDocIndex]?.bytes || null;
    },
    setActivePdfBytes: async (newBytes) => {
      const p = pages[editPage];
      if (!p) return;
      pdfDocs[p.pdfDocIndex].bytes = newBytes;
      await invalidatePdfJsDocCache(p.pdfDocIndex);
      invalidatePreviewRenderCache();
      persistPdfSession();
      emitPdfSessionChanged();
    },
    requestRerender: async () => {
      await renderEditPage();
      await textEditor.refreshTextLayer();
    },
  });
  reflowInlineTextLayer = () => textEditor?.reflowTextLayer();

  const modeToggle = c.querySelector('#edit-text-mode-toggle');
  const undoBtn = c.querySelector('#edit-text-undo');
  const redoBtn = c.querySelector('#edit-text-redo');
  const statusEl = c.querySelector('#edit-text-status');

  textEditor.onUndoStateChange(({ canUndo, canRedo, enabled }) => {
    if (undoBtn) undoBtn.disabled = !canUndo;
    if (redoBtn) redoBtn.disabled = !canRedo;
    if (statusEl) {
      statusEl.textContent = enabled
        ? 'On — double-click any text in the preview. Enter to commit, Escape to cancel.'
        : 'Off. Toggle on, then double-click any text in the preview.';
    }
  });

  modeToggle?.addEventListener('change', async () => {
    const on = modeToggle.checked;
    textEditor.setEnabled(on);
    if (on) {
      if (pages.length === 0) {
        showToast('Load a PDF first', 'info');
        modeToggle.checked = false;
        textEditor.setEnabled(false);
        return;
      }
      await textEditor.refreshTextLayer();
    }
  });

  undoBtn?.addEventListener('click', () => { void textEditor.undo(); });
  redoBtn?.addEventListener('click', () => { void textEditor.redo(); });

  const showBoxesToggle = c.querySelector('#edit-text-show-boxes');
  showBoxesToggle?.addEventListener('change', () => {
    const layer = document.getElementById('pdf-text-layer');
    if (!layer) return;
    layer.classList.toggle('show-all-boxes', !!showBoxesToggle.checked);
    if (showBoxesToggle.checked && typeof textEditor.dumpDiagnostics === 'function') {
      textEditor.dumpDiagnostics();
    }
  });

  // ── Find & Replace ──
  const findQuery = c.querySelector('#edit-find-query');
  const findReplWith = c.querySelector('#edit-find-replace-with');
  const findCase = c.querySelector('#edit-find-case');
  const findWord = c.querySelector('#edit-find-word');
  const findBtn = c.querySelector('#edit-find-find');
  const findResults = c.querySelector('#edit-find-results');
  const replaceOneBtn = c.querySelector('#edit-find-replace-one');
  const replaceAllBtn = c.querySelector('#edit-find-replace-all');
  let lastMatches = [];
  let activeMatch = -1;

  function renderFindResults() {
    if (!findResults) return;
    if (!lastMatches.length) {
      findResults.innerHTML = '<em class="text-xs text-tertiary">No matches.</em>';
      replaceOneBtn.disabled = true;
      return;
    }
    findResults.innerHTML = lastMatches.map((m, i) => {
      const it = textEditor.getTextItems()[m.idx];
      if (!it) return '';
      const before = it.str.slice(Math.max(0, m.indexInText - 18), m.indexInText);
      const hit = it.str.slice(m.indexInText, m.indexInText + m.length);
      const after = it.str.slice(m.indexInText + m.length, m.indexInText + m.length + 18);
      return `<div class="result" data-i="${i}">${escapeHtml(before)}<mark>${escapeHtml(hit)}</mark>${escapeHtml(after)}</div>`;
    }).join('');
    findResults.querySelectorAll('.result').forEach(el => {
      el.addEventListener('click', () => {
        const i = Number(el.dataset.i);
        activeMatch = i;
        textEditor.highlightMatch(lastMatches[i]);
        replaceOneBtn.disabled = false;
      });
    });
    replaceOneBtn.disabled = activeMatch < 0;
  }
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, ch => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch])); }

  findBtn?.addEventListener('click', () => {
    if (!textEditor.isEnabled()) {
      showToast('Enable click-to-edit first', 'info');
      return;
    }
    const q = (findQuery?.value || '').trim();
    if (!q) { lastMatches = []; activeMatch = -1; renderFindResults(); return; }
    lastMatches = textEditor.findMatches(q, { caseSensitive: !!findCase?.checked, wholeWord: !!findWord?.checked });
    activeMatch = lastMatches.length ? 0 : -1;
    renderFindResults();
    if (activeMatch === 0) textEditor.highlightMatch(lastMatches[0]);
  });
  findQuery?.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') findBtn?.click(); });
  replaceOneBtn?.addEventListener('click', async () => {
    if (activeMatch < 0 || activeMatch >= lastMatches.length) return;
    await textEditor.replaceMatch(lastMatches[activeMatch], findReplWith?.value || '');
    // Re-find after edit since indices shift.
    findBtn?.click();
  });
  replaceAllBtn?.addEventListener('click', async () => {
    if (!textEditor.isEnabled()) {
      showToast('Enable click-to-edit first', 'info');
      return;
    }
    const q = (findQuery?.value || '').trim();
    if (!q) return;
    const n = await textEditor.replaceAll(q, findReplWith?.value || '', { caseSensitive: !!findCase?.checked, wholeWord: !!findWord?.checked });
    showToast(`Replaced ${n} occurrence${n === 1 ? '' : 's'}`, 'success');
    lastMatches = []; activeMatch = -1; renderFindResults();
  });

  // Keyboard shortcuts (only while Edit tab is active and text-edit is on).
  document.addEventListener('keydown', (ev) => {
    if (!textEditor.isEnabled()) return;
    if (!c.classList.contains('active')) return;
    const z = ev.key === 'z' || ev.key === 'Z';
    if (z && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      if (ev.shiftKey) void textEditor.redo();
      else void textEditor.undo();
    }
  });

  // Refresh the text layer whenever the edit canvas re-renders.
  // We hook into the same trigger the existing tab uses (`refreshEditPreview`
  // gets called when the tab activates) by wrapping renderEditPage's caller
  // points. Simpler: listen to session-changed.
  window.addEventListener('pdf-session-changed', () => {
    if (textEditor.isEnabled() && c.classList.contains('active')) {
      void textEditor.refreshTextLayer();
    }
  });

  // ─── Redaction (true removal) ───────────────────────────────────────
  // Redactor draws on the shared edit canvas (which is shown for both the
  // Edit and Redact tabs). The controls UI lives in `initRedactTab()`.
  redactor = mountRedactor({
    canvasWrap: document.getElementById('edit-canvas-wrap'),
    canvas: document.getElementById('edit-canvas'),
    redactCanvas: document.getElementById('pdf-redact-canvas'),
    getActivePageRef: () => {
      const p = pages[editPage];
      if (!p) return null;
      return { docIndex: p.pdfDocIndex, pageIndex: p.pageIndex, rotation: p.rotation || 0, sessionPageIndex: editPage };
    },
    getAllPages: () => pages.map(p => ({ docIndex: p.pdfDocIndex, pageIndex: p.pageIndex, rotation: p.rotation || 0 })),
    getDocBytes: (docIndex) => pdfDocs[docIndex]?.bytes || null,
  });
  // Expose to the Redact tab init, which renders the controls UI.
  window.__pdfRedactor = redactor;
  // Re-size & re-draw redaction overlay after each page render — works for
  // both the Edit and Redact tabs since they share the same preview.
  window.addEventListener('pdf-session-changed', () => {
    const tabId = window.location.hash.replace('#', '') || 'organize';
    if (tabId === 'edit' || tabId === 'redact') redactor.onPageRendered();
  });

  // ─── Phase 7: OCR-words ingestion ───────────────────────────────────
  window.addEventListener('ocr-words-ready', (ev) => {
    const map = ev.detail?.pageWords;
    if (map) window.__ocrPendingWords = map;
  });
  // When modify mode turns on, if there are pending OCR words for this page,
  // replace the extracted items with the OCR ones.
  modeToggle?.addEventListener('change', async () => {
    if (modeToggle.checked && window.__ocrPendingWords) {
      // refreshTextLayer runs above; afterwards, swap in OCR words for the active page.
      const p = pages[editPage];
      if (p) {
        const sessionWords = window.__ocrPendingWords.get(editPage);
        if (sessionWords && textEditor) {
          textEditor.ingestOcrWords(sessionWords, { docIndex: p.pdfDocIndex, pageIndex: p.pageIndex, rotation: p.rotation || 0 });
          textEditor.setOcrBoxesVisible(true);
        }
      }
    }
  });

  if (pages.length > 0) checkPages();
}

/** Convert an overlay-canvas-space annotation into pdf-lib draw calls on a page. */
async function drawAnnotationOnPdfPage(outPdf, pdfPage, ann, { scale, pw, ph, pickFont, fontHelvB }) {
  const d = ann.data;
  const X = v => v / scale;
  const Y = v => ph - v / scale;

  if (ann.type === 'text') {
    pdfPage.drawText(d.text, {
      x: X(d.x), y: Y(d.y),
      size: d.fontSize / scale,
      font: pickFont(d.fontFamily),
      color: pdfRgbFromHex(d.color)
    });
    return;
  }
  if (ann.type === 'textbox') {
    // Pure rectangle frame — see drawSingleAnnotation for the
    // matching on-canvas renderer. Falls back to the legacy
    // `borderColor` field so already-placed annotations from before
    // the rework still embed correctly during the same session.
    const stroke = d.stroke || d.borderColor || '#1E1E1E';
    const opts = {
      x: X(d.x), y: Y(d.y + d.h),
      width: d.w / scale, height: d.h / scale,
      borderColor: pdfRgbFromHex(stroke),
      borderWidth: (d.strokeWidth || 1) / scale
    };
    if (d.fill) opts.color = pdfRgbFromHex(d.fill);
    pdfPage.drawRectangle(opts);
    return;
  }
  if (ann.type === 'highlight') {
    pdfPage.drawRectangle({
      x: X(d.x), y: Y(d.y + d.h),
      width: d.w / scale, height: d.h / scale,
      color: pdfRgbFromHex(d.color),
      opacity: d.opacity
    });
    return;
  }
  if (ann.type === 'underline') {
    pdfPage.drawLine({
      start: { x: X(d.x), y: Y(d.y) },
      end: { x: X(d.x + d.w), y: Y(d.y) },
      thickness: 1.5 / scale,
      color: pdfRgbFromHex(d.color)
    });
    return;
  }
  if (ann.type === 'strikethrough') {
    pdfPage.drawLine({
      start: { x: X(d.x), y: Y(d.y) },
      end: { x: X(d.x + d.w), y: Y(d.y) },
      thickness: 1.5 / scale,
      color: pdfRgbFromHex(d.color)
    });
    return;
  }
  if (ann.type === 'rect') {
    const opts = {
      x: X(d.x), y: Y(d.y + d.h),
      width: d.w / scale, height: d.h / scale,
      borderColor: pdfRgbFromHex(d.stroke),
      borderWidth: d.strokeWidth / scale
    };
    if (d.fill) opts.color = pdfRgbFromHex(d.fill);
    pdfPage.drawRectangle(opts);
    return;
  }
  if (ann.type === 'ellipse') {
    const opts = {
      x: X(d.x + d.w / 2),
      y: Y(d.y + d.h / 2),
      xScale: Math.abs(d.w / 2) / scale,
      yScale: Math.abs(d.h / 2) / scale,
      borderColor: pdfRgbFromHex(d.stroke),
      borderWidth: d.strokeWidth / scale
    };
    if (d.fill) opts.color = pdfRgbFromHex(d.fill);
    pdfPage.drawEllipse(opts);
    return;
  }
  if (ann.type === 'line') {
    pdfPage.drawLine({
      start: { x: X(d.x1), y: Y(d.y1) },
      end: { x: X(d.x2), y: Y(d.y2) },
      thickness: d.strokeWidth / scale,
      color: pdfRgbFromHex(d.stroke)
    });
    return;
  }
  if (ann.type === 'arrow') {
    pdfPage.drawLine({
      start: { x: X(d.x1), y: Y(d.y1) },
      end: { x: X(d.x2), y: Y(d.y2) },
      thickness: d.strokeWidth / scale,
      color: pdfRgbFromHex(d.stroke)
    });
    const angle = Math.atan2(d.y2 - d.y1, d.x2 - d.x1);
    const head = Math.max(6, d.strokeWidth * 4);
    const tipX = X(d.x2), tipY = Y(d.y2);
    const baseLX = X(d.x2 - head * Math.cos(angle - Math.PI / 6));
    const baseLY = Y(d.y2 - head * Math.sin(angle - Math.PI / 6));
    const baseRX = X(d.x2 - head * Math.cos(angle + Math.PI / 6));
    const baseRY = Y(d.y2 - head * Math.sin(angle + Math.PI / 6));
    pdfPage.drawLine({ start: { x: tipX, y: tipY }, end: { x: baseLX, y: baseLY }, thickness: d.strokeWidth / scale, color: pdfRgbFromHex(d.stroke) });
    pdfPage.drawLine({ start: { x: tipX, y: tipY }, end: { x: baseRX, y: baseRY }, thickness: d.strokeWidth / scale, color: pdfRgbFromHex(d.stroke) });
    return;
  }
  if (ann.type === 'draw') {
    for (let i = 0; i < d.path.length - 1; i++) {
      pdfPage.drawLine({
        start: { x: X(d.path[i].x), y: Y(d.path[i].y) },
        end: { x: X(d.path[i + 1].x), y: Y(d.path[i + 1].y) },
        thickness: d.width / scale,
        color: pdfRgbFromHex(d.color)
      });
    }
    return;
  }
  if (ann.type === 'image') {
    const bytes = dataUrlToBytes(d.src);
    const mime = (d.mime || mimeFromDataUrl(d.src)).toLowerCase();
    const embedded = mime === 'image/jpeg' || mime === 'image/jpg'
      ? await outPdf.embedJpg(bytes)
      : await outPdf.embedPng(bytes);
    pdfPage.drawImage(embedded, {
      x: X(d.x),
      y: Y(d.y + d.h),
      width: d.w / scale,
      height: d.h / scale,
      opacity: Math.max(0.05, Math.min(1, d.opacity ?? 1))
    });
    return;
  }
  if (ann.type === 'stamp') {
    const scaleX = d.w / scale;
    const scaleY = d.h / scale;
    const cx = X(d.x + d.w / 2);
    const cy = Y(d.y + d.h / 2);
    const rotation = PDFLib.degrees(15);
    pdfPage.drawRectangle({
      x: cx - scaleX / 2, y: cy - scaleY / 2,
      width: scaleX, height: scaleY,
      borderColor: PDFLib.rgb(0.83, 0.18, 0.18),
      borderWidth: 2 / scale,
      rotate: rotation
    });
    pdfPage.drawText(d.label, {
      x: cx - scaleX * 0.4,
      y: cy - scaleY * 0.15,
      size: (d.h * 0.5) / scale,
      font: fontHelvB,
      color: PDFLib.rgb(0.83, 0.18, 0.18),
      rotate: rotation
    });
    return;
  }
  if (ann.type === 'stickyNote') {
    const size = 20 / scale;
    pdfPage.drawRectangle({
      x: X(d.x), y: Y(d.y + 20),
      width: size, height: size,
      color: PDFLib.rgb(1, 0.88, 0.4),
      borderColor: PDFLib.rgb(0.7, 0.54, 0),
      borderWidth: 1 / scale
    });
    pdfPage.drawText('Note: ' + d.text, {
      x: X(d.x + 22),
      y: Y(d.y + 12),
      size: 9 / scale,
      font: pickFont('Helvetica'),
      color: PDFLib.rgb(0.35, 0.27, 0)
    });
    return;
  }
  if (ann.type === 'link') {
    try {
      const linkAnnot = outPdf.context.obj({
        Type: 'Annot',
        Subtype: 'Link',
        Rect: [
          X(d.x),
          Y(d.y + d.h),
          X(d.x + d.w),
          Y(d.y)
        ],
        Border: [0, 0, 0],
        A: {
          Type: 'Action',
          S: 'URI',
          URI: PDFLib.PDFString.of(d.url)
        }
      });
      const ref = outPdf.context.register(linkAnnot);
      const existing = pdfPage.node.Annots();
      if (existing) {
        existing.push(ref);
      } else {
        pdfPage.node.set(PDFLib.PDFName.of('Annots'), outPdf.context.obj([ref]));
      }
    } catch (e) {
      console.warn('Link annotation failed:', e);
    }
    return;
  }
}

/** Sign tab: draw/type/upload signature and place on PDF pages. Signatures stored in localStorage. */
function initSignTab() {
  const c = document.getElementById('tab-sign');
  c.innerHTML = `
    <div class="grid-2 gap-5">
      <div>
        <h4 class="mb-3">Draw your signature</h4>
        <div style="border:2px solid var(--border-color);border-radius:var(--radius);background:white;height:180px;display:flex;align-items:center;justify-content:center;margin-bottom:var(--sp-3);">
          <canvas id="sig-canvas" width="500" height="180" style="cursor:crosshair;max-width:100%;background:white;"></canvas>
        </div>
        <div class="flex gap-2 mb-3">
          <button class="btn btn-secondary btn-sm" id="sig-clear">Clear</button>
          <button class="btn btn-primary btn-sm" id="sig-save">Save</button>
        </div>

        <h4 class="mb-2">Or type</h4>
        <div class="flex gap-2 mb-3 flex-wrap">
          <input type="text" id="sig-type-input" placeholder="Your name" style="flex:1;min-width:160px;">
          <select id="sig-type-font" style="width:160px;">
            <option value="cursive">Cursive</option>
            <option value="serif">Serif</option>
            <option value="sans-serif">Sans-serif</option>
            <option value="monospace">Monospace</option>
          </select>
          <button class="btn btn-secondary btn-sm" id="sig-type-save">Use typed</button>
        </div>

        <h4 class="mb-2">Or upload image</h4>
        <input type="file" accept="image/png,image/jpeg,image/jpg" id="sig-upload">
      </div>

      <div>
        <h4 class="mb-3">Place signature</h4>
        <div id="sig-preview-panel" class="mb-3" style="border:1px solid var(--border-color);border-radius:var(--radius);padding:10px;background:var(--bg-color);">
          <p class="text-sm text-tertiary mb-2">No signature saved yet.</p>
          <img id="sig-preview-img" alt="Signature preview" class="hidden" style="max-width:100%;max-height:90px;background:white;border:1px solid var(--border-light);padding:4px;border-radius:4px;">
        </div>

        <div class="input-group">
          <label class="checkbox"><input type="checkbox" id="sig-add-date" checked> Add date stamp next to signature</label>
        </div>
        <div class="input-group">
          <label class="input-label">Date</label>
          <input type="date" id="sig-date">
        </div>
        <div class="input-group">
          <label class="input-label">Signature width (points)</label>
          <input type="number" id="sig-width" value="140" min="40" max="400">
        </div>

        <div id="sig-no-pdf" class="text-sm text-tertiary mb-2">Import a PDF first to place signatures.</div>
        <div id="sig-workspace" class="hidden">
          <p class="text-sm text-secondary mb-2">Click on the preview to place your signature — drag with the mouse or finger to fine-tune position. Click an existing signature to grab it; press <kbd>Delete</kbd> to remove the selected one. Use the preview's ← / → buttons to change pages.</p>
          <div class="flex items-center gap-2 mb-2 flex-wrap">
            <button class="btn btn-ghost btn-sm" id="sig-undo">Undo</button>
            <div style="flex:1;"></div>
            <button class="btn btn-primary btn-sm" id="sig-apply">Apply & Download</button>
          </div>
        </div>
      </div>
    </div>
  `;

  const canvas = c.querySelector('#sig-canvas');
  const ctx = canvas.getContext('2d');
  let drawing = false;

  try {
    const el = c.querySelector('#sig-date');
    el.value = new Date().toISOString().split('T')[0];
  } catch { /* ignore */ }

  ctx.strokeStyle = '#1E1E1E';
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  function sigCoords(e) {
    const rect = canvas.getBoundingClientRect();
    const cx = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
    const cy = (e.touches ? e.touches[0].clientY : e.clientY) - rect.top;
    return { x: cx * (canvas.width / rect.width), y: cy * (canvas.height / rect.height) };
  }
  canvas.addEventListener('mousedown', e => { drawing = true; const p = sigCoords(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); });
  canvas.addEventListener('mousemove', e => { if (!drawing) return; const p = sigCoords(e); ctx.lineTo(p.x, p.y); ctx.stroke(); });
  canvas.addEventListener('mouseup', () => drawing = false);
  canvas.addEventListener('mouseleave', () => drawing = false);
  canvas.addEventListener('touchstart', e => { e.preventDefault(); drawing = true; const p = sigCoords(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); });
  canvas.addEventListener('touchmove', e => { e.preventDefault(); if (!drawing) return; const p = sigCoords(e); ctx.lineTo(p.x, p.y); ctx.stroke(); });
  canvas.addEventListener('touchend', () => drawing = false);

  function refreshSigPreview() {
    const saved = localStorage.getItem('fernwork_signature');
    const img = c.querySelector('#sig-preview-img');
    const panel = c.querySelector('#sig-preview-panel');
    if (saved) {
      img.src = saved;
      img.classList.remove('hidden');
      const p = panel.querySelector('p');
      if (p) p.remove();
    } else {
      img.classList.add('hidden');
      if (!panel.querySelector('p')) {
        const p = document.createElement('p');
        p.className = 'text-sm text-tertiary mb-2';
        p.textContent = 'No signature saved yet.';
        panel.insertBefore(p, img);
      }
    }
  }
  refreshSigPreview();

  c.querySelector('#sig-clear').addEventListener('click', () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  });

  c.querySelector('#sig-save').addEventListener('click', () => {
    const tmp = document.createElement('canvas');
    tmp.width = canvas.width;
    tmp.height = canvas.height;
    const tctx = tmp.getContext('2d');
    tctx.drawImage(canvas, 0, 0);
    try {
      localStorage.setItem('fernwork_signature', tmp.toDataURL('image/png'));
      refreshSigPreview();
      showToast('Signature saved', 'success');
    } catch {
      showToast('Failed to save signature', 'error');
    }
  });

  c.querySelector('#sig-type-save').addEventListener('click', () => {
    const text = c.querySelector('#sig-type-input').value.trim();
    const font = c.querySelector('#sig-type-font').value;
    if (!text) { showToast('Type your name first', 'info'); return; }
    const typedCanvas = document.createElement('canvas');
    typedCanvas.width = 600;
    typedCanvas.height = 180;
    const tctx = typedCanvas.getContext('2d');
    tctx.fillStyle = '#1E1E1E';
    tctx.font = `italic 64px ${font}`;
    tctx.textBaseline = 'middle';
    tctx.fillText(text, 20, 90);
    try {
      localStorage.setItem('fernwork_signature', typedCanvas.toDataURL('image/png'));
      refreshSigPreview();
      showToast('Typed signature saved', 'success');
    } catch {
      showToast('Failed to save signature', 'error');
    }
  });

  c.querySelector('#sig-upload').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        localStorage.setItem('fernwork_signature', reader.result);
        refreshSigPreview();
        showToast('Signature uploaded', 'success');
      } catch {
        showToast('Failed to save signature', 'error');
      }
    };
    reader.readAsDataURL(file);
  });

  // ── Placement state ──
  // placements: [{ pageIdx, xFrac, yFrac, widthPts, date: string|null }]
  //
  // xFrac / yFrac are the placement's TOP-LEFT corner in fractions of
  // the page bitmap (0..1 each). We deliberately don't store pixel
  // coordinates — every render the overlay canvas re-resolves them
  // against the current page canvas size, so zooming, switching pages
  // or resizing the workbench can't drift the markers off-target.
  let placements = [];
  let sigPage = 0;

  // Overlay state — the cursor ghost / drag affordance / selection
  // outline are all rendered into a single `<canvas class="sig-overlay">`
  // that sits absolutely positioned exactly over the page bitmap.
  let cursorOverlayPx = null;          // cursor pos in overlay-pixel coords
  let sigDragState = null;             // { idx, offsetXFrac, offsetYFrac, pointerId }
  let sigSelectedIdx = -1;             // currently outlined placement
  let sigDragMoved = false;            // suppress "place new" when click was a tiny drag

  // Cached HTMLImageElement for the saved signature so we don't decode
  // the base64 PNG on every overlay redraw (cursor moves can fire 100+
  // times a second).
  let cachedSigImg = null;
  let cachedSigSrc = null;
  function getSigImage() {
    const saved = localStorage.getItem('fernwork_signature');
    if (!saved) { cachedSigImg = null; cachedSigSrc = null; return null; }
    if (saved !== cachedSigSrc) {
      cachedSigSrc = saved;
      cachedSigImg = new Image();
      // When the bitmap finishes decoding, redraw so the ghost / markers
      // pop into existence with the correct aspect ratio (the first
      // frame after `Save signature` would otherwise show no ghost).
      cachedSigImg.onload = () => { try { drawSigOverlay(); } catch { /* ignore */ } };
      cachedSigImg.src = saved;
    }
    return cachedSigImg;
  }

  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

  function ensureSignOverlay() {
    const area = document.getElementById('pdf-preview-area');
    if (!area) return null;
    const pageCanvas = area.querySelector('canvas:not(.sig-overlay)');
    if (!pageCanvas) return null;
    let overlay = area.querySelector('canvas.sig-overlay');
    if (!overlay) {
      overlay = document.createElement('canvas');
      overlay.className = 'sig-overlay';
      // `pointer-events:none` so the pre-existing previewArea pointer
      // listeners (placement / drag / pan) keep getting raw events
      // without us having to re-implement event delegation. The overlay
      // is purely a visual surface.
      overlay.style.cssText = 'position:absolute;pointer-events:none;border-radius:var(--radius-sm);';
      area.style.position = 'relative';
      area.appendChild(overlay);
    }
    // Pixel buffer must match the page canvas so 1 overlay pixel == 1
    // bitmap pixel. CSS box stays glued on top via offsetTop/Left in
    // case the area's flex centering moved the canvas.
    if (overlay.width !== pageCanvas.width) overlay.width = pageCanvas.width;
    if (overlay.height !== pageCanvas.height) overlay.height = pageCanvas.height;
    overlay.style.width = pageCanvas.style.width || pageCanvas.offsetWidth + 'px';
    overlay.style.height = pageCanvas.style.height || pageCanvas.offsetHeight + 'px';
    overlay.style.top = pageCanvas.offsetTop + 'px';
    overlay.style.left = pageCanvas.offsetLeft + 'px';
    return overlay;
  }

  function pageCanvasEl() {
    return document.querySelector('#pdf-preview-area canvas:not(.sig-overlay)');
  }

  // Pixels-per-PDF-point on the overlay. PDFs author sizes in points
  // (e.g. signature width "140 pt"); the overlay paints in canvas
  // pixels, so we need this conversion to keep the on-screen size
  // honest. Reads `pageWidthPts` that `showPreview` stamps onto the
  // canvas dataset on each render.
  function pxPerPoint(overlay) {
    const pc = pageCanvasEl();
    const wp = pc ? parseFloat(pc.dataset.pageWidthPts) : 0;
    if (!overlay || !overlay.width || !wp) return 1;
    return overlay.width / wp;
  }

  function clientToOverlayPx(clientX, clientY, overlay) {
    const rect = overlay.getBoundingClientRect();
    const sx = overlay.width / Math.max(rect.width, 1);
    const sy = overlay.height / Math.max(rect.height, 1);
    return { x: (clientX - rect.left) * sx, y: (clientY - rect.top) * sy };
  }

  function placementBoxPx(p, overlay, img) {
    const ppp = pxPerPoint(overlay);
    const w = p.widthPts * ppp;
    const ratio = (img && img.naturalWidth) ? (img.naturalHeight / img.naturalWidth) : 0.32;
    const h = ratio * w;
    return {
      x: p.xFrac * overlay.width,
      y: p.yFrac * overlay.height,
      w, h,
    };
  }

  function hitTestPlacement(px, py, overlay, img) {
    if (!overlay) return -1;
    // Walk newest first so a freshly-placed sig wins over an older one
    // it overlaps.
    for (let i = placements.length - 1; i >= 0; i--) {
      const p = placements[i];
      if (p.pageIdx !== sigPage) continue;
      const box = placementBoxPx(p, overlay, img);
      if (px >= box.x && px <= box.x + box.w && py >= box.y && py <= box.y + box.h) return i;
    }
    return -1;
  }

  function drawDateLabel(ctx, anchorX, anchorY, dateStr, ppp, alpha) {
    if (!dateStr) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    // 10pt text matches the size baked in by the Apply step
    // (`page.drawText({ size: 10 })`), so the preview shows roughly
    // what the exported PDF will look like.
    const fontPx = Math.max(10, 10 * ppp);
    ctx.font = `${fontPx}px sans-serif`;
    ctx.fillStyle = '#1E1E1E';
    ctx.textBaseline = 'middle';
    ctx.fillText(dateStr, anchorX, anchorY);
    ctx.restore();
  }

  function drawPlacedMarker(ctx, overlay, p, img, isSelected) {
    const ppp = pxPerPoint(overlay);
    const box = placementBoxPx(p, overlay, img);
    if (img && img.complete && img.naturalWidth) {
      ctx.save();
      ctx.globalAlpha = 0.95;
      ctx.drawImage(img, box.x, box.y, box.w, box.h);
      ctx.restore();
    }
    if (p.date) {
      drawDateLabel(ctx, box.x + box.w + 8 * ppp, box.y + box.h / 2, p.date, ppp, 1);
    }
    // Bounding box always visible — it's the drag affordance.
    ctx.save();
    ctx.lineWidth = isSelected ? 2 : 1;
    ctx.strokeStyle = isSelected ? '#1976D2' : 'rgba(25, 118, 210, 0.55)';
    ctx.setLineDash(isSelected ? [] : [4, 3]);
    ctx.strokeRect(box.x, box.y, box.w, box.h);
    ctx.restore();
  }

  function drawCursorGhost(ctx, overlay, img) {
    if (!cursorOverlayPx || !img || !img.complete || !img.naturalWidth) return;
    const widthPts = parseInt(c.querySelector('#sig-width').value, 10) || 140;
    const date = c.querySelector('#sig-add-date').checked ? c.querySelector('#sig-date').value : null;
    const ppp = pxPerPoint(overlay);
    const w = widthPts * ppp;
    const h = (img.naturalHeight / img.naturalWidth) * w;
    const x = cursorOverlayPx.x;
    const y = cursorOverlayPx.y;
    ctx.save();
    ctx.globalAlpha = 0.45;
    ctx.drawImage(img, x, y, w, h);
    ctx.restore();
    if (date) {
      drawDateLabel(ctx, x + w + 8 * ppp, y + h / 2, date, ppp, 0.55);
    }
    ctx.save();
    ctx.strokeStyle = '#1976D2';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }

  function drawSigOverlay() {
    // Sign tab inactive → drop the overlay entirely so the shared
    // pdf-preview-area is back to its pristine state for organize /
    // other tabs that paint into the same wrapper.
    if (!c.classList.contains('active')) {
      const stale = document.querySelector('#pdf-preview-area canvas.sig-overlay');
      if (stale) stale.remove();
      return;
    }
    const overlay = ensureSignOverlay();
    if (!overlay) return;
    const ctx = overlay.getContext('2d');
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    const img = getSigImage();
    placements.forEach((p, i) => {
      if (p.pageIdx !== sigPage) return;
      drawPlacedMarker(ctx, overlay, p, img, i === sigSelectedIdx);
    });
    if (!sigDragState) drawCursorGhost(ctx, overlay, img);
  }

  function checkWorkspace() {
    if (pages.length > 0) {
      c.querySelector('#sig-no-pdf').classList.add('hidden');
      c.querySelector('#sig-workspace').classList.remove('hidden');
      if (sigPage >= pages.length) sigPage = 0;
    } else {
      c.querySelector('#sig-no-pdf').classList.remove('hidden');
      c.querySelector('#sig-workspace').classList.add('hidden');
    }
  }
  checkWorkspace();
  window.addEventListener('pdf-session-changed', checkWorkspace);

  // Live ghost preview reacts to changes in any placement-affecting
  // input — so the user can tweak width / date / toggle the date stamp
  // and see the effect at the cursor immediately, without having to
  // place + undo a throwaway signature first.
  ['sig-width', 'sig-date', 'sig-add-date'].forEach(id => {
    const el = c.querySelector('#' + id);
    if (el) el.addEventListener('input', () => { drawSigOverlay(); });
    if (el && el.tagName === 'INPUT' && el.type === 'checkbox') {
      el.addEventListener('change', () => { drawSigOverlay(); });
    }
  });

  const observer = new MutationObserver(() => {
    if (c.classList.contains('active')) {
      checkWorkspace();
      // When switching INTO the sign tab, snap our local page pointer
      // to whatever page the preview is currently showing — otherwise
      // the user could click "place" and have the signature land on
      // page 1 even though the preview is showing page 5.
      if (typeof previewFocusIndex === 'number' && previewFocusIndex >= 0) {
        sigPage = previewFocusIndex;
      }
      drawSigOverlay();
    } else {
      // Drop transient state so the next entry to the tab starts clean.
      cursorOverlayPx = null;
      sigDragState = null;
      sigSelectedIdx = -1;
      drawSigOverlay(); // clears the overlay since we're no longer active
    }
  });
  observer.observe(c, { attributes: true, attributeFilter: ['class'] });

  // ── Pointer interactions ──
  // We attach to `pdf-preview-area` (a parent of the page canvas) so
  // we receive events even when the page bitmap is replaced by a
  // re-render. The overlay canvas itself stays `pointer-events:none`
  // for the same reason.
  //
  // Why pointerdown instead of click: the `pdf-preview-pane` ancestor
  // calls preventDefault() on its own pointerdown to start panning,
  // which suppresses the synthetic click — a click listener here
  // would never fire.
  const previewArea = document.getElementById('pdf-preview-area');
  if (previewArea) {
    previewArea.addEventListener('pointerdown', (e) => {
      if (!c.classList.contains('active')) return;
      if (!pages.length) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const overlay = ensureSignOverlay();
      if (!overlay) return;

      const rect = overlay.getBoundingClientRect();
      const xFrac = (e.clientX - rect.left) / rect.width;
      const yFrac = (e.clientY - rect.top) / rect.height;
      // Outside the page bitmap → let the pan handler take over.
      if (xFrac < 0 || xFrac > 1 || yFrac < 0 || yFrac > 1) return;

      const overlayPos = clientToOverlayPx(e.clientX, e.clientY, overlay);
      const img = getSigImage();
      const hitIdx = hitTestPlacement(overlayPos.x, overlayPos.y, overlay, img);

      if (hitIdx >= 0) {
        // Picked up an existing placement — start drag mode.
        e.stopPropagation();
        e.preventDefault();
        sigSelectedIdx = hitIdx;
        const p = placements[hitIdx];
        sigDragState = {
          idx: hitIdx,
          offsetXFrac: xFrac - p.xFrac,
          offsetYFrac: yFrac - p.yFrac,
          pointerId: e.pointerId,
        };
        sigDragMoved = false;
        try { previewArea.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        previewArea.style.cursor = 'grabbing';
        drawSigOverlay();
        return;
      }

      // Empty space → place a new signature, if one is saved.
      const saved = localStorage.getItem('fernwork_signature');
      if (!saved) { showToast('Save or upload a signature first', 'info'); return; }

      e.stopPropagation();
      e.preventDefault();

      const widthPts = parseInt(c.querySelector('#sig-width').value, 10) || 140;
      const date = c.querySelector('#sig-add-date').checked ? c.querySelector('#sig-date').value : null;
      placements.push({ pageIdx: sigPage, xFrac, yFrac, widthPts, date });
      sigSelectedIdx = placements.length - 1;
      // Treat the placement itself as the start of a drag, so the user
      // can immediately fine-tune position by continuing to hold &
      // drag the same pointer. Matches the "press → drag → release"
      // gesture that feels right for placing things.
      sigDragState = {
        idx: sigSelectedIdx,
        offsetXFrac: 0,
        offsetYFrac: 0,
        pointerId: e.pointerId,
      };
      sigDragMoved = false;
      try { previewArea.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      previewArea.style.cursor = 'grabbing';
      drawSigOverlay();
      showToast('Signature placed — drag to fine-tune, or click Apply to download', 'success');
    });

    previewArea.addEventListener('pointermove', (e) => {
      if (!c.classList.contains('active')) return;
      if (!pages.length) return;
      const overlay = document.querySelector('#pdf-preview-area canvas.sig-overlay');
      if (!overlay) return;
      const rect = overlay.getBoundingClientRect();
      const xFrac = (e.clientX - rect.left) / rect.width;
      const yFrac = (e.clientY - rect.top) / rect.height;

      if (sigDragState && e.pointerId === sigDragState.pointerId) {
        const p = placements[sigDragState.idx];
        if (!p) return;
        p.xFrac = clamp01(xFrac - sigDragState.offsetXFrac);
        p.yFrac = clamp01(yFrac - sigDragState.offsetYFrac);
        sigDragMoved = true;
        e.preventDefault();
        drawSigOverlay();
        return;
      }

      // Cursor ghost only inside canvas bounds. Outside the page
      // bitmap there's nothing to anchor the ghost to, and we don't
      // want to leave a stale ghost hanging in the preview's margins.
      if (xFrac < 0 || xFrac > 1 || yFrac < 0 || yFrac > 1) {
        if (cursorOverlayPx) { cursorOverlayPx = null; drawSigOverlay(); }
        previewArea.style.cursor = '';
        return;
      }
      cursorOverlayPx = clientToOverlayPx(e.clientX, e.clientY, overlay);
      const img = getSigImage();
      const hitIdx = hitTestPlacement(cursorOverlayPx.x, cursorOverlayPx.y, overlay, img);
      previewArea.style.cursor = hitIdx >= 0 ? 'grab' : (img ? 'crosshair' : '');
      drawSigOverlay();
    });

    const endDrag = (e) => {
      if (!sigDragState || e.pointerId !== sigDragState.pointerId) return;
      try { previewArea.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      sigDragState = null;
      sigDragMoved = false;
      previewArea.style.cursor = '';
      // For touch / pen, pointermove won't fire after lift-off, so the
      // ghost would otherwise stay frozen at the last position.
      if (e.pointerType !== 'mouse') cursorOverlayPx = null;
      drawSigOverlay();
    };
    previewArea.addEventListener('pointerup', endDrag);
    previewArea.addEventListener('pointercancel', endDrag);
    previewArea.addEventListener('pointerleave', () => {
      if (sigDragState) return; // mid-drag — pointercancel will clean up
      if (cursorOverlayPx) { cursorOverlayPx = null; drawSigOverlay(); }
    });
  }

  c.querySelector('#sig-undo').addEventListener('click', () => {
    const last = [...placements].reverse().findIndex(p => p.pageIdx === sigPage);
    if (last >= 0) {
      const realIdx = placements.length - 1 - last;
      placements.splice(realIdx, 1);
      if (sigSelectedIdx >= placements.length) sigSelectedIdx = -1;
      drawSigOverlay();
      showToast('Undone', 'info');
    }
  });

  // Delete the currently-selected placement with Delete / Backspace,
  // and deselect on ESC. Both are no-ops if the sign tab isn't active
  // or if a form input has focus, so they don't fight the rest of the
  // UI.
  document.addEventListener('keydown', (e) => {
    if (!c.classList.contains('active')) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && sigSelectedIdx >= 0 && sigSelectedIdx < placements.length) {
      placements.splice(sigSelectedIdx, 1);
      sigSelectedIdx = -1;
      drawSigOverlay();
      e.preventDefault();
    } else if (e.key === 'Escape' && sigSelectedIdx >= 0) {
      sigSelectedIdx = -1;
      drawSigOverlay();
    }
  });

  // ── Page navigation hooks ──
  // These are called by the shared preview chrome (`goPreviewRelative`)
  // so we don't have to duplicate prev/next buttons inside this panel.
  signGetPage = () => sigPage;
  signGoToPage = async (pageIdx) => {
    const clamped = Math.max(0, Math.min(pages.length - 1, pageIdx));
    if (clamped !== sigPage) {
      sigPage = clamped;
      sigSelectedIdx = -1;
      pages.forEach((p, i) => { p.selected = i === sigPage; });
      selectedPages = new Set(pages.filter(p => p.selected).map(p => p.id));
      await showPreview(sigPage, { force: true });
      // showPreview triggers signOnPreviewRendered, which redraws.
    }
    return clamped;
  };
  // Re-attach + redraw the overlay whenever the preview canvas is
  // re-rendered (page change, zoom, session change). `showPreview`
  // wipes `pdf-preview-area`'s contents on every call, so the overlay
  // would otherwise be lost; ensureSignOverlay re-creates it.
  signOnPreviewRendered = (pageIdx) => {
    if (typeof pageIdx === 'number' && pageIdx >= 0) sigPage = pageIdx;
    if (c.classList.contains('active')) drawSigOverlay();
  };

  c.querySelector('#sig-apply').addEventListener('click', async () => {
    if (!placements.length) { showToast('Place at least one signature first', 'info'); return; }
    const saved = localStorage.getItem('fernwork_signature');
    if (!saved) { showToast('Save a signature first', 'info'); return; }
    try {
      showToast('Embedding signatures…', 'info');
      const outPdf = await buildOutputPdfFromSession();
      const dataUrl = saved;
      const base64 = dataUrl.split(',')[1];
      const bin = atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      let sigImage;
      if (dataUrl.startsWith('data:image/png')) sigImage = await outPdf.embedPng(bytes);
      else sigImage = await outPdf.embedJpg(bytes);
      const font = await outPdf.embedFont(PDFLib.StandardFonts.Helvetica);

      const pdfPages = outPdf.getPages();
      for (const p of placements) {
        if (p.pageIdx >= pdfPages.length) continue;
        const page = pdfPages[p.pageIdx];
        const { width: pw, height: ph } = page.getSize();
        const w = p.widthPts;
        const h = (sigImage.height / sigImage.width) * w;
        const x = p.xFrac * pw;
        const y = ph - p.yFrac * ph - h;
        page.drawImage(sigImage, { x, y, width: w, height: h });
        if (p.date) {
          page.drawText(p.date, {
            x: x + w + 8,
            y: y + h / 2 - 5,
            size: 10,
            font,
            color: PDFLib.rgb(0.11, 0.11, 0.11)
          });
        }
      }

      const pdfBytes = await outPdf.save();
      downloadBlob(new Blob([pdfBytes], { type: 'application/pdf' }), 'signed.pdf');
      showToast('Signed PDF downloaded', 'success');
    } catch (e) {
      showToast('Sign failed: ' + e.message, 'error');
    }
  });
}

/** Security tab:
 *  - "Unlock" decrypts a password-protected PDF by rendering via pdf.js (which handles
 *    password/decryption) and rebuilding a flat, unencrypted PDF from the rendered pages.
 *    This is lossy (rasterised) but 100% client-side and works for any reader-supported
 *    encryption scheme. Output is an image-PDF without the original vector text.
 *  - "Restrict" sets cooperative permission flags via pdf-lib's low-level /Encrypt
 *    dictionary. NOT cryptographic — compliant viewers will honour the flags (no-print,
 *    no-edit) but determined users can bypass them. Clearly labelled in UI.
 *  - "Flatten annotations" bakes in all widgets/annotations so they can't be edited. */
function initSecurityTab() {
  const c = document.getElementById('tab-security');
  c.innerHTML = `
    <div class="warning-banner mb-4">
      <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
      <span><strong>About client-side PDF security:</strong> Real AES encryption requires a large WASM library. We provide <em>cooperative permission flags</em> (honoured by compliant readers) and a <em>rasterise-unlock</em> for password-protected PDFs. For strict legal encryption, use a desktop tool.</span>
    </div>

    <div class="grid-2 gap-5">
      <div>
        <h4 class="mb-3 inline-icon-label">${icon('lock')} Restrict permissions (flags only)</h4>
        <p class="text-sm text-secondary mb-3">Sets /Encrypt permission flags. No cryptographic protection — works as a "please don't" marker for compliant viewers.</p>
        <div class="input-group">
          <label class="checkbox"><input type="checkbox" id="sec-restrict-print" checked> Restrict printing</label>
        </div>
        <div class="input-group">
          <label class="checkbox"><input type="checkbox" id="sec-restrict-edit" checked> Restrict editing</label>
        </div>
        <div class="input-group">
          <label class="checkbox"><input type="checkbox" id="sec-restrict-copy"> Restrict copy/extract</label>
        </div>
        <div class="input-group">
          <label class="checkbox"><input type="checkbox" id="sec-restrict-annotate"> Restrict annotations</label>
        </div>
        <button class="btn btn-primary btn-sm" id="sec-apply-restrict">Apply restrictions & Download</button>
      </div>

      <div>
        <h4 class="mb-3 inline-icon-label">${icon('unlock')} Unlock password-protected PDF</h4>
        <p class="text-sm text-secondary mb-3">Drop a password-protected PDF and enter its password. The output will be a decrypted, rasterised copy (images, not editable text).</p>
        <input type="file" accept=".pdf,application/pdf" id="sec-unlock-file" class="mb-2">
        <div class="input-group">
          <label class="input-label">Password</label>
          <input type="password" id="sec-unlock-pw" placeholder="Current password">
        </div>
        <div class="input-group">
          <label class="input-label">Render DPI (higher = better quality, bigger file)</label>
          <input type="number" id="sec-unlock-dpi" value="150" min="72" max="300">
        </div>
        <button class="btn btn-secondary btn-sm" id="sec-unlock-btn">Unlock & Download</button>
        <div id="sec-unlock-progress" class="hidden mt-3">
          <div class="progress-bar"><div class="progress-bar-fill" id="sec-unlock-fill"></div></div>
          <p class="text-sm text-secondary mt-1" id="sec-unlock-text">Processing…</p>
        </div>
      </div>
    </div>

    <div style="margin-top:var(--sp-5);">
      <h4 class="mb-3 inline-icon-label">${icon('stamp')} Flatten annotations</h4>
      <p class="text-sm text-secondary mb-3">Turns form fields and annotations into static content so they can no longer be edited.</p>
      <button class="btn btn-ghost btn-sm" id="sec-flatten-btn">Flatten & Download</button>
    </div>

    <div style="margin-top:var(--sp-5);">
      <h4 class="mb-3 inline-icon-label">${icon('square')} Redact content (true removal)</h4>
      <p class="text-sm text-secondary mb-3">
        Need to permanently remove text or images? Use the
        <a href="#redact"><strong>Redact</strong></a> tab.
        It rasterises the marked regions so the underlying text is destroyed and cannot be recovered by copy/paste or OCR.
      </p>
      <p class="text-xs text-tertiary"><em>Drawing a black rectangle in <strong>Edit Content → Add Content</strong> is purely cosmetic — the text below the rectangle remains in the PDF stream.</em></p>
    </div>
  `;

  c.querySelector('#sec-apply-restrict').addEventListener('click', async () => {
    if (!pages.length) { showToast('Import a PDF above first', 'info'); return; }
    try {
      showToast('Applying permission flags…', 'info');
      const outPdf = await buildOutputPdfFromSession();
      const noPrint = c.querySelector('#sec-restrict-print').checked;
      const noEdit = c.querySelector('#sec-restrict-edit').checked;
      const noCopy = c.querySelector('#sec-restrict-copy').checked;
      const noAnnot = c.querySelector('#sec-restrict-annotate').checked;

      // Build permission flag bitmask per ISO 32000-1 Table 22. Bit numbering is 1-indexed.
      // Default all allowed = all bits 1. Turn off bits we want to restrict.
      // Bit 3 = print, 4 = modify, 5 = copy/extract, 6 = annotations
      let perms = 0xFFFFFFFC; // bits 1-2 reserved 0, rest 1
      if (noPrint) perms &= ~(1 << 2);
      if (noEdit) perms &= ~(1 << 3);
      if (noCopy) perms &= ~(1 << 4);
      if (noAnnot) perms &= ~(1 << 5);

      // low-level Encrypt dictionary (V=1, R=2, standard security handler, no user pw)
      const encryptDict = outPdf.context.obj({
        Filter: 'Standard',
        V: 1,
        R: 2,
        Length: 40,
        P: PDFLib.PDFNumber.of(perms | 0),
        O: PDFLib.PDFString.of('0000000000000000000000000000000000000000'),
        U: PDFLib.PDFString.of('0000000000000000000000000000000000000000')
      });
      const encryptRef = outPdf.context.register(encryptDict);
      outPdf.context.trailerInfo.Encrypt = encryptRef;

      const bytes = await outPdf.save({ useObjectStreams: false });
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'restricted.pdf');
      showToast('Permission flags applied. Download started.', 'success');
    } catch (e) {
      showToast('Failed: ' + e.message, 'error');
    }
  });

  c.querySelector('#sec-unlock-btn').addEventListener('click', async () => {
    const fileInput = c.querySelector('#sec-unlock-file');
    const file = fileInput.files?.[0];
    if (!file) { showToast('Choose a PDF file first', 'info'); return; }
    const pw = c.querySelector('#sec-unlock-pw').value;
    const dpi = parseInt(c.querySelector('#sec-unlock-dpi').value, 10) || 150;
    const progress = c.querySelector('#sec-unlock-progress');
    const fill = c.querySelector('#sec-unlock-fill');
    const text = c.querySelector('#sec-unlock-text');

    progress.classList.remove('hidden');
    fill.style.width = '0%';
    text.textContent = 'Loading PDF…';
    try {
      const arr = new Uint8Array(await file.arrayBuffer());
      const task = pdfjsLib.getDocument({ data: arr.slice(), password: pw });
      const pdf = await task.promise.catch(err => {
        if (err && (err.name === 'PasswordException' || /password/i.test(err.message || ''))) {
          throw new Error('Incorrect password or PDF uses unsupported encryption');
        }
        throw err;
      });

      const outPdf = await PDFLib.PDFDocument.create();
      const scale = dpi / 72;
      for (let i = 1; i <= pdf.numPages; i++) {
        text.textContent = `Rasterising page ${i} / ${pdf.numPages}…`;
        const page = await pdf.getPage(i);
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.88));
        const imgBytes = new Uint8Array(await blob.arrayBuffer());
        const img = await outPdf.embedJpg(imgBytes);
        const baseViewport = page.getViewport({ scale: 1 });
        const newPage = outPdf.addPage([baseViewport.width, baseViewport.height]);
        newPage.drawImage(img, { x: 0, y: 0, width: baseViewport.width, height: baseViewport.height });
        fill.style.width = Math.round((i / pdf.numPages) * 100) + '%';
      }
      await pdf.destroy();

      const bytes = await outPdf.save();
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'unlocked.pdf');
      progress.classList.add('hidden');
      showToast('Unlocked PDF downloaded', 'success');
    } catch (e) {
      progress.classList.add('hidden');
      showToast('Unlock failed: ' + e.message, 'error');
    }
  });

  c.querySelector('#sec-flatten-btn').addEventListener('click', async () => {
    if (!pages.length) { showToast('Import a PDF above first', 'info'); return; }
    try {
      showToast('Flattening…', 'info');
      const outPdf = await buildOutputPdfFromSession();
      try {
        const form = outPdf.getForm();
        form.flatten();
      } catch { /* no form */ }
      const bytes = await outPdf.save();
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'flattened.pdf');
      showToast('Flattened PDF downloaded', 'success');
    } catch (e) {
      showToast('Flatten failed: ' + e.message, 'error');
    }
  });
}

/** Shared compression profiles. */
const PDF_OPT_PROFILES = {
  'max-quality': { label: 'Max quality',   dpi: 240, quality: 0.92, stripMeta: false, keepVector: false },
  'balanced':    { label: 'Balanced',      dpi: 150, quality: 0.75, stripMeta: true,  keepVector: false },
  'min-size':    { label: 'Min size',      dpi: 100, quality: 0.55, stripMeta: true,  keepVector: false },
  'keep-vector': { label: 'Keep vector (strip metadata only)', dpi: 0, quality: 1, stripMeta: true, keepVector: true }
};

/** Compress current session to a PDF blob. If `keepVector`, use pdf-lib copyPages (no rasterisation). */
async function compressSessionPdf({ dpi, quality, stripMeta, keepVector }, onProgress) {
  if (keepVector) {
    const outPdf = await buildOutputPdfFromSession();
    if (stripMeta) {
      outPdf.setTitle('');
      outPdf.setAuthor('');
      outPdf.setSubject('');
      outPdf.setKeywords([]);
      outPdf.setCreator('');
      outPdf.setProducer('');
    }
    if (onProgress) onProgress(1);
    const bytes = await outPdf.save({ useObjectStreams: true });
    return new Blob([bytes], { type: 'application/pdf' });
  }
  const outPdf = await PDFLib.PDFDocument.create();
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const pdf = await getPdfJsDocument(page.pdfDocIndex);
    const pdfPage = await pdf.getPage(page.pageIndex + 1);
    const rot = normalizeRotation(page.rotation);
    const baseViewport = pdfPage.getViewport({ scale: 1, rotation: rot });
    const scale = dpi / 72;
    const viewport = pdfPage.getViewport({ scale, rotation: rot });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', quality));
    const imgBytes = new Uint8Array(await blob.arrayBuffer());
    const img = await outPdf.embedJpg(imgBytes);
    const newPage = outPdf.addPage([baseViewport.width, baseViewport.height]);
    newPage.drawImage(img, { x: 0, y: 0, width: baseViewport.width, height: baseViewport.height });
    if (onProgress) onProgress((i + 1) / pages.length);
  }
  if (stripMeta) {
    outPdf.setTitle('');
    outPdf.setAuthor('');
    outPdf.setSubject('');
    outPdf.setKeywords([]);
    outPdf.setCreator('');
    outPdf.setProducer('');
  }
  const resultBytes = await outPdf.save();
  return new Blob([resultBytes], { type: 'application/pdf' });
}

function initOptimizeTab() {
  document.getElementById('tab-optimize').innerHTML = `
    <h4 class="mb-3">Compress PDF</h4>
    <p class="text-sm text-secondary mb-4">Pick a preset or tune the settings manually. Re-renders pages as compressed images (except "Keep vector" which only strips metadata).</p>

    <div class="input-group">
      <label class="input-label">Profile</label>
      <select id="opt-profile">
        <option value="max-quality">Max quality (240 DPI · Q92)</option>
        <option value="balanced" selected>Balanced (150 DPI · Q75)</option>
        <option value="min-size">Min size (100 DPI · Q55)</option>
        <option value="keep-vector">Keep vector (no rasterisation, strip metadata only)</option>
        <option value="custom">Custom…</option>
      </select>
    </div>

    <div id="opt-custom-controls">
      <div class="input-group">
        <label class="input-label">Image quality: <strong id="opt-q-val">75</strong>%</label>
        <input type="range" id="opt-quality" min="10" max="100" value="75">
      </div>
      <div class="input-group">
        <label class="input-label">DPI: <strong id="opt-dpi-val">150</strong></label>
        <input type="range" id="opt-dpi" min="72" max="300" value="150" step="1">
      </div>
      <div class="flex gap-3 mb-4">
        <label class="checkbox"><input type="checkbox" id="opt-strip-meta" checked> Strip metadata</label>
      </div>
    </div>

    <button class="btn btn-primary" id="opt-compress-btn">Compress & Download</button>
    <div id="opt-progress" class="hidden mt-4">
      <div class="progress-bar"><div class="progress-bar-fill" id="opt-progress-fill"></div></div>
      <p class="text-sm text-secondary mt-2" id="opt-progress-text">Processing…</p>
    </div>
    <div id="opt-result" class="hidden mt-4"></div>
  `;

  const root = document.getElementById('tab-optimize');
  const custom = root.querySelector('#opt-custom-controls');
  const profileSel = root.querySelector('#opt-profile');

  function applyProfileToCustom(id) {
    if (id === 'custom') { custom.classList.remove('hidden'); return; }
    const prof = PDF_OPT_PROFILES[id];
    if (!prof) return;
    custom.classList.toggle('hidden', id !== 'custom');
    root.querySelector('#opt-quality').value = Math.round(prof.quality * 100);
    root.querySelector('#opt-q-val').textContent = Math.round(prof.quality * 100);
    root.querySelector('#opt-dpi').value = prof.dpi || 150;
    root.querySelector('#opt-dpi-val').textContent = prof.dpi || 150;
    root.querySelector('#opt-strip-meta').checked = prof.stripMeta;
  }
  applyProfileToCustom(profileSel.value);
  profileSel.addEventListener('change', () => applyProfileToCustom(profileSel.value));
  custom.classList.add('hidden');

  root.querySelector('#opt-quality').addEventListener('input', e => { root.querySelector('#opt-q-val').textContent = e.target.value; });
  root.querySelector('#opt-dpi').addEventListener('input', e => { root.querySelector('#opt-dpi-val').textContent = e.target.value; });

  root.querySelector('#opt-compress-btn').addEventListener('click', async () => {
    if (pages.length === 0) { showToast('Import PDFs above first', 'info'); return; }

    const profileId = profileSel.value;
    let opts;
    if (profileId === 'custom') {
      opts = {
        dpi: parseInt(root.querySelector('#opt-dpi').value, 10),
        quality: parseInt(root.querySelector('#opt-quality').value, 10) / 100,
        stripMeta: root.querySelector('#opt-strip-meta').checked,
        keepVector: false
      };
    } else {
      opts = PDF_OPT_PROFILES[profileId];
    }

    const progressDiv = root.querySelector('#opt-progress');
    const progressFill = root.querySelector('#opt-progress-fill');
    const progressText = root.querySelector('#opt-progress-text');
    const resultDiv = root.querySelector('#opt-result');
    progressDiv.classList.remove('hidden');
    resultDiv.classList.add('hidden');
    progressFill.style.width = '0%';
    progressText.textContent = 'Starting…';

    try {
      let originalSize = 0;
      pdfDocs.forEach(d => originalSize += d.bytes.length);

      const resultBlob = await compressSessionPdf(opts, (frac) => {
        const pct = Math.round(frac * 100);
        progressFill.style.width = pct + '%';
        progressText.textContent = `Compressing… ${pct}%`;
      });
      const savings = Math.round((1 - resultBlob.size / originalSize) * 100);

      progressDiv.classList.add('hidden');
      resultDiv.classList.remove('hidden');
      resultDiv.innerHTML = `
        <div class="card">
          <div class="card-body">
            <div class="flex items-center gap-4">
              <div>
                <p class="text-sm text-secondary">Profile: <strong>${PDF_OPT_PROFILES[profileId]?.label || 'Custom'}</strong></p>
                <p class="text-sm text-secondary">Original: <strong>${formatFileSize(originalSize)}</strong></p>
                <p class="text-sm text-secondary">Output: <strong>${formatFileSize(resultBlob.size)}</strong></p>
                <p class="text-sm" style="color:${savings > 0 ? 'var(--green)' : 'var(--red)'};font-weight:600;">
                  ${savings > 0 ? '↓' : '↑'} ${Math.abs(savings)}% ${savings > 0 ? 'smaller' : 'larger'}
                </p>
              </div>
              <button class="btn btn-primary btn-sm" id="opt-download">Download</button>
            </div>
          </div>
        </div>
      `;
      root.querySelector('#opt-download').addEventListener('click', () => {
        downloadBlob(resultBlob, 'compressed.pdf');
      });
      showToast('Compression complete', 'success');
    } catch (e) {
      progressDiv.classList.add('hidden');
      showToast('Compression failed: ' + e.message, 'error');
    }
  });
}

function initOcrTab() {
  const c = document.getElementById('tab-ocr');
  c.innerHTML = `
    <div class="warning-banner">
      <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
      <span><strong>Large download required:</strong> Tesseract.js (~15 MB) will be downloaded when you start OCR processing.</span>
    </div>
    <h4 class="mb-3">Optical Character Recognition</h4>
    <p class="text-sm text-secondary mb-4">Extract text from scanned PDF pages using Tesseract.js (runs entirely in your browser).</p>
    <div class="input-group">
      <label class="input-label">Language</label>
      <select id="ocr-lang" style="width:200px;">
        <option value="eng">English</option>
        <option value="deu">German</option>
        <option value="fra">French</option>
        <option value="spa">Spanish</option>
        <option value="ita">Italian</option>
        <option value="por">Portuguese</option>
        <option value="chi_sim">Chinese (Simplified)</option>
        <option value="jpn">Japanese</option>
      </select>
    </div>
    <div class="input-group">
      <label class="input-label">Pages to process</label>
      <input type="text" id="ocr-pages" placeholder="All (or e.g. 1-3, 5)" style="width:200px;">
    </div>
    <button class="btn btn-primary" id="ocr-start-btn">Start OCR</button>
    <div id="ocr-progress" class="hidden mt-4">
      <div class="progress-bar"><div class="progress-bar-fill" id="ocr-progress-fill"></div></div>
      <p class="text-sm text-secondary mt-2" id="ocr-progress-text">Loading Tesseract.js…</p>
    </div>
    <div id="ocr-result" class="hidden mt-4">
      <h4 class="mb-2">Extracted Text</h4>
      <textarea id="ocr-output" rows="12" class="code-area" readonly></textarea>
      <div class="flex gap-2 mt-2 flex-wrap">
        <button class="btn btn-secondary btn-sm" id="ocr-copy">Copy Text</button>
        <button class="btn btn-ghost btn-sm" id="ocr-download-txt">Download .txt</button>
        <div style="flex:1;"></div>
        <button class="btn btn-primary btn-sm" id="ocr-send-to-editor" disabled title="Use OCR words as editable text in the Edit Content tab">${icon('pencil')} Edit OCR words</button>
      </div>
      <p class="text-xs text-tertiary mt-2">Low-confidence words detected: <strong id="ocr-low-confidence-count">0</strong>.
      Click <em>Edit OCR words</em> to load them into the Modify Content editor (scanned pages: editing is visually destructive).</p>
    </div>
  `;

  c.querySelector('#ocr-start-btn').addEventListener('click', async () => {
    if (pages.length === 0) {
      showToast('Import PDFs above first', 'info');
      return;
    }

    const lang = c.querySelector('#ocr-lang').value;
    const pagesInput = c.querySelector('#ocr-pages').value.trim();
    const progressDiv = c.querySelector('#ocr-progress');
    const progressFill = c.querySelector('#ocr-progress-fill');
    const progressText = c.querySelector('#ocr-progress-text');
    const resultDiv = c.querySelector('#ocr-result');

    // Parse page ranges
    let pageIndices;
    if (!pagesInput) {
      pageIndices = pages.map((_, i) => i);
    } else {
      pageIndices = [];
      for (const part of pagesInput.split(',')) {
        const trimmed = part.trim();
        if (trimmed.includes('-')) {
          const [s, e] = trimmed.split('-').map(n => parseInt(n.trim()) - 1);
          for (let i = s; i <= e; i++) if (i >= 0 && i < pages.length) pageIndices.push(i);
        } else {
          const n = parseInt(trimmed) - 1;
          if (n >= 0 && n < pages.length) pageIndices.push(n);
        }
      }
    }

    if (pageIndices.length === 0) {
      showToast('No valid pages to process', 'error');
      return;
    }

    progressDiv.classList.remove('hidden');
    resultDiv.classList.add('hidden');
    progressText.textContent = 'Loading Tesseract.js…';

    try {
      // Load Tesseract
      await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5.0.4/dist/tesseract.min.js');

      const worker = await Tesseract.createWorker(lang, 1, {
        logger: m => {
          if (m.status === 'recognizing text') {
            progressFill.style.width = Math.round(m.progress * 100) + '%';
          }
        }
      });

      let allText = '';
      // Phase 7: capture word-level results so the text can be sent to the
      // inline editor (Edit Content → Modify) per page.
      window.__ocrPageWords = window.__ocrPageWords || new Map();

      for (let idx = 0; idx < pageIndices.length; idx++) {
        const pi = pageIndices[idx];
        const page = pages[pi];
        progressText.textContent = `Processing page ${idx + 1} of ${pageIndices.length}…`;

        const pdf = await getPdfJsDocument(page.pdfDocIndex);
        const pdfPage = await pdf.getPage(page.pageIndex + 1);
        const rot = normalizeRotation(page.rotation);
        const viewport = pdfPage.getViewport({ scale: 2, rotation: rot });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;

        const { data } = await worker.recognize(canvas, {}, { blocks: true, words: true });
        allText += `--- Page ${pi + 1} ---\n${data.text}\n\n`;
        // Store words in PDF user space (origin bottom-left). Tesseract gives
        // bbox in canvas pixel space (origin top-left at scale=2).
        const ph = pdfPage.view[3] - pdfPage.view[1];
        const words = (data.words || []).map(w => ({
          text: w.text,
          confidence: w.confidence,
          // Tesseract bbox: { x0, y0, x1, y1 } in canvas pixels at our scale=2.
          bbox: {
            x0: w.bbox.x0 / 2,
            y0: ph - w.bbox.y1 / 2,
            x1: w.bbox.x1 / 2,
            y1: ph - w.bbox.y0 / 2,
          },
          pageIndex: page.pageIndex,
          docIndex: page.pdfDocIndex,
          sessionPageIndex: pi,
        }));
        window.__ocrPageWords.set(pi, words);
      }

      await worker.terminate();

      // Show results
      progressDiv.classList.add('hidden');
      resultDiv.classList.remove('hidden');
      c.querySelector('#ocr-output').value = allText.trim();
      // Surface the OCR-edit affordance.
      const sendBtn = c.querySelector('#ocr-send-to-editor');
      if (sendBtn) sendBtn.disabled = false;
      const lowEl = c.querySelector('#ocr-low-confidence-count');
      if (lowEl) {
        let n = 0;
        for (const ws of window.__ocrPageWords.values()) {
          n += ws.filter(w => (w.confidence ?? 100) < 70).length;
        }
        lowEl.textContent = String(n);
      }
      showToast(`OCR complete — ${pageIndices.length} page(s) processed`, 'success');
    } catch (e) {
      progressDiv.classList.add('hidden');
      showToast('OCR failed: ' + e.message, 'error');
    }
  });

  c.querySelector('#ocr-copy')?.addEventListener('click', () => {
    const text = c.querySelector('#ocr-output').value;
    if (text) {
      import('../../assets/utils.js').then(m => m.copyToClipboard(text));
    }
  });

  c.querySelector('#ocr-send-to-editor')?.addEventListener('click', () => {
    if (!window.__ocrPageWords || window.__ocrPageWords.size === 0) {
      showToast('Run OCR first', 'info');
      return;
    }
    // Switch to the Edit tab and trigger ingestion via a custom event.
    window.dispatchEvent(new CustomEvent('ocr-words-ready', { detail: { pageWords: window.__ocrPageWords } }));
    const editBtn = document.querySelector('[data-tab="edit"]');
    if (editBtn) editBtn.click();
    showToast('Open Edit Content → toggle "Enable click-to-edit" to edit OCR words', 'success');
  });

  c.querySelector('#ocr-download-txt')?.addEventListener('click', () => {
    const text = c.querySelector('#ocr-output').value;
    if (text) {
      downloadBlob(new Blob([text], { type: 'text/plain' }), 'ocr-result.txt');
    }
  });
}

function initMetadataTab() {
  const c = document.getElementById('tab-metadata');
  c.innerHTML = `
    <h4 class="mb-3">PDF Metadata</h4>
    <p class="text-sm text-secondary mb-4">View and edit metadata of the PDF loaded in the current session (import above).</p>
    <div id="meta-no-pdf" class="text-sm text-tertiary mb-4">No PDF loaded yet.</div>
    <div class="grid-2 gap-4">
      <div class="input-group">
        <label class="input-label">Title</label>
        <input type="text" id="meta-title" placeholder="Document title">
      </div>
      <div class="input-group">
        <label class="input-label">Author</label>
        <input type="text" id="meta-author" placeholder="Author name">
      </div>
      <div class="input-group">
        <label class="input-label">Subject</label>
        <input type="text" id="meta-subject" placeholder="Document subject">
      </div>
      <div class="input-group">
        <label class="input-label">Keywords</label>
        <input type="text" id="meta-keywords" placeholder="keyword1, keyword2">
      </div>
      <div class="input-group">
        <label class="input-label">Creator</label>
        <input type="text" id="meta-creator" readonly placeholder="—">
      </div>
      <div class="input-group">
        <label class="input-label">Producer</label>
        <input type="text" id="meta-producer" readonly placeholder="—">
      </div>
      <div class="input-group">
        <label class="input-label">Creation Date</label>
        <input type="text" id="meta-created" readonly placeholder="—">
      </div>
      <div class="input-group">
        <label class="input-label">Modification Date</label>
        <input type="text" id="meta-modified" readonly placeholder="—">
      </div>
      <div class="input-group">
        <label class="input-label">Page Count</label>
        <input type="text" id="meta-pages" readonly placeholder="—">
      </div>
    </div>
    <div class="flex gap-3 mt-4">
      <button class="btn btn-primary btn-sm" id="meta-save-btn">Save Metadata & Download</button>
      <button class="btn btn-danger btn-sm" id="meta-strip-btn">Strip All Metadata</button>
    </div>
  `;

  // Read metadata from first loaded PDF
  async function loadMetadata() {
    if (pdfDocs.length === 0) return;
    try {
      const doc = await PDFLib.PDFDocument.load(pdfDocs[0].bytes);
      c.querySelector('#meta-title').value = doc.getTitle() || '';
      c.querySelector('#meta-author').value = doc.getAuthor() || '';
      c.querySelector('#meta-subject').value = doc.getSubject() || '';
      c.querySelector('#meta-keywords').value = (doc.getKeywords() || '');
      c.querySelector('#meta-creator').value = doc.getCreator() || '';
      c.querySelector('#meta-producer').value = doc.getProducer() || '';
      const cd = doc.getCreationDate();
      c.querySelector('#meta-created').value = cd ? cd.toLocaleString() : '';
      const md = doc.getModificationDate();
      c.querySelector('#meta-modified').value = md ? md.toLocaleString() : '';
      c.querySelector('#meta-pages').value = doc.getPageCount();
      c.querySelector('#meta-no-pdf').classList.add('hidden');
    } catch {}
  }

  // Observe tab activation to load metadata
  const observer = new MutationObserver(() => {
    if (c.classList.contains('active')) loadMetadata();
  });
  observer.observe(c, { attributes: true, attributeFilter: ['class'] });

  c.querySelector('#meta-save-btn').addEventListener('click', async () => {
    if (pdfDocs.length === 0) {
      showToast('Import a PDF above first', 'info');
      return;
    }
    try {
      const doc = await PDFLib.PDFDocument.load(pdfDocs[0].bytes);
      doc.setTitle(c.querySelector('#meta-title').value);
      doc.setAuthor(c.querySelector('#meta-author').value);
      doc.setSubject(c.querySelector('#meta-subject').value);
      doc.setKeywords(c.querySelector('#meta-keywords').value.split(',').map(s => s.trim()));
      doc.setModificationDate(new Date());

      const bytes = await doc.save();
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'metadata-updated.pdf');
      showToast('Metadata saved!', 'success');
    } catch (e) {
      showToast('Failed: ' + e.message, 'error');
    }
  });

  c.querySelector('#meta-strip-btn').addEventListener('click', async () => {
    if (pdfDocs.length === 0) {
      showToast('Import a PDF above first', 'info');
      return;
    }
    try {
      const doc = await PDFLib.PDFDocument.load(pdfDocs[0].bytes);
      doc.setTitle('');
      doc.setAuthor('');
      doc.setSubject('');
      doc.setKeywords([]);
      doc.setCreator('');
      doc.setProducer('');

      const bytes = await doc.save();
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'metadata-stripped.pdf');

      // Clear fields
      ['meta-title','meta-author','meta-subject','meta-keywords','meta-creator','meta-producer','meta-created','meta-modified'].forEach(id => {
        c.querySelector('#' + id).value = '';
      });

      showToast('All metadata stripped!', 'success');
    } catch (e) {
      showToast('Failed: ' + e.message, 'error');
    }
  });
}


// ═══════════════════════════════════════════════════════════════════
// PAGES TAB (search, bookmarks, watermark, headers/footers, page numbers, tables)
// ═══════════════════════════════════════════════════════════════════

function initPagesTab() {
  const c = document.getElementById('tab-pages');
  c.innerHTML = `
    <div class="pdf-subtabs mb-3" role="tablist" style="display:flex;gap:4px;flex-wrap:wrap;border-bottom:1px solid var(--border-light);padding-bottom:4px;">
      <button class="btn btn-primary btn-sm pdf-subtab active" data-sub="search">Search</button>
      <button class="btn btn-ghost btn-sm pdf-subtab" data-sub="bookmarks">Bookmarks</button>
      <button class="btn btn-ghost btn-sm pdf-subtab" data-sub="watermark">Watermark</button>
      <button class="btn btn-ghost btn-sm pdf-subtab" data-sub="headers">Header/Footer</button>
      <button class="btn btn-ghost btn-sm pdf-subtab" data-sub="numbers">Page numbers</button>
      <button class="btn btn-ghost btn-sm pdf-subtab" data-sub="tables">Tables → CSV</button>
    </div>

    <section class="pdf-subpanel" data-panel="search">
      <h4 class="mb-2">Find text</h4>
      <div class="flex gap-2 mb-3 flex-wrap">
        <input type="text" id="pages-search-input" placeholder="Search phrase…" style="flex:1;min-width:220px;">
        <label class="checkbox" style="margin:0;"><input type="checkbox" id="pages-search-case"> Case sensitive</label>
        <button class="btn btn-primary btn-sm" id="pages-search-btn">Search</button>
        <button class="btn btn-ghost btn-sm" id="pages-search-prev">↑ Prev</button>
        <button class="btn btn-ghost btn-sm" id="pages-search-next">↓ Next</button>
      </div>
      <div id="pages-search-results" class="text-sm text-secondary"></div>
    </section>

    <section class="pdf-subpanel hidden" data-panel="bookmarks">
      <h4 class="mb-2">Bookmarks / outline</h4>
      <p class="text-sm text-secondary mb-2">Built from this document's <code>/Outlines</code> table. Click an entry to jump to its page.</p>
      <div id="pages-outline-list" class="text-sm" style="max-height:400px;overflow:auto;border:1px solid var(--border-light);border-radius:var(--radius);padding:8px;">
        <span class="text-tertiary">Loading…</span>
      </div>
    </section>

    <section class="pdf-subpanel hidden" data-panel="watermark">
      <h4 class="mb-2">Add watermark</h4>
      <div class="flex gap-4 flex-wrap mb-3">
        <label class="checkbox"><input type="radio" name="wm-type" value="text" checked> Text</label>
        <label class="checkbox"><input type="radio" name="wm-type" value="image"> Image</label>
      </div>
      <div id="wm-text-opts">
        <div class="input-group">
          <label class="input-label">Text</label>
          <input type="text" id="wm-text" value="CONFIDENTIAL">
        </div>
        <div class="flex gap-3 flex-wrap mb-2">
          <div class="input-group" style="flex:0 0 120px;">
            <label class="input-label">Font size</label>
            <input type="number" id="wm-size" value="72" min="10" max="300">
          </div>
          <div class="input-group" style="flex:0 0 120px;">
            <label class="input-label">Opacity</label>
            <input type="range" id="wm-opacity" min="5" max="100" value="30">
          </div>
          <div class="input-group" style="flex:0 0 120px;">
            <label class="input-label">Color</label>
            <input type="color" id="wm-color" value="#CCCCCC">
          </div>
          <div class="input-group" style="flex:0 0 140px;">
            <label class="input-label">Rotation °</label>
            <input type="number" id="wm-rot" value="-30" min="-180" max="180">
          </div>
        </div>
      </div>
      <div id="wm-image-opts" class="hidden">
        <input type="file" accept="image/png,image/jpeg" id="wm-image-file" class="mb-2">
        <div class="flex gap-3 flex-wrap mb-2">
          <div class="input-group" style="flex:0 0 160px;">
            <label class="input-label">Scale (%)</label>
            <input type="number" id="wm-img-scale" value="50" min="5" max="200">
          </div>
          <div class="input-group" style="flex:0 0 120px;">
            <label class="input-label">Opacity</label>
            <input type="range" id="wm-img-opacity" min="5" max="100" value="40">
          </div>
        </div>
      </div>
      <div class="flex gap-3 flex-wrap items-center mb-3">
        <div class="input-group" style="flex:1;min-width:200px;margin-bottom:0;">
          <label class="input-label">Page range (blank = all)</label>
          <input type="text" id="wm-range" placeholder="e.g. 1-3, 5">
        </div>
        <label class="checkbox" style="margin:0;"><input type="radio" name="wm-rangeMode" value="all" checked> All</label>
        <label class="checkbox" style="margin:0;"><input type="radio" name="wm-rangeMode" value="odd"> Odd</label>
        <label class="checkbox" style="margin:0;"><input type="radio" name="wm-rangeMode" value="even"> Even</label>
      </div>
      <button class="btn btn-primary btn-sm" id="wm-apply">Apply watermark & Download</button>
    </section>

    <section class="pdf-subpanel hidden" data-panel="headers">
      <h4 class="mb-2">Header & footer</h4>
      <p class="text-xs text-tertiary mb-2">Available tokens: <code>{page}</code>, <code>{total}</code>, <code>{date}</code>, <code>{time}</code>, <code>{filename}</code></p>
      <div class="grid-3 gap-2 mb-2">
        <div class="input-group"><label class="input-label">Header left</label><input type="text" id="hf-hl"></div>
        <div class="input-group"><label class="input-label">Header center</label><input type="text" id="hf-hc"></div>
        <div class="input-group"><label class="input-label">Header right</label><input type="text" id="hf-hr"></div>
      </div>
      <div class="grid-3 gap-2 mb-2">
        <div class="input-group"><label class="input-label">Footer left</label><input type="text" id="hf-fl"></div>
        <div class="input-group"><label class="input-label">Footer center</label><input type="text" id="hf-fc" value="Page {page} of {total}"></div>
        <div class="input-group"><label class="input-label">Footer right</label><input type="text" id="hf-fr"></div>
      </div>
      <div class="flex gap-3 flex-wrap mb-3">
        <div class="input-group" style="flex:0 0 120px;">
          <label class="input-label">Font size</label>
          <input type="number" id="hf-size" value="10" min="6" max="30">
        </div>
        <div class="input-group" style="flex:0 0 120px;">
          <label class="input-label">Color</label>
          <input type="color" id="hf-color" value="#333333">
        </div>
        <div class="input-group" style="flex:1;min-width:200px;">
          <label class="input-label">Page range (blank = all)</label>
          <input type="text" id="hf-range" placeholder="e.g. 2-">
        </div>
      </div>
      <button class="btn btn-primary btn-sm" id="hf-apply">Apply & Download</button>
    </section>

    <section class="pdf-subpanel hidden" data-panel="numbers">
      <h4 class="mb-2">Add page numbers</h4>
      <div class="grid-2 gap-3 mb-3">
        <div class="input-group">
          <label class="input-label">Format</label>
          <select id="pn-format">
            <option value="num">1, 2, 3</option>
            <option value="roman">I, II, III</option>
            <option value="romanLower">i, ii, iii</option>
            <option value="paged">Page X of Y</option>
            <option value="bracket">- X -</option>
          </select>
        </div>
        <div class="input-group">
          <label class="input-label">Position</label>
          <select id="pn-position">
            <option value="footer-center" selected>Footer center</option>
            <option value="footer-right">Footer right</option>
            <option value="footer-left">Footer left</option>
            <option value="header-center">Header center</option>
            <option value="header-right">Header right</option>
            <option value="header-left">Header left</option>
          </select>
        </div>
        <div class="input-group">
          <label class="input-label">Start at</label>
          <input type="number" id="pn-start" value="1" min="1">
        </div>
        <div class="input-group">
          <label class="input-label">Skip first N pages</label>
          <input type="number" id="pn-skip" value="0" min="0">
        </div>
        <div class="input-group">
          <label class="input-label">Font size</label>
          <input type="number" id="pn-size" value="11" min="6" max="30">
        </div>
        <div class="input-group">
          <label class="input-label">Color</label>
          <input type="color" id="pn-color" value="#333333">
        </div>
      </div>
      <button class="btn btn-primary btn-sm" id="pn-apply">Add page numbers & Download</button>
    </section>

    <section class="pdf-subpanel hidden" data-panel="tables">
      <h4 class="mb-2">Extract tables → CSV</h4>
      <p class="text-sm text-secondary mb-2">Uses text-positioning heuristic. Works best on well-structured tables with aligned columns.</p>
      <div class="flex gap-2 mb-3 flex-wrap">
        <div class="input-group" style="flex:1;min-width:200px;margin-bottom:0;">
          <label class="input-label">Pages to scan (blank = all)</label>
          <input type="text" id="tbl-range" placeholder="e.g. 1-2">
        </div>
        <div class="input-group" style="flex:0 0 140px;margin-bottom:0;">
          <label class="input-label">Row y-tolerance (px)</label>
          <input type="number" id="tbl-ytol" value="3" min="1" max="30">
        </div>
        <div class="input-group" style="flex:0 0 140px;margin-bottom:0;">
          <label class="input-label">Column x-gap (px)</label>
          <input type="number" id="tbl-xgap" value="12" min="3" max="80">
        </div>
        <button class="btn btn-primary btn-sm" id="tbl-extract">Extract → CSV</button>
      </div>
      <textarea id="tbl-preview" class="code-area" rows="12" readonly placeholder="CSV preview will appear here…"></textarea>
      <div class="flex gap-2 mt-2">
        <button class="btn btn-secondary btn-sm" id="tbl-download">Download CSV</button>
        <button class="btn btn-ghost btn-sm" id="tbl-copy">Copy</button>
      </div>
    </section>
  `;

  const subtabs = c.querySelectorAll('.pdf-subtab');
  const panels = c.querySelectorAll('.pdf-subpanel');
  subtabs.forEach(btn => {
    btn.addEventListener('click', () => {
      subtabs.forEach(b => b.className = 'btn btn-ghost btn-sm pdf-subtab');
      btn.className = 'btn btn-primary btn-sm pdf-subtab active';
      const sub = btn.dataset.sub;
      panels.forEach(p => p.classList.toggle('hidden', p.dataset.panel !== sub));
      if (sub === 'bookmarks') void loadOutlineTree();
    });
  });

  // ─── Search ──────────────────────────────────────────────
  let searchHits = []; // [{ pageIdx, offset, length }]
  let searchIdx = -1;

  async function runSearch() {
    const q = c.querySelector('#pages-search-input').value;
    const caseSensitive = c.querySelector('#pages-search-case').checked;
    const results = c.querySelector('#pages-search-results');
    searchHits = [];
    searchIdx = -1;
    if (!q) { results.textContent = ''; return; }
    if (!pages.length) { results.textContent = 'Load a PDF first.'; return; }
    results.textContent = 'Searching…';
    const needle = caseSensitive ? q : q.toLowerCase();
    for (let pi = 0; pi < pages.length; pi++) {
      const p = pages[pi];
      const pdf = await getPdfJsDocument(p.pdfDocIndex);
      const pdfPage = await pdf.getPage(p.pageIndex + 1);
      const content = await pdfPage.getTextContent();
      const text = content.items.map(it => it.str).join(' ');
      const hay = caseSensitive ? text : text.toLowerCase();
      let pos = 0;
      while (true) {
        const k = hay.indexOf(needle, pos);
        if (k < 0) break;
        searchHits.push({ pageIdx: pi, offset: k, length: q.length, excerpt: text.substr(Math.max(0, k - 30), q.length + 60) });
        pos = k + q.length;
      }
    }
    if (!searchHits.length) {
      results.innerHTML = '<em>No matches.</em>';
      return;
    }
    results.innerHTML = `<strong>${searchHits.length}</strong> match(es) across <strong>${new Set(searchHits.map(h => h.pageIdx)).size}</strong> page(s). Use ↓ Next / ↑ Prev to jump.`;
    gotoHit(0);
  }

  function gotoHit(i) {
    if (!searchHits.length) return;
    searchIdx = (i + searchHits.length) % searchHits.length;
    const hit = searchHits[searchIdx];
    pages.forEach((p, k) => { p.selected = k === hit.pageIdx; });
    selectedPages = new Set(pages.filter(p => p.selected).map(p => p.id));
    void showPreview(hit.pageIdx, { force: true });
    const results = c.querySelector('#pages-search-results');
    results.innerHTML += `<div class="mt-1 mono text-xs">Hit ${searchIdx + 1}/${searchHits.length} — p.${hit.pageIdx + 1}: …${(hit.excerpt || '').replace(/[<>]/g, '')}…</div>`;
  }

  c.querySelector('#pages-search-btn').addEventListener('click', runSearch);
  c.querySelector('#pages-search-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(); });
  c.querySelector('#pages-search-next').addEventListener('click', () => gotoHit(searchIdx + 1));
  c.querySelector('#pages-search-prev').addEventListener('click', () => gotoHit(searchIdx - 1));

  // ─── Bookmarks ───────────────────────────────────────────
  async function loadOutlineTree() {
    const list = c.querySelector('#pages-outline-list');
    if (!pages.length) { list.innerHTML = '<span class="text-tertiary">Load a PDF first.</span>'; return; }
    try {
      const p = pages[0];
      const pdf = await getPdfJsDocument(p.pdfDocIndex);
      const outline = await pdf.getOutline();
      if (!outline || !outline.length) {
        list.innerHTML = '<span class="text-tertiary">No bookmarks in this document.</span>';
        return;
      }
      async function resolveDest(dest) {
        try {
          let d = dest;
          if (typeof d === 'string') d = await pdf.getDestination(d);
          if (!Array.isArray(d) || !d.length) return null;
          const ref = d[0];
          const pageNumber = await pdf.getPageIndex(ref);
          return pageNumber; // 0-based
        } catch { return null; }
      }
      async function renderItems(items, depth) {
        let html = '';
        for (const it of items) {
          const pageIdx = await resolveDest(it.dest);
          const label = (it.title || '(untitled)').replace(/</g, '&lt;');
          html += `<div class="pages-outline-item" data-page="${pageIdx ?? ''}" style="padding:2px 0 2px ${depth * 16}px;cursor:${pageIdx != null ? 'pointer' : 'default'};color:${pageIdx != null ? 'var(--text)' : 'var(--text-muted)'};">`;
          html += `<span>${label}${pageIdx != null ? ` <span class="text-xs text-tertiary">p.${pageIdx + 1}</span>` : ''}</span>`;
          html += `</div>`;
          if (it.items && it.items.length) {
            html += await renderItems(it.items, depth + 1);
          }
        }
        return html;
      }
      list.innerHTML = await renderItems(outline, 0);
      list.querySelectorAll('.pages-outline-item').forEach(row => {
        row.addEventListener('click', () => {
          const pi = row.dataset.page;
          if (!pi) return;
          const pageIdx = parseInt(pi, 10);
          // Map first-doc's page index to session pages
          const sessionIdx = pages.findIndex(p => p.pdfDocIndex === 0 && p.pageIndex === pageIdx);
          if (sessionIdx < 0) { showToast('Target page not in current session (may have been removed)', 'info'); return; }
          pages.forEach((p, k) => { p.selected = k === sessionIdx; });
          selectedPages = new Set(pages.filter(p => p.selected).map(p => p.id));
          void showPreview(sessionIdx, { force: true });
        });
      });
    } catch (e) {
      list.innerHTML = `<span class="text-tertiary">Failed to read outline: ${e.message}</span>`;
    }
  }

  // ─── Watermark ───────────────────────────────────────────
  c.querySelectorAll('input[name="wm-type"]').forEach(r => {
    r.addEventListener('change', () => {
      c.querySelector('#wm-text-opts').classList.toggle('hidden', r.value !== 'text' || !r.checked);
      c.querySelector('#wm-image-opts').classList.toggle('hidden', r.value !== 'image' || !r.checked);
    });
  });

  c.querySelector('#wm-apply').addEventListener('click', async () => {
    if (!pages.length) { showToast('Load a PDF first', 'info'); return; }
    const type = c.querySelector('input[name="wm-type"]:checked').value;
    const rangeMode = c.querySelector('input[name="wm-rangeMode"]:checked').value;
    const rangeStr = c.querySelector('#wm-range').value.trim();
    const indices = parsePageRange(rangeStr, pages.length).filter(i => {
      if (rangeMode === 'odd') return (i + 1) % 2 === 1;
      if (rangeMode === 'even') return (i + 1) % 2 === 0;
      return true;
    });
    if (!indices.length) { showToast('No pages selected', 'info'); return; }

    try {
      showToast('Applying watermark…', 'info');
      const outPdf = await buildOutputPdfFromSession();
      const pdfPages = outPdf.getPages();
      if (type === 'text') {
        const text = c.querySelector('#wm-text').value;
        const size = parseInt(c.querySelector('#wm-size').value, 10);
        const opacity = parseInt(c.querySelector('#wm-opacity').value, 10) / 100;
        const color = pdfRgbFromHex(c.querySelector('#wm-color').value);
        const rot = PDFLib.degrees(parseInt(c.querySelector('#wm-rot').value, 10) || 0);
        const font = await outPdf.embedFont(PDFLib.StandardFonts.HelveticaBold);
        for (const idx of indices) {
          const page = pdfPages[idx];
          const { width: w, height: h } = page.getSize();
          const textWidth = font.widthOfTextAtSize(text, size);
          page.drawText(text, {
            x: (w - textWidth) / 2,
            y: (h - size) / 2,
            size, font, color, opacity,
            rotate: rot
          });
        }
      } else {
        const file = c.querySelector('#wm-image-file').files[0];
        if (!file) { showToast('Choose an image file first', 'info'); return; }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const img = /\.png$/i.test(file.name)
          ? await outPdf.embedPng(bytes)
          : await outPdf.embedJpg(bytes);
        const scalePct = parseInt(c.querySelector('#wm-img-scale').value, 10) / 100;
        const opacity = parseInt(c.querySelector('#wm-img-opacity').value, 10) / 100;
        for (const idx of indices) {
          const page = pdfPages[idx];
          const { width: w, height: h } = page.getSize();
          const imgW = img.width * scalePct;
          const imgH = img.height * scalePct;
          page.drawImage(img, {
            x: (w - imgW) / 2,
            y: (h - imgH) / 2,
            width: imgW, height: imgH,
            opacity
          });
        }
      }
      const bytes = await outPdf.save();
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'watermarked.pdf');
      showToast(`Watermarked ${indices.length} page(s)`, 'success');
    } catch (e) {
      showToast('Watermark failed: ' + e.message, 'error');
    }
  });

  // ─── Headers / Footers ────────────────────────────────────
  function expandToken(t, ctx) {
    return (t || '')
      .replace(/\{page\}/g, ctx.page)
      .replace(/\{total\}/g, ctx.total)
      .replace(/\{date\}/g, new Date().toLocaleDateString())
      .replace(/\{time\}/g, new Date().toLocaleTimeString())
      .replace(/\{filename\}/g, ctx.filename);
  }
  c.querySelector('#hf-apply').addEventListener('click', async () => {
    if (!pages.length) { showToast('Load a PDF first', 'info'); return; }
    const indices = parsePageRange(c.querySelector('#hf-range').value.trim(), pages.length);
    if (!indices.length) { showToast('No pages selected', 'info'); return; }
    try {
      showToast('Applying headers/footers…', 'info');
      const outPdf = await buildOutputPdfFromSession();
      const pdfPages = outPdf.getPages();
      const font = await outPdf.embedFont(PDFLib.StandardFonts.Helvetica);
      const size = parseInt(c.querySelector('#hf-size').value, 10);
      const color = pdfRgbFromHex(c.querySelector('#hf-color').value);
      const hl = c.querySelector('#hf-hl').value;
      const hcTpl = c.querySelector('#hf-hc').value;
      const hr = c.querySelector('#hf-hr').value;
      const fl = c.querySelector('#hf-fl').value;
      const fc = c.querySelector('#hf-fc').value;
      const fr = c.querySelector('#hf-fr').value;
      const baseDoc = pdfDocs[0];
      for (const idx of indices) {
        const page = pdfPages[idx];
        const { width: pw, height: ph } = page.getSize();
        const ctx = { page: idx + 1, total: pdfPages.length, filename: baseDoc?.name || '' };
        const draw = (raw, x, y, align) => {
          const t = expandToken(raw, ctx);
          if (!t) return;
          const tw = font.widthOfTextAtSize(t, size);
          let xx = x;
          if (align === 'center') xx = x - tw / 2;
          else if (align === 'right') xx = x - tw;
          page.drawText(t, { x: xx, y, size, font, color });
        };
        const margin = 24;
        // Header row (y near top)
        draw(hl, margin, ph - margin, 'left');
        draw(hcTpl, pw / 2, ph - margin, 'center');
        draw(hr, pw - margin, ph - margin, 'right');
        // Footer row
        draw(fl, margin, margin - size / 2, 'left');
        draw(fc, pw / 2, margin - size / 2, 'center');
        draw(fr, pw - margin, margin - size / 2, 'right');
      }
      const bytes = await outPdf.save();
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'headers-footers.pdf');
      showToast('Header/footer applied', 'success');
    } catch (e) {
      showToast('Failed: ' + e.message, 'error');
    }
  });

  // ─── Page numbers ─────────────────────────────────────────
  c.querySelector('#pn-apply').addEventListener('click', async () => {
    if (!pages.length) { showToast('Load a PDF first', 'info'); return; }
    try {
      const format = c.querySelector('#pn-format').value;
      const position = c.querySelector('#pn-position').value;
      const startAt = parseInt(c.querySelector('#pn-start').value, 10) || 1;
      const skip = parseInt(c.querySelector('#pn-skip').value, 10) || 0;
      const size = parseInt(c.querySelector('#pn-size').value, 10) || 11;
      const color = pdfRgbFromHex(c.querySelector('#pn-color').value);

      showToast('Adding page numbers…', 'info');
      const outPdf = await buildOutputPdfFromSession();
      const pdfPages = outPdf.getPages();
      const font = await outPdf.embedFont(PDFLib.StandardFonts.Helvetica);
      const total = pdfPages.length - skip;
      for (let i = 0; i < pdfPages.length; i++) {
        if (i < skip) continue;
        const n = startAt + (i - skip);
        let label;
        switch (format) {
          case 'roman': label = toRoman(n, false); break;
          case 'romanLower': label = toRoman(n, true); break;
          case 'paged': label = `Page ${n} of ${total + startAt - 1}`; break;
          case 'bracket': label = `- ${n} -`; break;
          default: label = String(n);
        }
        const page = pdfPages[i];
        const { width: pw, height: ph } = page.getSize();
        const tw = font.widthOfTextAtSize(label, size);
        let x = pw / 2 - tw / 2;
        let y = 20;
        if (position.startsWith('header')) y = ph - 24;
        if (position.endsWith('left')) x = 24;
        else if (position.endsWith('right')) x = pw - tw - 24;
        page.drawText(label, { x, y, size, font, color });
      }
      const bytes = await outPdf.save();
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'numbered.pdf');
      showToast('Page numbers added', 'success');
    } catch (e) {
      showToast('Failed: ' + e.message, 'error');
    }
  });

  // ─── Table extraction ─────────────────────────────────────
  c.querySelector('#tbl-extract').addEventListener('click', async () => {
    if (!pages.length) { showToast('Load a PDF first', 'info'); return; }
    try {
      const yTol = parseInt(c.querySelector('#tbl-ytol').value, 10) || 3;
      const xGap = parseInt(c.querySelector('#tbl-xgap').value, 10) || 12;
      const indices = parsePageRange(c.querySelector('#tbl-range').value.trim(), pages.length);
      if (!indices.length) { showToast('No pages in range', 'info'); return; }

      showToast('Extracting tables…', 'info');
      let csvAll = '';
      for (const idx of indices) {
        const p = pages[idx];
        const pdf = await getPdfJsDocument(p.pdfDocIndex);
        const pdfPage = await pdf.getPage(p.pageIndex + 1);
        const tc = await pdfPage.getTextContent();
        const viewport = pdfPage.getViewport({ scale: 1 });
        const items = tc.items.map(it => ({
          str: it.str,
          x: it.transform[4],
          y: viewport.height - it.transform[5]
        }));
        items.sort((a, b) => a.y - b.y || a.x - b.x);

        const rows = [];
        let currentRow = null;
        let currentRowY = -Infinity;
        for (const it of items) {
          if (currentRow == null || Math.abs(it.y - currentRowY) > yTol) {
            currentRow = [];
            currentRowY = it.y;
            rows.push(currentRow);
          }
          currentRow.push(it);
        }
        const pageCsv = rows.map(row => {
          row.sort((a, b) => a.x - b.x);
          const cells = [];
          let last = null;
          for (const it of row) {
            if (last && (it.x - (last.x + last.str.length * 4)) < xGap) {
              cells[cells.length - 1] += it.str;
            } else {
              cells.push(it.str);
              last = it;
            }
          }
          return cells.map(v => {
            const s = String(v ?? '').replace(/"/g, '""');
            return /[",\n]/.test(s) ? `"${s}"` : s;
          }).join(',');
        }).filter(s => s.trim().length).join('\n');

        csvAll += `# Page ${idx + 1}\n${pageCsv}\n\n`;
      }
      c.querySelector('#tbl-preview').value = csvAll.trim();
      showToast(`Extracted from ${indices.length} page(s)`, 'success');
    } catch (e) {
      showToast('Extract failed: ' + e.message, 'error');
    }
  });

  c.querySelector('#tbl-download').addEventListener('click', () => {
    const v = c.querySelector('#tbl-preview').value;
    if (!v) { showToast('Run extraction first', 'info'); return; }
    downloadBlob(new Blob([v], { type: 'text/csv' }), 'tables.csv');
  });
  c.querySelector('#tbl-copy').addEventListener('click', () => {
    const v = c.querySelector('#tbl-preview').value;
    if (!v) return;
    void navigator.clipboard.writeText(v).then(() => showToast('Copied', 'success')).catch(() => {});
  });
}

// ═══════════════════════════════════════════════════════════════════
// FORMS TAB (fill + design)
// ═══════════════════════════════════════════════════════════════════

function initFormsTab() {
  const c = document.getElementById('tab-forms');
  c.innerHTML = `
    <div class="pdf-subtabs mb-3" role="tablist" style="display:flex;gap:4px;flex-wrap:wrap;border-bottom:1px solid var(--border-light);padding-bottom:4px;">
      <button class="btn btn-primary btn-sm pdf-subtab active" data-sub="fill">Fill</button>
      <button class="btn btn-ghost btn-sm pdf-subtab" data-sub="design">Designer</button>
    </div>

    <section class="pdf-subpanel" data-panel="fill">
      <h4 class="mb-2">Fill existing form</h4>
      <p class="text-sm text-secondary mb-3">Detects all AcroForm fields in the loaded PDF and renders editable controls below. Values are written back when you save.</p>
      <button class="btn btn-ghost btn-sm mb-2" id="forms-reload">Detect fields</button>
      <div id="forms-field-list" class="text-sm" style="max-height:380px;overflow:auto;border:1px solid var(--border-light);border-radius:var(--radius);padding:10px;"></div>
      <div class="flex gap-2 mt-3">
        <label class="checkbox"><input type="checkbox" id="forms-flatten"> Flatten on save (fields become static)</label>
        <div style="flex:1;"></div>
        <button class="btn btn-primary btn-sm" id="forms-save">Save filled PDF</button>
      </div>
    </section>

    <section class="pdf-subpanel hidden" data-panel="design">
      <h4 class="mb-2">Form designer</h4>
      <p class="text-sm text-secondary mb-2">Click and drag on the preview to place a field on the currently selected page. Configure the field type and name below before drawing.</p>
      <div class="flex gap-3 flex-wrap mb-3">
        <div class="input-group" style="flex:0 0 140px;">
          <label class="input-label">Field type</label>
          <select id="fd-type">
            <option value="text">Text</option>
            <option value="checkbox">Checkbox</option>
            <option value="dropdown">Dropdown</option>
            <option value="radio">Radio</option>
          </select>
        </div>
        <div class="input-group" style="flex:1;min-width:200px;">
          <label class="input-label">Field name</label>
          <input type="text" id="fd-name" placeholder="my_field">
        </div>
        <div class="input-group" style="flex:1;min-width:220px;">
          <label class="input-label">Options (dropdown/radio — comma-separated)</label>
          <input type="text" id="fd-options" placeholder="Yes, No, Maybe">
        </div>
      </div>
      <div class="flex gap-2 mb-2">
        <button class="btn btn-ghost btn-sm" id="fd-clear">Clear pending</button>
        <div style="flex:1;"></div>
        <button class="btn btn-primary btn-sm" id="fd-apply">Add fields & Download</button>
      </div>
      <div id="fd-pending" class="text-sm text-secondary"></div>
      <p class="text-xs text-tertiary mt-2">Fields are added to the active session PDF using pdf-lib. Radio groups share a name. Output downloads as <code>form.pdf</code>.</p>
    </section>
  `;

  const subtabs = c.querySelectorAll('.pdf-subtab');
  const panels = c.querySelectorAll('.pdf-subpanel');
  subtabs.forEach(btn => {
    btn.addEventListener('click', () => {
      subtabs.forEach(b => b.className = 'btn btn-ghost btn-sm pdf-subtab');
      btn.className = 'btn btn-primary btn-sm pdf-subtab active';
      const sub = btn.dataset.sub;
      panels.forEach(p => p.classList.toggle('hidden', p.dataset.panel !== sub));
    });
  });

  // ─── Fill ─────────────────────────────────────────────────
  let fillDoc = null;
  let fillFields = [];

  async function reloadFields() {
    const listEl = c.querySelector('#forms-field-list');
    listEl.innerHTML = '';
    if (!pdfDocs.length) { listEl.innerHTML = '<span class="text-tertiary">Load a PDF first.</span>'; return; }
    try {
      fillDoc = await PDFLib.PDFDocument.load(pdfDocs[0].bytes, { ignoreEncryption: true });
      const form = fillDoc.getForm();
      fillFields = form.getFields();
      if (!fillFields.length) {
        listEl.innerHTML = '<span class="text-tertiary">No form fields found in this PDF.</span>';
        return;
      }
      listEl.innerHTML = '';
      // Classify field by instanceof — pdf-lib's CDN (minified) mangles
      // constructor.name to short letters, so string-based matching is unreliable.
      const isText = f => f instanceof PDFLib.PDFTextField;
      const isCheck = f => f instanceof PDFLib.PDFCheckBox;
      const isDrop = f => f instanceof PDFLib.PDFDropdown || f instanceof PDFLib.PDFOptionList;
      const isRadio = f => f instanceof PDFLib.PDFRadioGroup;
      const typeLabel = f => isText(f) ? 'Text' : isCheck(f) ? 'Checkbox' : isDrop(f) ? 'Dropdown' : isRadio(f) ? 'Radio' : 'Field';
      fillFields.forEach((f, i) => {
        const row = document.createElement('div');
        row.className = 'mb-2';
        const name = f.getName();
        const type = typeLabel(f);
        row.innerHTML = `<label class="input-label">${name} <span class="text-xs text-tertiary">(${type})</span></label>`;
        const ctrl = document.createElement('div');
        ctrl.style.display = 'flex';
        ctrl.style.gap = '8px';
        if (isText(f)) {
          const input = document.createElement('input');
          input.type = 'text';
          input.value = f.getText ? (f.getText() || '') : '';
          input.style.flex = '1';
          input.dataset.fi = i;
          ctrl.appendChild(input);
        } else if (isCheck(f)) {
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.checked = f.isChecked ? f.isChecked() : false;
          input.dataset.fi = i;
          ctrl.appendChild(input);
        } else if (isDrop(f)) {
          const sel = document.createElement('select');
          try {
            for (const opt of f.getOptions()) {
              const o = document.createElement('option');
              o.value = o.textContent = opt;
              sel.appendChild(o);
            }
            const cur = f.getSelected?.() || [];
            if (cur.length) sel.value = cur[0];
          } catch { /* ignore */ }
          sel.dataset.fi = i;
          sel.style.flex = '1';
          ctrl.appendChild(sel);
        } else if (isRadio(f)) {
          try {
            for (const opt of f.getOptions()) {
              const label = document.createElement('label');
              label.className = 'checkbox';
              label.style.margin = '0 8px 0 0';
              const input = document.createElement('input');
              input.type = 'radio';
              input.name = `radio-fill-${i}`;
              input.value = opt;
              input.dataset.fi = i;
              if (f.getSelected?.() === opt) input.checked = true;
              label.appendChild(input);
              label.appendChild(document.createTextNode(' ' + opt));
              ctrl.appendChild(label);
            }
          } catch { /* ignore */ }
        } else {
          const input = document.createElement('input');
          input.type = 'text';
          input.placeholder = `(${type} — treated as text)`;
          input.dataset.fi = i;
          input.style.flex = '1';
          ctrl.appendChild(input);
        }
        row.appendChild(ctrl);
        listEl.appendChild(row);
      });
    } catch (e) {
      listEl.innerHTML = `<span class="text-tertiary">Could not read form: ${e.message}</span>`;
    }
  }
  c.querySelector('#forms-reload').addEventListener('click', reloadFields);
  window.addEventListener('pdf-session-changed', () => {
    if (c.classList.contains('active')) reloadFields();
  });

  c.querySelector('#forms-save').addEventListener('click', async () => {
    if (!fillDoc || !fillFields.length) { showToast('Detect fields first', 'info'); return; }
    try {
      c.querySelectorAll('#forms-field-list [data-fi]').forEach(el => {
        const i = parseInt(el.dataset.fi, 10);
        const f = fillFields[i];
        if (f instanceof PDFLib.PDFTextField) f.setText(el.value);
        else if (f instanceof PDFLib.PDFCheckBox) { if (el.checked) f.check(); else f.uncheck(); }
        else if ((f instanceof PDFLib.PDFDropdown || f instanceof PDFLib.PDFOptionList) && el.value) f.select(el.value);
        else if (f instanceof PDFLib.PDFRadioGroup) { if (el.checked) f.select(el.value); }
      });
      const form = fillDoc.getForm();
      try { form.updateFieldAppearances(); } catch { /* ignore */ }
      if (c.querySelector('#forms-flatten').checked) form.flatten();
      const bytes = await fillDoc.save();
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'form-filled.pdf');
      showToast('Form saved', 'success');
    } catch (e) {
      showToast('Save failed: ' + e.message, 'error');
    }
  });

  // ─── Designer ─────────────────────────────────────────────
  // pending: [{ pageIdx, type, name, xFrac, yFrac, wFrac, hFrac, options }]
  const pending = [];
  let dragStart = null;

  function refreshPendingList() {
    const el = c.querySelector('#fd-pending');
    if (!pending.length) { el.textContent = ''; return; }
    el.innerHTML = `<strong>Pending:</strong> ` + pending.map((p, i) => `#${i + 1} ${p.type} "${p.name}" p.${p.pageIdx + 1}`).join(' · ');
  }
  c.querySelector('#fd-clear').addEventListener('click', () => { pending.length = 0; refreshPendingList(); });

  const previewArea = document.getElementById('pdf-preview-area');
  if (previewArea) {
    let formDragPointerId = null;
    previewArea.addEventListener('pointerdown', (e) => {
      if (!c.classList.contains('active')) return;
      const activeSub = c.querySelector('.pdf-subtab.active')?.dataset.sub;
      if (activeSub !== 'design') return;
      // Only react to the primary mouse button (or any touch / pen).
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const canvasEl = previewArea.querySelector('canvas');
      if (!canvasEl) return;
      const rect = canvasEl.getBoundingClientRect();
      // Bail out if the pointer isn't actually on the page bitmap —
      // otherwise a click on the surrounding whitespace would start a
      // phantom drag with garbage coordinates AND swallow the pan
      // gesture from the parent pane.
      const xFrac0 = (e.clientX - rect.left) / rect.width;
      const yFrac0 = (e.clientY - rect.top) / rect.height;
      if (xFrac0 < 0 || xFrac0 > 1 || yFrac0 < 0 || yFrac0 > 1) return;

      // CRITICAL: stop the event from reaching `pdf-preview-pane`'s
      // own pointerdown handler. That handler also calls
      // `setPointerCapture` to start panning — without stopPropagation
      // its capture would replace ours and the drag would silently end
      // before the user could draw the field box. Same root cause as
      // the edit-overlay and signature-placement bugs.
      e.stopPropagation();
      e.preventDefault();

      formDragPointerId = e.pointerId;
      try { previewArea.setPointerCapture(formDragPointerId); } catch { /* ignore */ }
      dragStart = {
        xFrac: xFrac0,
        yFrac: yFrac0,
        rect,
        canvasEl
      };
    });
    previewArea.addEventListener('pointerup', (e) => {
      if (formDragPointerId !== null && e.pointerId !== formDragPointerId) return;
      if (formDragPointerId !== null) {
        try { previewArea.releasePointerCapture(formDragPointerId); } catch { /* ignore */ }
        formDragPointerId = null;
      }
      if (!dragStart) return;
      if (!c.classList.contains('active')) { dragStart = null; return; }
      const canvasEl = dragStart.canvasEl;
      const rect = canvasEl.getBoundingClientRect();
      const xFrac2 = (e.clientX - rect.left) / rect.width;
      const yFrac2 = (e.clientY - rect.top) / rect.height;
      const x1 = Math.min(dragStart.xFrac, xFrac2);
      const y1 = Math.min(dragStart.yFrac, yFrac2);
      const wFrac = Math.abs(xFrac2 - dragStart.xFrac);
      const hFrac = Math.abs(yFrac2 - dragStart.yFrac);
      dragStart = null;
      if (wFrac < 0.01 || hFrac < 0.005) return;
      const pageIdx = pages.findIndex(p => p.selected);
      if (pageIdx < 0) { showToast('Select a page first', 'info'); return; }
      const type = c.querySelector('#fd-type').value;
      const name = (c.querySelector('#fd-name').value || `${type}_${pending.length + 1}`).trim();
      const options = c.querySelector('#fd-options').value.split(',').map(s => s.trim()).filter(Boolean);
      pending.push({ pageIdx, type, name, xFrac: x1, yFrac: y1, wFrac, hFrac, options });
      refreshPendingList();
      showToast(`${type} "${name}" added (p.${pageIdx + 1})`, 'success');
    });
    previewArea.addEventListener('pointercancel', (e) => {
      if (formDragPointerId !== null && e.pointerId === formDragPointerId) {
        try { previewArea.releasePointerCapture(formDragPointerId); } catch { /* ignore */ }
        formDragPointerId = null;
      }
      dragStart = null;
    });
  }

  c.querySelector('#fd-apply').addEventListener('click', async () => {
    if (!pages.length) { showToast('Load a PDF first', 'info'); return; }
    if (!pending.length) { showToast('Drag on the preview to place fields first', 'info'); return; }
    try {
      showToast('Applying fields…', 'info');
      const outPdf = await buildOutputPdfFromSession();
      const form = outPdf.getForm();
      const pdfPages = outPdf.getPages();
      const radioGroups = new Map();
      for (const p of pending) {
        if (p.pageIdx >= pdfPages.length) continue;
        const page = pdfPages[p.pageIdx];
        const { width: pw, height: ph } = page.getSize();
        const x = p.xFrac * pw;
        const y = ph - p.yFrac * ph - p.hFrac * ph;
        const w = p.wFrac * pw;
        const h = p.hFrac * ph;
        if (p.type === 'text') {
          const f = form.createTextField(p.name);
          f.addToPage(page, { x, y, width: w, height: h });
        } else if (p.type === 'checkbox') {
          const f = form.createCheckBox(p.name);
          f.addToPage(page, { x, y, width: Math.min(w, h), height: Math.min(w, h) });
        } else if (p.type === 'dropdown') {
          const f = form.createDropdown(p.name);
          f.addOptions(p.options.length ? p.options : ['Option 1', 'Option 2']);
          f.addToPage(page, { x, y, width: w, height: h });
        } else if (p.type === 'radio') {
          let g = radioGroups.get(p.name);
          if (!g) {
            g = form.createRadioGroup(p.name);
            radioGroups.set(p.name, g);
          }
          const label = p.options[0] || ('Choice ' + (g.getOptions?.().length || 0) + 1);
          g.addOptionToPage(label, page, { x, y, width: Math.min(w, h), height: Math.min(w, h) });
        }
      }
      const bytes = await outPdf.save();
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'form.pdf');
      pending.length = 0;
      refreshPendingList();
      showToast('Form fields added', 'success');
    } catch (e) {
      showToast('Apply failed: ' + e.message, 'error');
    }
  });
}

// ═══════════════════════════════════════════════════════════════════
// COMPARE TAB
// ═══════════════════════════════════════════════════════════════════

function initCompareTab() {
  const c = document.getElementById('tab-compare');
  c.innerHTML = `
    <h4 class="mb-2">Compare two documents</h4>
    <p class="text-sm text-secondary mb-3">Pick two open documents from the tabs above. Text is extracted per-page via pdf.js and diffed with <code>jsdiff</code>.</p>
    <div class="flex gap-3 flex-wrap mb-3">
      <div class="input-group" style="flex:1;min-width:240px;">
        <label class="input-label">Left document</label>
        <select id="cmp-left"></select>
      </div>
      <div class="input-group" style="flex:1;min-width:240px;">
        <label class="input-label">Right document</label>
        <select id="cmp-right"></select>
      </div>
    </div>
    <div class="flex gap-3 flex-wrap mb-3">
      <label class="checkbox"><input type="radio" name="cmp-gran" value="word" checked> Word-level</label>
      <label class="checkbox"><input type="radio" name="cmp-gran" value="char"> Character-level</label>
      <label class="checkbox"><input type="radio" name="cmp-gran" value="line"> Line-level</label>
      <div style="flex:1;"></div>
      <button class="btn btn-primary btn-sm" id="cmp-run">Run comparison</button>
    </div>
    <div id="cmp-stats" class="text-sm text-secondary mb-2"></div>
    <div id="cmp-out" class="grid-2 gap-2" style="border:1px solid var(--border-light);border-radius:var(--radius);padding:10px;max-height:520px;overflow:auto;background:var(--bg);"></div>
  `;

  function refreshDocSelects() {
    const left = c.querySelector('#cmp-left');
    const right = c.querySelector('#cmp-right');
    const opts = pdfDocuments.map(d => `<option value="${d.id}">${escapeTabLabel(d.title || 'Untitled')}</option>`).join('');
    left.innerHTML = opts;
    right.innerHTML = opts;
    if (pdfDocuments.length >= 2) {
      left.value = pdfDocuments[0].id;
      right.value = pdfDocuments[1].id;
    }
  }
  refreshDocSelects();
  window.addEventListener('pdf-session-changed', refreshDocSelects);

  const observer = new MutationObserver(() => {
    if (c.classList.contains('active')) refreshDocSelects();
  });
  observer.observe(c, { attributes: true, attributeFilter: ['class'] });

  async function extractTextForDoc(doc) {
    const out = [];
    for (const pg of doc.pdfDocs) {
      const pdf = await pdfjsLib.getDocument({ data: pg.bytes.slice() }).promise;
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const tc = await page.getTextContent();
        out.push(tc.items.map(x => x.str).join(' '));
      }
      await pdf.destroy();
    }
    return out.join('\n\n');
  }

  c.querySelector('#cmp-run').addEventListener('click', async () => {
    if (pdfDocuments.length < 2) { showToast('Open at least two documents first', 'info'); return; }
    const leftId = c.querySelector('#cmp-left').value;
    const rightId = c.querySelector('#cmp-right').value;
    if (leftId === rightId) { showToast('Select two different documents', 'info'); return; }
    try {
      showToast('Loading jsdiff and extracting text…', 'info');
      await loadScript('https://cdn.jsdelivr.net/npm/diff@5.2.0/dist/diff.min.js');
      const L = pdfDocuments.find(d => d.id === leftId);
      const R = pdfDocuments.find(d => d.id === rightId);
      const leftText = await extractTextForDoc(L);
      const rightText = await extractTextForDoc(R);
      const gran = c.querySelector('input[name="cmp-gran"]:checked').value;
      let parts;
      if (gran === 'word') parts = Diff.diffWords(leftText, rightText);
      else if (gran === 'line') parts = Diff.diffLines(leftText, rightText);
      else parts = Diff.diffChars(leftText, rightText);
      const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      let added = 0, removed = 0;
      let leftHtml = '', rightHtml = '';
      for (const p of parts) {
        const v = esc(p.value);
        if (p.added) {
          added += p.value.length;
          rightHtml += `<mark style="background:var(--diff-add-bg);color:var(--diff-add-fg);">${v}</mark>`;
        } else if (p.removed) {
          removed += p.value.length;
          leftHtml += `<mark style="background:var(--diff-remove-bg);color:var(--diff-remove-fg);text-decoration:line-through;">${v}</mark>`;
        } else {
          leftHtml += v;
          rightHtml += v;
        }
      }
      c.querySelector('#cmp-stats').innerHTML = `<strong>${added}</strong> chars added · <strong>${removed}</strong> chars removed`;
      c.querySelector('#cmp-out').innerHTML = `
        <div style="white-space:pre-wrap;word-break:break-word;font-family:monospace;font-size:12px;">${leftHtml}</div>
        <div style="white-space:pre-wrap;word-break:break-word;font-family:monospace;font-size:12px;">${rightHtml}</div>
      `;
      showToast('Comparison ready', 'success');
    } catch (e) {
      showToast('Compare failed: ' + e.message, 'error');
    }
  });
}

// ═══════════════════════════════════════════════════════════════════
// BATCH TAB
// ═══════════════════════════════════════════════════════════════════

function initBatchTab() {
  const c = document.getElementById('tab-batch');
  c.innerHTML = `
    <h4 class="mb-2">Batch operations</h4>
    <p class="text-sm text-secondary mb-3">Applies the chosen operation to <strong>every open document tab</strong> and packages all outputs into a single ZIP.</p>
    <div id="batch-doc-list" class="mb-3" style="border:1px solid var(--border-light);border-radius:var(--radius);padding:10px;"></div>
    <div class="input-group">
      <label class="input-label">Operation</label>
      <select id="batch-op">
        <option value="compress-balanced">Compress (Balanced)</option>
        <option value="compress-min">Compress (Min size)</option>
        <option value="compress-max">Compress (Max quality)</option>
        <option value="compress-vector">Keep vector + strip metadata</option>
        <option value="strip-meta">Strip metadata only</option>
        <option value="watermark">Watermark (text)</option>
        <option value="restrict">Restrict permissions (flags)</option>
      </select>
    </div>
    <div id="batch-wm-opts" class="hidden">
      <div class="input-group"><label class="input-label">Watermark text</label><input type="text" id="batch-wm-text" value="CONFIDENTIAL"></div>
      <div class="input-group"><label class="input-label">Opacity (%)</label><input type="range" id="batch-wm-op" value="30" min="5" max="100"></div>
    </div>
    <div id="batch-restrict-opts" class="hidden">
      <label class="checkbox"><input type="checkbox" id="batch-no-print" checked> No print</label>
      <label class="checkbox"><input type="checkbox" id="batch-no-edit" checked> No edit</label>
      <label class="checkbox"><input type="checkbox" id="batch-no-copy"> No copy</label>
    </div>
    <button class="btn btn-primary btn-sm" id="batch-run">Run batch & download ZIP</button>
    <div id="batch-progress" class="hidden mt-3">
      <div class="progress-bar"><div class="progress-bar-fill" id="batch-fill"></div></div>
      <p class="text-sm text-secondary mt-1" id="batch-text">Processing…</p>
    </div>
  `;

  function refreshList() {
    const el = c.querySelector('#batch-doc-list');
    if (!pdfDocuments.length) { el.innerHTML = '<span class="text-tertiary">No documents open.</span>'; return; }
    el.innerHTML = pdfDocuments.map(d => `<label class="checkbox"><input type="checkbox" data-docid="${d.id}" checked> ${escapeTabLabel(d.title || 'Untitled')}</label>`).join('<br>');
  }
  refreshList();
  window.addEventListener('pdf-session-changed', refreshList);
  const observer = new MutationObserver(() => {
    if (c.classList.contains('active')) refreshList();
  });
  observer.observe(c, { attributes: true, attributeFilter: ['class'] });

  const op = c.querySelector('#batch-op');
  const wmOpts = c.querySelector('#batch-wm-opts');
  const restrictOpts = c.querySelector('#batch-restrict-opts');
  function syncOp() {
    wmOpts.classList.toggle('hidden', op.value !== 'watermark');
    restrictOpts.classList.toggle('hidden', op.value !== 'restrict');
  }
  op.addEventListener('change', syncOp);
  syncOp();

  c.querySelector('#batch-run').addEventListener('click', async () => {
    const selected = [...c.querySelectorAll('#batch-doc-list input[data-docid]')].filter(x => x.checked).map(x => x.dataset.docid);
    if (!selected.length) { showToast('Select at least one document', 'info'); return; }
    const operation = op.value;
    const progressDiv = c.querySelector('#batch-progress');
    const fill = c.querySelector('#batch-fill');
    const text = c.querySelector('#batch-text');
    progressDiv.classList.remove('hidden');
    fill.style.width = '0%';

    try {
      await loadScript('https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js');
      const zip = new JSZip();
      // Remember and temporarily apply each doc's session state for compressSessionPdf/buildOutputPdfFromSession.
      takeActiveSnapshot();
      const savedActive = activeDocumentId;
      for (let i = 0; i < selected.length; i++) {
        const id = selected[i];
        const doc = pdfDocuments.find(d => d.id === id);
        if (!doc) continue;
        text.textContent = `Processing ${doc.title}…`;
        applySnapshot(doc);
        let outBlob;
        if (operation === 'compress-balanced') outBlob = await compressSessionPdf(PDF_OPT_PROFILES['balanced']);
        else if (operation === 'compress-min') outBlob = await compressSessionPdf(PDF_OPT_PROFILES['min-size']);
        else if (operation === 'compress-max') outBlob = await compressSessionPdf(PDF_OPT_PROFILES['max-quality']);
        else if (operation === 'compress-vector') outBlob = await compressSessionPdf(PDF_OPT_PROFILES['keep-vector']);
        else if (operation === 'strip-meta') {
          const o = await buildOutputPdfFromSession();
          o.setTitle(''); o.setAuthor(''); o.setSubject(''); o.setKeywords([]); o.setCreator(''); o.setProducer('');
          outBlob = new Blob([await o.save()], { type: 'application/pdf' });
        } else if (operation === 'watermark') {
          const o = await buildOutputPdfFromSession();
          const font = await o.embedFont(PDFLib.StandardFonts.HelveticaBold);
          const t = c.querySelector('#batch-wm-text').value;
          const op2 = parseInt(c.querySelector('#batch-wm-op').value, 10) / 100;
          for (const page of o.getPages()) {
            const { width: w, height: h } = page.getSize();
            const tw = font.widthOfTextAtSize(t, 64);
            page.drawText(t, {
              x: (w - tw) / 2, y: (h - 64) / 2, size: 64, font,
              color: PDFLib.rgb(0.8, 0.8, 0.8), opacity: op2,
              rotate: PDFLib.degrees(-30)
            });
          }
          outBlob = new Blob([await o.save()], { type: 'application/pdf' });
        } else if (operation === 'restrict') {
          const o = await buildOutputPdfFromSession();
          let perms = 0xFFFFFFFC;
          if (c.querySelector('#batch-no-print').checked) perms &= ~(1 << 2);
          if (c.querySelector('#batch-no-edit').checked) perms &= ~(1 << 3);
          if (c.querySelector('#batch-no-copy').checked) perms &= ~(1 << 4);
          const encryptDict = o.context.obj({
            Filter: 'Standard', V: 1, R: 2, Length: 40,
            P: PDFLib.PDFNumber.of(perms | 0),
            O: PDFLib.PDFString.of('0000000000000000000000000000000000000000'),
            U: PDFLib.PDFString.of('0000000000000000000000000000000000000000')
          });
          o.context.trailerInfo.Encrypt = o.context.register(encryptDict);
          outBlob = new Blob([await o.save({ useObjectStreams: false })], { type: 'application/pdf' });
        }
        if (outBlob) {
          const bytes = new Uint8Array(await outBlob.arrayBuffer());
          const name = (doc.title || 'doc').replace(/[^a-z0-9._-]+/gi, '_');
          zip.file(`${name}.pdf`, bytes);
        }
        fill.style.width = Math.round(((i + 1) / selected.length) * 100) + '%';
      }
      // Restore active snapshot
      const savedDoc = pdfDocuments.find(d => d.id === savedActive);
      if (savedDoc) {
        activeDocumentId = savedActive;
        applySnapshot(savedDoc);
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      downloadBlob(zipBlob, 'batch-output.zip');
      progressDiv.classList.add('hidden');
      showToast(`Batch complete — ${selected.length} file(s)`, 'success');
    } catch (e) {
      progressDiv.classList.add('hidden');
      showToast('Batch failed: ' + e.message, 'error');
    }
  });
}


// ═══════════════════════════════════════════════════════════════════
// REDACT TAB
// ═══════════════════════════════════════════════════════════════════

/** True content removal via flatten-and-rasterise. The redactor itself is
 *  mounted from `initEditTab()` because it shares the edit canvas; this tab
 *  only provides the controls UI. */
function initRedactTab() {
  const c = document.getElementById('tab-redact');
  if (!c) return;
  c.innerHTML = `
    <section class="edit-section" id="redact-section">
      <header class="edit-section-header">
        <div class="edit-section-title-row">
          <h3 class="edit-section-title">${icon('square')} Redact</h3>
          <span class="edit-section-help-wrap">
            <button type="button" class="edit-section-help-btn" aria-label="How to use Redact">?</button>
            <div class="edit-section-tip" role="tooltip">
              <p>Toggle on, then drag rectangles over text or images you want to remove.</p>
              <p>Click <strong>Export</strong> to download a rasterised PDF — the redacted regions are gone and cannot be recovered by copy/paste, search, or OCR.</p>
              <p>Use <em>Edit Content → Add Content</em> if you only need a cosmetic black box.</p>
            </div>
          </span>
        </div>
        <p class="edit-section-sub">Permanently destroy content under marked rectangles.</p>
      </header>
      <div id="redact-body" class="edit-section-body"></div>
    </section>
  `;
  // Wait until the editor (which mounts the redactor) has run.
  function tryMount() {
    const redactor = window.__pdfRedactor;
    if (!redactor) { setTimeout(tryMount, 50); return; }
    renderRedactControls(c.querySelector('#redact-body'), redactor, () => 'redacted.pdf');
  }
  tryMount();
}

export async function init() {
  // Decide *synchronously* whether a previous session might be waiting
  // in sessionStorage. If so, gate the empty-state UI and put a spinner
  // up front so we don't flash the dropzone before the restore lands.
  // We have to read sessionStorage directly here (rather than wait for
  // tryRestorePdfSession) because that function is async — by the time
  // it tells us "yes, there's a session", `syncPdfSessionUI` would
  // already have rendered the dropzone for one frame.
  let hasPendingSession = false;
  try { hasPendingSession = !!readCompatiblePdfSessionRaw(); }
  catch { /* private mode etc.; treat as no session */ }

  pdfBootstrapPending = hasPendingSession;

  // The spinner host is the main content wrapper because both possible
  // visible children (`#pdf-session-root` w/ dropzone and `#pdf-workbench`)
  // start hidden — covering just `pdf-session-root` would only show a
  // 1px-tall overlay until restore swapped the workbench in.
  const bootstrapHost = document.querySelector('main.pdf-tools-layout');
  if (hasPendingSession && bootstrapHost) {
    showViewerSpinner(bootstrapHost, 'Restoring PDF session…');
  }

  initPdfSession();
  initOrganizeTab();
  initPagesTab();
  initEditTab();
  initRedactTab();
  initFormsTab();
  initSignTab();
  initSecurityTab();
  initOptimizeTab();
  initOcrTab();
  initCompareTab();
  initBatchTab();
  initMetadataTab();

  const restored = await tryRestorePdfSession();
  // Whatever happened during restore, the bootstrap window is over —
  // future syncPdfSessionUI calls should reveal the dropzone normally
  // when there's no session.
  pdfBootstrapPending = false;
  if (restored) {
    renderThumbnails();
    syncPdfSessionUI();
    renderPdfDocumentTabs();
    showToast('PDF session restored', 'success');
  } else {
    syncPdfSessionUI();
    renderPdfDocumentTabs();
  }
  initDocumentTabDelegation();

  window.addEventListener('hashchange', () => {
    void updatePdfPreviewMode();
  });

  initPdfPreviewNav();
  initPdfSplitResizer();
  initPreviewResizeReflow();

  await updatePdfPreviewMode();

  if (bootstrapHost) hideViewerSpinner(bootstrapHost);
}
