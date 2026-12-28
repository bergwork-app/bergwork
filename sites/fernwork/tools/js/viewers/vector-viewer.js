/**
 * Fernwork — Vector Viewer (generic)
 *
 * The shared 2D-canvas + 3D-orbit viewer that powers both the DXF and
 * Shapefile tools. It owns:
 *   - the frame chrome (Fernwork One viewer frame, see geo-frame.js):
 *     file chip, Pan / Pick / Measure, 2D / 3D, Background, View options,
 *     Export, Layers list, inspector (Selection, Measurements), status bar
 *   - canvas rendering with pan / zoom / pinch
 *   - pick / measure / snap interactions
 *   - layer panel (visibility toggle)
 *   - selection panel (entity info)
 *   - measurements list + calibration dialog
 *   - 3D bridge (lazy-loaded vector-3d.js)
 *   - file dropzone, IndexedDB rehydration, OS file_handlers integration
 *
 * Anything format-specific (parser, color resolution, attribute
 * fields) is delegated to a `loader` function passed in via config.
 * A loader returns:
 *   {
 *     entities,            // already in the internal entity schema
 *     layersByName,        // { [name]: { name, _visible, colorNumber? } }
 *     resolveColor(e, bgLight) → { rgb: [r,g,b], css: 'rgb(...)' },
 *     summary,             // human-readable status text
 *     extraInfo?(entity)   // optional: extra rows for the selection panel
 *     groupInfo?(group)    // optional: rows for a selected group (INSERT / feature)
 *   }
 *
 * Entities may carry `_group` (any object shared by the entities of one
 * block reference or one Shapefile feature): picking one of them selects
 * the whole group, highlighted by recolouring its own strokes and glyphs
 * plus a thin bounding box — never a filled blob.
 *
 * Multiple instances coexist on one page (DXF tab + Shape tab) because
 * every DOM lookup is scoped to the container element passed in — no
 * global IDs.
 */

import { createDropzone } from '../../../assets/dropzone.js';
import { showToast } from '../../../assets/toast.js';
import { viewerFileErrorMessage } from './viewer-errors.js';
import { showToastIfVisible } from '../../../assets/viewer-session.js';
import {
  saveViewerFile,
  clearViewerFile,
  bootstrapViewerWithRestore,
} from '../../../assets/viewer-session.js';
import { openDialog } from '../../../assets/kit/shell.js';
import { stableResize } from '../../../assets/kit/stable-resize.js';

import {
  rgbToCss,
  dist,
  entityBBox,
  isFillable,
  isFlatLikeEntity,
  recenterEntity,
  entityLength,
  entityArea,
  entityPath,
  pickEntity,
  collectSnapPoints,
  nearestSnapPoint,
  formatNum,
  escapeHtml,
  isTextEntity,
  measureTextEntity,
  textBoxCorners,
  drawTextEntity,
} from './vector-viewer-utils.js';

import { BasemapRenderer, BASEMAP_STYLES, isMapStyle, migrateBackground } from './basemap-tiles.js';
import { pickCrs } from './crs-picker.js';
import { resolveCrs, PRESET_META } from '../../../assets/crs.js';
import {
  frameHtml, mountFrame, segHtml, btnHtml, zoomHtml, sectionHtml, gicon, icon, openMenu, openPopover,
  isMobile, downloadBlob, baseName, isTypingTarget, dropMessage, wheelZoomFactor } from './geo-frame.js';

/**
 * Build a vector viewer instance inside the given container.
 *
 * @param {string} containerId
 * @param {object} config
 * @param {string}   config.viewerId       — short id used by viewer-session.js for IndexedDB persistence (e.g. 'dxf', 'shape')
 * @param {string}   config.fileLabel      — short label shown in buttons / messages (e.g. 'DXF', 'Shapefile')
 * @param {string[]} config.acceptExt      — extensions accepted by the dropzone (e.g. ['.dxf'] or ['.shp', '.zip'])
 * @param {Function} config.loadFile       — async (file) => { entities, layersByName, resolveColor, summary, extraInfo? }
 * @param {boolean=} config.showAciNote    — append "(ACI N)" to color in selection panel (DXF only)
 */
