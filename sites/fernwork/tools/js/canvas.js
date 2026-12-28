/**
 * Fernwork — Canvas tools ("Fernboard")
 *
 * Subtools:
 *   - Draw     :: locally bundled whiteboard editor (vendor/build pipeline)
 *   - Mind Map :: Markmap (markdown → SVG mind map)
 *   - Mermaid  :: Mermaid (text → SVG diagrams)
 *
 * All third-party libraries are loaded lazily on first tab activation so the
 * shared chrome stays light. Each editor is otherwise fully self-contained.
 * Boards (autosave, versions, the shelf) live in canvas-store.js / canvas-shelf.js,
 * the export dialog in canvas-export.js.
 */

import { downloadBlob, readFileAsText, loadCSS } from '../../assets/utils.js';
import { showToast } from '../../assets/toast.js';
import { openMenu, icon, esc, store, registerShortcuts, enhance } from '../../assets/kit/shell.js';
import { showProgress, spinnerHtml } from '../../assets/kit/progress.js';
import { stableResize } from '../../assets/kit/stable-resize.js';
import { createBoardManager, currentBoardKey, MODES } from './canvas-store.js';
import { openExportDialog, safeFileBase, pngSize, pdfPageFor } from './canvas-export.js';
import { openBoardShelf } from './canvas-shelf.js';

let excalidrawPromise = null;
let markmapPromise = null;
let mermaidPromise = null;
let markmapLoaded = false;
let mermaidLoaded = false;
const DRAW_SNAPSHOT_TYPES = new Set(['excalidraw', 'fernwork-draw', 'onlineoffice-draw']);

/** Board managers of the editors that are ready, by mode. */
const managers = {};
/** Per-mode editor API ({ manager, openFile, createBoard }) once the editor and its boards are ready. */
const ready = {};
const readyResolvers = {};
for (const mode of Object.keys(MODES)) ready[mode] = new Promise((resolve) => { readyResolvers[mode] = resolve; });

export function init() {
  const initializers = {
    draw: initDraw,
    mindmap: initMindmap,
    mermaid: initMermaid,
  };
  const initialized = new Set();
  const activate = () => {
    const requested = location.hash.replace('#', '');
    const tab = initializers[requested] ? requested : 'draw';
    if (initialized.has(tab)) return;
    initialized.add(tab);
    initializers[tab]();
  };
  activate();
  window.addEventListener('hashchange', activate);
  registerShortcuts([
    { label: 'Render the diagram now (Mind Map, Mermaid)', keys: 'mod+enter' },
    { label: 'Save a version of the board', keys: 'mod+s' },
  ]);
}

/** Switch to an editor and wait until it and its boards are ready. */
async function activateMode(mode) {
  if (location.hash !== `#${mode}`) location.hash = mode;
  return ready[mode];
}

function openShelf(mode) {
  openBoardShelf({
    mode,
    managers,
    templates: {
      mindmap: MINDMAP_TEMPLATE_LIST.map(t => ({ ...t, content: { source: MINDMAP_SAMPLES[t.id] } })),
      mermaid: MERMAID_TEMPLATE_LIST.map(t => ({ ...t, content: { source: MERMAID_TEMPLATES[t.id], theme: 'auto' } })),
    },
    openBoard: async (board) => {
      try { localStorage.setItem(currentBoardKey(board.mode), board.id); } catch {}
      const editor = await activateMode(board.mode);
      if (editor.manager.current().id !== board.id) await editor.manager.open(board.id);
    },
    createBoard: async (mode, { name, content }) => {
      const editor = await activateMode(mode);
      await editor.createBoard(name, content);
    },
    openFile: async (file) => {
      const target = await modeForFile(file);
      if (!target) { showToast('Canvas opens .excalidraw, .md and .mmd files', 'error'); return; }
      const editor = await activateMode(target);
      await editor.openFile(file);
    },
  });
}

async function modeForFile(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (ext === 'excalidraw' || ext === 'json') return 'draw';
  if (ext === 'mmd' || ext === 'mermaid') return 'mermaid';
  if (ext === 'md' || ext === 'markdown' || ext === 'txt') {
    const head = (await readFileAsText(file)).trimStart().split('\n')[0] || '';
    return /^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram|gantt|pie|mindmap|timeline|quadrantChart|journey|gitGraph|requirementDiagram|C4Context|sankey|xychart|block)/.test(head)
      ? 'mermaid' : 'mindmap';
  }
  return null;
}

function fileBaseName(file) {
  return file.name.replace(/(?:\.fernwork-draw\.json|\.excalidraw|\.json|\.markdown|\.md|\.mmd|\.mermaid|\.txt)$/i, '') || file.name;
}

/**
 * Wait until the given element is laid out (non-zero size) and visible. Used
 * by tab implementations that need real dimensions for SVG rendering.
 */
function whenVisible(element) {
  return new Promise((resolve) => {
    const check = () => {
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        resolve();
        return true;
      }
      return false;
    };
    if (check()) return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting && check()) {
          observer.disconnect();
          return;
        }
      }
    });
    observer.observe(element);
    const interval = setInterval(() => {
      if (check()) {
        clearInterval(interval);
        observer.disconnect();
      }
    }, 250);
    setTimeout(() => {
      clearInterval(interval);
      observer.disconnect();
      resolve();
    }, 8000);
  });
}

/* ------------------------------------------------------------------ *
 * Lazy loaders for third-party libraries
 * ------------------------------------------------------------------ */

async function loadExcalidrawBundle() {
  if (excalidrawPromise) return excalidrawPromise;
  excalidrawPromise = (async () => {
    await loadCSS('./vendor/excalidraw/oo-excalidraw.css?v=20261023t');
    return import('../vendor/excalidraw/oo-excalidraw.js?v=20261023a');
  })();
  return excalidrawPromise;
}

async function loadMarkmap() {
  if (markmapPromise) return markmapPromise;
  markmapPromise = import('../vendor/markmap/markmap.esm.js?v=0.18.12');
  markmapPromise.then(() => { markmapLoaded = true; }, () => { markmapPromise = null; });
  return markmapPromise;
}

async function loadMermaid() {
  if (mermaidPromise) return mermaidPromise;
  mermaidPromise = import('../vendor/mermaid/mermaid.esm.js?v=11.17.2')
    .then((m) => { mermaidLoaded = true; return m.default || m; });
  return mermaidPromise;
}

/* ------------------------------------------------------------------ *
 * Shared chrome: frame bar, overflow menu, split panes
 * ------------------------------------------------------------------ */

/** One-row frame bar: board bar host · actions · status · overflow (mobile) · Export. */
function frameBarHtml(mode, actions, { status = '' } = {}) {
  return `
    <div class="fb-framebar" role="toolbar" aria-label="${esc(MODES[mode].label)} toolbar">
      <div class="fb-framebar__boards" data-board-host></div>
      <div class="fb-framebar__actions">
        ${actions.map(a => `<button type="button" class="fw-btn fw-btn--ghost fw-btn--sm fb-action" id="${a.id}" ${a.menu ? 'aria-haspopup="menu" aria-expanded="false"' : ''} ${a.kbd ? `data-tip="${esc(a.tip || a.label)}" data-tip-kbd="${a.kbd}"` : a.tip ? `data-tip="${esc(a.tip)}"` : ''}>
          ${icon(a.icon)}<span class="fb-action__label">${esc(a.label)}</span>${a.menu ? icon('chevron-down', { size: 14 }) : ''}</button>`).join('')}
      </div>
      <span class="fw-spacer"></span>
      ${status}
      <button type="button" class="fw-iconbtn fb-more" id="${mode}-more" aria-haspopup="menu" aria-expanded="false" aria-label="More actions">${icon('ellipsis')}</button>
      <button type="button" class="fw-btn fw-btn--primary fw-btn--sm fb-export-btn" id="${mode}-export" aria-haspopup="dialog" aria-label="Export">${icon('download')}<span class="fb-export-btn__label">Export</span></button>
    </div>`;
}

/** The overflow menu on narrow screens lists the frame bar actions (same handlers). */
function wireOverflow(root, mode, getItems) {
  const button = root.querySelector(`#${mode}-more`);
  button?.addEventListener('click', () => openMenu(button, getItems(), { label: 'More actions', placement: 'bottom-end' }));
}

