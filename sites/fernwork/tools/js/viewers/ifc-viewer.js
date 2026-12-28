/**
 * Fernwork — IFC Viewer (3D)
 *
 * Features:
 *   - Orbit + pan + wheel-zoom (standard Three.js OrbitControls)
 *   - Fit-to-view, deselect
 *   - Section plane: axis X/Y/Z, position slider, flip, off
 *   - Pick tool: click an element → show IFC type, GlobalId, properties, property sets
 *   - Measure tool: snap to nearest triangle vertex (endpoints of the face under cursor)
 *   - Performance: meshes merged per color; per-triangle expressID lookup for picking
 *
 * Stack: web-ifc (WASM parser, Apache 2.0) + Three.js.
 *
 * UI: shares the v2 viewer chrome with the DXF / Shape viewer — a
 * scrollable single-row toolbar of custom dropdowns at the top, a
 * status info-row beneath it, the canvas full-width below, and a
 * three-column panel row (model info / selection / measurements) at
 * the bottom. The dropdown plumbing lives in viewer-dropdowns.js so
 * every viewer behaves identically when it comes to clicking outside,
 * Esc-to-close, etc.
 *
 * Camera convention: Three.js default Y-up. We tried Z-up to match
 * how IFC files are usually authored (BIM tools export with Z =
 * vertical), but in practice every IFC we tested already comes out
 * of web-ifc oriented for Y-up display, so forcing Z-up flipped the
 * apparent vertical of the model and made the orbit feel wrong. The
 * built-in pole-clamp in OrbitControls keeps the horizon stable so
 * long as the user doesn't deliberately drag past the camera's up
 * pole — which they don't tend to in a building model.
 */

import { createDropzone } from '../../../assets/dropzone.js';
import { saveViewerFile, loadViewerFile, clearViewerFile, showViewerSpinner, hideViewerSpinner, bootstrapViewerWithRestore } from '../../../assets/viewer-session.js';
import { showToast } from '../../../assets/toast.js';
import { viewerFileErrorMessage } from './viewer-errors.js';
import { showToastIfVisible } from '../../../assets/viewer-session.js';
import { frameHtml, mountFrame, segHtml, btnHtml, zoomHtml, sectionHtml, gicon, icon, openPopover, isMobile, downloadBlob, baseName, isTypingTarget, fitCameraToBox, dropMessage } from './geo-frame.js';
import { stableResize } from '../../../assets/kit/stable-resize.js';
import { initializeIfcApi } from './ifc-runtime.js';

const WEB_IFC_VERSION = '0.0.68';
const WEB_IFC_BASE = `/tools/vendor/web-ifc-${WEB_IFC_VERSION}/`;
const WASM_CACHE_KEY = 'ifc-wasm-cached-v' + WEB_IFC_VERSION;
const LS_BG_KEY = 'oo-ifc-bg';

// ─── Library loading ────────────────────────────────────────────────
// Three.js and its `jsm` addons come from one bundle so they share the same
// module instance (instanceof checks must match).
let _loaded = null;
async function loadLibs() {
  if (_loaded) return _loaded;
  _loaded = (async () => {
    const { THREE, OrbitControls } = await import('../../vendor/three-0.160.0/three-viewers.js');
    const ifcModule = await import(`../../vendor/web-ifc-${WEB_IFC_VERSION}/web-ifc-api.js`);
    const IfcAPI = ifcModule.IfcAPI || ifcModule.default?.IfcAPI;
    if (!IfcAPI) throw new Error('web-ifc: IfcAPI export not found');
    window.THREE = window.THREE || THREE;
    return { THREE, OrbitControls, IfcAPI };
  })();
  return _loaded;
}

function escapeHtml(s) {
  const d = document.createElement('div');
  d.textContent = s == null ? '' : String(s);
  return d.innerHTML;
}

function formatNum(n) {
  if (n == null || !isFinite(n)) return '—';
  if (Math.abs(n) >= 1000) return n.toFixed(2);
  if (Math.abs(n) >= 1) return n.toFixed(3);
  return n.toFixed(4);
}

/** Convert an IFC attribute value (often {value: ...}) to a plain string. */
function ifcVal(v) {
  if (v == null) return '';
  if (typeof v === 'object') {
    if ('value' in v) return ifcVal(v.value);
    if (Array.isArray(v)) return v.map(ifcVal).join(', ');
    return JSON.stringify(v);
  }
  return String(v);
}

// ═══════════════════════════════════════════════════════════════════
// PUBLIC API
// ═══════════════════════════════════════════════════════════════════