export function initVectorViewer(containerId, config) {
  const c = document.getElementById(containerId);
  if (!c) return;

  const {
    viewerId,
    fileLabel,
    acceptExt,
    loadFile,
    showAciNote = false,
  } = config;

  // Per-instance state we'll be populated by loadFile().
  let resolveColor = (_e, bgLight) => {
    const fallback = bgLight ? [30, 30, 30] : [240, 240, 240];
    return { rgb: fallback, css: rgbToCss(fallback) };
  };
  let extraInfo = null;
  let groupInfo = null;

  // Unstyled ACI-7 entities flip to stay legible on a bright background.
  function isLightStyle(style) {
    return ['flat-light', 'light', 'streets', 'outdoors'].includes(style);
  }
  const themeStyle = () => document.documentElement.dataset.theme === 'light' ? 'flat-light' : 'flat-dark';
  // Bucket of localStorage keys, scoped per viewerId so the DXF and
  // Shapefile viewers each remember their own background prefs.
  const LS_BG_KEY = `oo-vec-bg-${viewerId}`;
  // The reference (scale) measurement: blue, apart from the yellow measurements (data colours).
  const REF_BADGE = '#2563eb';
  const REF_LINE = '#3b82f6';

  // Background choices. Single source of truth for the menu; the trigger
  // label and persisted preference are looked up against this list.
  const BG_OPTIONS = [
    { value: 'flat-dark', label: 'Dark', group: 'Flat' },
    { value: 'flat-light', label: 'Light', group: 'Flat' },
    ...Object.entries(BASEMAP_STYLES).map(([value, label]) => ({ value, label, group: 'Map · Online' })),
  ];

  const fileIcon = viewerId === 'shape' ? 'map' : 'pen-tool';
  c.innerHTML = frameHtml({
    id: viewerId,
    label: fileLabel,
    fileIcon,
    dropAttrs: 'class="dxfv-drop gv-empty hidden"',
    shellAttrs: 'class="dxfv-shell gv-frame fw-workbench hidden"',
    tools: `
      ${segHtml({ name: 'tool', label: 'Tool', value: 'pan', options: [
        { value: 'pan', label: 'Pan', icon: 'hand', title: 'Pan: drag to move' },
        { value: 'pick', label: 'Pick', icon: 'mouse-pointer-2', title: 'Pick: click an entity for its properties' },
        { value: 'measure', label: 'Measure', icon: 'ruler', title: 'Measure: distance between two points' },
      ] })}
      ${segHtml({ name: 'view', label: 'View mode', value: '2d', cls: 'gv-hide-mobile', options: [
        { value: '2d', label: '2D', title: '2D canvas view' },
        { value: '3d', label: '3D', title: '3D orbit view' },
      ] })}`,
    end: `
      ${btnHtml({ cls: 'gv-hide-mobile', icon: 'map', label: 'Dark', title: 'Background', attrs: 'data-gv-bg aria-haspopup="menu" aria-expanded="false"' })}
      ${btnHtml({ cls: 'gv-hide-mobile', icon: 'sliders-horizontal', label: 'Options', title: 'View options', iconOnly: true, attrs: 'data-gv-options aria-haspopup="dialog" aria-expanded="false"' })}
      ${btnHtml({ icon: 'download', label: 'Export', title: 'Export', attrs: 'data-export aria-haspopup="menu" aria-expanded="false"', cls: 'gv-export' })}`,
    list: `<div class="dxfv-layers dxfv-layer-list gv-layers" role="group" aria-label="Layers"></div>`,
    listTitle: 'Layers',
    inspector: `
      ${sectionHtml({ title: 'Selection', body: `<div class="dxfv-info gv-info"><span class="gv-muted">Click an entity with the Pick tool.</span></div>` })}
      ${sectionHtml({ title: 'Measurements', cls: 'gv-measure-section', extra: `<button type="button" class="fw-btn fw-btn--ghost fw-btn--sm gv-clear-measures" hidden>Clear</button>`, body: `<div class="dxfv-measures dxfv-measure-list gv-measures"><span class="gv-muted">No measurements yet.</span></div>` })}`,
    inspectorTitle: 'Details',
    stage: `
      <div class="gv-canvas-wrap">
        <canvas class="dxfv-canvas"></canvas>
        <div class="dxfv-3d-wrap gv-3d-wrap hidden"></div>
      </div>
      <div class="gv-map-info" hidden>
        <span class="gv-map-message" role="status" hidden></span>
        <span class="gv-map-brief" role="status" hidden></span>
        <button type="button" class="gv-map-source fw-iconbtn" aria-label="Map sources" aria-haspopup="dialog"
                aria-expanded="false" title="Map sources" hidden>${icon('info', { size: 18 })}</button>
        <span class="gv-map-loading" role="status" aria-label="Loading map" hidden><span class="fw-spinner" aria-hidden="true"></span></span>
      </div>
      ${zoomHtml({ value: '100 %' })}`,
    status: `
      <button type="button" class="gv-crs fw-statusbar__item" hidden title="Coordinate system of the drawing (needed for the background map)">
        ${gicon('globe', { size: 14 })}<span class="gv-crs__label">Choose CRS…</span>
      </button>
      <span class="fw-statusbar__item gv-coords dxfv-status" aria-live="off"></span>
      <span class="fw-statusbar__item gv-status__hint gv-calib-status" hidden></span>`,
    bottom: [
      { id: 'layers', icon: 'layers', label: 'Layers', panel: 'list' },
      { id: 'details', icon: 'info', label: 'Details', panel: 'inspector' },
      { id: 'bg', icon: 'map', label: 'Map', attrs: 'data-gv-bg-mobile aria-haspopup="menu" aria-expanded="false"' },
      { id: 'options', icon: 'sliders-horizontal', label: 'View', attrs: 'data-gv-options-mobile aria-haspopup="dialog" aria-expanded="false"' },
    ],
  });

  // ─── Convenience scoped queries ──────────────────────────────────
  // All DOM lookups go through these so two viewer instances sharing
  // the same page never trip over each other's element IDs.
  const $  = (sel) => c.querySelector(sel);
  const $$ = (sel) => c.querySelectorAll(sel);

  // ─── State ────────────────────────────────────────────────────────
  const canvas = $('.dxfv-canvas');
  const wrap   = $('.gv-canvas-wrap');
  const dropEl = $('.dxfv-drop');
  const shell  = $('.dxfv-shell');
  const wrap3d = $('.dxfv-3d-wrap');
  const ctx = canvas.getContext('2d');
  const layersEl = $('.dxfv-layers');
  const infoEl = $('.dxfv-info');
  const measuresEl = $('.dxfv-measures');
  const statusEl = $('.dxfv-status');
  const zoomValueEl = $('.gv-zoom__value');
  const calibStatusEl = $('.gv-calib-status');
  const clearMeasuresBtn = $('.gv-clear-measures');

  let entities = [];
  let layersByName = {};
  let snapPoints = [];
  let fileName = '';
  // Per-file translation we baked into every entity to keep
  // coordinates close to (0,0) for float32 precision. `fmtX` / `fmtY`
  // add this back when displaying absolute positions to the user.
  // See `recenterEntity` in vector-viewer-utils.js for the rationale.
  const origin = { x: 0, y: 0 };
  const cam = { x: 0, y: 0, scale: 1 };
  let fitScale = 1;
  const view = { w: 100, h: 100, dpr: 1 };
  let backgroundStyle = themeStyle();
  // Derived from `backgroundStyle`. Determines:
  //   - the canvas fill colour
  //   - the grid line opacity
  //   - the colour the loader resolves for ACI-7 / "byblock" entities
  // We compute it from the style instead of asking the user to set it
  // separately so the dropdown remains the single source of truth.
  let bgLight = isLightStyle(backgroundStyle);
  // Basemap state — only meaningful when `backgroundStyle` is a
  // map style. We hold the user's CRS choice as the original spec
  // (e.g. 'EPSG:25832') so it round-trips through localStorage cleanly;
  // the resolved transform pair lives in `crs`.
  let crsSpec = null;     // user-facing identifier (string code or { kind: 'utm', ... })
  let crs = null;         // resolved { code, def, toWGS84, fromWGS84 }
  let basemapOpacity = 0.7;
  const basemap = new BasemapRenderer({ onChange: () => render() });
  let fillFaces = true;
  let tool = 'pan';
  let snap = true;
  let isPanning = false;
  let panStart = null;
  let mouseW = { x: 0, y: 0 };
  let snappedW = null;
  let measurePoints = [];
  const measurements = [];
  // Selection: null, one entity, or { group, members } for a block
  // reference / Shapefile feature.
  let selected = null;

  // 2D / 3D view mode. The 3D module is loaded lazily on first switch
  // so users who never touch the toggle don't pay for the three.js
  // download.
  let viewMode = '2d';
  let v3d = null;
  let v3dLoadPromise = null;
  // 3D-only toggle: when true, `entitiesFor3D()` strips out anything
  // `isFlatLikeEntity` flags. Default off so the first impression is
  // "the whole file is here". 2D view ignores this — sheet borders /
  // legends at z=0 are still useful in 2D.
  let ignore2DIn3D = false;

  // Drawing calibration.
  //
  // Source files carry geometry in "drawing units" — sometimes meters,
  // sometimes mm, sometimes a custom survey unit, sometimes none at
  // all. We keep the raw geometry untouched (zoom, snapping and
  // picking all stay in the original units, so precision never drifts)
  // and instead apply a user-defined multiplier whenever a length /
  // area / coordinate is *displayed*.
  //
  //   real_length = raw_length * calibration.factor
  //   real_area   = raw_area   * calibration.factor ^ 2
  //
  // The user sets the factor by choosing one of the measurements and
  // telling us what that segment actually represents in the real world
  // (e.g. "this line is 5 m"). `ref` remembers which measurement that
  // was, so the list can mark it.
  let calibration = { factor: 1, unit: '', ref: null };
  const isCalibrated = () => calibration.factor !== 1 || calibration.unit !== '';

  function setStatus(msg) { statusEl.textContent = msg || ''; }

  // Single source of truth for what the 3D scene sees. Centralised so
  // a future "hide invisible layers in 3D too" toggle can pile in here
  // without us having to chase every call site.
  function entitiesFor3D() {
    if (!ignore2DIn3D) return entities;
    return entities.filter(e => !isFlatLikeEntity(e));
  }
  function refresh3D({ refit = false } = {}) {
    if (!v3d) return;
    v3d.setEntities(entitiesFor3D());
    if (refit) v3d.fit();
  }

  // ─── Calibration-aware formatters ─────────────────────────────────
  // The only functions that should be used when putting a length, area
  // or coordinate on screen. They:
  //   1) multiply the raw value by the active calibration factor
  //      (factor for lengths/coords, factor² for areas)
  //   2) tack on the user's unit suffix when one is set.
  // Uncalibrated files (factor=1, unit='') look identical to raw
  // numbers, so adding calibration support never broke anything.
  function fmtLen(rawLen) {
    if (rawLen == null) return '—';
    const v = rawLen * calibration.factor;
    return calibration.unit ? `${formatNum(v)} ${calibration.unit}` : formatNum(v);
  }
  function fmtArea(rawArea) {
    if (rawArea == null) return '—';
    const v = rawArea * calibration.factor * calibration.factor;
    return calibration.unit ? `${formatNum(v)} ${calibration.unit}²` : formatNum(v);
  }
  // Coordinates need an extra step: we recentered the file around (0,0)
  // at load time, so the value we hold internally is `actual - origin`.
  // To show the user the real X / Y they expect (UTM easting, GK3
  // hochwert, etc.), add the origin back BEFORE applying calibration.
  function fmtX(internalX) { return formatNum((internalX + origin.x) * calibration.factor); }
  function fmtY(internalY) { return formatNum((internalY + origin.y) * calibration.factor); }

  function worldToScreen(wx, wy) {
    return {
      x: (wx - cam.x) * cam.scale + view.w / 2,
      y: -(wy - cam.y) * cam.scale + view.h / 2,
    };
  }
  function screenToWorld(sx, sy) {
    return {
      x: (sx - view.w / 2) / cam.scale + cam.x,
      y: -(sy - view.h / 2) / cam.scale + cam.y,
    };
  }

  // Phones: the Details sheet opens over the lower part of the stage. If the picked entity would sit under it,
  // move the view (not the zoom) so the selection is centred in the part that is still visible.
  function revealSelection() {
    const cover = frame.coveredBottom();
    const bb = cover > 0 ? selectionBBox() : null;
    if (!bb) return;
    const visH = view.h - cover;
    const top = worldToScreen(bb.minX, bb.maxY).y;
    const bottom = worldToScreen(bb.maxX, bb.minY).y;
    const margin = 12;
    if (top >= margin && bottom <= visH - margin) return;
    cam.y -= ((top + bottom) / 2 - visH / 2) / cam.scale;
    render();
  }

  function fitToView() {
    collapseCredits();
    if (!entities.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const e of entities) {
      if (!e._visible) continue;
      const bb = e._bbox;
      if (bb && isFinite(bb.minX)) {
        if (bb.minX < minX) minX = bb.minX;
        if (bb.minY < minY) minY = bb.minY;
        if (bb.maxX > maxX) maxX = bb.maxX;
        if (bb.maxY > maxY) maxY = bb.maxY;
      }
    }
    if (!isFinite(minX)) return;
    const w = Math.max(1e-9, maxX - minX);
    const h = Math.max(1e-9, maxY - minY);
    cam.x = (minX + maxX) / 2;
    cam.y = (minY + maxY) / 2;
    const padding = 60;
    cam.scale = Math.min((view.w - padding) / w, (view.h - padding) / h);
    if (!isFinite(cam.scale) || cam.scale <= 0) cam.scale = 1;
    fitScale = cam.scale;
    render();
  }

  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (w < 10 || h < 10) return;
    view.w = w; view.h = h; view.dpr = dpr;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    render();
  }

  // ─── Selection helpers ────────────────────────────────────────────
  const selColor = () => (bgLight ? '#d97706' : '#ffd400');
  const isGroupSel = () => !!(selected && selected.members);
  const selectedMembers = () => (!selected ? [] : selected.members || [selected]);
  function isSelectedEntity(e) {
    if (!selected) return false;
    return selected.members ? e._group === selected.group : e === selected;
  }
  function selectionBBox() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const e of selectedMembers()) {
      const bb = e._bbox || entityBBox(e);
      if (!isFinite(bb.minX)) continue;
      minX = Math.min(minX, bb.minX); minY = Math.min(minY, bb.minY);
      maxX = Math.max(maxX, bb.maxX); maxY = Math.max(maxY, bb.maxY);
    }
    return isFinite(minX) ? { minX, minY, maxX, maxY } : null;
  }
  // Complex selections (text, blocks, hatches, features) get a thin
  // dashed frame so the selection reads as one object.
  function selectionNeedsFrame() {
    if (!selected) return false;
    if (selected.members) return true;
    return isTextEntity(selected) || selected.type === 'HATCH';
  }

  function render(opts = {}) {
    if (!view.w || !view.h) return;
    const forExport = !!opts.forExport;
    const dpr = view.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.scale(dpr, dpr);

    // Neutral dark-gray instead of a blue-tinted shade — any color
    // cast on the background made unstyled ACI-7 entities look tinted
    // too.
    ctx.fillStyle = bgLight ? '#f5f5f5' : '#141414';
    ctx.fillRect(0, 0, view.w, view.h);

    // Basemap tiles, if any. Painted in screen space (no canvas
    // transform yet) using the viewer's own world↔screen helpers so
    // the tiles align pixel-perfectly with the grid and vectors that
    // get drawn afterwards.
    if (viewMode === '2d' && entities.length && basemap.isActive() && frame.isActive()) {
      basemap.draw(ctx, view, worldToScreen, screenToWorld, origin);
    }
    syncMapInfo();

    if (!forExport) drawGrid();

    ctx.translate(view.w / 2, view.h / 2);
    ctx.scale(cam.scale, -cam.scale);
    ctx.translate(-cam.x, -cam.y);

    const lw = 1 / cam.scale;
    ctx.lineWidth = lw;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    const showSel = !forExport && !!selected;
    const hl = selColor();

    // First pass: fill faces (so line-based entities draw on top).
    if (fillFaces) {
      for (const e of entities) {
        if (!e._visible || !isFillable(e)) continue;
        ctx.save();
        ctx.fillStyle = e._cssColor;
        ctx.globalAlpha = e.type === 'HATCH' ? 0.6 : 0.35;
        const filled = entityPath(ctx, e, lw);
        if (filled) {
          if (e.type === 'HATCH') ctx.fill('evenodd'); else ctx.fill();
        }
        ctx.restore();
      }
    }
    // Second pass: strokes (outlines) for every entity so edges stay
    // crisp. Text is drawn in screen space further down.
    for (const e of entities) {
      if (!e._visible || isTextEntity(e)) continue;
      const sel = showSel && isSelectedEntity(e);
      // HATCH without fill would look like a jumble of lines — skip
      // stroke when fillFaces is enabled; otherwise stroke so user
      // still sees them. A selected hatch always shows its outline.
      if (e.type === 'HATCH' && fillFaces && !sel) continue;
      ctx.strokeStyle = sel ? hl : e._cssColor;
      ctx.lineWidth = sel ? lw * 2.5 : lw;
      entityPath(ctx, e, lw);
      ctx.stroke();
    }
    ctx.lineWidth = lw;

    if (!forExport) {
      for (const m of measurements) drawMeasureLine(m.a, m.b, m.dist, lw, false, m === calibration.ref);
      if (tool === 'measure' && measurePoints.length === 1) {
        const target = snappedW || mouseW;
        drawMeasureLine(measurePoints[0], target, dist(measurePoints[0].x, measurePoints[0].y, target.x, target.y), lw, true);
      }
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.scale(dpr, dpr);

    // Text and MTEXT, drawn in screen space so glyphs stay crisp at any
    // zoom (sub-pixel text is skipped, like every CAD viewer does).
    for (const e of entities) {
      if (!e._visible || !isTextEntity(e)) continue;
      const sel = showSel && isSelectedEntity(e);
      drawTextEntity(ctx, e, worldToScreen, cam.scale, sel ? hl : e._cssColor, sel);
    }

    if (showSel && selectionNeedsFrame()) {
      const bb = selectionBBox();
      if (bb) {
        const a = worldToScreen(bb.minX, bb.maxY), b = worldToScreen(bb.maxX, bb.minY);
        ctx.save();
        ctx.strokeStyle = hl;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(Math.round(a.x) - 3.5, Math.round(a.y) - 3.5, Math.round(b.x - a.x) + 7, Math.round(b.y - a.y) + 7);
        ctx.restore();
      }
    }

    if (!forExport) {
      // Measurement numbers, so "Set scale" on row #2 is obviously the
      // line marked 2 in the drawing.
      measurements.forEach((m, i) => {
        const mid = worldToScreen((m.a.x + m.b.x) / 2, (m.a.y + m.b.y) / 2);
        drawBadge(String(i + 1), mid.x, mid.y, m === calibration.ref);
      });
      if ((tool === 'measure' || tool === 'pick') && snap && snappedW) {
        const s = worldToScreen(snappedW.x, snappedW.y);
        ctx.strokeStyle = '#ffd400';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(s.x - 5, s.y - 5, 10, 10);
      }
    }
    updateZoomValue();
  }

  function drawBadge(text, x, y, isRef) {
    ctx.save();
    ctx.font = '600 11px Geist, system-ui, sans-serif';
    const w = Math.max(18, ctx.measureText(text).width + 10);
    ctx.fillStyle = isRef ? REF_BADGE : (bgLight ? '#1f2937' : '#fafafa');
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(x - w / 2, y - 9, w, 18, 9) : ctx.rect(x - w / 2, y - 9, w, 18);
    ctx.fill();
    ctx.fillStyle = isRef ? '#ffffff' : (bgLight ? '#ffffff' : '#111111');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  function updateZoomValue() {
    if (!zoomValueEl) return;
    const pct = fitScale > 0 ? (cam.scale / fitScale) * 100 : 100;
    zoomValueEl.textContent = `${pct >= 1000 ? Math.round(pct).toLocaleString('en-US') : pct >= 10 ? Math.round(pct) : pct.toFixed(1)} %`;
  }

  function drawGrid() {
    if (cam.scale < 0.5) return;
    const step = Math.pow(10, Math.floor(Math.log10(50 / cam.scale)));
    const tl = screenToWorld(0, 0);
    const br = screenToWorld(view.w, view.h);
    const minX = Math.floor(tl.x / step) * step;
    const maxX = Math.ceil(br.x / step) * step;
    const minY = Math.floor(br.y / step) * step;
    const maxY = Math.ceil(tl.y / step) * step;
    ctx.strokeStyle = bgLight ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = minX; x <= maxX; x += step) {
      const s = worldToScreen(x, 0);
      ctx.moveTo(Math.round(s.x) + 0.5, 0);
      ctx.lineTo(Math.round(s.x) + 0.5, view.h);
    }
    for (let y = minY; y <= maxY; y += step) {
      const s = worldToScreen(0, y);
      ctx.moveTo(0, Math.round(s.y) + 0.5);
      ctx.lineTo(view.w, Math.round(s.y) + 0.5);
    }
    ctx.stroke();
  }

  function drawMeasureLine(a, b, distance, lw, dashed = false, isRef = false) {
    ctx.save();
    const col = isRef ? REF_LINE : '#ffd400';
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = lw * 1.5;
    if (dashed) ctx.setLineDash([6 * lw, 4 * lw]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(a.x, a.y, 3 * lw, 0, Math.PI * 2);
    ctx.arc(b.x, b.y, 3 * lw, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ─── Layer panel ──────────────────────────────────────────────────
  function renderLayerList() {
    const counts = {};
    for (const e of entities) counts[e.layer] = (counts[e.layer] || 0) + 1;
    const sorted = Object.keys(layersByName).sort();
    const title = $('.gv-list .gv-panel__title');
    if (title) title.textContent = `Layers (${sorted.length})`;
    layersEl.innerHTML = sorted.map((name) => {
      const layer = layersByName[name];
      const visible = layer._visible !== false;
      const count = counts[name] || 0;
      const sample = entities.find((e) => e.layer === name);
      const swatch = sample?._cssColor || 'transparent';
      return `
        <label class="dxfv-layer-row gv-layer">
          <input type="checkbox" data-layer="${escapeHtml(name)}" ${visible ? 'checked' : ''}>
          <span class="gv-layer__swatch" style="background:${swatch}" aria-hidden="true"></span>
          <span class="dxfv-layer-name gv-layer__name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
          <span class="dxfv-layer-count gv-layer__count">${count}</span>
        </label>
      `;
    }).join('');
  }
  layersEl.addEventListener('change', (e) => {
    const cb = e.target.closest('input[data-layer]');
    if (!cb) return;
    const name = cb.dataset.layer;
    layersByName[name]._visible = cb.checked;
    for (const ent of entities) if (ent.layer === name) ent._visible = cb.checked;
    snapPoints = collectSnapPoints(entities);
    if (selected && !selectedMembers().some((m) => m._visible)) { selected = null; renderSelectionInfo(); }
    render();
    // Keep the 3D scene in sync with the 2D layer panel — rebuilding
    // is cheap relative to a redraw and keeps the two views visually
    // identical when the user toggles back and forth.
    if (viewMode === '3d' && v3d) v3d.setEntities(entitiesFor3D());
  });

  // ─── Selection panel ──────────────────────────────────────────────
  function colorText(e) {
    const colorCss = e._cssColor || rgbToCss(e._color || [128, 128, 128]);
    return showAciNote && e.colorNumber != null ? `${colorCss}  (ACI ${e.colorNumber})` : colorCss;
  }
  function renderSelectionInfo() {
    if (!selected) {
      infoEl.innerHTML = '<span class="gv-muted">Click an entity with the Pick tool.</span>';
      return;
    }
    let rows;
    if (selected.members) {
      const g = selected.group;
      const first = selected.members[0];
      rows = groupInfo ? (groupInfo(g, selected.members, { fmtX, fmtY, fmtLen, fmtArea, colorText, fmtRaw: (v) => formatNum(v * calibration.factor) }) || []) : [];
      if (!rows.length) rows = [['Type', g.kind || 'Group'], ['Layer', first.layer || '(none)'], ['Entities', String(selected.members.length)]];
      if (extraInfo) {
        try { for (const row of extraInfo(first) || []) rows.push(row); } catch (err) { console.warn('[vector-viewer] extraInfo failed:', err); }
      }
    } else {
      const e = selected;
      const len = entityLength(e);
      const area = entityArea(e);
      rows = [
        ['Type', e.type],
        ['Layer', e.layer || '(none)'],
        ['Color', colorText(e)],
      ];
      if (e.handle) rows.push(['Handle', e.handle]);
      if (isTextEntity(e)) {
        rows.push(['Text', e.text.replace(/\n/g, ' ⏎ ')]);
        rows.push(['Height', fmtLen(e.height)]);
        rows.push(['Position', `(${fmtX(e.position.x)}, ${fmtY(e.position.y)})`]);
        if (e.rotation) rows.push(['Rotation', `${formatNum(e.rotation)}°`]);
      }
      if (len != null) rows.push(['Length', fmtLen(len)]);
      if (area != null) rows.push(['Area', fmtArea(area)]);
      if (e.type === 'CIRCLE') {
        rows.push(['Center', `(${fmtX(e.center.x)}, ${fmtY(e.center.y)})`]);
        rows.push(['Radius', fmtLen(e.radius)]);
      }
      if (e.type === 'ARC') {
        rows.push(['Center', `(${fmtX(e.center.x)}, ${fmtY(e.center.y)})`]);
        rows.push(['Radius', fmtLen(e.radius)]);
        rows.push(['Angles', `${formatNum(e.startAngle)}° → ${formatNum(e.endAngle)}°`]);
      }
      if (e.type === 'LINE') {
        rows.push(['Start', `(${fmtX(e.vertices[0].x)}, ${fmtY(e.vertices[0].y)})`]);
        rows.push(['End',   `(${fmtX(e.vertices[1].x)}, ${fmtY(e.vertices[1].y)})`]);
      }
      if (e.vertices && e.type !== 'LINE') rows.push(['Vertices', String(e.vertices.length)]);
      if (e.type === 'HATCH') rows.push(['Loops', String(e.loops.length)]);
      // Loader-specific extra rows (Shapefile attributes, DXF block name, etc.)
      if (extraInfo) {
        try {
          const more = extraInfo(e) || [];
          for (const row of more) rows.push(row);
        } catch (err) {
          console.warn('[vector-viewer] extraInfo failed:', err);
        }
      }
    }
    infoEl.innerHTML = `
      <table class="dxfv-info-table gv-kv">
        <tbody>${rows.map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`).join('')}</tbody>
      </table>
    `;
  }

  function renderMeasurements() {
    const calibrated = isCalibrated();
    const refIdx = calibration.ref ? measurements.indexOf(calibration.ref) : -1;
    // A small banner above the list makes the current calibration
    // obvious and gives the user a one-click way back to the raw
    // units. Without this it's easy to forget the drawing is scaled
    // and misread values.
    const banner = calibrated
      ? `<div class="dxfv-calib-banner gv-calib">
           <span class="dxfv-calib-text gv-calib__text">
             ${icon('ruler', { size: 14 })} Scaled${refIdx >= 0 ? ` from #${refIdx + 1}` : ''} ·
             <strong class="gv-mono">${formatNum(calibration.factor)}${calibration.unit ? '&nbsp;' + escapeHtml(calibration.unit) : ''}/unit</strong>
           </span>
           <button type="button" class="fw-btn fw-btn--ghost fw-btn--sm dxfv-calib-reset" title="Reset to raw units">Reset</button>
         </div>`
      : '';
    calibStatusEl.hidden = !calibrated;
    calibStatusEl.textContent = calibrated ? `Scale ${formatNum(calibration.factor)}${calibration.unit ? ' ' + calibration.unit : ''}/unit` : '';
    clearMeasuresBtn.hidden = !measurements.length;

    if (!measurements.length) {
      measuresEl.innerHTML = banner + `<span class="gv-muted">${tool === 'measure' ? 'Click two points in the drawing.' : 'No measurements yet. Choose Measure and click two points.'}</span>`;
      if (calibrated) measuresEl.querySelector('.dxfv-calib-reset').addEventListener('click', resetCalibration);
      return;
    }
    const hint = measurements.length > 1 && !calibrated
      ? '<p class="gv-hint">To scale the drawing, choose the measurement whose real length you know.</p>'
      : '';
    measuresEl.innerHTML = banner + hint + measurements.map((m, i) => `
      <div class="dxfv-measure-row gv-measure${m === calibration.ref ? ' is-ref' : ''}">
        <span class="dxfv-measure-idx gv-measure__idx">#${i + 1}</span>
        <span class="dxfv-measure-val gv-measure__val gv-mono">${fmtLen(m.dist)}</span>
        ${m === calibration.ref ? '<span class="fw-badge gv-measure__ref">Scale reference</span>' : ''}
        <button type="button" class="fw-btn fw-btn--subtle fw-btn--sm gv-measure__scale" data-scale="${i}" aria-label="Set scale from measurement #${i + 1}" title="Use measurement #${i + 1} to set the drawing scale">${icon('ruler', { size: 14 })}Set scale…</button>
        <button type="button" class="fw-iconbtn fw-iconbtn--sm gv-measure__rm" data-rm="${i}" aria-label="Remove measurement #${i + 1}" title="Remove">${icon('x', { size: 14 })}</button>
      </div>
    `).join('');
    measuresEl.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => {
      const [m] = measurements.splice(+b.dataset.rm, 1);
      if (m === calibration.ref) calibration.ref = null;
      renderMeasurements();
      render();
    }));
    measuresEl.querySelectorAll('[data-scale]').forEach((b) => b.addEventListener('click', () => {
      openCalibrationModal(+b.dataset.scale);
    }));
    if (calibrated) measuresEl.querySelector('.dxfv-calib-reset').addEventListener('click', resetCalibration);
  }
  clearMeasuresBtn.addEventListener('click', clearMeasurements);
  function clearMeasurements() {
    measurements.length = 0;
    measurePoints = [];
    calibration.ref = null;
    renderMeasurements();
    render();
  }

  function resetCalibration() {
    calibration = { factor: 1, unit: '', ref: null };
    renderMeasurements();
    renderSelectionInfo();
    render();
    showToast('Calibration reset — showing raw units.', 'info');
  }

  // Dialog: "measurement #n is really X units" → derive a factor that
  // makes every length / area in the viewer read in those real units.
  // The dialog lists every measurement so the choice is explicit and
  // can be changed without closing it.
  function openCalibrationModal(measureIdx) {
    if (!measurements[measureIdx]) return;
    let idx = measureIdx;
    const options = measurements.map((m, i) => `<option value="${i}"${i === idx ? ' selected' : ''}>#${i + 1} · ${formatNum(m.dist)} drawing units</option>`).join('');
    const body = `
      <p class="gv-dialog__lede">Enter the real-world length of measurement <strong data-which>#${idx + 1}</strong>. All lengths, areas and
        coordinates in the viewer will be recomputed accordingly.</p>
      <div class="gv-calib-form">
        <label class="fw-field"><span class="fw-field__label">Measurement</span>
          <select class="fw-select" data-pick>${options}</select></label>
        <div class="gv-calib-form__row"><span class="fw-field__label">Measured in drawing</span><span class="gv-mono" data-raw></span></div>
        <div class="gv-calib-form__pair">
          <label class="fw-field"><span class="fw-field__label">Real length</span>
            <input type="text" class="fw-input" data-len inputmode="decimal" autocomplete="off" spellcheck="false"></label>
          <label class="fw-field"><span class="fw-field__label">Unit <span class="gv-muted">(optional)</span></span>
            <input type="text" class="fw-input" data-unit maxlength="8" placeholder="m, mm, ft…" autocomplete="off" value="${escapeHtml(calibration.unit)}"></label>
        </div>
        <div class="gv-calib-form__row"><span class="fw-field__label">Scale factor</span><span class="gv-mono" data-factor>—</span></div>
      </div>`;
    const actions = [];
    if (isCalibrated()) actions.push({ label: 'Reset', ghost: true, onClick: () => resetCalibration() });
    actions.push({ label: 'Cancel', ghost: true });
    actions.push({ label: 'Apply', primary: true, close: false, onClick: (dlg) => apply(dlg) });
    const dlg = openDialog({ title: 'Calibrate scale', body, actions, size: 440, initialFocus: '[data-len]', className: 'gv-calib-dialog' });
    const el = dlg.el;
    const pick = el.querySelector('[data-pick]');
    const lenInput = el.querySelector('[data-len]');
    const unitInput = el.querySelector('[data-unit]');
    const factorEl = el.querySelector('[data-factor]');
    const rawEl = el.querySelector('[data-raw]');
    const whichEl = el.querySelector('[data-which]');

    function syncPick() {
      const m = measurements[idx];
      rawEl.textContent = formatNum(m.dist);
      whichEl.textContent = `#${idx + 1}`;
      lenInput.value = formatNum(m.dist * calibration.factor);
      updatePreview();
    }
    // A text field (not type=number) so the value always shows a decimal point (G5); a typed comma is accepted.
    const readReal = () => {
      let t = String(lenInput.value).trim().replace(/\s/g, '');
      // "1,234.5" and "1,234" use thousands commas; "32,5" is a decimal comma.
      if (t.includes(',') && (t.includes('.') || /,\d{3}$/.test(t))) t = t.replace(/,/g, '');
      else t = t.replace(',', '.');
      return parseFloat(t);
    };
    function updatePreview() {
      const rawDist = measurements[idx].dist;
      const real = readReal();
      if (!isFinite(real) || real <= 0 || rawDist <= 0) {
        factorEl.textContent = '—';
        return;
      }
      const f = real / rawDist;
      const u = unitInput.value.trim();
      factorEl.textContent = u ? `${formatNum(f)} ${u}/unit` : `${formatNum(f)}`;
    }
    function apply(d) {
      const m = measurements[idx];
      const rawDist = m.dist;
      const real = readReal();
      if (!isFinite(real) || real <= 0) {
        showToast('Enter a positive real-world length.', 'error');
        lenInput.focus();
        return;
      }
      if (rawDist <= 0) {
        showToast('This measurement has zero length — pick another one.', 'error');
        return;
      }
      calibration = {
        factor: real / rawDist,
        unit: unitInput.value.trim(),
        ref: m,
      };
      renderMeasurements();
      renderSelectionInfo();
      render();
      showToast(
        `Calibrated: ${formatNum(rawDist)} → ${formatNum(real)}${calibration.unit ? ' ' + calibration.unit : ''}.`,
        'success',
      );
      d.close();
    }
    pick.addEventListener('change', () => { idx = +pick.value; syncPick(); render(); });
    lenInput.addEventListener('input', updatePreview);
    unitInput.addEventListener('input', updatePreview);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
        e.preventDefault();
        apply(dlg);
      }
    });
    syncPick();
    setTimeout(() => lenInput.select?.(), 30);
  }

  // ─── Mouse handling ───────────────────────────────────────────────
  function getMouseWorld(e) {
    const rect = canvas.getBoundingClientRect();
    return screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
  }

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('mousedown', (e) => {
    if (e.button === 1 || (tool === 'pan' && e.button === 0) || (e.button === 0 && e.shiftKey)) {
      isPanning = true;
      panStart = { x: e.clientX, y: e.clientY, camX: cam.x, camY: cam.y };
      canvas.style.cursor = 'grabbing';
      e.preventDefault();
    }
  });

  window.addEventListener('mousemove', (e) => {
    if (isPanning) {
      const dx = e.clientX - panStart.x;
      const dy = e.clientY - panStart.y;
      cam.x = panStart.camX - dx / cam.scale;
      cam.y = panStart.camY + dy / cam.scale;
      render();
      return;
    }
    if (e.target !== canvas) return;
    const wp = getMouseWorld(e);
    if (Number.isNaN(wp.x)) return;
    mouseW = wp;
    snappedW = null;
    if ((tool === 'measure' || tool === 'pick') && snap) {
      const thr = 12 / cam.scale;
      const sp = nearestSnapPoint(snapPoints, wp.x, wp.y, thr);
      if (sp) snappedW = sp;
    }
    if (tool === 'measure' || (tool === 'pick' && snap)) render();

    if (entities.length) {
      const target = snappedW || mouseW;
      setStatus(`x: ${fmtX(target.x)}   y: ${fmtY(target.y)}   ·   zoom: ${cam.scale.toFixed(3)}`);
    }
  });

  window.addEventListener('mouseup', (e) => {
    if (isPanning) {
      isPanning = false;
      canvas.style.cursor = '';
      return;
    }
    if (e.target !== canvas) return;
    const wp = getMouseWorld(e);
    const target = snappedW || wp;

    if (tool === 'pick') {
      const thr = 6 / cam.scale;
      const hit = pickEntity(entities, wp.x, wp.y, thr);
      selected = hit && hit._group ? { group: hit._group, members: entities.filter((m) => m._group === hit._group && m._visible) } : hit;
      renderSelectionInfo();
      render();
      if (hit) {
        if (isMobile()) {
          if (!frame.isPanelOpen('inspector')) frame.openSheet('inspector');
          requestAnimationFrame(revealSelection);
        }
        const L = isGroupSel() ? null : entityLength(hit);
        const A = isGroupSel() ? null : entityArea(hit);
        const tag = `${isGroupSel() ? (selected.group.kind || hit.type) : hit.type}`
          + (L != null ? ` · L=${fmtLen(L)}` : '')
          + (A != null ? ` · A=${fmtArea(A)}` : '');
        showToast(tag, 'info');
      }
    } else if (tool === 'measure') {
      measurePoints.push({ x: target.x, y: target.y });
      if (measurePoints.length === 2) {
        const a = measurePoints[0], b = measurePoints[1];
        const d = dist(a.x, a.y, b.x, b.y);
        measurements.push({ a, b, dist: d });
        measurePoints = [];
        renderMeasurements();
        showToast(`Distance: ${fmtLen(d)}`, 'success');
      }
      render();
    }
  });

  // Zoom around an arbitrary screen point; used by wheel, pinch and
  // the keyboard shortcuts (which center on the canvas middle).
  function zoomAround(factor, sx, sy) {
    collapseCredits();
    const before = screenToWorld(sx, sy);
    cam.scale *= factor;
    // Relative to the fitted view: 5 % … 1 000 000 % (absolute limits let the drawing shrink to a dot and vanish).
    const lo = fitScale > 0 ? fitScale / 20 : 1e-6;
    const hi = fitScale > 0 ? fitScale * 1e4 : 1e9;
    cam.scale = Math.max(lo, Math.min(hi, cam.scale));
    const after = screenToWorld(sx, sy);
    cam.x += before.x - after.x;
    cam.y += before.y - after.y;
    render();
  }

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    zoomAround(wheelZoomFactor(e), e.clientX - rect.left, e.clientY - rect.top);
  }, { passive: false });

  // Pinch-to-zoom + one-finger pan over the canvas.
  //
  // We handle touch ourselves rather than relying on synthesized
  // mouse events because the browser only synthesizes them for taps,
  // never for swipes — so without this block, swiping with one
  // finger on mobile just scrolls the page (or does nothing) instead
  // of panning the drawing. Two-finger pinch tracks the midpoint in
  // canvas coords so the zoom stays anchored where the fingers are.
  let pinchDist = null;
  let pinchCenter = null;
  let touchPan = null;
  const touchDist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const touchCenter = (t) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (t[0].clientX + t[1].clientX) / 2 - rect.left,
      y: (t[0].clientY + t[1].clientY) / 2 - rect.top,
    };
  };
  canvas.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      pinchDist = touchDist(e.touches);
      pinchCenter = touchCenter(e.touches);
      touchPan = null;
      e.preventDefault();
    } else if (e.touches.length === 1 && tool === 'pan') {
      // One-finger pan only when the Pan tool is active. Pick /
      // Measure need single-finger taps to pick / place points, so we
      // leave those alone and let the synthesized click through.
      const t = e.touches[0];
      touchPan = { x: t.clientX, y: t.clientY, camX: cam.x, camY: cam.y };
      e.preventDefault();
    }
  }, { passive: false });
  canvas.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2 && pinchDist != null) {
      e.preventDefault();
      const newDist = touchDist(e.touches);
      if (newDist > 0 && pinchDist > 0) {
        zoomAround(newDist / pinchDist, pinchCenter.x, pinchCenter.y);
        pinchDist = newDist;
        pinchCenter = touchCenter(e.touches);
      }
    } else if (e.touches.length === 1 && touchPan) {
      e.preventDefault();
      const t = e.touches[0];
      const dx = t.clientX - touchPan.x;
      const dy = t.clientY - touchPan.y;
      cam.x = touchPan.camX - dx / cam.scale;
      cam.y = touchPan.camY + dy / cam.scale;
      render();
    }
  }, { passive: false });
  const endTouch = (e) => {
    if (e.touches.length < 2) pinchDist = null;
    if (e.touches.length === 0) touchPan = null;
  };
  canvas.addEventListener('touchend', endTouch);
  canvas.addEventListener('touchcancel', endTouch);

  canvas.addEventListener('mouseleave', () => {
    snappedW = null;
    render();
    setStatus('');
  });

  // ─── Frame wiring (file chip, panels, export, drop) ───────────────
  const frame = mountFrame(c, {
    viewerId,
    onClose: () => closeFile(),
    exportItems: () => [
      { group: 'Image', items: [
        { label: 'View as PNG', icon: 'image', sub: `${baseName(fileName)}.png · the drawing as shown, without tools`, onSelect: () => void exportPng() },
      ] },
      { group: 'Data', items: [
        { label: 'Measurements as CSV', icon: 'file-spreadsheet', sub: measurements.length ? `${measurements.length} measurement${measurements.length === 1 ? '' : 's'}` : 'Measure something first', onSelect: () => exportMeasurementsCsv() },
      ] },
    ],
  });

  async function exportPng() {
    if (!entities.length) return;
    let blob;
    if (viewMode === '3d' && v3d?.snapshot) {
      blob = await v3d.snapshot();
    } else {
      render({ forExport: true });
      const output = basemap.forExport(canvas, view.dpr);
      blob = await new Promise((resolve) => output.toBlob(resolve, 'image/png'));
      render();
    }
    if (!blob) { showToast('Could not export the view.', 'error'); return; }
    downloadBlob(blob, `${baseName(fileName)}.png`);
  }
  function exportMeasurementsCsv() {
    if (!measurements.length) { showToast('No measurements to export yet.', 'info'); return; }
    const unit = calibration.unit || 'drawing units';
    const rows = [['#', `Length (${unit})`, 'Drawing units', 'Start X', 'Start Y', 'End X', 'End Y']];
    measurements.forEach((m, i) => rows.push([
      String(i + 1), formatNum(m.dist * calibration.factor), formatNum(m.dist),
      fmtX(m.a.x), fmtY(m.a.y), fmtX(m.b.x), fmtY(m.b.y),
    ]));
    const csv = rows.map((r) => r.map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',')).join('\n') + '\n';
    downloadBlob(new Blob([csv], { type: 'text/csv' }), `${baseName(fileName)}-measurements.csv`);
  }

  // ─── Tool segments ────────────────────────────────────────────────
  const toolSeg = $('[data-seg="tool"]');
  const viewSeg = $('[data-seg="view"]');
  function syncSeg(seg, value) {
    seg?.querySelectorAll('.fw-seg__opt').forEach((o) => o.setAttribute('aria-checked', String(o.dataset.value === value)));
  }
  function setTool(t) {
    tool = t;
    syncSeg(toolSeg, t);
    canvas.style.cursor = t === 'pan' ? 'grab' : (t === 'pick' ? 'pointer' : 'crosshair');
    measurePoints = [];
    if (!measurements.length) renderMeasurements();
    render();
  }
  toolSeg.addEventListener('fw-change', (e) => {
    const v = e.detail.value;
    if (viewMode === '3d' && v !== 'pan') { syncSeg(toolSeg, tool); return; }
    setTool(v);
  });
  viewSeg.addEventListener('fw-change', (e) => { void setViewMode(e.detail.value); });

  // Zoom HUD: the same zoom steps as Ctrl +/−, Fit = F.
  $('.gv-zoom').addEventListener('click', (e) => {
    const b = e.target.closest('[data-zoom]');
    if (!b || !entities.length) return;
    const z = b.dataset.zoom;
    if (z === 'fit') { if (viewMode === '3d' && v3d) v3d.fit(); else fitToView(); }
    else if (viewMode === '2d') zoomAround(z === 'in' ? 1.15 : 1 / 1.15, view.w / 2, view.h / 2);
    else v3d?.zoom?.(z === 'in' ? 1 / 1.2 : 1.2);
  });

  // ─── View options popover (Snap / Fill / Ignore-2D-in-3D) ─────────
  function optionsContent() {
    const el = document.createElement('div');
    el.className = 'gv-options';
    el.innerHTML = `
      ${isMobile() ? `<div class="gv-options__row"><span class="fw-field__label">View</span>${segHtml({ name: 'view-m', label: 'View mode', value: viewMode, options: [{ value: '2d', label: '2D' }, { value: '3d', label: '3D' }] })}</div>` : ''}
      <label class="fw-toggle gv-toggle"><input type="checkbox" class="dxfv-snap" ${snap ? 'checked' : ''} ${viewMode === '3d' ? 'disabled' : ''}><span>Snap <span class="gv-muted">to nearest vertex</span></span></label>
      <label class="fw-toggle gv-toggle"><input type="checkbox" class="dxfv-fill" ${fillFaces ? 'checked' : ''} ${viewMode === '3d' ? 'disabled' : ''}><span>Fill faces <span class="gv-muted">colour closed shapes</span></span></label>
      <label class="fw-toggle gv-toggle" title="In 3D, hide entities that lie at z=0 (sheet borders, legends, drafting overlays). Polylines with any z=0 vertex are also hidden so a single flat point can't stretch the camera over the full elevation range."><input type="checkbox" class="dxfv-ignore-2d" ${ignore2DIn3D ? 'checked' : ''} ${viewMode === '2d' ? 'disabled' : ''}><span>Ignore 2D in 3D <span class="gv-muted">3D mode only</span></span></label>`;
    el.querySelector('.dxfv-snap').addEventListener('change', (e) => { snap = e.target.checked; render(); });
    el.querySelector('.dxfv-fill').addEventListener('change', (e) => { fillFaces = e.target.checked; render(); });
    el.querySelector('.dxfv-ignore-2d').addEventListener('change', (e) => {
      ignore2DIn3D = e.target.checked;
      refresh3D({ refit: true });
    });
    el.querySelector('[data-seg="view-m"]')?.addEventListener('fw-change', (e) => {
      void setViewMode(e.detail.value).then(() => {
        el.querySelector('.dxfv-snap').disabled = viewMode === '3d';
        el.querySelector('.dxfv-fill').disabled = viewMode === '3d';
        el.querySelector('.dxfv-ignore-2d').disabled = viewMode === '2d';
      });
    });
    return el;
  }
  for (const b of $$('[data-gv-options], [data-gv-options-mobile]')) {
    b.addEventListener('click', () => openPopover(b, optionsContent(), { label: 'View options', placement: b.matches('[data-gv-options-mobile]') ? 'top-end' : 'bottom-end', width: 280 }));
  }

  // ─── 2D / 3D view toggle ──────────────────────────────────────────
  async function setViewMode(mode) {
    if (mode === viewMode) return;
    viewMode = mode;
    syncSeg(viewSeg, mode);
    // Pick / Measure / Snap / Fill make no sense in 3D — disable the
    // matching controls so the user sees they're not ignored, they
    // just don't apply in orbit mode.
    const tool3dDisabled = mode === '3d';
    toolSeg.querySelectorAll('.fw-seg__opt').forEach((el) => {
      const off = tool3dDisabled && (el.dataset.value === 'pick' || el.dataset.value === 'measure');
      el.disabled = off;
      el.setAttribute('aria-disabled', off ? 'true' : 'false');
    });
    if (tool3dDisabled && tool !== 'pan') setTool('pan');
    shell.classList.toggle('is-3d', tool3dDisabled);
    refreshBgControlsVisibility();

    if (mode === '3d') {
      canvas.classList.add('hidden');
      wrap3d.classList.remove('hidden');
      setStatus('');
      if (!v3d) {
        if (!v3dLoadPromise) {
          v3dLoadPromise = (async () => {
            const { createVector3DView } = await import('./vector-3d.js');
            v3d = await createVector3DView(wrap3d);
            return v3d;
          })();
        }
        const busy = frame.progress('Loading the 3D view…');
        try {
          await v3dLoadPromise;
        } catch (err) {
          console.error('[vector-viewer] 3D view failed to init', err);
          showToast('Couldn’t load the 3D view: ' + err.message, 'error');
          canvas.classList.remove('hidden');
          wrap3d.classList.add('hidden');
          viewMode = '2d';
          syncSeg(viewSeg, '2d');
          shell.classList.remove('is-3d');
          toolSeg.querySelectorAll('.fw-seg__opt').forEach((el) => { el.disabled = false; el.setAttribute('aria-disabled', 'false'); });
          refreshBgControlsVisibility();
          v3dLoadPromise = null;
          return;
        } finally {
          busy.done();
        }
      }
      v3d.setBgLight(bgLight);
      v3d.setEntities(entitiesFor3D());
      v3d.resize();
      v3d.start();
    } else {
      wrap3d.classList.add('hidden');
      canvas.classList.remove('hidden');
      if (v3d) v3d.stop();
      requestAnimationFrame(() => { resizeCanvas(); render(); });
    }
  }
  syncSeg(viewSeg, '2d');
  syncSeg(toolSeg, 'pan');

  // ─── Background style + basemap controls ──────────────────────────
  // One menu is the single source of truth for everything visual
  // about the canvas background: flat fill, ACI colour resolution,
  // basemap tile fetcher, opacity slider visibility. Helpers below
  // keep those four in sync so we never end up with e.g. a satellite
  // basemap drawn over light-themed ACI-7 lines.
  const bgButtons = [...$$('[data-gv-bg], [data-gv-bg-mobile]')];
  const bgCrsBtn   = $('.gv-crs');                       // CRS chooser (status bar)
  const bgCrsLabel = $('.gv-crs__label');
  const tileBusyEl = $('.gv-map-loading');
  const mapInfo = $('.gv-map-info');

  function bgLabelFor(value) {
    const opt = BG_OPTIONS.find((o) => o.value === value);
    return opt ? opt.label : value;
  }
  function syncBgButtons() {
    const label = bgLabelFor(backgroundStyle);
    for (const b of bgButtons) {
      const l = b.querySelector('.gv-btn__label');
      if (l) l.textContent = label;
      b.setAttribute('title', `Background: ${label}`);
      if (b.matches('[data-gv-bg]')) b.setAttribute('aria-label', `Map: ${label}`);
    }
  }
  function bgMenuItems() {
    const groups = [];
    for (const opt of BG_OPTIONS) {
      let g = groups.find((x) => x.group === opt.group);
      if (!g) { g = { group: opt.group, items: [] }; groups.push(g); }
      g.items.push({ label: opt.label, checked: opt.value === backgroundStyle, onSelect: () => void setBackgroundStyle(opt.value) });
    }
    return groups;
  }

  function openBackground(button) {
    const mobile = button.matches('[data-gv-bg-mobile]');
    const pop = openMenu(button, bgMenuItems(), {
      label: 'Map', className: 'gv-map-menu', placement: mobile ? 'top-end' : 'bottom-end',
    });
    if (pop.closed) return;
    const rect = button.getBoundingClientRect();
    const available = mobile ? rect.top : innerHeight - rect.bottom;
    pop.el.style.maxHeight = (available - 16) + 'px';
    if (isMapStyle(backgroundStyle) && viewMode === '2d') {
      // The slider is a sibling of the ARIA menu so its arrow keys never move the menu selection.
      const controls = document.createElement('div');
      controls.className = 'gv-map-settings';
      controls.innerHTML = `
        <label class="fw-slider gv-opacity">
          <span class="fw-slider__label">Map opacity</span><span class="fw-slider__value"></span>
          <input type="range" min="0" max="1" step="0.05" class="dxfv-bg-opacity" aria-label="Map opacity">
        </label>
        <button type="button" class="fw-menu__item">${gicon('globe')}<span></span></button>`;
      const crsButton = controls.querySelector('button');
      crsButton.querySelector('span').textContent = crsSpec ? `Coordinate system: ${crsShortLabel()}` : 'Choose coordinate system…';
      crsButton.onclick = () => { pop.close(); void ensureCrsPicked().then(() => render()); };
      const range = controls.querySelector('input');
      range.value = String(basemapOpacity);
      function updateLabel() {
        const value = Math.round(range.valueAsNumber * 100);
        range.style.setProperty('--p', value + '%');
        range.setAttribute('aria-valuetext', value + ' %');
        controls.querySelector('.fw-slider__value').textContent = value + ' %';
      }
      updateLabel();
      range.oninput = () => {
        updateLabel();
        basemapOpacity = range.valueAsNumber;
        basemap.setOpacity(basemapOpacity);
        persistBgPrefs();
        render();
      };
      const menu = pop.el.querySelector('.fw-menu');
      menu.addEventListener('keydown', (event) => {
        if (event.key !== 'Tab' || event.shiftKey) return;
        event.preventDefault();
        event.stopPropagation();
        range.focus();
      }, true);
      range.onkeydown = (event) => {
        if (event.key === 'Tab' && event.shiftKey) {
          event.preventDefault();
          menu.querySelector('[aria-checked="true"]').focus();
        }
      };
      pop.el.append(controls);
    }
    pop.reposition();
    pop.el.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: 'nearest' });
  }
  for (const b of bgButtons) b.addEventListener('click', () => openBackground(b));

  function refreshEntityColors() {
    for (const ent of entities) {
      const col = resolveColor(ent, bgLight);
      ent._color = col.rgb;
      ent._cssColor = col.css;
    }
    renderLayerList();
    if (v3d) {
      v3d.setBgLight(bgLight);
      if (viewMode === '3d') v3d.setEntities(entitiesFor3D());
    }
  }

  function crsShortLabel() {
    if (!crsSpec) return '';
    if (typeof crsSpec === 'string') return crsSpec;
    if (crsSpec.kind === 'utm') return `UTM ${crsSpec.zone}${crsSpec.hemisphere || 'N'}`;
    return 'Custom CRS';
  }
  function updateCrsButtonLabel() {
    if (!crsSpec) { bgCrsLabel.textContent = 'Choose CRS…'; return; }
    if (typeof crsSpec === 'string') {
      const meta = PRESET_META[crsSpec];
      bgCrsLabel.textContent = meta ? `${meta.name}  (${crsSpec})` : crsSpec;
    } else if (crsSpec && crsSpec.kind === 'utm') {
      bgCrsLabel.textContent = `UTM ${crsSpec.zone}${crsSpec.hemisphere || 'N'}`;
    } else {
      bgCrsLabel.textContent = 'Custom CRS';
    }
  }

  function refreshBgControlsVisibility() {
    const isMap = isMapStyle(backgroundStyle);
    bgCrsBtn.hidden = !isMap || viewMode === '3d';
    syncMapInfo();
    syncBgButtons();
  }

  const brief = $('.gv-map-brief');
  const sourceButton = $('.gv-map-source');
  const mapMessage = $('.gv-map-message');
  let shownAttribution, shownState, shownOverview, briefTimer, sourcePopup;
  function collapseCredits() {
    clearTimeout(briefTimer);
    brief.hidden = true;
  }
  canvas.addEventListener('pointerdown', collapseCredits);
  canvas.addEventListener('click', collapseCredits);
  sourceButton.addEventListener('click', () => {
    collapseCredits();
    const list = document.createElement('div');
    for (const [label, href] of shownAttribution.links) {
      const link = document.createElement('a');
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'fw-menu__item';
      link.textContent = label;
      link.insertAdjacentHTML('beforeend', icon('external-link', { size: 14 }));
      list.append(link);
    }
    sourcePopup = openPopover(sourceButton, list, {
      label: 'Map sources', placement: 'top-start', className: 'gv-map-links',
    });
    if (!sourcePopup.closed) {
      sourcePopup.el.style.maxHeight = (sourceButton.getBoundingClientRect().top - 16) + 'px';
      sourcePopup.reposition();
    }
  });
  function syncMapInfo() {
    const visible = viewMode === '2d' && isMapStyle(backgroundStyle);
    const state = visible ? basemap.state : 'off';
    const attribution = visible ? basemap.attribution : null;
    if (shownState === state && shownAttribution === attribution && shownOverview === basemap.overview) return;
    shownState = state;
    shownOverview = basemap.overview;
    tileBusyEl.hidden = state !== 'loading';
    mapInfo.dataset.state = state;
    // Only a new map starts the notice. Panning reuses the same attribution
    // through loading/ready and must not reopen it or steal keyboard focus.
    if (shownAttribution !== attribution) {
      shownAttribution = attribution;
      sourcePopup?.close(false);
      collapseCredits();
      sourceButton.hidden = !attribution;
      if (attribution) {
        brief.textContent = attribution.brief;
        brief.hidden = false;
        briefTimer = setTimeout(collapseCredits, 5000);
      }
    }
    const message = {
      webgl: 'Background maps need WebGL 2. You can still use the drawing.',
      error: 'Map unavailable. Check your connection and coordinate system, then choose the map again.',
      limited: 'Map requests paused by the provider. Please try again later.',
      ready: basemap.overview ? 'Only the overview is available in parts of this area.' : '',
    }[state];
    mapMessage.textContent = message || '';
    mapMessage.hidden = !message;
    mapInfo.hidden = !attribution && !message && tileBusyEl.hidden;
  }

  // Single entry point for "the user picked a different background".
  // Keeps the menu, derived bgLight, basemap state, persistence
  // and entity colours in lockstep — easier than sprinkling these
  // updates across every event handler.
  async function setBackgroundStyle(next, { promptCrs = true } = {}) {
    backgroundStyle = next;
    basemap.setStyle(isMapStyle(next) ? next : null);
    bgLight = isLightStyle(next);
    refreshBgControlsVisibility();
    refreshEntityColors();
    persistBgPrefs();
    if (isMapStyle(next) && !crs && promptCrs) await ensureCrsPicked();
    render();
  }

  // Prompt for a CRS, resolve it, attach to the basemap, persist.
  // Returns true if a CRS was successfully picked, false on cancel.
  async function ensureCrsPicked() {
    let bbox = null;
    if (entities.length) {
      // Real-world bbox = recentered bbox + origin offset. The picker
      // uses these magnitudes to suggest CRS candidates, so we have
      // to feed it the un-shifted numbers.
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const e of entities) {
        const bb = e._bbox;
        if (!bb || !isFinite(bb.minX)) continue;
        if (bb.minX < minX) minX = bb.minX;
        if (bb.minY < minY) minY = bb.minY;
        if (bb.maxX > maxX) maxX = bb.maxX;
        if (bb.maxY > maxY) maxY = bb.maxY;
      }
      if (isFinite(minX)) {
        bbox = {
          minX: minX + origin.x,
          minY: minY + origin.y,
          maxX: maxX + origin.x,
          maxY: maxY + origin.y,
        };
      }
    }
    const spec = await pickCrs({ bbox, current: typeof crsSpec === 'string' ? crsSpec : null });
    if (!spec) return false;
    try {
      const resolved = await resolveCrs(spec);
      crsSpec = spec;
      crs = resolved;
      basemap.setCrs(crs);
      updateCrsButtonLabel();
      persistBgPrefs();
      showToast(`Coordinate system set to ${resolved.code}.`, 'success');
      return true;
    } catch (err) {
      console.error('[vector-viewer] resolveCrs failed', err);
      showToast(`Couldn’t load CRS: ${err.message}`, 'error');
      return false;
    }
  }

  function persistBgPrefs() {
    try {
      const payload = { version: 2, backgroundStyle, basemapOpacity, crsSpec };
      localStorage.setItem(LS_BG_KEY, JSON.stringify(payload));
    } catch { /* storage full / disabled */ }
  }
  function readBgPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(LS_BG_KEY));
      if (!saved) return null;
      const style = migrateBackground(saved);
      if (!style) return null;
      if (saved.backgroundStyle !== style || saved.version !== 2) {
        saved.backgroundStyle = style;
        saved.version = 2;
        localStorage.setItem(LS_BG_KEY, JSON.stringify(saved));
      }
      return saved;
    } catch { return null; }
  }

  const savedPrefs = readBgPrefs();
  if (Number.isFinite(savedPrefs?.basemapOpacity)) {
    basemapOpacity = Math.max(0, Math.min(1, savedPrefs.basemapOpacity));
  }
  if (savedPrefs && !isMapStyle(savedPrefs.backgroundStyle)) {
    backgroundStyle = savedPrefs.backgroundStyle;
    bgLight = isLightStyle(backgroundStyle);
  }
  // Online choices and coordinate systems belong to the saved file. Never
  // request a previous project's map when opening a different drawing.
  async function fileBackground(restoring) {
    basemap.reset();
    crs = crsSpec = null;
    if (restoring && isMapStyle(savedPrefs?.backgroundStyle)) {
      backgroundStyle = savedPrefs.backgroundStyle;
      if (savedPrefs.crsSpec) {
        try {
          crs = await resolveCrs(savedPrefs.crsSpec);
          crsSpec = savedPrefs.crsSpec;
          basemap.setCrs(crs);
        } catch { showToast('Choose a coordinate system to restore the map.', 'info'); }
      }
      basemap.setStyle(backgroundStyle);
    } else if (isMapStyle(backgroundStyle)) {
      backgroundStyle = themeStyle();
    }
    bgLight = isLightStyle(backgroundStyle);
    updateCrsButtonLabel();
    refreshBgControlsVisibility();
    persistBgPrefs();
  }

  basemap.setOpacity(basemapOpacity);
  refreshBgControlsVisibility();
  updateCrsButtonLabel();

  bgCrsBtn.addEventListener('click', () => { void ensureCrsPicked().then(() => render()); });

  document.addEventListener('oo-theme-change', (e) => {
    // Only nudge the background if the user hasn't manually picked a
    // basemap — a basemap has its own colour story and shouldn't
    // flip just because the app's chrome went dark.
    if (isMapStyle(backgroundStyle)) return;
    const themeLight = (e.detail?.effective || '') === 'light';
    void setBackgroundStyle(themeLight ? 'flat-light' : 'flat-dark');
  });

  function closeFile() {
    entities = [];
    layersByName = {};
    snapPoints = [];
    selected = null;
    measurements.length = 0;
    measurePoints = [];
    calibration = { factor: 1, unit: '', ref: null };
    origin.x = 0; origin.y = 0;
    extraInfo = null;
    groupInfo = null;
    fileName = '';
    frame.closeSheet();
    shell.classList.add('hidden');
    if (dropEl) dropEl.classList.remove('hidden');
    setStatus('');
    // Drop CRS + basemap state and snap the background back to the
    // theme-matching flat fill. The next file is almost always in a
    // different CRS than the previous one (different project, often a
    // different country), so silently re-using the old CRS would
    // produce a wildly off-position basemap with no obvious cause.
    crsSpec = null;
    crs = null;
    basemap.reset();
    updateCrsButtonLabel();
    void setBackgroundStyle(themeStyle(), { promptCrs: false });
    render();
    if (viewMode === '3d') setViewMode('2d');
    if (v3d) v3d.setEntities([]);
    clearViewerFile(viewerId);
  }

  // Keyboard shortcuts act on this viewer only while its tab is the one
  // on screen (they used to reach hidden tabs and swallow Ctrl +/−).
  window.addEventListener('keydown', (e) => {
    if (!entities.length || !frame.isActive() || e.defaultPrevented) return;
    if (isTypingTarget(document.activeElement)) return;
    if (document.querySelector('dialog[open]')) return;
    if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (viewMode === '3d' && v3d) v3d.fit(); else fitToView();
    }
    if (e.key === 'Escape') { measurePoints = []; selected = null; renderSelectionInfo(); render(); }

    // Ctrl + / - / 0 zoom centered on the canvas middle so the result
    // is predictable regardless of where the mouse is.
    if ((e.ctrlKey || e.metaKey) && viewMode === '2d') {
      if (e.key === '+' || e.key === '=' || e.key === 'Add') {
        e.preventDefault();
        zoomAround(1.15, view.w / 2, view.h / 2);
      } else if (e.key === '-' || e.key === 'Subtract') {
        e.preventDefault();
        zoomAround(1 / 1.15, view.w / 2, view.h / 2);
      } else if (e.key === '0') {
        e.preventDefault();
        fitToView();
      }
    }
  });

  // G1: while a panel slides or the window is resized, keep the last
  // frame on screen and redraw once the size has settled.
  stableResize(canvas, { observe: wrap, onSettle: () => resizeCanvas(), fit: 'none', anchor: 'center' });

  // ─── File loading ─────────────────────────────────────────────────
  // Core parse + render path, extracted so both the dropzone handler
  // and the IndexedDB rehydration can share it. `silent` suppresses
  // the success toast when we're restoring a file the user already
  // saw.
  async function loadAnyFile(file, { silent = false } = {}) {
    const busy = frame.progress(`Opening ${file.name}…`);
    let result;
    try {
      result = await loadFile(file);
    } finally {
      busy.done();
    }
    await fileBackground(silent);
    entities = result.entities || [];
    layersByName = result.layersByName || {};
    resolveColor = result.resolveColor || resolveColor;
    extraInfo = result.extraInfo || null;
    groupInfo = result.groupInfo || null;
    fileName = file.name || '';

    // Color resolution + visibility for every entity
    for (const n of entities) {
      n._visible = layersByName[n.layer]?._visible !== false;
      const col = resolveColor(n, bgLight);
      n._color = col.rgb;
      n._cssColor = col.css;
      if (isTextEntity(n)) measureTextEntity(n);
    }

    // ─── Recenter against float32 precision loss ─────────────────
    // Walk every entity once to find the global X/Y bounding box,
    // then shift the whole drawing so its centre lands at (0,0). DXF
    // / SHP files in UTM, GK3 or other large-coordinate systems
    // would otherwise be rendered with several-meter jitter at zoom
    // and turn into a jagged "krakelig" mess at higher zoom levels
    // because both the 2D canvas and the 3D BufferGeometry hit
    // float32's ~7-digit limit.
    //
    // The shift is computed once per file and never recomputed —
    // calibration / camera zoom / window resize are all view-only
    // operations that don't change the underlying coordinates, so
    // there's nothing to redo when those happen.
    let gMinX = Infinity, gMinY = Infinity, gMaxX = -Infinity, gMaxY = -Infinity;
    for (const n of entities) {
      const bb = entityBBox(n);
      if (!isFinite(bb.minX)) continue;
      if (bb.minX < gMinX) gMinX = bb.minX;
      if (bb.minY < gMinY) gMinY = bb.minY;
      if (bb.maxX > gMaxX) gMaxX = bb.maxX;
      if (bb.maxY > gMaxY) gMaxY = bb.maxY;
    }
    if (isFinite(gMinX)) {
      origin.x = (gMinX + gMaxX) / 2;
      origin.y = (gMinY + gMaxY) / 2;
    } else {
      origin.x = 0;
      origin.y = 0;
    }
    if (origin.x || origin.y) {
      for (const n of entities) recenterEntity(n, origin.x, origin.y);
    }
    // Per-entity bbox in the centered space — pick / fit / hit-test
    // all consume `_bbox` and they work with the post-recenter
    // coordinates, not the raw file ones.
    for (const n of entities) n._bbox = entityBBox(n);

    snapPoints = collectSnapPoints(entities);
    selected = null;
    measurements.length = 0;
    measurePoints = [];
    calibration = { factor: 1, unit: '', ref: null };

    shell.classList.remove('hidden');
    if (dropEl) dropEl.classList.add('hidden');
    frame.setFile(fileName, file.size);

    renderLayerList();
    renderSelectionInfo();
    renderMeasurements();
    requestAnimationFrame(() => { resizeCanvas(); fitToView(); });
    // If the user is currently in 3D (e.g. they loaded a new file
    // from the OS while staying in orbit mode) push the new entities
    // into the scene right away so they don't have to flip back.
    if (viewMode === '3d' && v3d) v3d.setEntities(entitiesFor3D());

    if (!silent && result.summary) {
      showToastIfVisible(c, result.summary, 'success');
    }
  }

  createDropzone(dropEl, {
    message: dropMessage(),
    accept: acceptExt,
    acceptLabel: fileLabel,
    multiple: false,
    viewerId,
    onFiles: async (files) => {
      try {
        await loadAnyFile(files[0]);
        // Only persist after a successful parse so we never save a
        // file the viewer couldn't actually open.
        saveViewerFile(viewerId, files[0]);
      } catch (err) {
        console.error(`${fileLabel} parse failed`, err);
        showToast(viewerFileErrorMessage(err, { fileName: files[0]?.name, format: fileLabel }), 'error');
      }
    }
  });

  // Rehydrate on mount. The dropzone starts hidden in the markup so
  // bootstrapViewerWithRestore can show a spinner first and reveal
  // either the restored shell or the empty dropzone — never both.
  void bootstrapViewerWithRestore({
    viewerId,
    dropEl,
    shell,
    label: `Loading ${fileLabel} viewer…`,
    restoreLabel: `Restoring ${fileLabel}…`,
    restore: (file) => loadAnyFile(file, { silent: true }),
  });
}