function setupSplitter(container, handle, { mode, onStart, onEnd } = {}) {
  if (!container || !handle) return;
  let dragging = false;
  let startPos = 0;
  let startSize = 0;
  let axis = 'x';
  const key = `canvas-split-${mode}`;
  const getAxis = () => getComputedStyle(container).gridTemplateRows.split(' ').length > 1 ? 'y' : 'x';
  const apply = (ratio, nextAxis = getAxis(), persist = false) => {
    const clamped = Math.min(0.85, Math.max(0.15, ratio));
    if (nextAxis === 'y') {
      container.style.gridTemplateRows = `${clamped * 100}% 6px 1fr`;
      container.style.gridTemplateColumns = '';
    } else {
      container.style.gridTemplateColumns = `${clamped * 100}% 6px 1fr`;
      container.style.gridTemplateRows = '';
    }
    handle.setAttribute('aria-valuenow', String(Math.round(clamped * 100)));
    if (persist && mode && nextAxis === 'x') store.set(key, Math.round(clamped * 1000) / 1000);
  };
  const saved = Number(store.get(key));
  if (saved && getAxis() === 'x') apply(saved, 'x');
  else handle.setAttribute('aria-valuenow', '38');
  let lastRatio = null;
  const stop = () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('oo-splitter-dragging');
    if (lastRatio != null) apply(lastRatio, axis, true);
    onEnd?.();
  };
  handle.addEventListener('pointerdown', (event) => {
    dragging = true;
    axis = getAxis();
    startPos = axis === 'y' ? event.clientY : event.clientX;
    const rect = container.querySelector('.oo-split-pane-input').getBoundingClientRect();
    startSize = axis === 'y' ? rect.height : rect.width;
    lastRatio = null;
    document.body.classList.add('oo-splitter-dragging');
    try { handle.setPointerCapture(event.pointerId); } catch {}
    onStart?.();
  });
  handle.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const rect = container.getBoundingClientRect();
    const total = axis === 'y' ? rect.height : rect.width;
    const pos = axis === 'y' ? event.clientY : event.clientX;
    lastRatio = (startSize + (pos - startPos)) / total;
    apply(lastRatio, axis);
  });
  handle.addEventListener('pointerup', stop);
  handle.addEventListener('pointercancel', stop);
  handle.addEventListener('lostpointercapture', stop);
  handle.addEventListener('keydown', (event) => {
    const nextAxis = getAxis();
    const rect = container.getBoundingClientRect();
    const inputRect = container.querySelector('.oo-split-pane-input').getBoundingClientRect();
    const total = nextAxis === 'y' ? rect.height : rect.width;
    const current = (nextAxis === 'y' ? inputRect.height : inputRect.width) / total;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') { event.preventDefault(); apply(current - 0.05, nextAxis, true); }
    else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') { event.preventDefault(); apply(current + 0.05, nextAxis, true); }
  });
}

/** Mobile: one pane at a time (Source | Preview). Desktop shows both. */
function setupPaneSwitch(root, mode, split, onShowPreview) {
  const seg = root.querySelector('.fb-paneswitch');
  const key = `canvas-pane-${mode}`;
  const show = (view) => {
    split.dataset.view = view;
    seg.querySelectorAll('.fw-seg__opt').forEach(o => o.setAttribute('aria-checked', String(o.dataset.value === view)));
    store.set(key, view);
    if (view === 'preview') onShowPreview?.();
  };
  seg.addEventListener('fw-change', (event) => show(event.detail.value));
  show(store.get(key) === 'source' ? 'source' : 'preview');
  return show;
}

/** Source editors stay read-only until their board is loaded, so no keystroke can be overwritten by it. */
function lockUntilBoardLoads(textarea) {
  textarea.readOnly = true;
  textarea.setAttribute('aria-busy', 'true');
}
function unlockSource(textarea) {
  textarea.readOnly = false;
  textarea.removeAttribute('aria-busy');
}

/** Render state chip: visible while pending/rendering/failed; the ready text stays for screen readers. */
function setRenderState(el, text, state) {
  el.textContent = text;
  el.dataset.state = state;
}

function isMac() { return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent); }
function isModKey(event) { return isMac() ? event.metaKey : event.ctrlKey; }

/** Ctrl/Cmd+S on an editor keeps a version of the board (it autosaves anyway). */
function wireVersionShortcut(root, getManager) {
  root.addEventListener('keydown', async (event) => {
    if (!isModKey(event) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's') return;
    event.preventDefault();
    const manager = getManager();
    if (!manager) return;
    try {
      await manager.snapshot();
      showToast('Version saved', 'success');
    } catch (error) {
      showToast(error.message || 'Could not save a version', 'error');
    }
  });
}

/* ------------------------------------------------------------------ *
 * Subtool: Draw (themed whiteboard editor)
 * ------------------------------------------------------------------ */

