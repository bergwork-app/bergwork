/**
 * Fernwork One — shared viewer frame for the geo / 3D viewers (DXF, Shapefile, Point Cloud, IFC, STL/OBJ).
 *
 * Chrome only. The engines (vector-viewer.js, pointcloud-viewer.js, ifc-viewer.js, stl-viewer.js) keep their own
 * canvases, renderers, camera controls, parsers and persistence; they build their markup with the helpers below and
 * call `mountFrame()` once to get the shared behaviour:
 *
 *   frame bar   file chip (Open another file… / Close file) · tool segments · view controls · Export ▾ · panel toggles
 *   main        optional left list (Layers) · stage (fills the rest) · optional inspector (Selection, Measurements…)
 *   status bar  live working info only (coordinates, CRS, counts)
 *   mobile      the same panels open as non-modal bottom sheets from a 4-slot bottom bar, so the stage stays usable
 *
 * The frame is sized to the viewport below the page header (no page scroll), accepts a dropped file at any time
 * (forwarded to the viewer's dropzone through the existing `oo-open-file-<viewerId>` event) and exposes the kit
 * progress overlay for engine downloads and parsing (G3).
 */

import { icon } from '../../../assets/kit/icons.js';
import { openMenu, openPopover, pushLayer, enhance, isMobile } from '../../../assets/kit/shell.js';
import { showProgress } from '../../../assets/kit/progress.js';

// Lucide (ISC) icons the kit subset does not carry yet.
const GEO_ICONS = {
  map: '<path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z"/><path d="M15 5.764v15"/><path d="M9 3.236v15"/>',
  'rotate-3d': '<path d="M16.466 7.5C15.643 4.237 13.952 2 12 2 9.239 2 7 6.477 7 12s2.239 10 5 10c.342 0 .677-.069 1-.2"/><path d="m15.194 13.707 3.814 1.86-1.86 3.814"/><path d="M19 15.57c-1.804.885-4.274 1.43-7 1.43-5.523 0-10-2.239-10-5s4.477-5 10-5c4.838 0 8.873 1.718 9.8 4"/>',
  'square-dashed': '<path d="M5 3a2 2 0 0 0-2 2"/><path d="M19 3a2 2 0 0 1 2 2"/><path d="M21 19a2 2 0 0 1-2 2"/><path d="M5 21a2 2 0 0 1-2-2"/><path d="M9 3h1"/><path d="M9 21h1"/><path d="M14 3h1"/><path d="M14 21h1"/><path d="M3 9v1"/><path d="M21 9v1"/><path d="M3 14v1"/><path d="M21 14v1"/>',
  crosshair: '<circle cx="12" cy="12" r="10"/><line x1="22" x2="18" y1="12" y2="12"/><line x1="6" x2="2" y1="12" y2="12"/><line x1="12" x2="12" y1="6" y2="2"/><line x1="12" x2="12" y1="22" y2="18"/>',
  radio: '<path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2a6 6 0 0 1 0-8.5"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8a6 6 0 0 1 0 8.5"/><path d="M19.1 4.9C23 8.8 23 15.1 19.1 19"/>',
  'file-x': '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="m14.5 12.5-5 5"/><path d="m9.5 12.5 5 5"/>',
  'axis-3d': '<path d="M4 4v16h16"/><path d="m4 20 7-7"/>',
  building: '<path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M10 6h4"/><path d="M10 10h4"/><path d="M10 14h4"/><path d="M10 18h4"/>',
};

export function gicon(name, opts = {}) {
  const inner = GEO_ICONS[name];
  if (!inner) return icon(name, opts);
  const size = opts.size || 16;
  return `<svg class="fw-icon${opts.className ? ' ' + opts.className : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true">${inner}</svg>`;
}

export const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

/**
 * Segmented control (radiogroup). `options`: [{ value, label, icon, title, short }]. Labels collapse to icons on
 * phones (`short` or nothing); the accessible name stays the label.
 */