export function initIfcViewer(containerId) {
  const c = document.getElementById(containerId);
  if (!c) return;

  const wasmCached = (() => {
    try { return !!localStorage.getItem(WASM_CACHE_KEY); } catch { return false; }
  })();

  let frame = null; // mounted right after the markup (below)
  // Tool dropdown actions are reused below in setTool / handler binding.
  const TOOL_LABELS = { orbit: 'Orbit', pick: 'Pick', measure: 'Measure' };
  // Section axis labels — what the trigger reads when the menu is closed.
  // Y is vertical because the scene is Y-up (Three.js default — see camera
  // setup comment).
  const SECTION_LABELS = { off: 'off', x: 'X', y: 'Y (height)', z: 'Z' };
  c.innerHTML = frameHtml({
    id: 'ifc',
    label: 'IFC model',
    fileIcon: 'building',
    dropAttrs: 'id="ifcv-drop" class="gv-empty hidden"',
    shellAttrs: 'id="ifcv-shell" class="ifcv-shell gv-frame fw-workbench hidden"',
    tools: `
      <div class="gv-tools" data-ifc-tools>
        ${segHtml({ name: 'ifc-tool', label: 'Tool', value: 'orbit', options: [
          { value: 'orbit', label: 'Orbit', icon: 'rotate-3d', title: 'Orbit: drag to rotate, right drag pans, wheel zooms' },
          { value: 'pick', label: 'Pick', icon: 'mouse-pointer-2', title: 'Pick: click an element for its properties' },
          { value: 'measure', label: 'Measure', icon: 'ruler', title: 'Measure: snap-to-vertex distance' },
        ] })}
      </div>
      ${btnHtml({ icon: 'scissors', label: 'Section: off', title: 'Section plane', attrs: 'data-ifc-section aria-haspopup="dialog" aria-expanded="false"' })}`,
    end: `
      ${btnHtml({ cls: 'gv-hide-mobile', icon: 'sliders-horizontal', label: 'Options', title: 'Background', iconOnly: true, attrs: 'data-ifc-options aria-haspopup="dialog" aria-expanded="false"' })}
      ${btnHtml({ icon: 'download', label: 'Export', title: 'Export', attrs: 'data-export aria-haspopup="menu" aria-expanded="false"', cls: 'gv-export' })}`,
    inspector: `
      ${sectionHtml({ title: 'Model info', body: `<div id="ifcv-model-info" class="ifcv-info gv-info"><span class="gv-muted">Load an IFC file.</span></div>` })}
      ${sectionHtml({ title: 'Selection', extra: `<button type="button" class="fw-btn fw-btn--ghost fw-btn--sm gv-tool-item" data-action="deselect" title="Deselect (Esc)">Deselect</button>`, body: `<div id="ifcv-props" class="ifcv-info gv-info"><span class="gv-muted">Click an element with the Pick tool.</span></div>` })}
      ${sectionHtml({ title: 'Measurements', extra: `<button type="button" class="fw-btn fw-btn--ghost fw-btn--sm gv-tool-item" data-action="clear-measure">Clear</button>`, body: `<div id="ifcv-measures" class="ifcv-measure-list gv-measures"><span class="gv-muted">No measurements yet.</span></div>` })}`,
    inspectorTitle: 'Details',
    stage: `
      <div class="ifcv-canvas-wrap gv-canvas-wrap" id="ifcv-canvas-wrap"></div>
      ${zoomHtml({ value: '' }).replace('<span class="fw-zoom__pct gv-zoom__value" aria-live="off"></span>', '')}
      <div class="gv-parking" hidden>
        <div class="gv-options" data-ifc-section-body role="group" aria-label="Section plane">
          <div class="fw-field"><span class="fw-field__label">Axis</span>
            <div class="fw-seg gv-seg gv-seg--axis" role="radiogroup" aria-label="Section axis">
              <button type="button" class="fw-seg__opt xv-dd-item" role="radio" data-value="off" aria-checked="true">Off</button>
              <button type="button" class="fw-seg__opt xv-dd-item" role="radio" data-value="x" aria-checked="false">X</button>
              <button type="button" class="fw-seg__opt xv-dd-item" role="radio" data-value="y" aria-checked="false" title="Y is the vertical axis">Y (height)</button>
              <button type="button" class="fw-seg__opt xv-dd-item" role="radio" data-value="z" aria-checked="false">Z</button>
            </div>
          </div>
          <label class="fw-toggle gv-toggle"><input type="checkbox" id="ifcv-section-flip" checked><span>Flip <span class="gv-muted">reverse cut side</span></span></label>
          <label class="fw-field"><span class="fw-field__label">Position</span>
            <input type="range" id="ifcv-section-pos" min="0" max="1000" value="1000" aria-label="Section position" class="gv-range"></label>
        </div>
        <div class="gv-options" data-ifc-options-body>
          <div class="fw-field"><span class="fw-field__label">Background</span>
            <div class="fw-seg gv-seg" role="radiogroup" aria-label="Background">
              <button type="button" class="fw-seg__opt" role="radio" data-bg="dark" data-value="dark" aria-checked="false">Dark</button>
              <button type="button" class="fw-seg__opt" role="radio" data-bg="light" data-value="light" aria-checked="false">Light</button>
            </div>
          </div>
        </div>
        <button type="button" id="ifcv-close" tabindex="-1" aria-hidden="true">Close file</button>
      </div>`,
    status: `<span class="fw-statusbar__item xv-coords ifcv-status" id="ifcv-status" aria-live="polite"></span>
      ${wasmCached ? '' : '<span class="fw-statusbar__item gv-status__hint" id="ifcv-wasm-banner">The IFC engine (~4 MB) downloads once on first use.</span>'}`,
    bottom: [
      { id: 'section', icon: 'scissors', label: 'Section', attrs: 'data-ifc-section aria-haspopup="dialog" aria-expanded="false"' },
      { id: 'details', icon: 'info', label: 'Details', panel: 'inspector' },
      { id: 'options', icon: 'sliders-horizontal', label: 'Options', attrs: 'data-ifc-options aria-haspopup="dialog" aria-expanded="false"' },
    ],
  });
  // ─── State ────────────────────────────────────────────────────────
  let THREE, OrbitControls, IfcAPI;
  let ifcApi = null;
  let modelID = null;
  let scene = null, camera = null, renderer = null, controls = null;
  let meshGroup = null;          // Group holding merged-by-color meshes
  let highlightGroup = null;     // Selected-element highlight overlay
  let measureGroup = null;       // Lines + labels for measurements
  let snapPreviewMesh = null;    // Small sphere where the measure tool will snap

  /** expressID → [{ mesh, firstTri, triCount }] */
  const elementRanges = new Map();
  let clipPlane = null;          // THREE.Plane
  // Default to "off" — let users opt into a section after they see
  // the whole model. The previous viewer auto-cut at the height axis
  // on load and surprised users into thinking the file was broken.
  let clipAxis = 'off';          // 'off' | 'x' | 'y' | 'z'
  // Section flipped by default for the height axis (Z) so cuts peel
  // the building from the roof down — the BIM-standard direction.
  // Flag is picked up the first time a user switches the axis on.
  let clipFlipped = true;
  let modelBox = null;           // THREE.Box3 of the (recentered) model in scene coords
  // World-coordinate offset that was subtracted from every vertex on
  // load. IFCs commonly come georeferenced (UTM / Gauß-Krüger), with
  // origin at e.g. (3 500 000, 5 800 000, 0). At those magnitudes
  // float32 has ~0.5 m precision per ULP, so geometry visibly wobbles
  // on orbit, edges Z-fight, and the camera near/far planes can't be
  // tuned tightly enough. We rebase the whole model to its own
  // bounding-box center on load and remember the offset here so any
  // future "show real-world coords" feature can add it back. Same
  // floating-origin trick the DXF viewer uses for georeferenced CAD.
  let worldOffset = null;        // THREE.Vector3 | null

  let tool = 'orbit';
  let selectedID = null;
  let measurePoints = [];        // [{x,y,z}, ...]
  const measurements = [];       // [{a, b, dist}]
  let hoverSnap = null;          // {point: Vector3}

  let raycaster = null; // created after THREE is loaded
  const mouseNDC = { x: 0, y: 0 };

  // Background. Defaults track the global theme so the first impression
  // matches the rest of the UI; the user's last pick is restored from
  // localStorage in `restoreBgPref()` further down.
  let bgStyle = (document.documentElement.getAttribute('data-theme') || '') === 'light' ? 'light' : 'dark';

  frame = mountFrame(c, {
    viewerId: 'ifc',
    onClose: () => closeFile(),
    exportItems: () => [
      { group: 'Image', items: [{ label: 'View as PNG', icon: 'image', sub: `${baseName(currentFileName)}.png · the model as shown, without tools`, onSelect: () => void exportPng() }] },
      { group: 'Data', items: [{ label: 'Measurements as CSV', icon: 'file-spreadsheet', sub: measurements.length ? `${measurements.length} measurement${measurements.length === 1 ? '' : 's'}` : 'Measure something first', onSelect: () => exportMeasurementsCsv() }] },
    ],
  });
  let currentFileName = '';
  async function exportPng() {
    if (!renderer || !scene || !camera) return;
    const hidden = [];
    // The model only: no selection highlight, measurement lines/labels or snap marker (G2).
    for (const obj of [snapPreviewMesh, highlightGroup, measureGroup]) if (obj && obj.visible) { obj.visible = false; hidden.push(obj); }
    renderer.render(scene, camera);
    const pending = new Promise((resolve) => renderer.domElement.toBlob(resolve, 'image/png'));
    hidden.forEach((o) => { o.visible = true; });
    const blob = await pending;
    if (!blob) { showToast('Could not export the view.', 'error'); return; }
    downloadBlob(blob, `${baseName(currentFileName)}.png`);
  }
  function exportMeasurementsCsv() {
    if (!measurements.length) { showToast('No measurements to export yet.', 'info'); return; }
    const rows = [['#', 'Distance (model units)', 'A x', 'A y', 'A z', 'B x', 'B y', 'B z']];
    const off = worldOffset || { x: 0, y: 0, z: 0 };
    measurements.forEach((m, i) => rows.push([String(i + 1), m.dist.toFixed(4),
      (m.a.x + off.x).toFixed(4), (m.a.y + off.y).toFixed(4), (m.a.z + off.z).toFixed(4),
      (m.b.x + off.x).toFixed(4), (m.b.y + off.y).toFixed(4), (m.b.z + off.z).toFixed(4)]));
    downloadBlob(new Blob([rows.map((r) => r.join(',')).join('\n') + '\n'], { type: 'text/csv' }), `${baseName(currentFileName)}-measurements.csv`);
  }
  let userPickedBg = false;
  // ─── Frame wiring: the old dropdown API now drives the frame controls ───
  const sectionMenu = c.querySelector('[data-ifc-section-body]');
  const optionsBody = c.querySelector('[data-ifc-options-body]');
  const parking = c.querySelector('.gv-parking');
  const sectionBtns = [...c.querySelectorAll('[data-ifc-section]')];
  const dds = {
    closeAll() {},
    setActive(name, value) {
      if (name === 'tool') c.querySelectorAll('[data-seg="ifc-tool"] .fw-seg__opt').forEach((o) => o.setAttribute('aria-checked', String(o.dataset.value === value)));
      if (name === 'section') sectionMenu.querySelectorAll('.xv-dd-item[data-value]').forEach((o) => o.setAttribute('aria-checked', String(o.dataset.value === value)));
      if (name === 'bg') optionsBody.querySelectorAll('[data-bg]').forEach((o) => o.setAttribute('aria-checked', String(o.dataset.bg === value)));
    },
    setLabel(name, text) {
      if (name === 'section') sectionBtns.forEach((b) => { const l = b.querySelector('.gv-btn__label'); if (l) l.textContent = text; b.setAttribute('aria-pressed', String(!/: off$/.test(text))); });
    },
  };
  const sectionFlipCb = sectionMenu.querySelector('#ifcv-section-flip');
  const sectionPosIn  = sectionMenu.querySelector('#ifcv-section-pos');
  sectionBtns.forEach((btn) => btn.addEventListener('click', () => openPopover(btn, sectionMenu, {
    label: 'Section plane', width: 280, placement: btn.closest('.gv-bottombar') ? 'top-start' : 'bottom-start',
    onClose: () => parking.prepend(sectionMenu),
  })));
  c.querySelectorAll('[data-ifc-options]').forEach((btn) => btn.addEventListener('click', () => openPopover(btn, optionsBody, {
    label: 'Options', width: 240, placement: btn.closest('.gv-bottombar') ? 'top-end' : 'bottom-end',
    onClose: () => parking.prepend(optionsBody),
  })));

  function setStatus(msg) {
    const el = c.querySelector('#ifcv-status');
    if (el) el.textContent = msg || '';
  }

  // ─── Three.js setup ───────────────────────────────────────────────
  async function ensureScene() {
    if (scene) return;
    const libs = await loadLibs();
    THREE = libs.THREE;
    OrbitControls = libs.OrbitControls;
    IfcAPI = libs.IfcAPI;

    // Y-up world (Three.js default). web-ifc returns geometry already
    // suitable for Y-up display in our test set; switching the camera
    // / DEFAULT_UP to Z-up flipped models on their side. If we ever
    // need to handle a Z-up file specifically, do it per-model after
    // looking at the IfcGeometricRepresentationContext, not globally
    // in the camera.
    const wrap = c.querySelector('#ifcv-canvas-wrap');
    scene = new THREE.Scene();
    scene.background = new THREE.Color(bgStyle === 'light' ? 0xeeeeee : 0x1a1a22);

    camera = new THREE.PerspectiveCamera(45, wrap.clientWidth / wrap.clientHeight, 0.01, 100000);
    camera.position.set(40, 30, 40);

    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setSize(wrap.clientWidth, wrap.clientHeight, false);
    renderer.localClippingEnabled = true;
    wrap.innerHTML = '';
    wrap.appendChild(renderer.domElement);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.screenSpacePanning = true;
    controls.target.set(0, 0, 0);
    controls.update();

    // Lights
    scene.add(new THREE.AmbientLight(0xffffff, 0.45));
    const hemi = new THREE.HemisphereLight(0xddeeff, 0x334455, 0.5);
    scene.add(hemi);
    const dir1 = new THREE.DirectionalLight(0xffffff, 0.85);
    dir1.position.set(1, 0.5, 2);
    scene.add(dir1);
    const dir2 = new THREE.DirectionalLight(0xffffff, 0.35);
    dir2.position.set(-1, -0.8, -0.5);
    scene.add(dir2);

    // Groups
    meshGroup = new THREE.Group();
    scene.add(meshGroup);
    highlightGroup = new THREE.Group();
    scene.add(highlightGroup);
    measureGroup = new THREE.Group();
    scene.add(measureGroup);

    // Axis helper at origin
    const axes = new THREE.AxesHelper(1);
    axes.name = '_axes';
    axes.visible = false; // shown once model is loaded
    scene.add(axes);

    // Snap preview
    const sphereGeo = new THREE.SphereGeometry(1, 12, 12);
    const sphereMat = new THREE.MeshBasicMaterial({ color: 0xffd400, depthTest: false });
    snapPreviewMesh = new THREE.Mesh(sphereGeo, sphereMat);
    snapPreviewMesh.visible = false;
    snapPreviewMesh.renderOrder = 999;
    scene.add(snapPreviewMesh);

    raycaster = new THREE.Raycaster();

    attachDomEvents(wrap);
    // G1: keep the last frame while panels slide / the window resizes; resize once it settled.
    stableResize(renderer.domElement, { observe: wrap, onSettle: () => onResize(), fit: 'none', anchor: 'center' });

    animate();
  }

  function onResize() {
    if (!renderer) return;
    const wrap = c.querySelector('#ifcv-canvas-wrap');
    const w = wrap.clientWidth, h = wrap.clientHeight;
    if (w < 10 || h < 10) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  function animate() {
    if (!renderer) return;
    requestAnimationFrame(animate);
    if (controls) controls.update();
    renderer.render(scene, camera);
  }

  // ─── File loading + mesh building ─────────────────────────────────
  async function loadModel(file) {
    frame.setFile(file.name, file.size);
    currentFileName = file.name;
    const busy = frame.progress(ifcApi ? `Parsing ${file.name}…` : 'Loading the IFC engine (~4 MB, first time only)…');
    try {
      return await loadModelInner(file, busy);
    } finally {
      busy.done();
    }
  }
  async function loadModelInner(file, busy) {
    setStatus('Loading IFC engine…');
    await ensureScene();

    if (!ifcApi) {
      ifcApi = new IfcAPI();
      await initializeIfcApi(ifcApi, WEB_IFC_BASE);
    }

    setStatus('Parsing IFC…');
    busy.label(`Parsing ${file.name}…`);
    const buf = new Uint8Array(await file.arrayBuffer());
    if (modelID != null) {
      try { ifcApi.CloseModel(modelID); } catch { /* ignore */ }
      modelID = null;
    }
    // Clear previous scene content
    disposeGroup(meshGroup);
    disposeGroup(highlightGroup);
    disposeGroup(measureGroup);
    elementRanges.clear();
    measurements.length = 0;
    measurePoints = [];
    selectedID = null;
    clipAxis = 'off';
    clipPlane = null;
    worldOffset = null;
    renderer.clippingPlanes = [];

    modelID = ifcApi.OpenModel(buf);

    // Accumulator per-color
    /** @type {Map<string, {r:number,g:number,b:number,a:number,positions:number[],normals:number[],indices:number[],triExpressID:number[]}>} */
    const byColor = new Map();

    const tmpV = new THREE.Vector3();
    const tmpN = new THREE.Vector3();
    const matrix = new THREE.Matrix4();
    const normalMatrix = new THREE.Matrix3();

    const t0 = performance.now();
    ifcApi.StreamAllMeshes(modelID, (flatMesh) => {
      const expressID = flatMesh.expressID;
      const geoms = flatMesh.geometries;
      const size = geoms.size();
      for (let i = 0; i < size; i++) {
        const placed = geoms.get(i);
        const geo = ifcApi.GetGeometry(modelID, placed.geometryExpressID);

        const vertPtr = geo.GetVertexData();
        const vertSize = geo.GetVertexDataSize();
        const indPtr = geo.GetIndexData();
        const indSize = geo.GetIndexDataSize();

        // Float32Array interleaved [x,y,z,nx,ny,nz]
        const verts = ifcApi.GetVertexArray(vertPtr, vertSize);
        const indices = ifcApi.GetIndexArray(indPtr, indSize);

        matrix.fromArray(placed.flatTransformation);
        normalMatrix.getNormalMatrix(matrix);

        const col = placed.color;
        const r = col.x, g = col.y, b = col.z, a = col.w;
        // Quantize slightly so nearly-identical colors merge
        const key = `${Math.round(r*255)}:${Math.round(g*255)}:${Math.round(b*255)}:${Math.round(a*100)}`;
        let bucket = byColor.get(key);
        if (!bucket) {
          bucket = { r, g, b, a, positions: [], normals: [], indices: [], triExpressID: [] };
          byColor.set(key, bucket);
        }

        const baseVertex = bucket.positions.length / 3;
        for (let v = 0; v < verts.length; v += 6) {
          tmpV.set(verts[v], verts[v+1], verts[v+2]).applyMatrix4(matrix);
          bucket.positions.push(tmpV.x, tmpV.y, tmpV.z);
          tmpN.set(verts[v+3], verts[v+4], verts[v+5]).applyMatrix3(normalMatrix).normalize();
          bucket.normals.push(tmpN.x, tmpN.y, tmpN.z);
        }
        for (let k = 0; k < indices.length; k++) bucket.indices.push(baseVertex + indices[k]);
        for (let k = 0; k < indices.length / 3; k++) bucket.triExpressID.push(expressID);
      }
    });

    // ─── Floating-origin rebase ───────────────────────────────────
    // Walk every collected vertex once to find the world bounding-box
    // center. If the model is far from the scene origin (georeferenced
    // IFCs usually sit at UTM coords in the millions), subtract the
    // center from every vertex so the mesh lives near (0, 0, 0). This
    // restores float32 precision (~1e-5 m at the origin vs. ~0.5 m at
    // 5 million) and gives the camera near/far planes something
    // sensible to bracket. We threshold at 1 km so a model that's
    // already authored near the origin isn't shifted around for no
    // reason — keeping coords stable matters when measurements or
    // section positions are remembered across reloads.
    {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (const bucket of byColor.values()) {
        const p = bucket.positions;
        for (let i = 0; i < p.length; i += 3) {
          const x = p[i], y = p[i + 1], z = p[i + 2];
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        }
      }
      if (isFinite(minX)) {
        const cx = (minX + maxX) * 0.5;
        const cy = (minY + maxY) * 0.5;
        const cz = (minZ + maxZ) * 0.5;
        if (Math.hypot(cx, cy, cz) > 1000) {
          for (const bucket of byColor.values()) {
            const p = bucket.positions;
            for (let i = 0; i < p.length; i += 3) {
              p[i]     -= cx;
              p[i + 1] -= cy;
              p[i + 2] -= cz;
            }
          }
          worldOffset = new THREE.Vector3(cx, cy, cz);
          console.info('[ifc-viewer] model recentered, world offset:', cx.toFixed(2), cy.toFixed(2), cz.toFixed(2));
        }
      }
    }

    // Build THREE meshes per color bucket
    modelBox = new THREE.Box3();
    for (const bucket of byColor.values()) {
      if (!bucket.indices.length) continue;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bucket.positions), 3));
      geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(bucket.normals), 3));
      const useUint32 = bucket.positions.length / 3 > 65535;
      geom.setIndex(new THREE.BufferAttribute(useUint32 ? new Uint32Array(bucket.indices) : new Uint16Array(bucket.indices), 1));
      geom.computeBoundingBox();
      geom.computeBoundingSphere();

      const mat = new THREE.MeshPhongMaterial({
        color: new THREE.Color(bucket.r, bucket.g, bucket.b),
        opacity: bucket.a,
        transparent: bucket.a < 1,
        shininess: 12,
        side: THREE.DoubleSide,
        flatShading: false,
      });

      const mesh = new THREE.Mesh(geom, mat);
      mesh.userData.triExpressID = bucket.triExpressID; // Array
      meshGroup.add(mesh);
      modelBox.union(geom.boundingBox);

      // Build element range index: scan triExpressID for (id, firstTri, count) runs
      const arr = bucket.triExpressID;
      let runStart = 0;
      let runID = arr[0];
      for (let t = 1; t <= arr.length; t++) {
        if (t === arr.length || arr[t] !== runID) {
          const count = t - runStart;
          let list = elementRanges.get(runID);
          if (!list) { list = []; elementRanges.set(runID, list); }
          list.push({ mesh, firstTri: runStart, triCount: count });
          if (t < arr.length) { runStart = t; runID = arr[t]; }
        }
      }
    }

    // Show axes helper at a reasonable scale (5% of model size)
    const axes = scene.getObjectByName('_axes');
    if (axes) {
      const size = modelBox.isEmpty() ? 1 : modelBox.getSize(new THREE.Vector3()).length() * 0.05;
      axes.scale.setScalar(size);
      axes.visible = true;
    }
    if (snapPreviewMesh) {
      const s = modelBox.isEmpty() ? 0.02 : modelBox.getSize(new THREE.Vector3()).length() * 0.005;
      snapPreviewMesh.scale.setScalar(s);
    }

    fitToView();
    const elapsed = Math.round(performance.now() - t0);
    const elementCount = elementRanges.size;
    const triCount = Array.from(byColor.values()).reduce((s, b) => s + b.indices.length / 3, 0);

    setStatus(`${elementCount.toLocaleString('en-US')} elements · ${Math.round(triCount).toLocaleString('en-US')} triangles · ${elapsed} ms`);
    renderModelInfo({ elementCount, triCount, elapsed, name: file.name });

    // Reset section-axis dropdown to "off" so it matches state.
    dds.setActive('section', 'off');
    dds.setLabel('section', 'Section: off');
    if (sectionPosIn) sectionPosIn.value = 1000;
    applySection();

    // Browser has the WASM cached now — don't nag about the download again.
    try { localStorage.setItem(WASM_CACHE_KEY, '1'); } catch { /* storage full/blocked */ }
    const banner = c.querySelector('#ifcv-wasm-banner');
    if (banner) banner.remove();

    showToastIfVisible(c, `IFC loaded: ${elementCount} elements in ${elapsed} ms`, 'success');
  }

  function closeFile() {
    if (modelID != null && ifcApi) {
      try { ifcApi.CloseModel(modelID); } catch { /* ignore */ }
    }
    modelID = null;
    modelBox = null;
    disposeGroup(meshGroup);
    disposeGroup(highlightGroup);
    disposeGroup(measureGroup);
    elementRanges.clear();
    measurements.length = 0;
    measurePoints = [];
    selectedID = null;
    clipAxis = 'off';
    clipFlipped = true;
    clipPlane = null;
    worldOffset = null;
    if (renderer) renderer.clippingPlanes = [];
    dds.setActive('section', 'off');
    dds.setLabel('section', 'Section: off');
    if (sectionPosIn) sectionPosIn.value = 1000;
    renderSelectionProps(null);
    renderMeasurementsList();
    const info = c.querySelector('#ifcv-model-info');
    if (info) info.innerHTML = '<span class="gv-muted">Load an IFC file.</span>';
    frame.setFile('');
    frame.closeSheet();
    c.querySelector('#ifcv-shell').classList.add('hidden');
    const dropEl = document.getElementById('ifcv-drop');
    if (dropEl) dropEl.classList.remove('hidden');
    setStatus('');
    clearViewerFile('ifc');
  }

  function disposeGroup(grp) {
    if (!grp) return;
    for (let i = grp.children.length - 1; i >= 0; i--) {
      const o = grp.children[i];
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        if (Array.isArray(o.material)) o.material.forEach(m => m.dispose());
        else o.material.dispose();
      }
      grp.remove(o);
    }
  }

  function fitToView() {
    if (!modelBox || modelBox.isEmpty()) return;
    const stageEl = c.querySelector('#ifcv-canvas-wrap');
    const w = stageEl?.clientWidth || 0, h = stageEl?.clientHeight || 0;
    if (w >= 10 && h >= 10) camera.aspect = w / h;
    // Iso angle in Y-up world: in front (+X), above (+Y), to the side (+Z).
    const fit = fitCameraToBox(THREE, camera, modelBox, new THREE.Vector3(1, 0.6, 0.8));
    const dist = fit.distance;
    camera.position.copy(fit.position);
    camera.near = Math.max(0.01, dist / 1000);
    camera.far = dist * 1000;
    camera.updateProjectionMatrix();
    controls.target.copy(fit.target);
    // Zooming out stops at 8× the fitted distance (unlimited, the model shrank to a dot and was lost).
    controls.maxDistance = fit.distance * 8;
    controls.update();
  }

  // ─── Picking + highlighting ──────────────────────────────────────
  function doPick(event) {
    if (!meshGroup || meshGroup.children.length === 0 || !raycaster) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    mouseNDC.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    mouseNDC.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(mouseNDC, camera);
    const hits = raycaster.intersectObjects(meshGroup.children, false);
    if (!hits.length) return null;
    let hit = null;
    for (const h of hits) {
      if (clipPlane && renderer.clippingPlanes.length > 0) {
        if (clipPlane.distanceToPoint(h.point) < 0) continue;
      }
      hit = h; break;
    }
    if (!hit) return null;
    const arr = hit.object.userData.triExpressID;
    const expressID = arr ? arr[hit.faceIndex] : null;
    return { hit, expressID };
  }

  function selectExpressID(expressID) {
    disposeGroup(highlightGroup);
    selectedID = expressID;
    if (expressID == null) { renderSelectionProps(null); return; }
    const ranges = elementRanges.get(expressID);
    if (!ranges) { renderSelectionProps({ expressID, error: 'No geometry ranges found.' }); return; }

    // Build a merged highlight mesh from the triangles of this element
    const positions = [];
    const indices = [];
    for (const r of ranges) {
      const index = r.mesh.geometry.index;
      const pos = r.mesh.geometry.attributes.position;
      const localMap = new Map();
      for (let t = 0; t < r.triCount; t++) {
        const tri = r.firstTri + t;
        for (let k = 0; k < 3; k++) {
          const vi = index.getX(tri * 3 + k);
          let ni = localMap.get(vi);
          if (ni === undefined) {
            ni = positions.length / 3;
            localMap.set(vi, ni);
            positions.push(pos.getX(vi), pos.getY(vi), pos.getZ(vi));
          }
          indices.push(ni);
        }
      }
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    const useUint32 = positions.length / 3 > 65535;
    geom.setIndex(new THREE.BufferAttribute(useUint32 ? new Uint32Array(indices) : new Uint16Array(indices), 1));
    geom.computeVertexNormals();

    const fill = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({
      color: 0xffd400,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }));
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geom, 25),
      new THREE.LineBasicMaterial({ color: 0xffaa00, linewidth: 2, depthTest: false })
    );
    edges.renderOrder = 999;
    highlightGroup.add(fill);
    highlightGroup.add(edges);

    void loadAndRenderProperties(expressID);
  }

  async function loadAndRenderProperties(expressID) {
    try {
      const line = ifcApi.GetLine(modelID, expressID);
      let propsSets = [];
      try {
        if (ifcApi.properties?.getPropertySets) {
          propsSets = await ifcApi.properties.getPropertySets(modelID, expressID, true);
        }
      } catch { /* older/newer API variants */ }
      renderSelectionProps({ expressID, line, propsSets });
    } catch (e) {
      renderSelectionProps({ expressID, error: e.message });
    }
  }

  function renderSelectionProps(data) {
    const el = c.querySelector('#ifcv-props');
    if (!data) {
      el.innerHTML = '<span class="gv-muted">Click an element with the Pick tool.</span>';
      return;
    }
    if (data.error) {
      el.innerHTML = `<div class="text-sm" style="color:var(--danger);">${escapeHtml(data.error)}</div>`;
      return;
    }
    const line = data.line || {};
    // The class name of the bundled web-ifc objects is minified ("t8"), so ask web-ifc for the type name.
    let ifcType = '';
    try { if (line.type != null && ifcApi?.GetNameFromTypeCode) ifcType = ifcApi.GetNameFromTypeCode(line.type) || ''; } catch { /* older web-ifc */ }
    if (!ifcType) ifcType = line.constructor?.name || String(line.type ?? 'IfcEntity');
    const basics = [
      ['Express ID', data.expressID],
      ['IFC Type', ifcType],
      ['GlobalId', ifcVal(line.GlobalId)],
      ['Name', ifcVal(line.Name)],
      ['ObjectType', ifcVal(line.ObjectType)],
      ['Description', ifcVal(line.Description)],
      ['Tag', ifcVal(line.Tag)],
    ].filter(([,v]) => v !== '' && v != null);

    let html = `<table class="ifcv-info-table gv-kv"><tbody>
      ${basics.map(([k,v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`).join('')}
    </tbody></table>`;

    if (data.propsSets?.length) {
      for (const pset of data.propsSets) {
        const psetName = ifcVal(pset.Name) || 'Property Set';
        const rows = [];
        const hasProps = pset.HasProperties || pset.Quantities || [];
        for (const prop of hasProps) {
          const name = ifcVal(prop.Name);
          let value = ifcVal(prop.NominalValue);
          if (!value && prop.LengthValue != null) value = ifcVal(prop.LengthValue);
          if (!value && prop.AreaValue != null) value = ifcVal(prop.AreaValue);
          if (!value && prop.VolumeValue != null) value = ifcVal(prop.VolumeValue);
          if (!value && prop.CountValue != null) value = ifcVal(prop.CountValue);
          if (!value && prop.Value != null) value = ifcVal(prop.Value);
          rows.push([name, value]);
        }
        if (!rows.length) continue;
        html += `<details class="ifcv-pset" open>
          <summary>${escapeHtml(psetName)} <span class="text-xs text-secondary">(${rows.length})</span></summary>
          <table class="ifcv-info-table">
            <tbody>${rows.map(([k,v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`).join('')}</tbody>
          </table>
        </details>`;
      }
    }

    el.innerHTML = html;
  }

  function renderModelInfo({ elementCount, triCount, elapsed, name }) {
    const el = c.querySelector('#ifcv-model-info');
    // If we shifted the model to its own bbox center on load, surface
    // the offset so the user knows the displayed Three.js coords are
    // local — scene (0, 0, 0) corresponds to worldOffset in the
    // original IFC's coordinate reference. Stays out of the way when
    // no recenter happened (worldOffset === null).
    const offsetRow = worldOffset
      ? `<tr><th>World offset</th><td>${formatNum(worldOffset.x)}, ${formatNum(worldOffset.y)}, ${formatNum(worldOffset.z)}<br><span class="text-xs text-tertiary">model recentered for float32 precision</span></td></tr>`
      : '';
    el.innerHTML = `
      <table class="ifcv-info-table gv-kv"><tbody>
        <tr><th>File</th><td>${escapeHtml(name)}</td></tr>
        <tr><th>Elements</th><td>${elementCount.toLocaleString('en-US')}</td></tr>
        <tr><th>Triangles</th><td>${Math.round(triCount).toLocaleString('en-US')}</td></tr>
        <tr><th>Parse time</th><td>${elapsed} ms</td></tr>
        ${offsetRow}
      </tbody></table>
    `;
  }

  // ─── Measurement with vertex snap ────────────────────────────────
  function getHitFaceVertices(hit) {
    const geom = hit.object.geometry;
    const index = geom.index;
    const pos = geom.attributes.position;
    const tri = hit.faceIndex;
    const v = [];
    for (let k = 0; k < 3; k++) {
      const vi = index.getX(tri * 3 + k);
      const p = new THREE.Vector3(pos.getX(vi), pos.getY(vi), pos.getZ(vi));
      hit.object.localToWorld(p);
      v.push(p);
    }
    return v;
  }

  function nearestVertex(hit) {
    const tri = getHitFaceVertices(hit);
    let best = tri[0], bestD = hit.point.distanceTo(tri[0]);
    for (let i = 1; i < tri.length; i++) {
      const d = hit.point.distanceTo(tri[i]);
      if (d < bestD) { bestD = d; best = tri[i]; }
    }
    return best;
  }

  function addMeasurementVisual(a, b, distance) {
    const geo = new THREE.BufferGeometry().setFromPoints([a, b]);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xffd400, depthTest: false }));
    line.renderOrder = 1000;
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const label = makeTextSprite(formatNum(distance));
    label.position.copy(mid);
    measureGroup.add(line, label);
    const sphereGeo = new THREE.SphereGeometry(snapPreviewMesh.scale.x * 1.2, 10, 10);
    const sphereMat = new THREE.MeshBasicMaterial({ color: 0xffd400, depthTest: false });
    const s1 = new THREE.Mesh(sphereGeo, sphereMat); s1.position.copy(a); s1.renderOrder = 1000;
    const s2 = new THREE.Mesh(sphereGeo, sphereMat); s2.position.copy(b); s2.renderOrder = 1000;
    measureGroup.add(s1, s2);
  }

  function makeTextSprite(text) {
    const canvas2 = document.createElement('canvas');
    const ctx2 = canvas2.getContext('2d');
    const font = 'bold 48px system-ui, sans-serif';
    ctx2.font = font;
    const metrics = ctx2.measureText(text);
    const pad = 18;
    canvas2.width = Math.ceil(metrics.width) + pad * 2;
    canvas2.height = 56 + pad * 2;
    ctx2.font = font;
    ctx2.fillStyle = 'rgba(20,20,30,0.85)';
    ctx2.fillRect(0, 0, canvas2.width, canvas2.height);
    ctx2.fillStyle = '#ffd400';
    ctx2.textBaseline = 'middle';
    ctx2.fillText(text, pad, canvas2.height / 2);
    const tex = new THREE.CanvasTexture(canvas2);
    tex.needsUpdate = true;
    const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true });
    const sprite = new THREE.Sprite(mat);
    const scl = (modelBox ? modelBox.getSize(new THREE.Vector3()).length() : 10) * 0.03;
    sprite.scale.set(canvas2.width / canvas2.height * scl, scl, 1);
    return sprite;
  }

  function clearMeasurements() {
    disposeGroup(measureGroup);
    measurements.length = 0;
    measurePoints = [];
    renderMeasurementsList();
  }

  function renderMeasurementsList() {
    const el = c.querySelector('#ifcv-measures');
    if (!measurements.length) {
      el.innerHTML = '<span class="gv-muted">No measurements yet.</span>';
      return;
    }
    el.innerHTML = measurements.map((m, i) => `
      <div class="ifcv-measure-row">
        <span class="ifcv-measure-idx">#${i+1}</span>
        <span class="ifcv-measure-val text-mono">${formatNum(m.dist)}</span>
      </div>
    `).join('');
  }

  // ─── Section plane ───────────────────────────────────────────────
  function axisNormal(ax, flipped) {
    const n = new THREE.Vector3();
    if (ax === 'x') n.set(1, 0, 0);
    else if (ax === 'y') n.set(0, 1, 0);
    else n.set(0, 0, 1);
    if (flipped) n.multiplyScalar(-1);
    return n;
  }

  function applySection() {
    if (clipAxis === 'off' || !modelBox || modelBox.isEmpty()) {
      if (renderer) renderer.clippingPlanes = [];
      clipPlane = null;
      return;
    }
    const min = modelBox.min, max = modelBox.max;
    const ax = clipAxis;
    const axMin = ax === 'x' ? min.x : ax === 'y' ? min.y : min.z;
    const axMax = ax === 'x' ? max.x : ax === 'y' ? max.y : max.z;
    const t = (sectionPosIn ? +sectionPosIn.value : 1000) / 1000;
    // Slider right (=1) keeps everything; sliding left peels the
    // model from the +axis side downward (when flipped). For the
    // height axis (Y) this gives the BIM-standard "cut roof off" feel.
    const pos = axMin + (axMax - axMin) * t;
    const normal = axisNormal(ax, clipFlipped);
    const pointOnPlane = new THREE.Vector3(
      ax === 'x' ? pos : 0,
      ax === 'y' ? pos : 0,
      ax === 'z' ? pos : 0
    );
    const c0 = -normal.dot(pointOnPlane);
    clipPlane = new THREE.Plane(normal, c0);
    renderer.clippingPlanes = [clipPlane];
  }

  // ─── DOM events ──────────────────────────────────────────────────
  function attachDomEvents(wrap) {
    const canvasEl = renderer.domElement;
    let clickStart = { x: 0, y: 0, t: 0 };

    canvasEl.addEventListener('mousedown', (e) => {
      clickStart = { x: e.clientX, y: e.clientY, t: performance.now() };
    });

    canvasEl.addEventListener('mousemove', (e) => {
      if (tool !== 'measure' && tool !== 'pick') { snapPreviewMesh.visible = false; return; }
      const picked = doPick(e);
      if (picked) {
        if (tool === 'measure') {
          const snap = nearestVertex(picked.hit);
          snapPreviewMesh.position.copy(snap);
          snapPreviewMesh.visible = true;
          hoverSnap = { point: snap };
        } else {
          snapPreviewMesh.visible = false;
          hoverSnap = null;
        }
      } else {
        snapPreviewMesh.visible = false;
        hoverSnap = null;
      }
    });

    canvasEl.addEventListener('mouseup', (e) => {
      const dx = e.clientX - clickStart.x, dy = e.clientY - clickStart.y;
      const moved = Math.hypot(dx, dy) > 4;
      if (moved || e.button !== 0) return; // not a click
      if (tool === 'pick') {
        const picked = doPick(e);
        if (picked && picked.expressID != null) {
          selectExpressID(picked.expressID);
        } else {
          selectExpressID(null);
        }
      } else if (tool === 'measure') {
        const picked = doPick(e);
        if (!picked) return;
        const p = nearestVertex(picked.hit);
        measurePoints.push(p);
        if (measurePoints.length === 2) {
          const a = measurePoints[0], b = measurePoints[1];
          const d = a.distanceTo(b);
          addMeasurementVisual(a, b, d);
          measurements.push({ a, b, dist: d });
          measurePoints = [];
          renderMeasurementsList();
          showToast(`Distance: ${formatNum(d)}`, 'success');
        } else {
          // Drop a marker at the first point
          const sphereGeo = new THREE.SphereGeometry(snapPreviewMesh.scale.x * 1.2, 10, 10);
          const sphereMat = new THREE.MeshBasicMaterial({ color: 0xffd400, depthTest: false });
          const m = new THREE.Mesh(sphereGeo, sphereMat);
          m.position.copy(p); m.userData.measureTemp = true; m.renderOrder = 1000;
          measureGroup.add(m);
        }
      }
    });
  }

  function setTool(newTool) {
    tool = newTool;
    dds.setActive('tool', tool);
    dds.setLabel('tool', TOOL_LABELS[tool] || tool);
    if (controls) controls.enabled = true; // always keep orbit; picking uses mouse-up only if not dragged
    if (snapPreviewMesh) snapPreviewMesh.visible = false;
  }

  // ─── Background ──────────────────────────────────────────────────
  function applyBg(style) {
    bgStyle = style;
    dds.setActive('bg', style);
    dds.setLabel('bg', style === 'light' ? 'Light' : 'Dark');
    if (scene) scene.background = new THREE.Color(style === 'light' ? 0xeeeeee : 0x1a1a22);
    const wrap = c.querySelector('#ifcv-canvas-wrap');
    if (wrap) wrap.style.background = style === 'light' ? '#eeeeee' : '#141414';
    try { localStorage.setItem(LS_BG_KEY, style); } catch { /* ignore */ }
  }
  // Restore last pick.
  try {
    const saved = localStorage.getItem(LS_BG_KEY);
    if (saved === 'light' || saved === 'dark') bgStyle = saved;
  } catch { /* ignore */ }

  // ─── Wire up dropdowns ───────────────────────────────────────────
  dds.setActive('tool', 'orbit');
  dds.setLabel('tool', 'Orbit');
  dds.setActive('section', 'off');
  dds.setLabel('section', 'Section: off');
  dds.setActive('bg', bgStyle);
  dds.setLabel('bg', bgStyle === 'light' ? 'Light' : 'Dark');

  c.querySelector('[data-seg="ifc-tool"]').addEventListener('fw-change', (e) => setTool(e.detail.value));
  c.querySelectorAll('.gv-tool-item[data-action]').forEach((btn) => btn.addEventListener('click', () => {
    if (btn.dataset.action === 'clear-measure') clearMeasurements();
    else if (btn.dataset.action === 'deselect') selectExpressID(null);
  }));
  c.querySelector('.gv-zoom').addEventListener('click', (e) => {
    const b = e.target.closest('[data-zoom]');
    if (!b || !camera || !controls) return;
    if (b.dataset.zoom === 'fit') { fitToView(); return; }
    // Dolly toward the orbit target, like the mouse wheel does.
    const f = b.dataset.zoom === 'in' ? 1 / 1.2 : 1.2;
    camera.position.sub(controls.target).multiplyScalar(f).add(controls.target);
    controls.update();
  });

  // Axis segment: click and arrow keys (kit segment emits fw-change for both).
  sectionMenu.addEventListener('fw-change', (e) => {
    const item = sectionMenu.querySelector(`.xv-dd-item[data-value="${e.detail.value}"]`);
    if (item) chooseAxis(item);
  });
  function chooseAxis(item) {
    clipAxis = item.dataset.value;
    // For the height axis (Z) default to "flipped" so a fresh user
    // sees the cut peel from the top — matches floor-plan intuition.
    // Switching axes resets the flip to "true" so it's predictable.
    if (clipAxis !== 'off' && sectionFlipCb) clipFlipped = sectionFlipCb.checked;
    dds.setActive('section', clipAxis);
    dds.setLabel('section', `Section: ${SECTION_LABELS[clipAxis] || clipAxis}`);
    applySection();
  }
  sectionFlipCb.addEventListener('change', (e) => {
    clipFlipped = e.target.checked;
    applySection();
  });
  sectionPosIn.addEventListener('input', applySection);

  optionsBody.addEventListener('fw-change', (e) => {
    if (e.detail.value !== 'dark' && e.detail.value !== 'light') return;
    userPickedBg = true;
    applyBg(e.detail.value);
  });

  c.querySelector('#ifcv-close').addEventListener('click', closeFile);

  // ─── Keyboard ────────────────────────────────────────────────────
  window.addEventListener('keydown', (e) => {
    if (!modelBox || !frame.isActive() || e.defaultPrevented) return;
    if (isTypingTarget(document.activeElement) || document.querySelector('dialog[open]')) return;
    if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) fitToView();
    if (e.key === 'Escape') {
      selectExpressID(null);
      measurePoints = [];
      for (let i = measureGroup.children.length - 1; i >= 0; i--) {
        if (measureGroup.children[i].userData?.measureTemp) measureGroup.remove(measureGroup.children[i]);
      }
    }
  });

  // ─── Theme awareness: follow the global theme until the user picks
  //     their own background. We track "did the user override?" with
  //     a flag so toggling the app theme doesn't fight a deliberate
  //     choice they already made.
  // (set by the Options popover above)
  document.addEventListener('oo-theme-change', (e) => {
    if (userPickedBg) return;
    const themeLight = (e.detail?.effective || '') === 'light';
    applyBg(themeLight ? 'light' : 'dark');
  });

  // Apply initial bg now that the menu/wrap exist.
  applyBg(bgStyle);

  // ─── Dropzone ─────────────────────────────────────────────────────
  createDropzone(document.getElementById('ifcv-drop'), {
    message: dropMessage(),
    accept: ['.ifc'], acceptLabel: 'IFC', multiple: false, viewerId: 'ifc',
    onFiles: async (files) => {
      try {
        c.querySelector('#ifcv-shell').classList.remove('hidden');
        document.getElementById('ifcv-drop').classList.add('hidden');
        await loadModel(files[0]);
        saveViewerFile('ifc', files[0]);
      } catch (err) {
        console.error('IFC load failed', err);
        const message = viewerFileErrorMessage(err, { fileName: files[0]?.name, format: 'IFC' });
        showToast(message, 'error');
        setStatus(message);
        // The previous model is already gone (loadModelInner clears the scene first): back to the drop zone.
        c.querySelector('#ifcv-shell').classList.add('hidden');
        document.getElementById('ifcv-drop').classList.remove('hidden');
        frame.setFile('');
      }
    }
  });

  // Rehydrate on mount. IFC parsing is heavy (seconds for big models),
  // so the spinner is essential — and the dropzone starts hidden so it
  // doesn't blink into view before the restore swaps the shell in.
  void bootstrapViewerWithRestore({
    viewerId: 'ifc',
    dropEl: c.querySelector('#ifcv-drop'),
    shell: c.querySelector('#ifcv-shell'),
    label: 'Loading IFC viewer…',
    restoreLabel: 'Restoring IFC model…',
    restore: (file) => loadModel(file),
  });
}