function initDraw() {
  const c = document.getElementById('tab-draw');
  if (!c) return;

  c.innerHTML = `
    <section class="oo-workspace oo-draw-shell fb-workspace" aria-label="Whiteboard editor">
      ${frameBarHtml('draw', [
        { id: 'draw-open', label: 'Open', icon: 'folder-open', tip: 'Open a scene file as a new board' },
        { id: 'draw-center', label: 'Fit', icon: 'scan', tip: 'Fit content' },
        { id: 'draw-clear', label: 'Reset Scene', icon: 'rotate-ccw', tip: 'Clear the board (Undo brings it back)' },
      ], { status: '<span class="fb-status fw-num" id="draw-status" aria-live="polite">Loading whiteboard…</span>' })}
      <input class="oo-file-input" id="draw-file" type="file" accept=".excalidraw,.json,application/json">
      <div class="oo-editor-body oo-draw-host" id="draw-host">
        <div class="fb-loading" role="status">${spinnerHtml('Loading')}<span>Loading drawing editor…</span></div>
      </div>
    </section>
  `;

  enhance(c);
  const host = c.querySelector('#draw-host');
  const status = c.querySelector('#draw-status');
  const fileInput = c.querySelector('#draw-file');

  // Subtle theme-aware default backgrounds (not pure white / pure black).
  // Locked in at init time only — switching the Fernwork theme later
  // never repaints the canvas to avoid surprising the user mid-drawing.
  const themedBg = (theme = getTheme()) => (theme === 'dark' ? '#1f1f23' : '#f5f5f7');
  // Default stroke + text colors for new shapes also flip once with the
  // initial theme so dark/light starts with readable defaults: pure
  // white in dark mode (was a dark grey that was unreadable on the dark
  // canvas) and pure black in light mode.
  const themedStroke = (theme = getTheme()) => (theme === 'dark' ? '#ffffff' : '#000000');
  const initialBg = themedBg();
  const initialStroke = themedStroke();
  // Excalidraw uses currentItemStrokeColor for outlines AND for text fills;
  // setting it once gives us readable defaults for shapes, lines and text
  // boxes without ever toggling later (the user explicitly does NOT want
  // the canvas to repaint when the theme changes).
  const initialAppState = {
    viewBackgroundColor: initialBg,
    currentItemStrokeColor: initialStroke,
  };
  let scene = {
    elements: [],
    appState: { ...initialAppState },
    files: {}
  };
  let fileBase = 'drawing';
  let bundle = null;
  let controller = null;
  let api = null;
  let boardManager = null;
  let userChangedBackground = false;
  const blankContent = () => ({
    type: 'excalidraw',
    version: 2,
    source: 'Fernwork',
    elements: [],
    appState: { ...initialAppState },
    files: {},
  });

  mount();

  async function resetScene() {
    if (!api) return;
    // Keep the board as a restorable version first, then clear through Excalidraw's own
    // history (not resetScene, which wipes it) so Undo and Ctrl+Z bring the drawing back.
    try {
      await boardManager?.snapshot();
    } catch (error) {
      console.error('[canvas-draw] snapshot before reset failed', error);
    }
    userChangedBackground = false;
    api.updateScene({
      elements: [],
      appState: { viewBackgroundColor: initialBg, currentItemStrokeColor: initialStroke },
      captureUpdate: 'IMMEDIATELY',
    });
    // Hand keyboard focus back to the canvas so Ctrl+Z undoes the reset straight away.
    host.querySelector('.excalidraw')?.focus({ preventScroll: true });
    updateStatus();
    boardManager?.schedule();
  }
  const fit = () => api?.scrollToContent(scene.elements, { fitToContent: true });
  c.querySelector('#draw-clear').addEventListener('click', resetScene);
  c.querySelector('#draw-open').addEventListener('click', () => fileInput.click());
  c.querySelector('#draw-center').addEventListener('click', fit);
  c.querySelector('#draw-export').addEventListener('click', () => openDrawExport());
  wireOverflow(c, 'draw', () => [
    { label: 'Open scene…', icon: 'folder-open', onSelect: () => fileInput.click() },
    { label: 'Fit content', icon: 'scan', onSelect: fit },
    { label: 'Reset Scene', icon: 'rotate-ccw', onSelect: resetScene },
  ]);
  wireVersionShortcut(c, () => boardManager);
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) await openDrawFile(file);
  });
  document.addEventListener('oo-open-file-draw', async (event) => {
    const file = event.detail?.file;
    if (file) await openDrawFile(file);
  });

  async function mount() {
    try {
      bundle = await loadExcalidrawBundle();
      host.innerHTML = '';
      controller = bundle.mount(host, {
        initialData: scene,
        theme: getTheme(),
        name: fileBase,
        onApiReady: (instance) => {
          api = instance;
          updateStatus();
          if (!boardManager) setupDrawBoards();
        },
        onChange: (next) => {
          const prevBg = scene.appState?.viewBackgroundColor;
          const newBg = next.appState?.viewBackgroundColor;
          if (prevBg && newBg && prevBg !== newBg) {
            userChangedBackground = true;
          }
          scene = { ...scene, ...next };
          updateStatus();
          boardManager?.schedule();
        }
      });
      controller.on('center', fit);
      controller.on('export-svg', () => exportDrawingFormat('svg'));
      controller.on('export-png', () => exportDrawingFormat('png'));
      controller.on('export-scene', () => exportDrawingFormat('scene'));
      controller.on('set-bg', (color) => {
        if (!api || !color) return;
        api.updateScene({ appState: { viewBackgroundColor: color } });
        scene = { ...scene, appState: { ...scene.appState, viewBackgroundColor: color } };
        userChangedBackground = true;
        boardManager?.schedule();
      });
      // The chrome (toolbars, menus) follows the global theme, but the
      // canvas background is locked at first paint to whatever the theme
      // was when the user opened Draw. This keeps colors stable while
      // the user works and avoids surprising mid-session repaints.
      document.addEventListener('oo-theme-change', () => {
        controller?.setTheme(getTheme());
      });
      window.addEventListener('hashchange', () => {
        if (location.hash === '#draw' && api) api.refresh();
      });
    } catch (err) {
      console.error('[canvas-draw] load failed', err);
      host.innerHTML = `
        <div class="oo-empty-state">
          <div>
            <h3>Could not load the whiteboard</h3>
            <p class="text-sm text-tertiary" style="margin-top:8px;">Reload the page or check your network connection.</p>
          </div>
        </div>
      `;
      status.textContent = 'Whiteboard unavailable';
      showToast(err.message || 'Could not load whiteboard', 'error');
    }
  }

  async function openDrawFile(file) {
    try {
      const data = JSON.parse(await readFileAsText(file));
      if (!Array.isArray(data.elements)) throw new Error('Not a supported whiteboard scene file.');
      if (data.type && !DRAW_SNAPSHOT_TYPES.has(data.type)) throw new Error('Not a supported whiteboard scene file.');
      const name = fileBaseName(file) || 'drawing';
      const restored = bundle.restore(data, null, null);
      if (boardManager) {
        // A file always opens as a new board: nothing on the current board is replaced.
        const content = JSON.parse(bundle.serializeAsJSON(restored.elements, restored.appState, restored.files, 'local'));
        await boardManager.createBoard(name, content);
      } else {
        scene = restored;
        controller?.setData(scene);
      }
      fileBase = name;
      updateStatus();
      showToast('Whiteboard scene opened', 'success');
    } catch (err) {
      console.error('[canvas-draw] open failed', err);
      showToast(err.message || 'Could not open scene', 'error');
    }
  }

  function liveElements() {
    return (scene.elements || []).filter((element) => !element.isDeleted);
  }

  async function buildDrawing(format) {
    if (!bundle) throw new Error('Whiteboard is still loading');
    if (format === 'scene') {
      const json = bundle.serializeAsJSON(scene.elements, scene.appState, scene.files, 'local');
      return { blob: new Blob([json], { type: 'application/json' }), text: json };
    }
    if (!liveElements().length) throw new Error('Nothing to export yet — draw something first.');
    if (format === 'svg') {
      const svg = await bundle.exportToSvg({
        elements: scene.elements,
        appState: exportAppState(),
        files: scene.files
      });
      const text = new XMLSerializer().serializeToString(svg);
      const blob = new Blob([text], { type: 'image/svg+xml' });
      const vb = svg.viewBox?.baseVal;
      return { blob, previewUrl: URL.createObjectURL(blob), width: vb?.width || Number(svg.getAttribute('width')) || 0, height: vb?.height || Number(svg.getAttribute('height')) || 0 };
    }
    const png = await bundle.exportToBlob({
      elements: scene.elements,
      appState: exportAppState(),
      files: scene.files,
      mimeType: 'image/png',
      quality: 0.92
    });
    const size = await pngSize(png);
    if (format === 'png') return { blob: png, previewUrl: URL.createObjectURL(png), ...size };
    const pdf = await imageBlobToPdf(png);
    return { blob: pdf, previewUrl: URL.createObjectURL(png), page: pdfPageFor(size.width, size.height), ...size };
  }

  function openDrawExport() {
    if (!bundle) {
      showToast('Whiteboard is still loading', 'info');
      return;
    }
    openExportDialog({
      mode: 'draw',
      formats: [
        { id: 'png', label: 'PNG', ext: 'png', name: 'PNG image' },
        { id: 'svg', label: 'SVG', ext: 'svg', name: 'SVG vector' },
        { id: 'pdf', label: 'PDF', ext: 'pdf', name: 'PDF document' },
        { id: 'scene', label: 'Scene', ext: 'excalidraw', name: 'Editable scene — opens again in Draw' },
      ],
      defaultFormat: 'scene',
      baseName: fileBase,
      fallbackName: 'drawing',
      build: buildDrawing,
    });
  }

  /** Main-menu downloads (hamburger): straight to the file, with progress over the canvas. */
  async function exportDrawingFormat(format) {
    if (!bundle) {
      showToast('Whiteboard is still loading', 'info');
      return;
    }
    const progress = showProgress(host, { label: `Exporting ${format === 'scene' ? 'scene' : format.toUpperCase()}…`, compact: true });
    try {
      const result = await buildDrawing(format);
      const ext = format === 'scene' ? 'excalidraw' : format;
      if (result.previewUrl) URL.revokeObjectURL(result.previewUrl);
      downloadBlob(result.blob, `${safeFileBase(fileBase, 'drawing')}.${ext}`);
      showToast('Whiteboard downloaded', 'success');
    } catch (err) {
      console.error('[canvas-draw] export failed', err);
      showToast(err.message || 'Could not export drawing', 'error');
    } finally {
      progress.done();
    }
  }

  function exportAppState() {
    return {
      ...scene.appState,
      exportBackground: true,
      exportWithDarkMode: getTheme() === 'dark',
      // Preserve whatever background the user currently has on the scene
      // when exporting; only fall back to the themed default if it's missing.
      viewBackgroundColor: scene.appState?.viewBackgroundColor || initialBg,
    };
  }

  function updateStatus() {
    const count = liveElements().length;
    // Plain digits: object counts never follow the browser locale (G5).
    status.textContent = `${count} object${count === 1 ? '' : 's'}`;
  }

  async function drawThumbnail() {
    if (!bundle) return undefined;
    if (!liveElements().length) return null;
    const blob = await bundle.exportToBlob({
      elements: scene.elements,
      appState: exportAppState(),
      files: scene.files,
      mimeType: 'image/png',
      maxWidthOrHeight: 480,
    });
    return blobToDataUrl(blob);
  }

  async function setupDrawBoards() {
    try {
      boardManager = await createBoardManager({
        mode: 'draw',
        host: c.querySelector('[data-board-host]'),
        defaultName: MODES.draw.defaultName,
        defaultContent: blankContent,
        getContent: () => JSON.parse(bundle.serializeAsJSON(scene.elements, scene.appState, scene.files, 'local')),
        applyContent: (content) => {
          scene = bundle.restore(content, null, null);
          controller.setData(scene);
          updateStatus();
        },
        getThumbnail: drawThumbnail,
        toast: showToast,
        onNameChange: (name) => {
          fileBase = safeFileBase(name, 'drawing');
        },
        onOpenShelf: () => openShelf('draw'),
      });
      managers.draw = boardManager;
      readyResolvers.draw({
        manager: boardManager,
        openFile: openDrawFile,
        createBoard: (name, content) => boardManager.createBoard(name || MODES.draw.defaultName, content || blankContent(), { reusePristine: true }),
      });
    } catch (error) {
      console.error('[canvas-draw] board manager failed', error);
      showToast('Local board storage is unavailable', 'error');
    }
  }
}

/* ------------------------------------------------------------------ *
 * Subtool: Mind Map (Markmap)
 * ------------------------------------------------------------------ */

const MINDMAP_SAMPLES = {
  default: `# Fernwork\n## PDF\n### Edit\n- Text\n- Pages\n- Forms\n### Sign\n## Convert\n### Images\n### Video\n### Documents\n## Canvas\n### Draw\n### Mind Map\n### Mermaid\n## Image Tools\n### Paint\n### Crop\n### OCR`,
  product: `# Product Launch\n## Discovery\n- Interviews\n- Research\n## Design\n- Wireframes\n- Prototype\n## Build\n- Frontend\n- Backend\n## Launch\n- Beta\n- Marketing\n- Press`,
  meeting: `# Weekly Standup\n## Wins\n## Blockers\n## Next Steps\n### Owner: Alice\n### Owner: Bob`,
  knowledge: `# Knowledge Base\n## Concepts\n- Define\n- Explain\n## Examples\n- Real-world\n- Counter-example\n## Tools\n- References`
};
const MINDMAP_TEMPLATE_LIST = [
  { id: 'default', label: 'Product map' },
  { id: 'product', label: 'Launch plan' },
  { id: 'meeting', label: 'Standup notes' },
  { id: 'knowledge', label: 'Knowledge base' },
];