export function segHtml({ name, label, options, value, cls = '' }) {
  return `<div class="fw-seg gv-seg ${cls}" role="radiogroup" aria-label="${escHtml(label)}" data-seg="${escHtml(name)}">${options.map((o) => `
    <button type="button" class="fw-seg__opt" role="radio" data-value="${escHtml(o.value)}" aria-checked="${o.value === value ? 'true' : 'false'}"
      ${o.title ? `title="${escHtml(o.title)}"` : ''} aria-label="${escHtml(o.label)}"${o.id ? ` id="${o.id}"` : ''}>
      ${o.icon ? gicon(o.icon) : ''}<span class="gv-seg__label">${escHtml(o.label)}</span></button>`).join('')}</div>`;
}

/** Frame-bar button with icon + label (label hidden on narrow frames, kept as the accessible name). */
export function btnHtml({ id = '', cls = '', icon: ic, label, title = '', pressed, attrs = '', iconOnly = false }) {
  return `<button type="button" class="fw-btn fw-btn--ghost fw-btn--sm gv-btn ${iconOnly ? 'gv-btn--icon' : ''} ${cls}"${id ? ` id="${id}"` : ''}
    ${pressed != null ? `aria-pressed="${pressed ? 'true' : 'false'}"` : ''} ${title ? `title="${escHtml(title)}"` : ''} aria-label="${escHtml(label)}" ${attrs}>
    ${ic ? gicon(ic) : ''}<span class="gv-btn__label">${escHtml(label)}</span></button>`;
}

export function zoomHtml({ value = '' } = {}) {
  return `<div class="fw-zoom gv-zoom" role="group" aria-label="Zoom">
    <button type="button" class="fw-iconbtn" data-zoom="out" aria-label="Zoom out" title="Zoom out">${icon('minus')}</button>
    <span class="fw-zoom__pct gv-zoom__value" aria-live="off">${escHtml(value)}</span>
    <button type="button" class="fw-iconbtn" data-zoom="in" aria-label="Zoom in" title="Zoom in">${icon('plus')}</button>
    <button type="button" class="fw-iconbtn" data-zoom="fit" aria-label="Fit to view" title="Fit to view (F)">${icon('maximize')}</button>
  </div>`;
}

/** A section inside a panel (list / inspector). */
export function sectionHtml({ title, body, extra = '', cls = '' }) {
  return `<section class="fw-insp-section gv-section ${cls}">
    <div class="fw-insp-section__head gv-section__head"><h3 class="gv-section__title">${title}</h3>${extra}</div>
    ${body}</section>`;
}

/**
 * The whole frame. `tools` / `end` / `stage` / `list` / `inspector` / `status` are HTML strings from the engine.
 * `dropClass` / `shellClass` / ids keep the engine's own lookups (`.dxfv-drop`, `#pcv-shell` …) working.
 */
export function frameHtml({ id, label, fileIcon = 'file', dropAttrs = '', shellAttrs = '', tools = '', end = '', stage = '', list = '', listTitle = 'Layers', inspector = '', inspectorTitle = 'Details', status = '', bottom = [] }) {
  return `<div class="gv" data-gv="${id}">
    <div ${dropAttrs}></div>
    <div ${shellAttrs}>
      <div class="fw-framebar gv-bar" role="toolbar" aria-label="${escHtml(label)} tools">
        <button type="button" class="fw-filechip gv-file" aria-haspopup="menu" aria-expanded="false" title="File">
          <span class="fw-filechip__thumb">${gicon(fileIcon, { size: 14 })}</span>
          <span class="fw-filechip__name gv-file__name">No file</span>${icon('chevron-down', { size: 14 })}
        </button>
        <span class="gv-bar__sep" aria-hidden="true"></span>
        <div class="gv-bar__tools">${tools}</div>
        <div class="fw-spacer"></div>
        <div class="gv-bar__end">${end}
          ${list ? `<button type="button" class="fw-iconbtn gv-hide-mobile" data-toggle-panel="list" aria-pressed="true" aria-label="${escHtml(listTitle)} panel" title="${escHtml(listTitle)} panel">${icon('panel-left')}</button>` : ''}
          ${inspector ? `<button type="button" class="fw-iconbtn gv-hide-mobile" data-toggle-panel="inspector" aria-pressed="true" aria-label="${escHtml(inspectorTitle)} panel" title="${escHtml(inspectorTitle)} panel">${icon('panel-right')}</button>` : ''}
        </div>
      </div>
      <div class="fw-wb-main gv-main ${list ? 'has-list' : ''} ${inspector ? 'has-inspector' : ''}">
        ${list ? panelHtml('list', listTitle, list) : ''}
        <div class="fw-stage fw-stage--fill gv-stage">${stage}</div>
        ${inspector ? panelHtml('inspector', inspectorTitle, inspector) : ''}
      </div>
      <div class="fw-statusbar gv-status">${status}</div>
      ${bottom.length ? `<nav class="fw-bottombar gv-bottombar" aria-label="${escHtml(label)} panels" style="grid-template-columns: repeat(${bottom.length}, 1fr)">
        ${bottom.map((b) => `<button type="button" class="fw-bottombar__btn" data-bottom="${b.id}" ${b.panel ? `data-open-panel="${b.panel}" aria-expanded="false"` : ''} ${b.pressed != null ? `aria-pressed="${b.pressed}"` : ''} ${b.attrs || ''}>${gicon(b.icon, { size: 20 })}<span>${escHtml(b.label)}</span></button>`).join('')}
      </nav>` : ''}
    </div>
  </div>`;
}