function splitHtml(mode, { sourceLabel, sourceId, sourceValue, placeholder, previewId, previewInner, sourceExtra = '', zoom, switchLabels }) {
  return `
    <div class="fw-seg fb-paneswitch" aria-label="Show">
      <button type="button" class="fw-seg__opt" data-value="source">${esc(switchLabels[0])}</button>
      <button type="button" class="fw-seg__opt" data-value="preview">${esc(switchLabels[1])}</button>
    </div>
    <div class="oo-split-body fb-split" id="${mode}-split" data-view="preview">
      <div class="oo-split-pane oo-split-pane-input fb-pane fb-pane--source">
        <textarea class="oo-tool-editor fb-editor" id="${sourceId}" spellcheck="false" aria-label="${esc(sourceLabel)}" placeholder="${esc(placeholder)}">${esc(sourceValue)}</textarea>
        ${sourceExtra}
      </div>
      <div class="oo-split-resizer" id="${mode}-resizer" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Resize panes" aria-valuemin="15" aria-valuemax="85"></div>
      <div class="oo-split-pane oo-split-pane-preview fb-pane fb-pane--preview">
        <div class="oo-preview-panel fb-preview" id="${previewId}">
          <div class="fb-preview__stage" data-preview-stage>${previewInner}</div>
        </div>
        <span class="fb-render-state" id="${mode}-render-meta" role="status" aria-live="polite" data-state="idle">Idle</span>
        <div class="fw-zoom fb-zoom" role="toolbar" aria-label="Preview view">${zoom}</div>
      </div>
    </div>`;
}

function zoomButton(id, label, iconName) {
  return `<button type="button" class="fw-iconbtn fw-iconbtn--sm" id="${id}" aria-label="${esc(label)}" data-tip="${esc(label)}">${icon(iconName)}</button>`;
}

function initMindmap() {
  const c = document.getElementById('tab-mindmap');
  if (!c) return;

  c.innerHTML = `
    <section class="oo-workspace oo-split-tool oo-mindmap-shell fb-workspace" aria-label="Mind map editor">
      ${frameBarHtml('mindmap', [
        { id: 'mindmap-render', label: 'Render', icon: 'play', tip: 'Render now', kbd: 'mod+enter' },
        { id: 'mindmap-open', label: 'Open', icon: 'folder-open', tip: 'Open Markdown as a new board' },
        { id: 'mindmap-template', label: 'Templates', icon: 'layout-grid', menu: true },
      ])}
      <input class="oo-file-input" id="mindmap-file" type="file" accept=".md,.markdown,.txt">
      ${splitHtml('mindmap', {
        sourceLabel: 'Markdown source',
        sourceId: 'mindmap-source',
        sourceValue: MINDMAP_SAMPLES.default,
        placeholder: '# Central idea\n## Branch\n### Sub-branch\n- Leaf',
        previewId: 'mindmap-preview',
        previewInner: '<svg id="mindmap-svg" xmlns="http://www.w3.org/2000/svg"></svg>',
        switchLabels: ['Markdown', 'Map'],
        zoom: `${zoomButton('mindmap-collapse', 'Collapse all', 'shrink')}${zoomButton('mindmap-expand', 'Expand all', 'expand')}
          <span class="fb-zoom__sep" aria-hidden="true"></span>
          ${zoomButton('mindmap-zoom-out', 'Zoom out', 'minus')}
          <button type="button" class="fw-zoom__pct" id="mindmap-fit" data-tip="Fit the map">Fit</button>
          ${zoomButton('mindmap-zoom-in', 'Zoom in', 'plus')}`,
      })}
    </section>
  `;

  enhance(c);
  const split = c.querySelector('#mindmap-split');
  const source = c.querySelector('#mindmap-source');
  lockUntilBoardLoads(source);
  const preview = c.querySelector('#mindmap-preview');
  const stage = preview.querySelector('[data-preview-stage]');
  const fileInput = c.querySelector('#mindmap-file');
  const renderMeta = c.querySelector('#mindmap-render-meta');
  const svgRef = { el: c.querySelector('#mindmap-svg') };
  let mm = null;
  let boardManager = null;
  let renderedSource = null;
  let activeRender = null;
  let animatedAt = 0;
  let settledSize = null;
  let userMoved = false;

  // G1: while the divider or window moves, the map keeps its scale (frozen, centred) and is placed once
  // afterwards: re-fitted while the user has not zoomed or panned, otherwise kept centred at the same zoom.
  const resize = stableResize(stage, {
    observe: preview,
    inner: stage,
    fit: 'none',
    anchor: 'center',
    onSettle: ({ width, height }) => {
      const before = settledSize;
      settledSize = { width, height };
      if (!mm || !width || !height) return;
      if (!userMoved) { fitNow(); return; }
      if (!before || !before.width || !before.height) return;
      const k = svgRef.el.__zoom?.k || 1;
      try { mm.svg.call(mm.zoom.translateBy, (width - before.width) / 2 / k, (height - before.height) / 2 / k); } catch {}
    },
  });

  /** Fit without the 300 ms animation (used after a resize: one calm placement, no motion). */
  function fitNow() {
    if (!mm) return;
    const duration = mm.options.duration;
    try { mm.options.duration = 0; mm.fit(); } catch {} finally { mm.options.duration = duration; }
  }
  setupSplitter(split, c.querySelector('#mindmap-resizer'), { mode: 'mindmap', onStart: () => resize.hold(), onEnd: () => resize.release() });
  setupPaneSwitch(c, 'mindmap', split, () => {
    if (renderedSource !== source.value || !mm) maybeRender();
  });

  source.addEventListener('input', () => {
    setRenderState(renderMeta, 'Changes pending', 'pending');
    boardManager?.schedule({ user: true });
  });
  source.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && isModKey(event)) { event.preventDefault(); render(); }
  });
  wireVersionShortcut(c, () => boardManager);

  const openTemplates = (anchor) => openMenu(anchor, MINDMAP_TEMPLATE_LIST.map(t => ({
    label: t.label, onSelect: () => applyTemplate(t),
  })), { label: 'Templates', placement: 'bottom-start' });
  c.querySelector('#mindmap-render').addEventListener('click', render);
  c.querySelector('#mindmap-open').addEventListener('click', () => fileInput.click());
  c.querySelector('#mindmap-template').addEventListener('click', (event) => openTemplates(event.currentTarget));
  c.querySelector('#mindmap-export').addEventListener('click', () => openMindmapExport());
  wireOverflow(c, 'mindmap', () => [
    { group: '', items: [
      { label: 'Render now', icon: 'play', onSelect: render },
      { label: 'Open Markdown…', icon: 'folder-open', onSelect: () => fileInput.click() },
    ] },
    { group: 'Templates', items: MINDMAP_TEMPLATE_LIST.map(t => ({ label: t.label, onSelect: () => applyTemplate(t) })) },
  ]);
  c.querySelector('#mindmap-fit').addEventListener('click', () => { userMoved = false; mm?.fit(); });
  c.querySelector('#mindmap-zoom-in').addEventListener('click', () => zoomMarkmap(1.25));
  c.querySelector('#mindmap-zoom-out').addEventListener('click', () => zoomMarkmap(0.8));
  c.querySelector('#mindmap-expand').addEventListener('click', () => toggleNodes(false));
  c.querySelector('#mindmap-collapse').addEventListener('click', () => toggleNodes(true));
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) await openMindmapFile(file);
  });
  document.addEventListener('oo-open-file-mindmap', async (event) => {
    const file = event.detail?.file;
    if (file) await openMindmapFile(file);
  });
  source.addEventListener('input', debounce(() => maybeRender(), 350));
  if (location.hash === '#mindmap') maybeRender();
  window.addEventListener('hashchange', () => {
    if (location.hash === '#mindmap') maybeRender();
  });
  setupMindmapBoards();

  async function openMindmapFile(file) {
    const text = await readFileAsText(file);
    if (boardManager) {
      await boardManager.createBoard(fileBaseName(file), { source: text });
    } else {
      source.value = text;
      render();
    }
  }

  /** Undo a template on the board it was applied to (switching back to it first if another board is open). */
  async function undoTemplate(boardId, previous) {
    if (boardManager && boardId && boardManager.current().id !== boardId) await boardManager.open(boardId);
    if (boardManager && boardId && boardManager.current().id !== boardId) return;
    source.value = previous;
    boardManager?.schedule({ user: true });
    render();
  }

  async function applyTemplate(template) {
    const previous = source.value;
    try { await boardManager?.snapshot(); } catch {}
    source.value = MINDMAP_SAMPLES[template.id] || '';
    boardManager?.schedule();
    render();
    const boardId = boardManager?.current().id;
    showToast(`Template “${template.label}” applied`, 'success', 6000, {
      action: { label: 'Undo', onClick: () => undoTemplate(boardId, previous) },
    });
  }

  async function maybeRender() {
    if (!preview.offsetWidth) await whenVisible(preview);
    if (!preview.offsetWidth) return;
    return render();
  }

  async function ensureCurrentRender() {
    if (renderedSource !== source.value) await render();
    const ok = renderedSource === source.value && Boolean(svgRef.el?.isConnected);
    // Let Markmap's node transitions finish so exports see the final layout.
    const wait = 360 - (Date.now() - animatedAt);
    if (ok && wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    return ok;
  }

  async function render() {
    const sourceValue = source.value;
    if (activeRender?.source === sourceValue) return activeRender.promise;
    const promise = renderSource(sourceValue);
    activeRender = { source: sourceValue, promise };
    try {
      return await promise;
    } finally {
      if (activeRender?.promise === promise) activeRender = null;
    }
  }

  async function renderSource(sourceValue) {
    // G3: the first render downloads the mind map engine; show progress in the preview.
    const progress = showProgress(preview, { label: markmapLoaded ? 'Rendering…' : 'Loading mind map engine…', compact: true });
    try {
      setRenderState(renderMeta, 'Rendering…', 'busy');
      const { Transformer, Markmap, defaultOptions } = await loadMarkmap();
      const transformer = new Transformer();
      const { root } = transformer.transform(sourceValue || '');
      if (source.value !== sourceValue) return false;
      preview.classList.remove('is-error');
      if (mm) {
        // Stop the previous map's fit/zoom transitions first: d3 keeps ticking
        // them after the SVG is replaced and then reads the width of a
        // detached SVG, which throws "Could not resolve relative length"
        // (opening #mindmap renders twice: on load and when the board loads).
        try { mm.svg.interrupt(); mm.svg.selectAll('*').interrupt(); } catch {}
        try { mm.destroy(); } catch {}
        mm = null;
      }
      // Re-create the SVG element from scratch to drop any stale d3 listeners
      const newSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      newSvg.id = 'mindmap-svg';
      newSvg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      stage.replaceChildren(newSvg);
      svgRef.el = newSvg;
      // Wait one frame so the SVG has computed dimensions before Markmap fits.
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (source.value !== sourceValue) return false;
      const rect = newSvg.getBoundingClientRect();
      if (!rect.width || !rect.height) {
        setRenderState(renderMeta, 'Waiting for layout', 'pending');
        return;
      }
      mm = Markmap.create(newSvg, {
        ...defaultOptions,
        autoFit: false,
        color: () => 'var(--accent-color)',
        paddingX: 16,
        duration: 300
      }, root);
      // d3-zoom's default extent reads svg.width.baseVal.value, which throws
      // "Could not resolve relative length" for the 100% sized SVG whenever it
      // is not laid out at that moment (hidden panel, replaced during a fit).
      // Give the zoom the rendered size instead.
      mm.zoom?.extent?.(() => {
        const box = newSvg.getBoundingClientRect();
        return [[0, 0], [Math.max(1, box.width), Math.max(1, box.height)]];
      });
      readableFitOnPhones(mm);
      // Only gestures (wheel, drag, pinch) count as the user moving the map; fit and buttons do not.
      mm.zoom?.on?.('zoom.fernboard', (event) => { if (event?.sourceEvent) userMoved = true; });
      userMoved = false;
      requestAnimationFrame(() => { try { mm?.fit(); } catch {} });
      animatedAt = Date.now();
      settledSize = { width: preview.clientWidth, height: preview.clientHeight };
      const nodeCount = countNodes(root);
      renderedSource = sourceValue;
      setRenderState(renderMeta, `${nodeCount} node${nodeCount === 1 ? '' : 's'} rendered`, 'ready');
      return true;
    } catch (err) {
      if (source.value !== sourceValue) return false;
      console.error('[canvas-mindmap] render failed', err);
      renderedSource = null;
      preview.classList.add('is-error');
      stage.innerHTML = errorBox(err.message || String(err));
      setRenderState(renderMeta, 'Render failed', 'error');
      return false;
    } finally {
      progress.done();
    }
  }

  /**
   * Phones: a fitted big map shrank its labels to a few pixels. Below a readable scale the fit keeps that scale and
   * starts at the root (left edge, vertically centred) — pan and pinch reach the rest, as in phone mind map apps.
   */
  function readableFitOnPhones(map) {
    const fit = map.fit.bind(map);
    map.fit = (maxScale) => {
      if (!window.matchMedia('(max-width: 767px)').matches) return fit(maxScale);
      const svg = map.svg.node();
      const { width, height } = svg.getBoundingClientRect();
      const { x1, y1, x2, y2 } = map.state.rect || {};
      const current = svg.__zoom;
      if (!width || !height || !current || ![x1, y1, x2, y2].every(Number.isFinite)) return fit(maxScale);
      const ratio = map.options.fitRatio || 0.95;
      const k = Math.min(width / (x2 - x1) * ratio, height / (y2 - y1) * ratio, maxScale ?? map.options.maxInitialScale ?? 2);
      const READABLE = 0.8;
      if (k >= READABLE) return fit(maxScale);
      const target = new current.constructor(READABLE, 16 - x1 * READABLE, height / 2 - ((y1 + y2) / 2) * READABLE);
      return map.transition(map.svg).call(map.zoom.transform, target).end().catch(() => {});
    };
  }

  function countNodes(root) {
    if (!root) return 0;
    let total = 1;
    (root.children || []).forEach((child) => { total += countNodes(child); });
    return total;
  }

  function zoomMarkmap(scale) {
    if (!mm) return;
    userMoved = true;
    const bbox = svgRef.el.getBoundingClientRect();
    const cx = bbox.width / 2;
    const cy = bbox.height / 2;
    mm.svg.transition().duration(150).call(mm.zoom.scaleBy, scale, [cx, cy]);
  }

  function toggleNodes(collapsed) {
    if (!mm) return;
    const walk = (node) => {
      if (node.children) node.children.forEach(walk);
      if (collapsed) {
        node.payload = { ...(node.payload || {}), fold: 1 };
      } else if (node.payload) {
        delete node.payload.fold;
      }
    };
    walk(mm.state.data);
    mm.setData(mm.state.data);
    mm.fit();
    animatedAt = Date.now();
  }

  async function buildMindmap(format) {
    if (format === 'md') {
      return { blob: new Blob([source.value], { type: 'text/markdown' }), text: source.value };
    }
    // The whole map, not the current view (independent of zoom, pan and pane size). With the preview hidden
    // (phones in Markdown view) the map is laid out off screen instead.
    const svg = preview.offsetWidth ? await (async () => {
      if (!await ensureCurrentRender()) throw new Error('Render the mind map first');
      return fittedMindmapSvg(svgRef.el);
    })() : await offscreenMindmap(source.value);
    if (format === 'svg') {
      const text = new XMLSerializer().serializeToString(svg.el);
      const blob = new Blob([text], { type: 'image/svg+xml' });
      return { blob, previewUrl: URL.createObjectURL(blob), width: svg.width, height: svg.height };
    }
    const canvas = await rasterizeSvg(svg.el, { width: svg.width, height: svg.height });
    const png = await canvasToBlob(canvas, 'image/png');
    if (format === 'png') return { blob: png, previewUrl: URL.createObjectURL(png), width: canvas.width, height: canvas.height };
    const pdf = await canvasToPdf(canvas);
    return { blob: pdf, previewUrl: URL.createObjectURL(png), page: pdfPageFor(canvas.width, canvas.height), width: canvas.width, height: canvas.height };
  }

  function openMindmapExport() {
    openExportDialog({
      mode: 'mindmap',
      formats: [
        { id: 'png', label: 'PNG', ext: 'png', name: 'PNG image' },
        { id: 'svg', label: 'SVG', ext: 'svg', name: 'SVG vector' },
        { id: 'pdf', label: 'PDF', ext: 'pdf', name: 'PDF document' },
        { id: 'md', label: 'Markdown', ext: 'md', name: 'Markdown outline — opens again in Mind Map' },
      ],
      defaultFormat: 'png',
      baseName: boardManager?.current().name,
      fallbackName: 'mindmap',
      build: buildMindmap,
    });
  }

  async function mindmapThumbnail() {
    try {
      const svg = preview.offsetWidth
        ? (mm && renderedSource === source.value ? fittedMindmapSvg(svgRef.el) : null)
        : await offscreenMindmap(source.value);
      if (!svg) return undefined;
      const canvas = await rasterizeSvg(svg.el, { width: svg.width, height: svg.height, maxSize: 480 });
      return canvas.toDataURL('image/png');
    } catch {
      return undefined;
    }
  }

  /** Lay a map out in an invisible, sized SVG inside this editor (same styles), fit it, and remove it again. */
  async function offscreenMindmap(sourceValue) {
    const { Transformer, Markmap, defaultOptions } = await loadMarkmap();
    const { root } = new Transformer().transform(sourceValue || '');
    const host = document.createElement('div');
    host.className = 'fb-offscreen';
    host.setAttribute('aria-hidden', 'true');
    const temp = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    temp.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    host.append(temp);
    c.querySelector('.oo-mindmap-shell').append(host);
    let map = null;
    try {
      map = Markmap.create(temp, { ...defaultOptions, autoFit: false, color: () => 'var(--accent-color)', paddingX: 16, duration: 0 }, root);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await new Promise((resolve) => setTimeout(resolve, 30));
      return fittedMindmapSvg(temp);
    } finally {
      try { map?.destroy(); } catch {}
      host.remove();
    }
  }

  async function setupMindmapBoards() {
    try {
      boardManager = await createBoardManager({
        mode: 'mindmap',
        host: c.querySelector('[data-board-host]'),
        defaultName: MODES.mindmap.defaultName,
        defaultContent: () => ({ source: MINDMAP_SAMPLES.default }),
        getContent: () => ({ source: source.value }),
        applyContent: (content) => {
          source.value = content?.source ?? MINDMAP_SAMPLES.default;
          // Render in the background: loading/saving a board never waits for a (hidden) preview.
          maybeRender();
        },
        getThumbnail: mindmapThumbnail,
        toast: showToast,
        onOpenShelf: () => openShelf('mindmap'),
      });
      managers.mindmap = boardManager;
      unlockSource(source);
      readyResolvers.mindmap({
        manager: boardManager,
        openFile: openMindmapFile,
        createBoard: (name, content) => boardManager.createBoard(name || MODES.mindmap.defaultName, content || { source: MINDMAP_SAMPLES.default }, { reusePristine: true }),
      });
    } catch (error) {
      unlockSource(source);
      console.error('[canvas-mindmap] board manager failed', error);
      showToast('Local board storage is unavailable', 'error');
    }
  }
}