function panelHtml(kind, title, body) {
  const cls = kind === 'list' ? 'fw-wb-list gv-list' : 'fw-inspector gv-insp';
  return `<aside class="${cls} gv-panel" data-panel="${kind}" aria-label="${escHtml(title)}">
    <div class="gv-panel__head"><h2 class="gv-panel__title">${escHtml(title)}</h2>
      <button type="button" class="fw-iconbtn gv-panel__close" data-close-panel aria-label="Close ${escHtml(title)}">${icon('x')}</button></div>
    <div class="gv-panel__body">${body}</div>
  </aside>`;
}

/**
 * Wire the shared behaviour. Returns the frame API used by the engine.
 *   viewerId     dropzone/session id ('dxf', 'shape', 'pointcloud', 'ifc', 'stl')
 *   onClose      engine's close-file function
 *   exportItems  () => kit menu items for Export ▾ (or null when there is no export)
 */
export function mountFrame(root, { viewerId, onClose, exportItems = null, onPanelsChanged } = {}) {
  const gv = root.querySelector('.gv');
  const shell = gv.children[1];
  const main = gv.querySelector('.gv-main');
  const fileChip = gv.querySelector('.gv-file');
  const fileName = gv.querySelector('.gv-file__name');
  const panels = [...gv.querySelectorAll('.gv-panel')];
  enhance(gv);

  // ─── File chip menu ───
  const dropInput = () => gv.children[0].querySelector('input[type="file"]');
  fileChip.addEventListener('click', () => {
    openMenu(fileChip, [
      { label: 'Open another file…', icon: 'folder-open', onSelect: () => dropInput()?.click() },
      { label: 'Close file', icon: 'x', danger: true, id: `gv-close-${viewerId}`, onSelect: () => onClose?.() },
    ], { label: 'File' });
  });

  // ─── Export ───
  const exportBtn = gv.querySelector('[data-export]');
  if (exportBtn && exportItems) {
    exportBtn.addEventListener('click', () => openMenu(exportBtn, exportItems(), { label: 'Export', placement: 'bottom-end' }));
  }

  // ─── Panels: desktop toggles push the stage; phones get non-modal bottom sheets ───
  const desktopOpen = { list: true, inspector: window.innerWidth > 1100 };
  const panelEl = (kind) => panels.find((p) => p.dataset.panel === kind);
  let sheet = null; // { kind, pop } — the open phone sheet
  // A closed panel is not reachable by keyboard (it is only 0–1 px wide or hidden).
  function syncInert(kind) {
    const el = panelEl(kind);
    if (!el) return;
    const open = sheet?.kind === kind || (!isMobile() && !!desktopOpen[kind]);
    el.toggleAttribute('inert', !open);
  }
  const syncToggles = () => {
    gv.querySelectorAll('[data-toggle-panel]').forEach((b) => b.setAttribute('aria-pressed', String(!!desktopOpen[b.dataset.togglePanel])));
  };
  function setDesktopPanel(kind, open) {
    if (!panelEl(kind)) return;
    desktopOpen[kind] = !!open;
    main.classList.toggle(kind === 'list' ? 'has-list' : 'has-inspector', !!open);
    syncInert(kind);
    syncToggles();
    onPanelsChanged?.();
  }
  setDesktopPanel('inspector', desktopOpen.inspector);
  gv.querySelectorAll('[data-toggle-panel]').forEach((b) => b.addEventListener('click', () => setDesktopPanel(b.dataset.togglePanel, !desktopOpen[b.dataset.togglePanel])));

  // Phones: a sheet covers at most about half of the stage, so the drawing / model / image you work on stays in
  // view above it (it used to take 46 % of the whole screen, i.e. ~80 % of the stage). `--gv-sheet-cover` tells
  // the viewer CSS how much of the stage is covered (the SVG preview fits itself into the visible part).
  const stageEl = gv.querySelector('.gv-stage');
  const sheetRO = 'ResizeObserver' in window ? new ResizeObserver(() => syncCover()) : null;
  function coveredBottom() {
    if (!sheet) return 0;
    const el = panelEl(sheet.kind);
    if (!el || !stageEl) return 0;
    const s = stageEl.getBoundingClientRect();
    return Math.max(0, Math.min(s.height, Math.round(s.bottom - el.getBoundingClientRect().top)));
  }
  function sizeSheet() {
    if (!sheet) return;
    const h = stageEl?.clientHeight || main.clientHeight;
    gv.style.setProperty('--gv-sheet-max', `${Math.max(150, Math.round(h * 0.5))}px`);
  }
  function syncCover() {
    if (sheet) gv.style.setProperty('--gv-sheet-cover', `${coveredBottom()}px`);
    else gv.style.removeProperty('--gv-sheet-cover');
  }
  function closeSheet() {
    if (!sheet) return;
    const { kind, pop } = sheet; sheet = null;
    pop();
    document.removeEventListener('pointerdown', onOutside, true);
    sheetRO?.disconnect();
    panelEl(kind)?.classList.remove('is-sheet');
    syncInert(kind);
    syncCover();
    gv.querySelectorAll(`[data-open-panel="${kind}"]`).forEach((b) => { b.setAttribute('aria-expanded', 'false'); b.focus?.({ preventScroll: true }); });
  }
  function openSheet(kind) {
    if (sheet?.kind === kind) { closeSheet(); return; }
    closeSheet();
    const el = panelEl(kind);
    if (!el) return;
    const bb = gv.querySelector('.gv-bottombar');
    if (bb) gv.style.setProperty('--gv-sheet-bottom', `${bb.offsetHeight}px`);
    sheet = { kind, pop: pushLayer(() => closeSheet(), el) };
    sizeSheet();
    el.classList.add('is-sheet');
    gv.querySelectorAll(`[data-open-panel="${kind}"]`).forEach((b) => b.setAttribute('aria-expanded', 'true'));
    syncInert(kind);
    syncCover();
    sheetRO?.observe(el);
    setTimeout(() => { if (sheet?.kind === kind) document.addEventListener('pointerdown', onOutside, true); }, 0);
  }
  // G4: a tap outside the sheet closes it (its trigger in the bottom bar toggles it; dialogs, menus and popovers
  // opened from the sheet do not count as outside).
  function onOutside(e) {
    if (!sheet) return;
    const t = e.target;
    if (panelEl(sheet.kind)?.contains(t) || t.closest?.('.gv-bottombar, dialog, .fw-popover, .fw-menu, .fw-toasts, .toast-container')) return;
    closeSheet();
  }
  gv.querySelectorAll('[data-open-panel]').forEach((b) => b.addEventListener('click', () => openSheet(b.dataset.openPanel)));
  gv.querySelectorAll('[data-close-panel]').forEach((b) => b.addEventListener('click', () => {
    const kind = b.closest('.gv-panel').dataset.panel;
    if (sheet?.kind === kind) closeSheet(); else setDesktopPanel(kind, false);
  }));
  // A phone sheet is half a stage tall: a section that only shows its placeholder ("Click an entity with the Pick
  // tool.") gives its room to the sections with content (viewers-geo.css hides `.is-empty` inside sheets only).
  const placeholderOnly = (sec) => {
    const parts = [...sec.children].filter((c) => !c.matches('.gv-section__head'));
    return parts.length > 0 && parts.every((p) => p.matches('.gv-muted')
      || (p.children.length === 1 && p.firstElementChild.matches('.gv-muted') && p.textContent.trim() === p.firstElementChild.textContent.trim()));
  };
  const markEmpty = () => panels.forEach((p) => p.querySelectorAll('.gv-section').forEach((sec) => sec.classList.toggle('is-empty', placeholderOnly(sec))));
  if ('MutationObserver' in window) {
    const mo = new MutationObserver(markEmpty);
    panels.forEach((p) => mo.observe(p.querySelector('.gv-panel__body') || p, { childList: true, subtree: true, characterData: true }));
  }
  markEmpty();
  matchMedia('(max-width: 767px)').addEventListener?.('change', () => { closeSheet(); panels.forEach((p) => syncInert(p.dataset.panel)); });
  panels.forEach((p) => syncInert(p.dataset.panel));

  // ─── Size the frame to the viewport below the page header ───
  let fitRaf = 0;
  function fitHeight() {
    cancelAnimationFrame(fitRaf);
    fitRaf = requestAnimationFrame(() => {
      if (!shell.offsetParent) return;
      const top = shell.getBoundingClientRect().top + window.scrollY;
      const gap = isMobile() ? 0 : 24;
      const min = isMobile() ? 380 : 440;
      let h = Math.max(min, Math.round(window.innerHeight - top - gap));
      if (shell.style.height !== `${h}px`) shell.style.height = `${h}px`;
      // Whatever padding sits below the frame: take it off again so the page itself never scrolls.
      const over = document.documentElement.scrollHeight - window.innerHeight;
      if (over > 0 && over < 160 && h - over >= min) { h -= over; shell.style.height = `${h}px`; }
      sizeSheet();
      syncCover();
    });
  }
  window.addEventListener('resize', fitHeight);
  window.addEventListener('hashchange', fitHeight);
  if ('ResizeObserver' in window) new ResizeObserver(fitHeight).observe(gv);
  const header = document.querySelector('.page-header');
  if (header && 'ResizeObserver' in window) new ResizeObserver(fitHeight).observe(header);

  // ─── Drop another file onto an open viewer ───
  shell.addEventListener('dragover', (e) => {
    if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
    e.preventDefault();
    shell.classList.add('is-dragover');
  });
  shell.addEventListener('dragleave', (e) => { if (!shell.contains(e.relatedTarget)) shell.classList.remove('is-dragover'); });
  shell.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    shell.classList.remove('is-dragover');
    if (!file) return;
    e.preventDefault();
    document.dispatchEvent(new CustomEvent(`oo-open-file-${viewerId}`, { detail: { file } }));
  });

  return {
    root: gv,
    shell,
    stage: gv.querySelector('.gv-stage'),
    setFile(name, size) {
      fileName.textContent = name || 'No file';
      fileChip.title = name ? `${name}${size != null ? ` · ${formatBytes(size)}` : ''}` : 'File';
      fitHeight();
    },
    fitHeight,
    setPanel: setDesktopPanel,
    openSheet,
    closeSheet,
    /** Pixels at the bottom of the stage hidden by the open phone sheet (0 when none is open). */
    coveredBottom,
    isPanelOpen: (kind) => (isMobile() ? sheet?.kind === kind : !!desktopOpen[kind]),
    /** Kit progress overlay over the stage (or the empty state while no file is shown). */
    progress(label, { value = null, onStage = true } = {}) {
      const host = onStage && !shell.classList.contains('hidden') ? gv.querySelector('.gv-stage') : gv;
      return showProgress(host, { label, value, delay: 120 });
    },
    /** True while this viewer is the visible tab (keyboard shortcuts must not reach hidden viewers). */
    isActive: () => !!gv.offsetParent,
    popover: (anchor, content, opts) => openPopover(anchor, content, opts),
  };
}