/* ------------------------------------------------------------------ *
 * Subtool: Mermaid
 * ------------------------------------------------------------------ */

const MERMAID_TEMPLATES = {
  flowchart: `flowchart TD\n  start([Start]) --> input[/Capture input/]\n  input --> validate{Valid?}\n  validate -- Yes --> persist[(Persist)]\n  validate -- No --> error[/Show error/]\n  persist --> done([Done])`,
  sequence: `sequenceDiagram\n  autonumber\n  participant U as User\n  participant W as Web App\n  participant A as API\n  U->>W: Open dashboard\n  W->>A: Load metrics\n  A-->>W: Metrics payload\n  W-->>U: Render charts`,
  classDiagram: `classDiagram\n  class Document {\n    +String title\n    +List sections\n    +export()\n  }\n  class Section {\n    +String heading\n    +String body\n  }\n  Document "1" *-- "*" Section`,
  stateDiagram: `stateDiagram-v2\n  [*] --> Idle\n  Idle --> Editing : focus\n  Editing --> Saving : blur\n  Saving --> Idle : ack\n  Saving --> Error : fail\n  Error --> Editing : retry`,
  erDiagram: `erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER ||--|{ LINE_ITEM : contains\n  PRODUCT ||--o{ LINE_ITEM : referenced_by`,
  gantt: `gantt\n  title Roadmap\n  dateFormat  YYYY-MM-DD\n  section Discovery\n    Research      :a1, 2026-04-01, 7d\n    Interviews    :a2, after a1, 5d\n  section Build\n    Frontend      :b1, 2026-04-15, 14d\n    Backend       :b2, 2026-04-15, 14d`,
  pie: `pie showData\n  title Time spent\n  "Build" : 45\n  "Test"  : 30\n  "Polish": 25`,
  mindmap: `mindmap\n  root((Fernwork))\n    PDF\n      Edit\n      Sign\n    Convert\n      Images\n      Documents\n    Canvas\n      Draw\n      Mind Map\n      Mermaid\n    Image Tools\n      Paint\n      Crop\n      OCR`,
  timeline: `timeline\n  title Project milestones\n  2025 : Research : Prototype\n  2026 : Beta : Launch\n  2027 : Growth`,
  quadrant: `quadrantChart\n  title Effort vs Impact\n  x-axis Low Effort --> High Effort\n  y-axis Low Impact --> High Impact\n  quadrant-1 Quick Wins\n  quadrant-2 Big Bets\n  quadrant-3 Time Sinks\n  quadrant-4 Maintenance\n  Feature A: [0.7, 0.8]\n  Feature B: [0.2, 0.6]\n  Feature C: [0.4, 0.3]`
};
const MERMAID_TEMPLATE_LIST = [
  { id: 'flowchart', label: 'Flowchart' },
  { id: 'sequence', label: 'Sequence' },
  { id: 'classDiagram', label: 'Class' },
  { id: 'stateDiagram', label: 'State' },
  { id: 'erDiagram', label: 'ER' },
  { id: 'gantt', label: 'Gantt' },
  { id: 'pie', label: 'Pie' },
  { id: 'mindmap', label: 'Mindmap' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'quadrant', label: 'Quadrant' },
];
const MERMAID_THEMES = [
  ['auto', 'Auto'], ['default', 'Light'], ['dark', 'Dark'], ['forest', 'Forest'], ['neutral', 'Neutral'],
];

function initMermaid() {
  const c = document.getElementById('tab-mermaid');
  if (!c) return;

  c.innerHTML = `
    <section class="oo-workspace oo-split-tool oo-mermaid-shell fb-workspace" aria-label="Mermaid editor">
      ${frameBarHtml('mermaid', [
        { id: 'mermaid-render', label: 'Render', icon: 'play', tip: 'Render now', kbd: 'mod+enter' },
        { id: 'mermaid-open', label: 'Open', icon: 'folder-open', tip: 'Open a .mmd file as a new board' },
        { id: 'mermaid-template', label: 'Templates', icon: 'layout-grid', menu: true },
        { id: 'mermaid-theme', label: 'Theme: Auto', icon: 'palette', menu: true },
      ])}
      <input class="oo-file-input" id="mermaid-file" type="file" accept=".mmd,.mermaid,.md,.txt">
      ${splitHtml('mermaid', {
        sourceLabel: 'Mermaid source',
        sourceId: 'mermaid-source',
        sourceValue: MERMAID_TEMPLATES.flowchart,
        placeholder: 'flowchart LR\n  A[Start] --> B{Decide}\n  B -- Yes --> C[Done]',
        previewId: 'mermaid-preview',
        previewInner: '',
        sourceExtra: '<footer class="oo-pane-footer fb-error" id="mermaid-error" role="alert"></footer>',
        switchLabels: ['Code', 'Diagram'],
        zoom: `${zoomButton('mermaid-zoom-out', 'Zoom out', 'minus')}
          <button type="button" class="fw-zoom__pct fw-num" id="mermaid-zoom-reset" data-tip="Reset to 100 %">100 %</button>
          ${zoomButton('mermaid-zoom-in', 'Zoom in', 'plus')}
          <span class="fb-zoom__sep" aria-hidden="true"></span>
          <button type="button" class="fw-zoom__pct" id="mermaid-fit" data-tip="Fit the width">Fit</button>`,
      })}
    </section>
  `;

  enhance(c);
  const split = c.querySelector('#mermaid-split');
  const source = c.querySelector('#mermaid-source');
  lockUntilBoardLoads(source);
  const preview = c.querySelector('#mermaid-preview');
  const stage = preview.querySelector('[data-preview-stage]');
  const errorEl = c.querySelector('#mermaid-error');
  const themeButton = c.querySelector('#mermaid-theme');
  const fileInput = c.querySelector('#mermaid-file');
  const renderMeta = c.querySelector('#mermaid-render-meta');
  const zoomLabel = c.querySelector('#mermaid-zoom-reset');
  let themeValue = 'auto';
  let lastSvg = '';
  let scale = 1;
  let fitMode = true;
  let boardManager = null;
  let renderedSource = null;
  let renderedTheme = null;
  let renderSequence = 0;
  let activeRender = null;

  // G1: during a divider drag or window resize the diagram keeps its size (centred); it re-fits once afterwards.
  const resize = stableResize(stage, {
    observe: preview,
    inner: stage,
    fit: 'none',
    anchor: 'center',
    onSettle: () => { if (fitMode) applyFit(); },
  });
  setupSplitter(split, c.querySelector('#mermaid-resizer'), { mode: 'mermaid', onStart: () => resize.hold(), onEnd: () => resize.release() });
  setupPaneSwitch(c, 'mermaid', split, () => {
    if (`${renderedTheme}\u0000${renderedSource}` !== `${themeValue}\u0000${source.value}`) maybeRender();
    else if (fitMode) requestAnimationFrame(applyFit);
  });

  source.addEventListener('input', () => {
    setRenderState(renderMeta, 'Changes pending', 'pending');
    boardManager?.schedule({ user: true });
  });
  source.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && isModKey(event)) { event.preventDefault(); render(); }
  });
  wireVersionShortcut(c, () => boardManager);

  const templateItems = () => MERMAID_TEMPLATE_LIST.map(t => ({ label: t.label, onSelect: () => applyTemplate(t) }));
  const themeItems = () => MERMAID_THEMES.map(([value, label]) => ({ label, checked: themeValue === value, onSelect: () => setTheme(value) }));
  c.querySelector('#mermaid-render').addEventListener('click', render);
  c.querySelector('#mermaid-open').addEventListener('click', () => fileInput.click());
  c.querySelector('#mermaid-template').addEventListener('click', (event) => openMenu(event.currentTarget, templateItems(), { label: 'Templates', placement: 'bottom-start' }));
  themeButton.addEventListener('click', () => openMenu(themeButton, themeItems(), { label: 'Diagram theme', placement: 'bottom-start' }));
  c.querySelector('#mermaid-export').addEventListener('click', () => openMermaidExport());
  wireOverflow(c, 'mermaid', () => [
    { group: '', items: [
      { label: 'Render now', icon: 'play', onSelect: render },
      { label: 'Open .mmd…', icon: 'folder-open', onSelect: () => fileInput.click() },
    ] },
    { group: 'Templates', items: templateItems() },
    { group: 'Theme', items: themeItems() },
  ]);
  c.querySelector('#mermaid-zoom-in').addEventListener('click', () => setScale(scale * 1.2));
  c.querySelector('#mermaid-zoom-out').addEventListener('click', () => setScale(scale / 1.2));
  c.querySelector('#mermaid-zoom-reset').addEventListener('click', () => setScale(1));
  c.querySelector('#mermaid-fit').addEventListener('click', () => { fitMode = true; applyFit(); });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) await openMermaidFile(file);
  });
  document.addEventListener('oo-open-file-mermaid', async (event) => {
    const file = event.detail?.file;
    if (file) await openMermaidFile(file);
  });
  source.addEventListener('input', debounce(() => maybeRender(), 350));
  if (location.hash === '#mermaid') maybeRender();
  window.addEventListener('hashchange', () => {
    if (location.hash === '#mermaid') maybeRender();
  });
  document.addEventListener('oo-theme-change', () => {
    if (themeValue === 'auto' && renderedSource != null) render();
  });
  setupMermaidBoards();

  function setTheme(value) {
    themeValue = value;
    themeButton.querySelector('.fb-action__label').textContent = `Theme: ${MERMAID_THEMES.find(([v]) => v === value)?.[1] || 'Auto'}`;
    boardManager?.schedule();
    render();
  }

  async function openMermaidFile(file) {
    const text = await readFileAsText(file);
    if (boardManager) {
      await boardManager.createBoard(fileBaseName(file), { source: text, theme: 'auto' });
    } else {
      source.value = text;
      render();
    }
  }

  /** Undo a template on the board it was applied to (switching back to it first if another board is open). */
  async function undoTemplate(boardId, previous) {
    if (boardManager && boardId && boardManager.current().id !== boardId) await boardManager.open(boardId);
    if (boardManager && boardId && boardManager.current().id !== boardId) return;
    source.value = previous;
    boardManager?.schedule({ user: true });
    render();
  }

  async function applyTemplate(template) {
    const previous = source.value;
    try { await boardManager?.snapshot(); } catch {}
    source.value = MERMAID_TEMPLATES[template.id] || '';
    boardManager?.schedule();
    render();
    const boardId = boardManager?.current().id;
    showToast(`Template “${template.label}” applied`, 'success', 6000, {
      action: { label: 'Undo', onClick: () => undoTemplate(boardId, previous) },
    });
  }

  async function maybeRender() {
    if (!preview.offsetWidth) await whenVisible(preview);
    if (!preview.offsetWidth) return;
    return render();
  }

  function naturalSize(svg) {
    const vb = svg?.viewBox?.baseVal;
    if (vb && vb.width && vb.height) return { width: vb.width, height: vb.height };
    const box = svg?.getBBox?.();
    return { width: box?.width || 800, height: box?.height || 600 };
  }

  function applyScale() {
    const svg = stage.querySelector('svg');
    zoomLabel.textContent = `${Math.round(scale * 100)} %`;
    if (!svg) return;
    const size = naturalSize(svg);
    svg.removeAttribute('height');
    svg.style.width = `${Math.max(1, size.width * scale)}px`;
    svg.style.height = `${Math.max(1, size.height * scale)}px`;
    svg.style.maxWidth = 'none';
    svg.style.maxHeight = 'none';
    if (renderMeta.dataset.state === 'ready') {
      const firstLine = (renderedSource?.trim().split('\n')[0] || 'diagram').slice(0, 32);
      setRenderState(renderMeta, `${firstLine} · scale ${Math.round(scale * 100)}%`, 'ready');
    }
  }

  /** Fit: natural size, or smaller to fit the preview width (today's default look). */
  function applyFit() {
    const svg = stage.querySelector('svg');
    const width = preview.clientWidth;
    if (!svg || !width) return;
    const size = naturalSize(svg);
    // Stage padding (2 × 24) + the card around the diagram (2 × 21).
    scale = Math.min(6, Math.max(0.2, Math.min(1, (width - 96) / size.width)));
    applyScale();
  }

  function setScale(value) {
    fitMode = false;
    scale = Math.min(6, Math.max(0.2, value));
    applyScale();
  }

  async function ensureCurrentRender() {
    const key = `${themeValue}\u0000${source.value}`;
    if (`${renderedTheme}\u0000${renderedSource}` !== key) await render();
    return `${renderedTheme}\u0000${renderedSource}` === key && Boolean(lastSvg);
  }

  async function render() {
    const sourceValue = source.value;
    const themeChoice = themeValue;
    const key = `${themeChoice}\u0000${sourceValue}`;
    if (activeRender?.key === key) return activeRender.promise;
    const request = ++renderSequence;
    const promise = renderSource(sourceValue, themeChoice, request);
    activeRender = { key, promise };
    try {
      return await promise;
    } finally {
      if (activeRender?.promise === promise) activeRender = null;
    }
  }

  async function renderSource(sourceValue, themeChoice, request) {
    // G3: the first render downloads the diagram engine; show progress in the preview.
    const progress = showProgress(preview, { label: mermaidLoaded ? 'Rendering…' : 'Loading diagram engine…', compact: true });
    try {
      setRenderState(renderMeta, 'Rendering…', 'busy');
      const mermaid = await loadMermaid();
      const theme = themeChoice === 'auto' ? (getTheme() === 'dark' ? 'dark' : 'default') : themeChoice;
      mermaid.initialize({
        startOnLoad: false,
        theme,
        securityLevel: 'strict',
        // Errors are shown in our own error line; without this Mermaid appends a
        // large "Syntax error" graphic to <body>, outside the preview.
        suppressErrorRendering: true,
        fontFamily: 'Geist, Inter, system-ui, sans-serif'
      });
      const id = `oo-mermaid-${Math.random().toString(36).slice(2, 8)}`;
      let result;
      try {
        result = await mermaid.render(id, sourceValue);
      } finally {
        document.getElementById(`d${id}`)?.remove();
      }
      if (request !== renderSequence || source.value !== sourceValue || themeValue !== themeChoice) return false;
      lastSvg = result.svg;
      renderedSource = sourceValue;
      renderedTheme = themeChoice;
      stage.innerHTML = lastSvg;
      const svg = stage.querySelector('svg');
      if (svg) {
        svg.style.transform = '';
        svg.style.display = 'block';
        svg.style.margin = '0 auto';
      }
      setRenderState(renderMeta, 'ready', 'ready');
      if (fitMode) applyFit(); else applyScale();
      errorEl.textContent = '';
      errorEl.classList.remove('is-visible');
      return true;
    } catch (err) {
      if (request !== renderSequence || source.value !== sourceValue || themeValue !== themeChoice) return false;
      console.error('[canvas-mermaid] render failed', err);
      const message = err.message || String(err);
      lastSvg = '';
      renderedSource = null;
      renderedTheme = null;
      stage.innerHTML = '';
      errorEl.textContent = message;
      errorEl.classList.add('is-visible');
      setRenderState(renderMeta, 'Render failed', 'error');
      return false;
    } finally {
      progress.done();
    }
  }

  async function buildMermaid(format) {
    if (format === 'code') {
      return { blob: new Blob([source.value], { type: 'text/plain' }), text: source.value };
    }
    if (!await ensureCurrentRender()) throw new Error('Render the diagram first');
    if (format === 'svg') {
      const blob = new Blob([lastSvg], { type: 'image/svg+xml' });
      const size = naturalSize(stage.querySelector('svg'));
      return { blob, previewUrl: URL.createObjectURL(blob), ...size };
    }
    // Natural diagram size, independent of the preview zoom.
    const canvas = await rasterizeSvg(lastSvg);
    const png = await canvasToBlob(canvas, 'image/png');
    if (format === 'png') return { blob: png, previewUrl: URL.createObjectURL(png), width: canvas.width, height: canvas.height };
    const pdf = await canvasToPdf(canvas);
    return { blob: pdf, previewUrl: URL.createObjectURL(png), page: pdfPageFor(canvas.width, canvas.height), width: canvas.width, height: canvas.height };
  }

  async function copySvg(button) {
    if (!await ensureCurrentRender()) return showToast('Render the diagram first', 'info');
    try { await navigator.clipboard.writeText(lastSvg); showToast('SVG copied', 'success'); }
    catch { showToast('Clipboard unavailable', 'error'); }
    button?.focus?.();
  }

  function openMermaidExport() {
    openExportDialog({
      mode: 'mermaid',
      formats: [
        { id: 'png', label: 'PNG', ext: 'png', name: 'PNG image' },
        { id: 'svg', label: 'SVG', ext: 'svg', name: 'SVG vector' },
        { id: 'pdf', label: 'PDF', ext: 'pdf', name: 'PDF document' },
        { id: 'code', label: 'Code', ext: 'mmd', name: 'Mermaid code — opens again in Mermaid' },
      ],
      defaultFormat: 'png',
      baseName: boardManager?.current().name,
      fallbackName: 'diagram',
      build: buildMermaid,
      actions: [{ id: 'mermaid-copy', label: 'Copy SVG', icon: 'copy', run: () => copySvg() }],
    });
  }

  async function mermaidThumbnail() {
    if (!lastSvg || renderedSource !== source.value) return renderedSource == null && !source.value.trim() ? null : undefined;
    try {
      const canvas = await rasterizeSvg(lastSvg, { maxSize: 480 });
      return canvas.toDataURL('image/png');
    } catch {
      return undefined;
    }
  }

  async function setupMermaidBoards() {
    try {
      boardManager = await createBoardManager({
        mode: 'mermaid',
        host: c.querySelector('[data-board-host]'),
        defaultName: MODES.mermaid.defaultName,
        defaultContent: () => ({ source: MERMAID_TEMPLATES.flowchart, theme: 'auto' }),
        getContent: () => ({ source: source.value, theme: themeValue }),
        applyContent: async (content) => {
          source.value = content?.source ?? MERMAID_TEMPLATES.flowchart;
          themeValue = MERMAID_THEMES.some(([v]) => v === content?.theme) ? content.theme : 'auto';
          themeButton.querySelector('.fb-action__label').textContent = `Theme: ${MERMAID_THEMES.find(([v]) => v === themeValue)?.[1] || 'Auto'}`;
          fitMode = true;
          // Render in the background: loading/saving a board never waits for a (hidden) preview.
          maybeRender();
        },
        getThumbnail: mermaidThumbnail,
        toast: showToast,
        onOpenShelf: () => openShelf('mermaid'),
      });
      managers.mermaid = boardManager;
      unlockSource(source);
      readyResolvers.mermaid({
        manager: boardManager,
        openFile: openMermaidFile,
        createBoard: (name, content) => boardManager.createBoard(name || MODES.mermaid.defaultName, content || { source: MERMAID_TEMPLATES.flowchart, theme: 'auto' }, { reusePristine: true }),
      });
    } catch (error) {
      unlockSource(source);
      console.error('[canvas-mermaid] board manager failed', error);
      showToast('Local board storage is unavailable', 'error');
    }
  }
}