/**
 * Bottom-bar buttons with `data-mirror="<selector>"` forward clicks to the real control and mirror its
 * aria-pressed / disabled state, so the engine keeps one source of truth.
 */
export function mirrorButtons(root) {
  root.querySelectorAll('[data-mirror]').forEach((btn) => {
    const src = root.querySelector(btn.dataset.mirror);
    if (!src) return;
    btn.addEventListener('click', () => src.click());
    const sync = () => {
      const pressed = src.getAttribute('aria-pressed') ?? String(src.classList.contains('active'));
      btn.setAttribute('aria-pressed', pressed === 'true' ? 'true' : 'false');
      btn.disabled = !!src.disabled;
    };
    new MutationObserver(sync).observe(src, { attributes: true, attributeFilter: ['aria-pressed', 'class', 'disabled'] });
    sync();
  });
}

export function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** Decimal-point number with thousands separators (G5: never the browser locale). */
export function formatInt(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}

/** Save a Blob as a download. */
export function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.hidden = true;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

export function baseName(name) { return String(name || 'view').replace(/\.[^.]+$/, '') || 'view'; }

/** True when keyboard focus is in a text field (shortcuts must not fire there). */
export function isTypingTarget(el = document.activeElement) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

/** Re-export so engines need one import. */
export { icon, openMenu, openPopover, pushLayer, isMobile };