/* ------------------------------------------------------------------ *
 * Shared helpers
 * ------------------------------------------------------------------ */

/**
 * A detached copy of the mind map that shows the whole map (content bounds), not the current viewport,
 * with CSS variables resolved so it renders the same outside the page.
 */
function fittedMindmapSvg(svgEl) {
  const group = svgEl.querySelector(':scope > g');
  const box = group?.getBBox?.();
  if (!box || !box.width || !box.height) throw new Error('Render the mind map first');
  const pad = 24;
  const width = Math.ceil(box.width + pad * 2);
  const height = Math.ceil(box.height + pad * 2);
  const clone = svgEl.cloneNode(true);
  clone.removeAttribute('id');
  clone.removeAttribute('style');
  if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.querySelector(':scope > g')?.removeAttribute('transform');
  clone.setAttribute('viewBox', `${box.x - pad} ${box.y - pad} ${width} ${height}`);
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  resolveCssVars(clone, svgEl);
  return { el: clone, width, height };
}

/** Replace var(--x) in attributes with their values, read from `source` (a live element) so that variables
 * defined on the SVG itself (Markmap's `.markmap { --markmap-… }`) resolve as on screen. */
function resolveCssVars(root, source = document.documentElement) {
  const rootStyle = getComputedStyle(source?.isConnected ? source : document.documentElement);
  [root, ...root.querySelectorAll('*')].forEach((element) => {
    for (const attribute of [...element.attributes]) {
      if (!attribute.value.includes('var(')) continue;
      element.setAttribute(attribute.name, attribute.value.replace(/var\((--[^,)]+)(?:,[^)]+)?\)/g, (_match, name) => (
        rootStyle.getPropertyValue(name).trim() || (getTheme() === 'dark' ? '#f4f4f5' : '#18181b')
      )));
    }
  });
}

/**
 * Rasterize an SVG (element or markup) at 2× (or smaller to fit `maxSize`). Size: `width`/`height` when given,
 * else the SVG's own viewBox (natural size), else its on-screen size.
 */
async function rasterizeSvg(svgInput, { width: forcedWidth, height: forcedHeight, scale = 2, maxSize } = {}) {
  const svgEl = typeof svgInput === 'string'
    ? new DOMParser().parseFromString(svgInput, 'image/svg+xml').documentElement
    : svgInput;
  if (!svgEl || svgEl.nodeName.toLowerCase() !== 'svg') {
    throw new Error('Render the diagram first');
  }
  const clone = svgEl.cloneNode(true);
  if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.removeAttribute('style');

  // HTML labels (foreignObject) taint the canvas when such an SVG is drawn, so turn them into ordinary SVG
  // text, centred in their label box (Mermaid boxes are as wide as the text; Markmap's too).
  clone.querySelectorAll('foreignObject').forEach((foreignObject) => {
    const label = foreignObject.textContent?.replace(/\s+/g, ' ').trim() || '';
    if (!label) { foreignObject.remove(); return; }
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    const x = Number.parseFloat(foreignObject.getAttribute('x') || '0');
    const y = Number.parseFloat(foreignObject.getAttribute('y') || '0');
    const boxWidth = Number.parseFloat(foreignObject.getAttribute('width') || '0');
    const height = Number.parseFloat(foreignObject.getAttribute('height') || '20');
    text.setAttribute('x', String(boxWidth > 0 ? x + boxWidth / 2 : x));
    text.setAttribute('y', String(y + height / 2));
    if (boxWidth > 0) text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'middle');
    text.setAttribute('font-family', 'Arial, sans-serif');
    text.setAttribute('font-size', '16');
    text.setAttribute('fill', getTheme() === 'dark' ? '#f5f5f5' : '#171717');
    text.textContent = label;
    foreignObject.replaceWith(text);
  });
  resolveCssVars(clone, typeof svgInput === 'string' ? document.documentElement : svgInput);

  let width = forcedWidth;
  let height = forcedHeight;
  if (!width || !height) {
    const viewBox = (svgEl.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    if (viewBox.length === 4 && viewBox[2] > 0 && viewBox[3] > 0) {
      [, , width, height] = viewBox;
    } else {
      const rect = svgEl.isConnected ? svgEl.getBoundingClientRect() : { width: 0, height: 0 };
      width = rect.width || Number.parseFloat(svgEl.getAttribute('width')) || 1200;
      height = rect.height || Number.parseFloat(svgEl.getAttribute('height')) || 800;
    }
  }
  width = Math.max(1, Math.round(width));
  height = Math.max(1, Math.round(height));
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  if (!clone.getAttribute('viewBox')) clone.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const factor = maxSize ? Math.min(scale, maxSize / Math.max(width, height)) : scale;
  const xml = new XMLSerializer().serializeToString(clone);
  const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml' }));
  try {
    const image = await loadImage(url);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * factor));
    canvas.height = Math.max(1, Math.round(height * factor));
    const context = canvas.getContext('2d');
    context.scale(canvas.width / width, canvas.height / height);
    context.fillStyle = getTheme() === 'dark' ? '#0a0a0a' : '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function canvasToPdf(canvas) {
  const jpeg = await canvasToBlob(canvas, 'image/jpeg', 0.92);
  const pdf = createImagePdf(new Uint8Array(await jpeg.arrayBuffer()), canvas.width, canvas.height);
  return new Blob([pdf], { type: 'application/pdf' });
}

async function imageBlobToPdf(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const image = await loadImage(url);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, image.naturalWidth);
    canvas.height = Math.max(1, image.naturalHeight);
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0);
    return canvasToPdf(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not rasterize diagram'));
    image.src = url;
  });
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error(`Could not encode ${type}`));
    }, type, quality);
  });
}

function createImagePdf(jpeg, imageWidth, imageHeight) {
  const landscape = imageWidth >= imageHeight;
  const pageWidth = landscape ? 842 : 595;
  const pageHeight = landscape ? 595 : 842;
  const margin = 24;
  const scale = Math.min((pageWidth - margin * 2) / imageWidth, (pageHeight - margin * 2) / imageHeight);
  const drawWidth = imageWidth * scale;
  const drawHeight = imageHeight * scale;
  const x = (pageWidth - drawWidth) / 2;
  const y = (pageHeight - drawHeight) / 2;
  const content = `q\n${drawWidth.toFixed(2)} 0 0 ${drawHeight.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm\n/Im0 Do\nQ\n`;
  const encoder = new TextEncoder();
  const objects = [
    encoder.encode('<< /Type /Catalog /Pages 2 0 R >>'),
    encoder.encode('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    encoder.encode(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`),
    concatBytes(
      encoder.encode(`<< /Type /XObject /Subtype /Image /Width ${imageWidth} /Height ${imageHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`),
      jpeg,
      encoder.encode('\nendstream')
    ),
    encoder.encode(`<< /Length ${encoder.encode(content).length} >>\nstream\n${content}endstream`),
  ];
  const parts = [encoder.encode('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
  const offsets = [0];
  let length = parts[0].length;
  objects.forEach((object, index) => {
    offsets.push(length);
    const wrapped = concatBytes(encoder.encode(`${index + 1} 0 obj\n`), object, encoder.encode('\nendobj\n'));
    parts.push(wrapped);
    length += wrapped.length;
  });
  const xrefOffset = length;
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n `).join('\n')}\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  parts.push(encoder.encode(xref));
  return concatBytes(...parts);
}

function concatBytes(...arrays) {
  const result = new Uint8Array(arrays.reduce((total, array) => total + array.length, 0));
  let offset = 0;
  arrays.forEach((array) => {
    result.set(array, offset);
    offset += array.length;
  });
  return result;
}

function debounce(fn, ms = 300) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  }[ch]));
}

function errorBox(message) {
  return `<div class="oo-empty-state"><div><h3>Could not render</h3><p class="text-sm text-tertiary" style="margin-top:8px;">${escapeHtml(message)}</p></div></div>`;
}

function getTheme() {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === 'dark' || explicit === 'light') return explicit;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