/**
 * Place a perspective camera so the whole box is in view from direction `dir` (from the box centre towards the
 * camera). Every box corner is fitted against the vertical *and* the horizontal field of view: fitting a bounding
 * sphere to the vertical one only cut models off left and right on portrait phone stages.
 * @returns {{ position: object, target: object, distance: number }}
 */
export function fitCameraToBox(THREE, camera, box, dir, margin = 1.1) {
  const center = box.getCenter(new THREE.Vector3());
  const back = dir.clone().normalize();
  const forward = back.clone().negate();
  let right = new THREE.Vector3().crossVectors(forward, camera.up);
  if (right.lengthSq() < 1e-8) right = new THREE.Vector3(1, 0, 0); // looking straight along `up` (top view)
  right.normalize();
  const up = new THREE.Vector3().crossVectors(right, forward).normalize();
  const tanV = Math.tan((camera.fov * Math.PI) / 360) / margin;
  const tanH = tanV * (camera.aspect || 1);
  let distance = 0;
  const p = new THREE.Vector3();
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
    p.set(x, y, z).sub(center);
    const depth = p.dot(back);
    distance = Math.max(distance, depth + Math.abs(p.dot(right)) / tanH, depth + Math.abs(p.dot(up)) / tanV);
  }
  distance = Math.max(distance, box.getSize(new THREE.Vector3()).length() * 0.05, 1e-3);
  return { position: center.clone().add(back.multiplyScalar(distance)), target: center, distance };
}

/**
 * Empty-state line of the viewer dropzones: "Drag & drop … or browse" with a mouse, "Choose a file" on touch
 * screens (there is nothing to drag there). Pass as `message` to createDropzone().
 */
export function dropMessage({ multiple = false, touch } = {}) {
  const what = multiple ? 'files' : 'file';
  return `<span class="fw-pointer-copy">Drag &amp; drop ${what} here or <span class="dropzone-browse">browse</span></span>`
    + `<span class="fw-touch-copy"><span class="dropzone-browse">${escHtml(touch || `Choose a ${what === 'files' ? 'file' : what}`)}</span></span>`;
}

/**
 * Zoom factor for one wheel event, proportional to its delta: a mouse notch (~100 px) gives ~15 %, the many small
 * events of a trackpad scroll or pinch (Ctrl+wheel) add up smoothly. A fixed 15 % per event made trackpads zoom away
 * to nothing in a fraction of a second.
 */
export function wheelZoomFactor(e) {
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
  const delta = Math.max(-300, Math.min(300, e.deltaY * unit * (e.ctrlKey ? 4 : 1)));
  return Math.exp(-delta * 0.0014);
}
