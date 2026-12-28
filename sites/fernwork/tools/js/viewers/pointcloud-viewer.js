/**
 * Fernwork — Point Cloud / E57 Viewer
 *
 * This viewer intentionally does not reuse OrbitControls. The camera model is
 * adapted from HimmelCAD: permanent Z-up horizon, cursor anchored wheel zoom,
 * and orbit around the point below the cursor without re-centering the view.
 */

import { createDropzone } from '../../../assets/dropzone.js';
import {
  saveViewerFile,
  clearViewerFile,
  bootstrapViewerWithRestore,
} from '../../../assets/viewer-session.js';
import { showToast } from '../../../assets/toast.js';
import { viewerFileErrorMessage } from './viewer-errors.js';
import { showToastIfVisible } from '../../../assets/viewer-session.js';
import { formatFileSize, readFileAsArrayBuffer } from '../../../assets/utils.js';
import { icon } from '../../../assets/icons.js';
import { frameHtml, mountFrame, segHtml, btnHtml, gicon, mirrorButtons, openMenu, openPopover, isMobile, downloadBlob, baseName, formatInt, dropMessage } from './geo-frame.js';
import { stableResize } from '../../../assets/kit/stable-resize.js';
import {
  collectOctreeRetentionIds,
  octreeInteractionAllowsEviction,
} from './pointcloud-streaming-policy.js';

const TWO_PI = Math.PI * 2;
const MAX_PICK_SAMPLE = 400_000;
const FULL_GEOMETRY_STATION_PICK_LIMIT = 5_500_000;
const MAX_TEXT_POINTS = 1_600_000;
const MAX_RENDER_POINTS_DESKTOP = 12_000_000;
const MAX_RENDER_POINTS_MOBILE = 1_800_000;
const MAX_INTERACTIVE_POINTS_DESKTOP = 1_800_000;
const MAX_INTERACTIVE_POINTS_MOBILE = 450_000;
const E57_FULL_DECODE_MAX_POINTS = 5_000_000;
const E57_FULL_DECODE_MAX_BYTES = 350 * 1024 * 1024;
const MAX_SESSION_PERSIST_BYTES = 512 * 1024 * 1024;
const E57_PRECISE_DOWNSAMPLE_MAX_POINTS = 50_000_000;
const E57_DOWNSAMPLE_POINTS_DESKTOP = 5_000_000;
const E57_DOWNSAMPLE_POINTS_MOBILE = 1_500_000;
const E57_DOWNSAMPLE_CHUNK_SIZE = 262_144;
const E57_BLOB_HEADER_BYTES = 16;
const OCTREE_BUILD_POINT_THRESHOLD = 7_500_000;
const OCTREE_IMPORT_TARGET_POINTS_DESKTOP = 24_000_000;
const OCTREE_IMPORT_TARGET_POINTS_MOBILE = 8_000_000;
const OCTREE_CACHE_VERSION = 6;
const OCTREE_GRID_AXIS = 32;
const OCTREE_PLAN_SAMPLE_TARGET = 520_000;
const OCTREE_ROOT_SAMPLE_TARGET = 420_000;
const OCTREE_POINT_BYTES = 16;
const OCTREE_STREAM_THROTTLE_MS = 90;
const OCTREE_REFINE_AFTER_MOVE_MS = 80;
const OCTREE_REFINE_AFTER_RELEASE_MS = 130;
const OCTREE_STATUS_THROTTLE_MS = 450;
const OCTREE_MAX_LOADS_PER_TICK = 24;
const OCTREE_RETENTION_FRUSTUM_MARGIN = 0.2;
const DEFAULT_VIEWING_BOX_SIZE = 5;
const OCTREE_E57_MAX_SCAN_WORKERS = 8;
const PERF_TARGET_FRAME_MS_DESKTOP = 22;
const PERF_TARGET_FRAME_MS_MOBILE = 30;
const PERF_BUDGET_SCALE_MIN = 0.45;
const PERF_BUDGET_SCALE_MAX_DESKTOP = 3.2;
const PERF_BUDGET_SCALE_MAX_MOBILE = 1.8;
const PERF_ADJUST_INTERVAL_MS = 1600;
const LS_POINT_BUDGET_SCALE = 'oo-pcv-point-budget-scale';
const BOX_HANDLE_PIXELS_DESKTOP = 5.5;
const BOX_HANDLE_PIXELS_TOUCH = 7.5;
const BOX_CENTER_PIXELS_DESKTOP = 6.5;
const BOX_CENTER_PIXELS_TOUCH = 8.5;
const SYNTH_PANO_WIDTH = 1024;
const SYNTH_PANO_HEIGHT = 512;
const SYNTH_PANO_MAX_POINTS = 1_200_000;
const SYNTH_PANO_OCTREE_TARGET_POINTS = 1_800_000;
const STATION_PANO_PREBUILD_IDLE_MS = 120;
const LS_POINT_SIZE = 'oo-pcv-point-size';
const LS_BG = 'oo-pcv-bg';
const LS_SOLID_COLOR = 'oo-pcv-solid-color';
const TOOL_LABELS = {
  navigate: 'Navigate',
  measure: 'Measure',
};

let libsPromise = null;

async function loadLibs() {
  if (libsPromise) return libsPromise;
  libsPromise = (async () => {
    const { THREE, PLYLoader, PCDLoader } = await import('../../vendor/three-0.160.0/three-viewers.js');
    window.THREE = window.THREE || THREE;
    return { THREE, PLYLoader, PCDLoader };
  })();
  return libsPromise;
}

// Small E57 files decode in one go: web-e57 turns the scan into "x y z [r g b]" lines.
async function decodeE57Geometry(file) {
  const [{ convertE57 }, { THREE }] = await Promise.all([import('../../vendor/web-e57/local.js'), loadLibs()]);
  const text = await convertE57(new Uint8Array(await file.arrayBuffer()), 'XYZ');
  const positions = [];
  const colors = [];
  const color = new THREE.Color();
  for (const line of text.split('\n')) {
    const row = line.trim();
    if (!row || row.startsWith('#')) continue;
    const values = row.split(/\s+/).map(parseFloat);
    if (values.length !== 3 && values.length !== 6) continue;
    positions.push(values[0], values[1], values[2]);
    if (values.length === 6) {
      color.setRGB(values[3] / 255, values[4] / 255, values[5] / 255, THREE.SRGBColorSpace);
      colors.push(color.r, color.g, color.b);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (colors.length) geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return geometry;
}

export function initPointCloudViewer(containerId) {
  const c = document.getElementById(containerId);
  if (!c) return;

  // Point size in screen pixels. The cloud is drawn with an orthographic camera, where PointsMaterial sizes are
  // pixels (no attenuation): the old 0.001–2 "metre" range rendered every value below 1 as the same 1 px dots.
  // Values stored by that old slider (< 1) fall back to the default.
  const DEFAULT_POINT_SIZE = 2;
  // Default of the "Solid" point colour: a data colour readable on the light and the dark background, outside the
  // blue-to-red height ramp.
  const DEFAULT_SOLID_COLOR = '#8b5cf6';
  const storedPointSize = Number(localStorage.getItem(LS_POINT_SIZE));
  const initialPointSize = storedPointSize >= 1 ? clamp(storedPointSize, 1, 8) : DEFAULT_POINT_SIZE;
  const storedBg = localStorage.getItem(LS_BG);
  const appThemeBg = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  const initialBg = storedBg === 'light' || storedBg === 'dark' ? storedBg : appThemeBg;
  const initialColorMode = 'source';
  const initialSolidColor = /^#[0-9a-f]{6}$/i.test(localStorage.getItem(LS_SOLID_COLOR) || '')
    ? localStorage.getItem(LS_SOLID_COLOR)
    : DEFAULT_SOLID_COLOR;

  // Fernwork One viewer frame (geo-frame.js). Every control keeps its id, so the engine below is unchanged;
  // controls that do not fit the frame bar (size, colours, background) live in a parking spot and are shown in
  // the Display popover.
  c.innerHTML = frameHtml({
    id: 'pointcloud',
    label: 'Point cloud',
    fileIcon: 'boxes',
    dropAttrs: 'id="pcv-drop" class="gv-empty hidden"',
    shellAttrs: 'id="pcv-shell" class="pcv-shell gv-frame fw-workbench hidden"',
    tools: `
      ${segHtml({ name: 'pcv-mode', label: 'Mode', value: 'cloud', options: [
        { value: 'cloud', label: 'Orbit', icon: 'rotate-3d', title: 'Orbit: left drag orbits, wheel zooms to the cursor, right or middle drag pans', id: 'pcv-view-cloud' },
        { value: 'measure', label: 'Measure', icon: 'ruler', title: 'Measure distances between two picked points', id: 'pcv-tool-measure' },
        { value: 'station', label: 'Station', icon: 'radio', title: 'Station panorama (E57 scans with images)', id: 'pcv-view-station' },
      ] })}
      <span class="gv-bar__sep gv-hide-mobile" aria-hidden="true"></span>
      ${btnHtml({ id: 'pcv-top-view', cls: 'gv-hide-mobile', icon: 'arrow-down', label: 'Top', title: 'Lock top view (left drag then pans)', pressed: false })}
      ${btnHtml({ id: 'pcv-box-toggle', cls: 'gv-hide-mobile', icon: 'square-dashed', label: 'Box', title: 'Clip visible points to a viewing box', pressed: false })}
      ${btnHtml({ id: 'pcv-box-visibility', icon: 'eye', label: 'Show', title: 'Show or hide viewing box handles', attrs: 'disabled' })}`,
    end: `
      ${btnHtml({ cls: 'gv-hide-mobile', icon: 'palette', label: 'Display', title: 'Point size, colours and background', attrs: 'data-pcv-display aria-haspopup="dialog" aria-expanded="false"' })}
      ${btnHtml({ id: 'pcv-fullscreen', cls: 'gv-hide-mobile', icon: 'expand', label: 'Full', title: 'Fullscreen', iconOnly: true })}
      ${btnHtml({ icon: 'download', label: 'Export', title: 'Export', attrs: 'data-export aria-haspopup="menu" aria-expanded="false"', cls: 'gv-export' })}`,
    inspector: `
      <section class="fw-insp-section gv-section" id="pcv-side" aria-label="Measurements">
        <div class="fw-insp-section__head gv-section__head"><h3 class="gv-section__title">Measurements</h3>
          <button type="button" class="fw-btn fw-btn--ghost fw-btn--sm" id="pcv-clear-measures">Clear</button></div>
        <div class="pcv-list" id="pcv-measures"></div>
      </section>
      <section class="fw-insp-section gv-section" aria-label="Metadata">
        <div class="fw-insp-section__head gv-section__head"><h3 class="gv-section__title">Metadata</h3></div>
        <div class="pcv-meta" id="pcv-meta"></div>
      </section>`,
    inspectorTitle: 'Details',
    stage: `
      <div class="pcv-canvas-wrap gv-canvas-wrap pcv-view-panel" id="pcv-wrap">
        <div class="pcv-cursor" id="pcv-cursor"></div>
        <div class="pcv-loading hidden" id="pcv-loading">
          <span class="pcv-spinner" aria-hidden="true"></span>
          <span id="pcv-loading-text">Loading point cloud...</span>
          <span class="pcv-progress hidden" id="pcv-loading-progress" aria-hidden="true">
            <span id="pcv-loading-progress-bar"></span>
          </span>
        </div>
        <div class="pcv-empty hidden" id="pcv-empty"></div>
      </div>
      <div class="pcv-pano pcv-view-panel hidden" id="pcv-pano" aria-label="Station panorama">
        <div class="pcv-pano-bar">
          <strong id="pcv-pano-title">Station</strong>
          <span id="pcv-pano-help">Drag to look around, wheel or pinch to zoom.</span>
          <button type="button" class="btn btn-sm hidden" id="pcv-pano-measure" disabled>${icon('ruler')}<span>Measure</span></button>
        </div>
        <div class="pcv-pano-stage" id="pcv-pano-stage">
          <canvas id="pcv-pano-canvas" class="pcv-pano-canvas hidden"></canvas>
          <img alt="" id="pcv-pano-img" class="pcv-pano-img hidden">
          <div class="pcv-pano-empty" id="pcv-pano-empty">No station panorama in this file.</div>
          <canvas id="pcv-pano-overlay" class="pcv-pano-overlay"></canvas>
        </div>
      </div>
      <div class="gv-hud pcv-hud gv-hide-mobile" id="pcv-hud">Left drag orbits · wheel zooms to cursor · MMB/RMB pans</div>
      <div class="fw-zoom gv-zoom" role="group" aria-label="View">
        <button type="button" class="fw-iconbtn" id="pcv-fit" aria-label="Fit cloud" title="Fit cloud">${gicon('maximize')}</button>
      </div>
      <div class="gv-parking" hidden>
        <div class="gv-display" data-pcv-display-body>
          <label class="fw-field gv-display__size" title="Point size">
            <span class="fw-field__label">Point size</span>
            <input type="range" id="pcv-point-size" min="1" max="8" step="0.5" value="${initialPointSize}" aria-label="Point size in pixels">
          </label>
          <div class="fw-field">
            <span class="fw-field__label">Colour</span>
            <div class="gv-display__colour">
              <select id="pcv-color-mode" class="fw-select" aria-label="Point color mode">
                <option value="source"${initialColorMode === 'source' ? ' selected' : ''}>RGB</option>
                <option value="height"${initialColorMode === 'height' ? ' selected' : ''}>Height</option>
                <option value="solid"${initialColorMode === 'solid' ? ' selected' : ''}>Solid</option>
              </select>
              <input type="color" id="pcv-solid-color" value="${initialSolidColor}" aria-label="Solid point color">
            </div>
          </div>
          <div class="fw-field">
            <span class="fw-field__label">Background</span>
            <button type="button" class="fw-btn fw-btn--sm" id="pcv-bg" title="Toggle background">${gicon('moon')}<span>${initialBg === 'light' ? 'Light' : 'Dark'}</span></button>
          </div>
          <button type="button" class="fw-btn fw-btn--sm gv-show-mobile-only" data-mirror="#pcv-fullscreen" aria-pressed="false">${gicon('expand')}<span>Full screen</span></button>
        </div>
        <button type="button" id="pcv-panel-toggle" tabindex="-1" aria-hidden="true">Measures</button>
        <button type="button" id="pcv-close" tabindex="-1" aria-hidden="true">Close</button>
      </div>`,
    status: `
      <span class="fw-statusbar__item pcv-file" id="pcv-file">No file</span>
      <span class="fw-statusbar__item pcv-active-tool" id="pcv-active-tool">Navigate</span>
      <span class="fw-statusbar__item gv-status__end xv-coords pcv-status" id="pcv-status"></span>`,
    bottom: [
      { id: 'top', icon: 'arrow-down', label: 'Top', attrs: 'data-mirror="#pcv-top-view" aria-pressed="false"' },
      { id: 'box', icon: 'square-dashed', label: 'Box', attrs: 'data-mirror="#pcv-box-toggle" aria-pressed="false"' },
      { id: 'display', icon: 'palette', label: 'Display', attrs: 'data-pcv-display aria-haspopup="dialog" aria-expanded="false"' },
      { id: 'details', icon: 'info', label: 'Details', panel: 'inspector' },
    ],
  });

  const shell = c.querySelector('#pcv-shell');
  shell.dataset.pcvBg = initialBg;
  const dropEl = c.querySelector('#pcv-drop');
  const viewStack = c.querySelector('#pcv-shell'); // fullscreen target: the whole viewer frame
  const wrap = c.querySelector('#pcv-wrap');
  const side = c.querySelector('#pcv-side');
  const statusEl = c.querySelector('#pcv-status');
  const fileEl = c.querySelector('#pcv-file');
  const toolEl = c.querySelector('#pcv-active-tool');
  const pointSizeInput = c.querySelector('#pcv-point-size');
  const colorModeSelect = c.querySelector('#pcv-color-mode');
  const solidColorInput = c.querySelector('#pcv-solid-color');
  const bgBtn = c.querySelector('#pcv-bg');
  const boxToggleBtn = c.querySelector('#pcv-box-toggle');
  const boxVisibilityBtn = c.querySelector('#pcv-box-visibility');
  const topViewBtn = c.querySelector('#pcv-top-view');
  const fullscreenBtn = c.querySelector('#pcv-fullscreen');
  const panelToggleBtn = c.querySelector('#pcv-panel-toggle');
  const measuresEl = c.querySelector('#pcv-measures');
  const metaEl = c.querySelector('#pcv-meta');
  const cursorEl = c.querySelector('#pcv-cursor');
  const emptyEl = c.querySelector('#pcv-empty');
  const loadingEl = c.querySelector('#pcv-loading');
  const loadingTextEl = c.querySelector('#pcv-loading-text');
  const loadingProgressEl = c.querySelector('#pcv-loading-progress');
  const loadingProgressBarEl = c.querySelector('#pcv-loading-progress-bar');
  const viewCloudBtn = c.querySelector('#pcv-view-cloud');
  const viewStationBtn = c.querySelector('#pcv-view-station');
  const measureToolBtn = c.querySelector('#pcv-tool-measure');
  const pano = c.querySelector('#pcv-pano');
  const panoStage = c.querySelector('#pcv-pano-stage');
  const panoCanvas = c.querySelector('#pcv-pano-canvas');
  const panoImg = c.querySelector('#pcv-pano-img');
  const panoEmpty = c.querySelector('#pcv-pano-empty');
  const panoOverlay = c.querySelector('#pcv-pano-overlay');
  const panoMeasureBtn = c.querySelector('#pcv-pano-measure');

  let THREE = null;
  let scene = null;
  let renderer = null;
  let camera = null;
  let points = null;
  let pointMaterial = null;
  let sourceCloud = null;
  let octreeCloud = null;
  let displayGeometryCache = new Map();
  let activeRenderMode = 'full';
  let activeGeometryKey = '';
  let restoreQualityTimer = null;
  let clipVersion = 0;
  let lastOctreeStatusUpdate = 0;
  const perfState = {
    lastFrame: 0,
    avgFrameMs: 16.7,
    lastAdjust: 0,
    budgetScale: clamp(Number(localStorage.getItem(LS_POINT_BUDGET_SCALE)) || 1, PERF_BUDGET_SCALE_MIN, PERF_BUDGET_SCALE_MAX_DESKTOP),
  };
  let boxHelper = null;
  let boxGizmoGroup = null;
  let boxGizmoSizeKey = '';
  let stationGroup = null;
  let measureGroup = null;
  let raycaster = null;
  let animationId = null;
  let resizeObserver = null;
  let loadedFileName = '';
  let worldOffset = null;
  let localBox = null;
  let samplePoints = [];
  let sampleStride = 1;
  let pointCount = 0;
  const viewingBox = {
    enabled: false,
    visible: true,
    editMode: 'resize',
    center: null,
    size: null,
    rotation: null,
  };
  let bgStyle = initialBg === 'light' ? 'light' : 'dark';
  let bgFollowsAppTheme = !(storedBg === 'light' || storedBg === 'dark');
  let pointColorMode = initialColorMode;
  let solidPointColor = initialSolidColor;
  let sourceColorAvailable = false;
  let colorModeUserSet = false;
  let activeTool = 'navigate';
  let activeView = 'cloud';
  let topViewLocked = false;
  let lastHover = null;
  let measureDraft = null;
  let measurements = [];
  let stations = [];
  let selectedStationId = null;
  let activePanoStationId = null;
  let panoGenerationToken = 0;
  let stationPanoramaGenerationId = 0;
  let stationPanoramaQueue = null;
  const generatedStationPanoramaUrls = new Set();
  let panoYaw = 0;
  let panoPitch = 0;
  let panoZoom = 1;
  let panoFlatZoom = 1;
  let panoFlatX = 0;
  let panoFlatY = 0;
  let panoMode = 'flat';
  let panoRenderer = null;
  let panoScene = null;
  let panoCamera = null;
  let panoMesh = null;
  let panoTexture = null;
  let panoRenderRequested = false;
  let panoMeasureDraft = null;
  let pointerDrag = null;
  let pointerMap = new Map();
  let touchState = null;
  let activeE57Task = null;
  let activeOctreeTask = null;

  async function setupScene() {
    if (scene) return;
    const libs = await loadLibs();
    THREE = libs.THREE;
    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
    scene = new THREE.Scene();
    scene.background = new THREE.Color(bgStyle === 'light' ? 0xf2f2f2 : 0x111111);
    stationGroup = new THREE.Group();
    measureGroup = new THREE.Group();
    boxGizmoGroup = new THREE.Group();
    boxGizmoGroup.visible = false;
    scene.add(stationGroup, measureGroup, boxGizmoGroup);

    const size = getWrapSize();
    camera = new CursorCameraController(THREE, size.width, size.height);
    raycaster = new THREE.Raycaster();
    raycaster.params.Points.threshold = 0.08;

    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.localClippingEnabled = true;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(size.width, size.height, false);
    renderer.domElement.className = 'pcv-canvas';
    renderer.domElement.style.touchAction = 'none';
    wrap.querySelectorAll('canvas.pcv-canvas').forEach((el) => el.remove());
    wrap.appendChild(renderer.domElement);

    // G1: keep the last frame while panels slide or the window resizes; resize once it settled.
    resizeObserver = stableResize(renderer.domElement, { observe: wrap, onSettle: () => onResize(), fit: 'none', anchor: 'center' });
    window.addEventListener('resize', onResize);
    installCanvasEvents(renderer.domElement);
    render();
  }

  function setBackgroundStyle(nextStyle, options = {}) {
    bgStyle = nextStyle === 'light' ? 'light' : 'dark';
    shell.dataset.pcvBg = bgStyle;
    bgBtn.querySelector('span').textContent = bgStyle === 'light' ? 'Light' : 'Dark';
    if (options.persist) localStorage.setItem(LS_BG, bgStyle);
    if (options.userSet) bgFollowsAppTheme = false;
    if (scene && THREE) scene.background = new THREE.Color(bgStyle === 'light' ? 0xf2f2f2 : 0x111111);
  }

  document.addEventListener('oo-theme-change', (event) => {
    if (!bgFollowsAppTheme) return;
    setBackgroundStyle(event.detail?.effective === 'light' ? 'light' : 'dark');
  });

  function getWrapSize() {
    const rect = wrap.getBoundingClientRect();
    return {
      width: Math.max(320, Math.floor(rect.width || 900)),
      height: Math.max(260, Math.floor(rect.height || 560)),
    };
  }

  function onResize() {
    if (!renderer || !camera) return;
    const size = getWrapSize();
    const current = renderer.getSize(new THREE.Vector2());
    if (current.x !== size.width || current.y !== size.height) {
      renderer.setSize(size.width, size.height, false);
      camera.setViewportSize(size.width, size.height);
    }
    resizePanoOverlay();
    updatePointStatus();
    updateViewingBoxReadout();
  }

  function render() {
    if (!renderer || !scene || !camera) return;
    animationId = requestAnimationFrame(render);
    if (activeView === 'cloud') {
      updateAdaptivePointBudget(performance.now());
      updateAdaptiveSceneHelpers();
      updateMeasurementSceneHelpers();
      updateOctreeStreaming();
      renderer.render(scene, camera.camera);
      updateCursorOverlay();
    }
  }

  function stopRender() {
    if (animationId) cancelAnimationFrame(animationId);
    animationId = null;
  }

  function showLoading(text, progress = null) {
    if (loadingTextEl) loadingTextEl.textContent = text || 'Loading point cloud...';
    setLoadingProgress(progress);
    loadingEl?.classList.remove('hidden');
  }

  function hideLoading() {
    loadingEl?.classList.add('hidden');
    setLoadingProgress(null);
  }

  function setLoadingProgress(progress) {
    if (!loadingProgressEl || !loadingProgressBarEl) return;
    const value = Number(progress);
    if (!Number.isFinite(value) || value < 0) {
      loadingProgressEl.classList.add('hidden');
      loadingProgressBarEl.style.width = '0%';
      return;
    }
    loadingProgressEl.classList.remove('hidden');
    loadingProgressBarEl.style.width = `${clamp(value, 0, 100).toFixed(1)}%`;
  }

  async function openFile(file, options = {}) {
    dropEl.classList.add('hidden');
    shell.classList.remove('hidden');
    emptyEl.classList.add('hidden');
    frame.setFile(file.name || 'point-cloud', file.size);
    if (!scene) showLoading('Loading the 3D engine…');
    await setupScene();
    clearSceneData();
    colorModeUserSet = false;
    sourceColorAvailable = false;
    loadedFileName = file.name || 'point-cloud';
    fileEl.textContent = `${loadedFileName} · ${formatFileSize(file.size || 0)}`;
    const loadingLabel = options.restore ? 'Loading saved point cloud...' : 'Loading point cloud...';
    statusEl.textContent = loadingLabel;
    showLoading(loadingLabel, options.restore ? 1 : null);

    try {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      let primaryGeometryReady = false;
      const result = await loadPointCloudFile(file, ext, (progress) => {
        const message = typeof progress === 'string'
          ? progress
          : progress?.message || 'Loading point cloud...';
        statusEl.textContent = message;
        if (!primaryGeometryReady) showLoading(message, progress?.percent ?? null);
      });
      if (result?.metadataOnly) {
        applyMetadataOnly(result.meta || {}, result.notice || 'Point data was not decoded.', result.pointCount || 0);
        if (result.stations?.length) {
          stations = mergeStations(stations, result.stations);
          renderStations();
        }
        await persistPointCloudSession(file);
        showToast('E57 metadata loaded', 'warning');
        return;
      }
      if (!result?.geometry && !result?.octree) throw new Error('No point geometry found');
      showLoading('Preparing point cloud...');
      if (result.octree) {
        await applyOctree(result.octree, result.meta || {});
      } else {
        applyGeometry(result.geometry, result.meta || {});
      }
      primaryGeometryReady = true;
      hideLoading();
      if (result.backgroundFinal) {
        result.backgroundFinal.then((finalSample) => {
          if (!finalSample || activeE57Task !== result.backgroundTask || loadedFileName !== (file.name || 'point-cloud')) return;
          statusEl.textContent = 'Applying final E57 sample...';
          applyGeometry(geometryFromSampledE57(finalSample), {
            ...(result.meta || {}),
            loadMode: finalSample.fast ? 'Fast downsample' : 'Downsampled',
            sampledPoints: finalSample.count.toLocaleString('en-US'),
            sampleStride: `1 / ${finalSample.stride.toLocaleString('en-US')}`,
          });
          activeE57Task = null;
          hideLoading();
          showToast('Final E57 sample ready', 'success');
        }).catch((err) => {
          if (activeE57Task === result.backgroundTask) {
            console.warn('[pointcloud-viewer] final E57 downsample failed', err);
            activeE57Task = null;
            hideLoading();
          }
        });
      } else if (result.backgroundTask && activeE57Task === result.backgroundTask) {
        activeE57Task = null;
      }
      if (ext === 'e57' && result.e57Metadata) {
        if (result.e57Metadata.stations?.length) {
          const normalized = result.e57Metadata.stations.map((station) => ({
            ...station,
            ...(station.local ? { local: station.local.clone().sub(worldOffset || new THREE.Vector3()) } : {}),
          }));
          stations = mergeStations(stations, normalized);
          renderStations();
        }
        renderMeta({ ...result.meta, ...result.e57Metadata.meta });
      }
      const persisted = await persistPointCloudSession(file);
      showToastIfVisible(c, persisted ? 'Point cloud loaded' : 'Point cloud loaded for this tab', 'success');
    } catch (err) {
      console.error('[pointcloud-viewer] load failed', err);
      const message = viewerFileErrorMessage(err, { fileName: file?.name, format: 'point cloud' });
      statusEl.textContent = 'Point cloud failed to load';
      emptyEl.textContent = message;
      emptyEl.classList.remove('hidden');
      showToast(message, 'error');
    } finally {
      hideLoading();
    }
  }

  async function loadPointCloudFile(file, ext, onProgress = null) {
    if (ext === 'e57') {
      return loadE57PointCloudFile(file, onProgress);
    }
    if (ext === 'las' || ext === 'laz') {
      if (ext === 'laz') {
        throw new Error('LAZ needs a browser-side decompressor. LAS is supported in the streaming importer.');
      }
      return loadLasPointCloudFile(file, onProgress);
    }
    const libs = await loadLibs();
    const buf = await readFileAsArrayBuffer(file);
    if (ext === 'ply') {
      return { geometry: new libs.PLYLoader().parse(buf), meta: { format: 'PLY' } };
    }
    if (ext === 'pcd') {
      const parsed = new libs.PCDLoader().parse(buf, file.name);
      return { geometry: parsed.geometry || parsed, meta: { format: 'PCD' } };
    }
    if (ext === 'xyz' || ext === 'pts' || ext === 'txt') {
      return { geometry: parseTextPointCloud(buf, ext), meta: { format: ext.toUpperCase() } };
    }
    throw new Error(`Unsupported point cloud format: .${ext}`);
  }

  async function persistPointCloudSession(file) {
    if ((file.size || 0) > MAX_SESSION_PERSIST_BYTES) {
      await clearViewerFile('pointcloud');
      return false;
    }
    await saveViewerFile('pointcloud', file);
    return true;
  }

  async function loadE57PointCloudFile(file, onProgress = null) {
    const e57Metadata = await extractE57Metadata(file);
    const pointTotal = e57Metadata?.pointCount || 0;
    const tooManyPoints = pointTotal > E57_FULL_DECODE_MAX_POINTS;
    const tooLarge = (file.size || 0) > E57_FULL_DECODE_MAX_BYTES;
    if (tooManyPoints || tooLarge) {
      if (canUseClientOctree()) {
        onProgress?.({ message: 'Preparing E57 octree cache...', percent: 1 });
        const octree = await buildE57ClientOctree(file, e57Metadata, onProgress);
        return {
          octree,
          meta: {
            format: 'E57',
            ...(e57Metadata?.meta || {}),
            loadMode: octree.cached ? 'Cached streaming octree' : 'Streaming octree',
            sourcePoints: pointTotal ? pointTotal.toLocaleString('en-US') : '',
            cachedPoints: (octree.metadata?.storedPoints || octree.metadata?.totalPoints)
              ? (octree.metadata.storedPoints || octree.metadata.totalPoints).toLocaleString('en-US')
              : '',
            tiles: octree.metadata?.nodes?.length ? octree.metadata.nodes.length.toLocaleString('en-US') : '',
          },
          e57Metadata,
        };
      }
      if (!canUseE57Downsampler()) {
        const formattedPoints = pointTotal ? pointTotal.toLocaleString('en-US') : 'unknown number of';
        const reason = tooManyPoints
          ? `${formattedPoints} points`
          : `${formatFileSize(file.size || 0)} file size`;
        return {
          metadataOnly: true,
          pointCount: pointTotal,
          stations: e57Metadata?.stations || [],
          meta: {
            ...(e57Metadata?.meta || {}),
            format: 'E57',
            loadMode: 'Metadata only',
            decoderLimit: `${E57_FULL_DECODE_MAX_POINTS.toLocaleString('en-US')} points`,
          },
          notice: `This E57 has ${reason}. Large E57 downsampling needs Cross-Origin-Isolation headers so the browser can use the WASM decoder safely. Start the local site with ./serve.py or deploy with COOP/COEP headers enabled.`,
        };
      }
      onProgress?.('Loading E57 downsample...');
      activeE57Task?.cancel?.();
      const task = startE57DownsampleTask(file, e57Metadata, onProgress);
      activeE57Task = task;
      const sampled = await task.preview;
      return {
        geometry: geometryFromSampledE57(sampled),
        backgroundFinal: task.final,
        backgroundTask: task,
        meta: {
          format: 'E57',
          ...(e57Metadata?.meta || {}),
          loadMode: sampled.fast ? 'Fast downsample' : 'Downsampled',
          sourcePoints: sampled.total.toLocaleString('en-US'),
          sampledPoints: sampled.count.toLocaleString('en-US'),
          sampleStride: `1 / ${sampled.stride.toLocaleString('en-US')}`,
        },
        e57Metadata,
      };
    }

    return {
      geometry: await decodeE57Geometry(file),
      meta: { format: 'E57', ...(e57Metadata?.meta || {}) },
      e57Metadata,
    };
  }

  async function loadLasPointCloudFile(file, onProgress = null) {
    if (!canUseClientOctree()) {
      throw new Error('LAS streaming import needs OPFS and Cross-Origin-Isolation. Start the local site with ./serve.py or deploy with COOP/COEP headers.');
    }
    onProgress?.({ message: 'Preparing LAS octree cache...', percent: 1 });
    const octree = await buildClientOctree(file, 'las', null, onProgress);
    return {
      octree,
      meta: {
        format: 'LAS',
        loadMode: octree.cached ? 'Cached streaming octree' : 'Streaming octree',
        cachedPoints: (octree.metadata?.storedPoints || octree.metadata?.totalPoints)
          ? (octree.metadata.storedPoints || octree.metadata.totalPoints).toLocaleString('en-US')
          : '',
        tiles: octree.metadata?.nodes?.length ? octree.metadata.nodes.length.toLocaleString('en-US') : '',
      },
    };
  }

  function canUseE57Downsampler() {
    return typeof Worker !== 'undefined'
      && typeof SharedArrayBuffer !== 'undefined'
      && window.crossOriginIsolated === true;
  }

  function canUseClientOctree() {
    return typeof Worker !== 'undefined'
      && typeof SharedArrayBuffer !== 'undefined'
      && window.crossOriginIsolated === true
      && !!navigator.storage?.getDirectory;
  }

  async function buildE57ClientOctree(file, e57Metadata, onProgress) {
    activeOctreeTask?.cancel?.();
    const cacheKey = makePointCloudCacheKey(file, 'e57');
    const cached = await readOctreeCacheMetadata(cacheKey, file, 'e57');
    if (cached) {
      if (cached.hasSourceColors == null) cached.hasSourceColors = !!e57Metadata?.hasSourceColors;
      onProgress?.({ message: 'Point cloud octree cache ready', percent: 100 });
      return { cacheKey, cached: true, metadata: cached };
    }

    const scans = (e57Metadata?.scans || [])
      .map((scan, index) => ({ ...scan, index, points: Number(scan.points || 0) }))
      .filter((scan) => scan.points > 0);
    const total = scans.reduce((sum, scan) => sum + scan.points, 0);
    if (!scans.length || !total) throw new Error('No E57 scans available for octree import.');

    const workers = new Set();
    const cancelFns = new Set();
    let cancelled = false;
    activeOctreeTask = {
      cancel() {
        if (cancelled) return;
        cancelled = true;
        for (const worker of workers) worker.terminate();
        for (const fn of cancelFns) fn(new Error('Point cloud octree import cancelled.'));
        workers.clear();
        cancelFns.clear();
      },
    };
    const throwIfCancelled = () => {
      if (cancelled) throw new Error('Point cloud octree import cancelled.');
    };

    try {
      onProgress?.({ message: 'Sampling E57 bounds...', percent: 2 });
      const planBounds = await sampleE57PlanBounds(file, scans, total, workers, cancelFns, onProgress);
      throwIfCancelled();
      const grid = makeOctreeGrid(planBounds);
      const offset = {
        x: (planBounds.minX + planBounds.maxX) / 2,
        y: (planBounds.minY + planBounds.maxY) / 2,
        z: (planBounds.minZ + planBounds.maxZ) / 2,
      };
      const dir = await resetOctreeCacheDir(cacheKey);
      const allNodes = [];
      const rootParts = [];
      const exactBounds = makeMutableBounds();
      let storedPoints = 0;
      const importTarget = getE57OctreeImportTarget(total);
      const pointStride = 1;

      let prefixPoints = 0;
      let importPointTotal = 0;
      const plannedScans = scans.map((scan, order) => {
        const sourceOffset = prefixPoints;
        prefixPoints += scan.points;
        const importPoints = Math.max(1, Math.min(scan.points, Math.ceil((scan.points / total) * importTarget)));
        importPointTotal += importPoints;
        return {
          ...scan,
          order,
          sourceOffset,
          importPoints,
          rootQuota: Math.max(1, Math.ceil((scan.points / total) * OCTREE_ROOT_SAMPLE_TARGET)),
          samplePhase: 0,
        };
      });

      const progressByScan = new Map();
      const cachedByScan = new Map();
      const reportScanProgress = (scan, data) => {
        progressByScan.set(scan.index, Math.min(scan.importPoints || scan.points, Number(data.processed || 0)));
        cachedByScan.set(scan.index, Number(data.validPoints || 0));
        let globalProcessed = 0;
        let globalCached = 0;
        for (const value of progressByScan.values()) globalProcessed += value;
        for (const value of cachedByScan.values()) globalCached += value;
        const pct = 8 + Math.min(1, globalProcessed / importPointTotal) * 89;
        onProgress?.({
          message: `Building octree ${Math.floor((globalProcessed / importPointTotal) * 100)}% · ${globalCached.toLocaleString('en-US')} cached`,
          percent: pct,
        });
      };

      const results = await runE57ScanOctreeWorkers({
        file,
        scans: plannedScans,
        cacheKey,
        grid,
        offset,
        pointStride,
        workers,
        cancelFns,
        onScanProgress: reportScanProgress,
      });

      for (const result of results) {
        throwIfCancelled();
        storedPoints += Number(result.validPoints || 0);
        allNodes.push(...(result.nodes || []));
        rootParts.push(result.root);
        mergeBoundsArray(exactBounds, result.bounds);
      }

      onProgress?.({ message: 'Finalizing E57 octree cache...', percent: 98 });
      const root = await combineRootFiles(dir, rootParts);
      const metadata = {
        version: OCTREE_CACHE_VERSION,
        format: 'e57',
        importTarget,
        importedSourcePoints: importPointTotal,
        pointStride,
        source: {
          name: file.name || 'point-cloud.e57',
          size: file.size || 0,
          lastModified: file.lastModified || 0,
        },
        totalPoints: total,
        hasSourceColors: !!e57Metadata?.hasSourceColors,
        storedPoints,
        pointBytes: OCTREE_POINT_BYTES,
        offset: [offset.x, offset.y, offset.z],
        bounds: boundsToArray(exactBounds),
        grid,
        root: {
          id: 'root',
          file: 'root.bin',
          count: root.count,
          byteLength: root.byteLength,
          stride: Math.max(1, Math.ceil(total / Math.max(1, root.count))),
          bounds: boundsToArray(exactBounds),
        },
        nodes: allNodes,
      };
      await writeOctreeJson(dir, 'metadata.json', metadata);
      onProgress?.({ message: 'Point cloud octree ready', percent: 100 });
      return { cacheKey, cached: false, metadata };
    } finally {
      for (const worker of workers) worker.terminate();
      workers.clear();
      cancelFns.clear();
      if (activeOctreeTask?.cancel) activeOctreeTask = null;
    }
  }

  async function sampleE57PlanBounds(file, scans, total, workers, cancelFns, onProgress) {
    const bounds = makeMutableBounds();
    let acceptedTotal = 0;
    for (const scan of scans) {
      const quota = Math.max(1024, Math.min(scan.points, Math.ceil((scan.points / total) * OCTREE_PLAN_SAMPLE_TARGET)));
      const sample = await sampleE57ScanInWorker(file, scan.index, quota, workers, (progress) => {
        const accepted = acceptedTotal + (progress.accepted || 0);
        const pct = 2 + Math.min(1, accepted / OCTREE_PLAN_SAMPLE_TARGET) * 6;
        onProgress?.({
          message: `Sampling E57 bounds ${Math.floor(Math.min(99, (accepted / OCTREE_PLAN_SAMPLE_TARGET) * 100))}%`,
          percent: pct,
        });
      }, cancelFns);
      const positions = new Float32Array(sample.positions || new ArrayBuffer(0));
      for (let i = 0; i < positions.length; i += 3) {
        addToBounds(bounds, positions[i], positions[i + 1], positions[i + 2]);
      }
      acceptedTotal += sample.count || 0;
      onProgress?.({
        message: `Sampling E57 bounds · scan ${scan.index + 1} / ${scans.length}`,
        percent: 2 + Math.min(1, acceptedTotal / OCTREE_PLAN_SAMPLE_TARGET) * 6,
      });
    }
    if (!bounds.valid) throw new Error('Could not determine E57 point cloud bounds.');
    return bounds;
  }

  function getE57ScanWorkerConcurrency(scanCount) {
    const mobile = window.matchMedia?.('(max-width: 767px)').matches || window.innerWidth <= 767;
    const hardware = Math.max(1, Math.floor(Number(navigator.hardwareConcurrency) || 4));
    const maxWorkers = mobile ? 2 : OCTREE_E57_MAX_SCAN_WORKERS;
    return Math.max(1, Math.min(scanCount, maxWorkers, Math.max(1, hardware - 1)));
  }

  function runE57ScanOctreeWorkers({ file, scans, cacheKey, grid, offset, pointStride, workers, cancelFns, onScanProgress }) {
    const concurrency = getE57ScanWorkerConcurrency(scans.length);
    const results = new Array(scans.length);
    let next = 0;
    let running = 0;
    let failed = false;

    return new Promise((resolve, reject) => {
      const launch = () => {
        if (failed) return;
        if (next >= scans.length && running === 0) {
          resolve(results);
          return;
        }
        while (running < concurrency && next < scans.length) {
          const scan = scans[next];
          next += 1;
          running += 1;
          runE57ScanOctreeWorker({
            file,
            scan,
            cacheKey,
            grid,
            offset,
            pointStride,
            workers,
            cancelFns,
            onScanProgress,
          }).then((result) => {
            results[scan.order] = result;
            running -= 1;
            launch();
          }).catch((err) => {
            if (failed) return;
            failed = true;
            activeOctreeTask?.cancel?.();
            reject(err);
          });
        }
      };
      launch();
    });
  }

  function runE57ScanOctreeWorker({ file, scan, cacheKey, grid, offset, pointStride, workers, cancelFns, onScanProgress }) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./pointcloud-e57-octree-scan-worker.js', import.meta.url), { type: 'module' });
      let finished = false;
      workers.add(worker);
      const cancel = (err) => finish(reject, err);
      cancelFns.add(cancel);
      const finish = (fn, value) => {
        if (finished) return;
        finished = true;
        cancelFns.delete(cancel);
        workers.delete(worker);
        worker.terminate();
        fn(value);
      };
      worker.onmessage = (event) => {
        const data = event.data || {};
        if (data.type === 'progress') {
          onScanProgress?.(scan, data);
          return;
        }
        if (data.type === 'done') {
          onScanProgress?.(scan, data);
          finish(resolve, data);
          return;
        }
        if (data.type === 'error') {
          finish(reject, new Error(data.message || `Failed to build E57 scan ${scan.index + 1}.`));
        }
      };
      worker.onerror = (event) => {
        finish(reject, new Error(event.message || `Failed to start E57 scan worker ${scan.index + 1}.`));
      };
      worker.postMessage({
        type: 'build-scan',
        file,
        scanIndex: scan.index,
        sourceCount: scan.points,
        sourceLimit: scan.importPoints,
        cacheKey,
        grid,
        offset,
        rootSampleTarget: scan.rootQuota,
        pointStride,
        samplePhase: scan.samplePhase,
        chunkSize: E57_DOWNSAMPLE_CHUNK_SIZE,
      });
    });
  }

  function buildClientOctree(file, format, sourceMetadata, onProgress) {
    activeOctreeTask?.cancel?.();
    const worker = new Worker(new URL('./pointcloud-octree-worker.js?v=20260806a', import.meta.url), { type: 'module' });
    let settled = false;
    const cacheKey = makePointCloudCacheKey(file, format);
    let cancelReject = null;

    const promise = new Promise((resolve, reject) => {
      cancelReject = reject;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        worker.terminate();
        activeOctreeTask = null;
        reject(err);
      };
      worker.onmessage = (event) => {
        const data = event.data || {};
        if (data.type === 'progress') {
          onProgress?.({
            message: data.message || 'Building point cloud octree...',
            percent: Number.isFinite(data.percent) ? data.percent : null,
          });
          return;
        }
        if (data.type === 'done') {
          if (settled) return;
          settled = true;
          worker.terminate();
          activeOctreeTask = null;
          resolve({
            cacheKey: data.cacheKey || cacheKey,
            cached: !!data.cached,
            metadata: data.metadata,
          });
          return;
        }
        if (data.type === 'error') {
          fail(new Error(data.message || 'Failed to build point cloud octree.'));
        }
      };
      worker.onerror = (event) => {
        fail(new Error(event.message || 'Failed to start point cloud octree worker.'));
      };
      worker.postMessage({
        type: 'build',
        file,
        format,
        cacheKey,
        source: sourceMetadata ? {
          pointCount: sourceMetadata.pointCount || 0,
          scans: sourceMetadata.scans || [],
          fields: sourceMetadata.fields || [],
          hasSourceColors: !!sourceMetadata.hasSourceColors,
        } : null,
        rootSampleTarget: OCTREE_ROOT_SAMPLE_TARGET,
        chunkSize: E57_DOWNSAMPLE_CHUNK_SIZE,
      });
    });

    activeOctreeTask = {
      cancel() {
        if (settled) return;
        settled = true;
        worker.terminate();
        cancelReject?.(new Error('Point cloud octree import cancelled.'));
      },
    };
    return promise;
  }

  function makePointCloudCacheKey(file, format) {
    const raw = [
      'oo',
      'pcv2',
      format || 'pointcloud',
      file.name || 'unnamed',
      file.size || 0,
      file.lastModified || 0,
    ].join(':');
    let hash = 2166136261;
    for (let i = 0; i < raw.length; i += 1) {
      hash ^= raw.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const slug = String(file.name || 'pointcloud')
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'pointcloud';
    return `${slug}-${(hash >>> 0).toString(16)}`;
  }

  async function readOctreeCacheMetadata(cacheKey, file, format) {
    try {
      const dir = await getOctreeDirectory(cacheKey);
      const handle = await dir.getFileHandle('metadata.json');
      const metadata = JSON.parse(await (await handle.getFile()).text());
      if (metadata?.version !== OCTREE_CACHE_VERSION) return null;
      if (metadata?.format !== format) return null;
      if (metadata?.source?.size !== (file.size || 0)) return null;
      if (metadata?.source?.lastModified !== (file.lastModified || 0)) return null;
      await dir.getFileHandle(metadata.root?.file || 'root.bin');
      return metadata;
    } catch {
      return null;
    }
  }

  async function resetOctreeCacheDir(cacheKey) {
    const root = await navigator.storage.getDirectory();
    const base = await root.getDirectoryHandle('oo-pointcloud-v1', { create: true });
    try {
      await base.removeEntry(cacheKey, { recursive: true });
    } catch {
      /* Missing cache is fine. */
    }
    const dir = await base.getDirectoryHandle(cacheKey, { create: true });
    await dir.getDirectoryHandle('nodes', { create: true });
    await dir.getDirectoryHandle('roots', { create: true });
    return dir;
  }

  async function combineRootFiles(cacheDir, rootParts) {
    const rootsDir = await cacheDir.getDirectoryHandle('roots');
    const chunks = [];
    let byteLength = 0;
    let count = 0;
    for (const part of rootParts.filter(Boolean)) {
      const handle = await rootsDir.getFileHandle(part.file);
      const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
      chunks.push(bytes);
      byteLength += bytes.byteLength;
      count += Number(part.count || Math.floor(bytes.byteLength / OCTREE_POINT_BYTES));
    }
    const combined = new Uint8Array(byteLength);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    await writeOctreeBytes(cacheDir, 'root.bin', combined);
    return { count, byteLength };
  }

  async function writeOctreeJson(dir, name, value) {
    await writeOctreeBytes(dir, name, new TextEncoder().encode(JSON.stringify(value)));
  }

  async function writeOctreeBytes(dir, name, bytes) {
    const handle = await dir.getFileHandle(name, { create: true });
    if (typeof handle.createSyncAccessHandle === 'function') {
      const access = await handle.createSyncAccessHandle();
      try {
        access.truncate(0);
        access.write(bytes, { at: 0 });
        access.flush();
      } finally {
        access.close();
      }
      return;
    }
    const writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
  }

  function makeMutableBounds() {
    return {
      minX: Infinity,
      minY: Infinity,
      minZ: Infinity,
      maxX: -Infinity,
      maxY: -Infinity,
      maxZ: -Infinity,
      valid: false,
    };
  }

  function addToBounds(bounds, x, y, z) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    bounds.minX = Math.min(bounds.minX, x);
    bounds.minY = Math.min(bounds.minY, y);
    bounds.minZ = Math.min(bounds.minZ, z);
    bounds.maxX = Math.max(bounds.maxX, x);
    bounds.maxY = Math.max(bounds.maxY, y);
    bounds.maxZ = Math.max(bounds.maxZ, z);
    bounds.valid = true;
  }

  function mergeBoundsArray(bounds, arr) {
    if (!arr || arr.length < 6) return;
    addToBounds(bounds, Number(arr[0]), Number(arr[1]), Number(arr[2]));
    addToBounds(bounds, Number(arr[3]), Number(arr[4]), Number(arr[5]));
  }

  function boundsToArray(bounds) {
    return [bounds.minX, bounds.minY, bounds.minZ, bounds.maxX, bounds.maxY, bounds.maxZ];
  }

  function makeOctreeGrid(bounds) {
    const spanX = Math.max(1e-9, bounds.maxX - bounds.minX);
    const spanY = Math.max(1e-9, bounds.maxY - bounds.minY);
    const spanZ = Math.max(1e-9, bounds.maxZ - bounds.minZ);
    const span = Math.max(spanX, spanY, spanZ, 1);
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    const cz = (bounds.minZ + bounds.maxZ) / 2;
    const padded = span * 1.08;
    return {
      axis: OCTREE_GRID_AXIS,
      cellSize: padded / OCTREE_GRID_AXIS,
      origin: {
        x: cx - padded / 2,
        y: cy - padded / 2,
        z: cz - padded / 2,
      },
    };
  }

  function getE57DownsampleTarget() {
    const mobile = window.matchMedia?.('(max-width: 767px)').matches || window.innerWidth <= 767;
    return mobile ? E57_DOWNSAMPLE_POINTS_MOBILE : E57_DOWNSAMPLE_POINTS_DESKTOP;
  }

  function getE57OctreeImportTarget(total) {
    const mobile = window.matchMedia?.('(max-width: 767px)').matches || window.innerWidth <= 767;
    const target = mobile ? OCTREE_IMPORT_TARGET_POINTS_MOBILE : OCTREE_IMPORT_TARGET_POINTS_DESKTOP;
    return Math.max(1, Math.min(Number(total) || target, target));
  }

  function startE57DownsampleTask(file, e57Metadata, onProgress) {
    if (e57Metadata?.scans?.length) {
      return startFastE57ScanSampleTask(file, e57Metadata, onProgress);
    }

    const worker = new Worker(new URL('./pointcloud-e57-worker.js', import.meta.url), { type: 'module' });
    const targetPoints = getE57DownsampleTarget();
    let cancelled = false;
    let previewResolved = false;
    let resolvePreview;
    let rejectPreview;
    let resolveFinal;
    let rejectFinal;

    const preview = new Promise((resolve, reject) => {
      resolvePreview = resolve;
      rejectPreview = reject;
    });
    const final = new Promise((resolve, reject) => {
      resolveFinal = resolve;
      rejectFinal = reject;
    });
    final.catch(() => {});

    const normalizeSample = (data) => ({
      positions: data.positions,
      colors: data.colors,
      count: Number(data.count || 0),
      total: Number(data.total || e57Metadata?.pointCount || 0),
      stride: Number(data.stride || 1),
      scanCount: Number(data.scanCount || 0),
      fast: !!data.fast,
      targetPoints,
    });

    const fail = (err) => {
      if (cancelled) return;
      cancelled = true;
      worker.terminate();
      if (!previewResolved) rejectPreview(err);
      rejectFinal(err);
    };

    worker.onmessage = (event) => {
      const data = event.data || {};
      if (cancelled) return;
      if (data.type === 'progress') {
        const total = data.total || e57Metadata?.pointCount || 0;
        const processed = data.processed || 0;
        const accepted = data.accepted || 0;
        const pct = total ? Math.min(99, Math.floor((processed / total) * 100)) : 0;
        onProgress?.(`Downsampling E57 ${pct}% · ${accepted.toLocaleString('en-US')} points`);
        return;
      }
      if (data.type === 'fast-progress') {
        const accepted = data.accepted || 0;
        const target = data.target || targetPoints;
        const pct = target ? Math.min(99, Math.floor((accepted / target) * 100)) : 0;
        onProgress?.(`Fast E57 downsample ${pct}% · ${accepted.toLocaleString('en-US')} points`);
        return;
      }
      if (data.type === 'preview') {
        const sample = normalizeSample(data);
        previewResolved = true;
        resolvePreview(sample);
        onProgress?.(`E57 preview ready · refining ${sample.count.toLocaleString('en-US')} points`);
        return;
      }
      if (data.type === 'done') {
        const sample = normalizeSample(data);
        if (!previewResolved) {
          previewResolved = true;
          resolvePreview(sample);
        }
        cancelled = true;
        worker.terminate();
        resolveFinal(sample);
        return;
      }
      if (data.type === 'error') {
        fail(new Error(data.message || 'Failed to downsample E57.'));
      }
    };
    worker.onerror = (event) => {
      fail(new Error(event.message || 'Failed to start E57 downsampler.'));
    };
    worker.postMessage({
      type: 'downsample',
      file,
      targetPoints,
      chunkSize: E57_DOWNSAMPLE_CHUNK_SIZE,
      preciseScanLimit: E57_PRECISE_DOWNSAMPLE_MAX_POINTS,
    });

    return {
      preview,
      final,
      cancel() {
        if (cancelled) return;
        cancelled = true;
        worker.terminate();
        const err = new Error('E57 downsample cancelled.');
        if (!previewResolved) rejectPreview(err);
        rejectFinal(err);
      },
    };
  }

  function startFastE57ScanSampleTask(file, e57Metadata, onProgress) {
    const targetPoints = getE57DownsampleTarget();
    const total = Number(e57Metadata?.pointCount || 0);
    const scans = (e57Metadata?.scans || [])
      .map((scan, index) => ({ ...scan, index, points: Number(scan.points || 0) }))
      .filter((scan) => scan.points > 0);
    const workers = new Set();
    let cancelled = false;

    const runPass = async (passTarget, label) => {
      if (!scans.length || !total) throw new Error('No E57 scans available for downsampling.');
      const samples = [];
      let acceptedTotal = 0;
      for (const scan of scans) {
        if (cancelled) throw new Error('E57 downsample cancelled.');
        const quota = Math.max(1, Math.ceil((scan.points / total) * passTarget));
        const sample = await sampleE57ScanInWorker(file, scan.index, quota, workers, (progress) => {
          const current = acceptedTotal + (progress.accepted || 0);
          const pct = passTarget ? Math.min(99, Math.floor((current / passTarget) * 100)) : 0;
          onProgress?.(`${label} ${pct}% · ${current.toLocaleString('en-US')} points`);
        });
        samples.push(sample);
        acceptedTotal += sample.count;
        const pct = passTarget ? Math.min(99, Math.floor((acceptedTotal / passTarget) * 100)) : 0;
        onProgress?.(`${label} ${pct}% · ${acceptedTotal.toLocaleString('en-US')} points`);
      }
      return combineE57ScanSamples(samples, total, scans.length);
    };

    const preview = runPass(targetPoints, 'Loading E57 downsample');

    return {
      preview,
      final: null,
      cancel() {
        if (cancelled) return;
        cancelled = true;
        for (const worker of workers) worker.terminate();
        workers.clear();
      },
    };
  }

  function sampleE57ScanInWorker(file, scanIndex, targetPoints, workers, onProgress, cancelFns = null) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./pointcloud-e57-worker.js', import.meta.url), { type: 'module' });
      let finished = false;
      workers.add(worker);
      const cancel = (err) => finish(reject, err);
      cancelFns?.add(cancel);
      const finish = (fn, value) => {
        if (finished) return;
        finished = true;
        cancelFns?.delete(cancel);
        workers.delete(worker);
        worker.terminate();
        fn(value);
      };
      worker.onmessage = (event) => {
        const data = event.data || {};
        if (data.type === 'scan-progress') {
          onProgress?.(data);
          return;
        }
        if (data.type === 'scan-done') {
          finish(resolve, {
            scanIndex: Number(data.scanIndex || scanIndex),
            positions: data.positions,
            colors: data.colors,
            count: Number(data.count || 0),
            sourceCount: Number(data.sourceCount || 0),
          });
          return;
        }
        if (data.type === 'error') {
          finish(reject, new Error(data.message || `Failed to sample E57 scan ${scanIndex + 1}.`));
        }
      };
      worker.onerror = (event) => {
        finish(reject, new Error(event.message || `Failed to start E57 scan worker ${scanIndex + 1}.`));
      };
      worker.postMessage({
        type: 'sample-scan',
        file,
        scanIndex,
        targetPoints,
        chunkSize: E57_DOWNSAMPLE_CHUNK_SIZE,
      });
    });
  }

  function combineE57ScanSamples(samples, total, scanCount) {
    const count = samples.reduce((sum, sample) => sum + (sample.count || 0), 0);
    if (!count) throw new Error('E57 downsample produced no points.');
    const positions = new Float32Array(count * 3);
    const hasColors = samples.some((sample) => !!sample.colors);
    const colors = hasColors ? new Float32Array(count * 3) : null;
    let offset = 0;
    for (const sample of samples) {
      const samplePositions = new Float32Array(sample.positions || new ArrayBuffer(0));
      positions.set(samplePositions, offset);
      if (colors && sample.colors) {
        colors.set(new Float32Array(sample.colors), offset);
      }
      offset += samplePositions.length;
    }
    return {
      positions: positions.buffer,
      colors: colors?.buffer || null,
      count,
      total,
      stride: Math.max(1, Math.ceil(total / count)),
      scanCount,
      fast: true,
    };
  }

  function geometryFromSampledE57(sampled) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(sampled.positions), 3));
    if (sampled.colors) {
      geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(sampled.colors), 3));
    }
    geometry.userData = {
      sourceCount: sampled.total,
      renderedCount: sampled.count,
      sampledStride: sampled.stride,
      downsampled: true,
    };
    return geometry;
  }

  function applyMetadataOnly(meta, notice, decodedPointCount = 0) {
    pointCount = Number(decodedPointCount) || 0;
    statusEl.textContent = 'E57 metadata loaded';
    emptyEl.textContent = notice;
    emptyEl.classList.remove('hidden');
    renderMeta(meta);
    renderMeasurements();
  }

  function applyGeometry(geometry, meta) {
    if (!geometry.attributes?.position) throw new Error('Geometry has no position attribute');
    activeRenderMode = 'full';
    disposeOctreeCloud();
    if (points) {
      scene.remove(points);
      points.geometry?.dispose?.();
      points.material?.dispose?.();
      points = null;
    }
    disposeDisplayGeometries();
    sourceCloud = createSourceCloud(geometry);
    geometry.dispose?.();

    worldOffset = sourceCloud.offset.clone();
    localBox = sourceCloud.box.clone();
    pointCount = sourceCloud.count;
    resetViewingBox(false);
    syncDefaultPointColorMode();

    pointMaterial = new THREE.PointsMaterial({
      size: Number(pointSizeInput.value) || DEFAULT_POINT_SIZE,
      vertexColors: true,
      color: 0xffffff,
      sizeAttenuation: true,
    });
    syncPointColorMode();
    updatePointMaterialClipping();
    points = new THREE.Points(new THREE.BufferGeometry(), pointMaterial);
    scene.add(points);
    applyRenderGeometry('full');

    renderStations();
    renderMeasurements();
    renderMeta({
      ...meta,
      points: pointCount.toLocaleString('en-US'),
      rendered: points.geometry?.userData?.renderedCount?.toLocaleString?.('en-US') || '',
      pickedSample: `${samplePoints.length.toLocaleString('en-US')} points`,
      offset: formatVector(worldOffset),
    });
    fitToCloud();
    updatePointStatus();
  }

  async function applyOctree(octree, meta) {
    const metadata = octree?.metadata;
    if (!metadata?.nodes || !metadata?.root) throw new Error('Point cloud octree metadata is missing.');
    activeRenderMode = 'full';
    if (points) {
      scene.remove(points);
      points.geometry?.dispose?.();
      points.material?.dispose?.();
      points = null;
    }
    disposeDisplayGeometries();
    disposeOctreeCloud();
    sourceCloud = null;

    worldOffset = vectorFromArray(metadata.offset || [0, 0, 0]);
    localBox = new THREE.Box3(
      vectorFromArray(metadata.bounds?.slice?.(0, 3) || [-1, -1, -1]),
      vectorFromArray(metadata.bounds?.slice?.(3, 6) || [1, 1, 1]),
    );
    pointCount = Number(metadata.totalPoints || 0);
    resetViewingBox(false);

    pointMaterial = new THREE.PointsMaterial({
      size: Number(pointSizeInput.value) || DEFAULT_POINT_SIZE,
      vertexColors: true,
      color: 0xffffff,
      sizeAttenuation: true,
    });
    syncPointColorMode();
    updatePointMaterialClipping();

    const group = new THREE.Group();
    group.name = 'pcv-octree';
    scene.add(group);
    const rootDir = await getOctreeDirectory(octree.cacheKey);
    const nodes = metadata.nodes.map((node) => {
      const box = new THREE.Box3(
        vectorFromArray(node.bounds?.slice?.(0, 3) || [0, 0, 0]),
        vectorFromArray(node.bounds?.slice?.(3, 6) || [0, 0, 0]),
      );
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      return {
        ...node,
        count: Number(node.count || 0),
        box,
        center,
        radius: Math.max(1e-9, size.length() / 2),
      };
    }).filter((node) => node.count > 0);

    octreeCloud = {
      cacheKey: octree.cacheKey,
      metadata,
      rootDir,
      nodesDir: await rootDir.getDirectoryHandle('nodes'),
      group,
      nodes,
      loaded: new Map(),
      loading: new Map(),
      loadVersion: 0,
      lastStreamUpdate: 0,
      interacting: false,
      pruneWhenIdle: false,
      evictionRequested: false,
      renderedCount: 0,
      rootRenderedCount: 0,
      clipVersion,
      hasSourceColors: !!metadata.hasSourceColors,
    };
    syncDefaultPointColorMode();
    syncPointColorMode();

    const rootGeometry = await loadOctreeGeometry(metadata.root, true);
    points = new THREE.Points(rootGeometry, pointMaterial);
    points.name = 'pcv-octree-root';
    points.renderOrder = 0;
    group.add(points);
    octreeCloud.rootObject = points;
    octreeCloud.rootRenderedCount = rootGeometry.userData.renderedCount || 0;
    rebuildOctreeSamplePoints();

    renderStations();
    renderMeasurements();
    renderMeta({
      ...meta,
      points: pointCount.toLocaleString('en-US'),
      rendered: octreeCloud.rootRenderedCount.toLocaleString('en-US'),
      tiles: nodes.length.toLocaleString('en-US'),
      cache: octree.cached ? 'OPFS cache hit' : 'OPFS cache built',
      pickedSample: `${samplePoints.length.toLocaleString('en-US')} points`,
      offset: formatVector(worldOffset),
    });
    fitToCloud();
    updatePointStatus(true);
  }

  function vectorFromArray(values) {
    return new THREE.Vector3(
      Number(values?.[0]) || 0,
      Number(values?.[1]) || 0,
      Number(values?.[2]) || 0,
    );
  }

  async function getOctreeDirectory(cacheKey) {
    const root = await navigator.storage.getDirectory();
    const base = await root.getDirectoryHandle('oo-pointcloud-v1');
    return base.getDirectoryHandle(cacheKey);
  }

  async function loadOctreeGeometry(node, isRoot = false) {
    if (!octreeCloud) throw new Error('No point cloud octree is active.');
    const dir = isRoot ? octreeCloud.rootDir : octreeCloud.nodesDir;
    const buffer = node.segments?.length
      ? await readOctreeNodeSegments(dir, node.segments, Number(node.byteLength || 0))
      : await readOctreeNodeFile(dir, node.file);
    return applyPointColorModeToGeometry(geometryFromOctreeBuffer(buffer, Number(node.count || 0)));
  }

  async function readOctreeNodeFile(dir, fileName) {
    const fileHandle = await dir.getFileHandle(fileName);
    return (await fileHandle.getFile()).arrayBuffer();
  }

  async function readOctreeNodeSegments(dir, segments, byteLength = 0) {
    const normalized = segments
      .map((segment) => ({
        file: segment.file,
        offset: Number(segment.offset || 0),
        byteLength: Number(segment.byteLength || 0),
      }))
      .filter((segment) => segment.file && segment.byteLength > 0);
    const total = byteLength || normalized.reduce((sum, segment) => sum + segment.byteLength, 0);
    const out = new Uint8Array(total);
    let write = 0;
    const fileCache = new Map();
    for (const segment of normalized) {
      let file = fileCache.get(segment.file);
      if (!file) {
        const handle = await dir.getFileHandle(segment.file);
        file = await handle.getFile();
        fileCache.set(segment.file, file);
      }
      const bytes = new Uint8Array(await file.slice(segment.offset, segment.offset + segment.byteLength).arrayBuffer());
      out.set(bytes, write);
      write += bytes.byteLength;
    }
    return write === out.byteLength ? out.buffer : out.slice(0, write).buffer;
  }

  function geometryFromOctreeBuffer(buffer, expectedCount) {
    const available = Math.floor(buffer.byteLength / OCTREE_POINT_BYTES);
    const capacity = Math.max(0, Math.min(Number(expectedCount) || available, available));
    const positions = new Float32Array(capacity * 3);
    const colors = new Float32Array(capacity * 3);
    const view = new DataView(buffer);
    let write = 0;

    for (let i = 0; i < capacity; i += 1) {
      const base = i * OCTREE_POINT_BYTES;
      const x = view.getFloat32(base, true);
      const y = view.getFloat32(base + 4, true);
      const z = view.getFloat32(base + 8, true);
      positions[write] = x;
      positions[write + 1] = y;
      positions[write + 2] = z;
      colors[write] = view.getUint8(base + 12) / 255;
      colors[write + 1] = view.getUint8(base + 13) / 255;
      colors[write + 2] = view.getUint8(base + 14) / 255;
      write += 3;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(write === positions.length ? positions : positions.slice(0, write), 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(write === colors.length ? colors : colors.slice(0, write), 3));
    geometry.computeBoundingBox();
    geometry.userData = {
      renderedCount: write / 3,
      sourceCount: capacity,
      clipped: false,
    };
    return geometry;
  }

  function syncPointColorMode() {
    if (!pointMaterial) return;
    const mode = pointColorMode || 'source';
    pointMaterial.vertexColors = mode !== 'solid' && hasRenderablePointColors(mode);
    pointMaterial.color.set(mode === 'solid' ? solidPointColor : 0xffffff);
    pointMaterial.needsUpdate = true;
    updatePointColorControls();
  }

  function syncDefaultPointColorMode(force = false) {
    updateSourceColorAvailability();
    const preferred = sourceColorAvailable ? 'source' : 'height';
    if (force || !colorModeUserSet || (pointColorMode === 'source' && !sourceColorAvailable)) {
      pointColorMode = preferred;
    }
    updatePointColorControls();
  }

  function updateSourceColorAvailability() {
    if (sourceCloud) {
      sourceColorAvailable = !!sourceCloud.colors;
      return sourceColorAvailable;
    }
    if (octreeCloud) {
      sourceColorAvailable = !!octreeCloud.hasSourceColors;
      return sourceColorAvailable;
    }
    sourceColorAvailable = false;
    return false;
  }

  function updatePointColorControls() {
    if (colorModeSelect) {
      const sourceOption = colorModeSelect.querySelector('option[value="source"]');
      if (sourceOption) {
        sourceOption.disabled = !sourceColorAvailable;
        sourceOption.textContent = sourceColorAvailable ? 'RGB' : 'RGB unavailable';
      }
      if (colorModeSelect.value !== pointColorMode) colorModeSelect.value = pointColorMode;
    }
    if (solidColorInput) solidColorInput.disabled = pointColorMode !== 'solid';
  }

  function hasRenderablePointColors(mode = pointColorMode) {
    if (mode === 'height') return true;
    if (sourceCloud) return !!sourceCloud.colors;
    if (octreeCloud) return !!octreeCloud.hasSourceColors;
    return false;
  }

  function applyPointColorMode() {
    syncPointColorMode();
    if (sourceCloud) {
      activeGeometryKey = '';
      disposeDisplayGeometries();
      applyRenderGeometry(activeRenderMode);
      return;
    }
    if (octreeCloud) {
      if (octreeCloud.rootObject?.geometry) applyPointColorModeToGeometry(octreeCloud.rootObject.geometry);
      for (const item of octreeCloud.loaded.values()) {
        if (item.object?.geometry) applyPointColorModeToGeometry(item.object.geometry);
      }
    }
  }

  function applyPointColorModeToGeometry(geometry) {
    if (!geometry?.attributes?.position) return geometry;
    if (pointColorMode === 'height') {
      preserveOriginalGeometryColors(geometry);
      geometry.setAttribute('color', makeHeightColorAttribute(geometry.attributes.position));
      geometry.attributes.color.needsUpdate = true;
    } else if (pointColorMode === 'source') {
      restoreOriginalGeometryColors(geometry);
    }
    return geometry;
  }

  function preserveOriginalGeometryColors(geometry) {
    if (geometry.userData?.originalColors || !geometry.attributes?.color?.array) return;
    geometry.userData.originalColors = geometry.attributes.color.array.slice(0);
  }

  function restoreOriginalGeometryColors(geometry) {
    const original = geometry.userData?.originalColors;
    if (original) {
      geometry.setAttribute('color', new THREE.BufferAttribute(original, 3));
      geometry.attributes.color.needsUpdate = true;
      return;
    }
    if (!geometry.attributes?.color && !sourceCloud?.colors) {
      const count = geometry.attributes.position.count;
      const colors = new Float32Array(count * 3);
      colors.fill(0.95);
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }
  }

  function makeHeightColorAttribute(position) {
    const count = position.count;
    const colors = new Float32Array(count * 3);
    const minZ = localBox?.min?.z ?? 0;
    const maxZ = localBox?.max?.z ?? 1;
    const span = Math.max(1e-9, maxZ - minZ);
    for (let i = 0; i < count; i += 1) {
      const t = clamp((position.getZ(i) - minZ) / span, 0, 1);
      const c = heightRamp(t);
      const j = i * 3;
      colors[j] = c[0];
      colors[j + 1] = c[1];
      colors[j + 2] = c[2];
    }
    return new THREE.BufferAttribute(colors, 3);
  }

  function heightRamp(t) {
    const stops = [
      [0.04, 0.13, 0.88],
      [0.00, 0.76, 0.90],
      [0.20, 0.82, 0.28],
      [1.00, 0.82, 0.12],
      [0.95, 0.12, 0.08],
    ];
    const scaled = clamp(t, 0, 1) * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(scaled));
    const f = scaled - i;
    const a = stops[i];
    const b = stops[i + 1];
    return [
      a[0] + (b[0] - a[0]) * f,
      a[1] + (b[1] - a[1]) * f,
      a[2] + (b[2] - a[2]) * f,
    ];
  }

  function updateOctreeStreaming(force = false) {
    if (!octreeCloud || !camera || !THREE) return;
    if (!force && octreeCloud.interacting) return;
    const now = performance.now();
    if (!force && now - octreeCloud.lastStreamUpdate < OCTREE_STREAM_THROTTLE_MS) return;
    octreeCloud.lastStreamUpdate = now;
    if (octreeCloud.clipVersion !== clipVersion) octreeCloud.clipVersion = clipVersion;

    const visible = selectOctreeNodes({ prefetch: false });
    const prefetch = selectOctreeNodes({ prefetch: true });
    const wanted = mergeNodeLists(visible, prefetch);
    const loadLimit = getOctreeLoadLimit();

    let loadCount = 0;
    let missingCount = 0;
    for (const node of wanted) {
      if (octreeCloud.loaded.has(node.id) || octreeCloud.loading.has(node.id)) continue;
      missingCount += 1;
      if (loadCount >= loadLimit) continue;
      loadCount += 1;
      void loadOctreeNode(node);
    }

    if (missingCount || octreeCloud.loading.size) {
      octreeCloud.pruneWhenIdle ||= octreeCloud.evictionRequested;
    } else if (octreeCloud.evictionRequested) {
      pruneOctreeLoaded(getOctreeRetentionIds(visible, prefetch));
      octreeCloud.pruneWhenIdle = false;
      octreeCloud.evictionRequested = false;
    }
    updatePointStatus();
  }

  function selectOctreeNodes({ prefetch = false } = {}) {
    if (!octreeCloud || !camera) return [];
    const frustum = getCameraFrustum();
    const budget = getRenderBudget(activeRenderMode) * (prefetch ? 2.15 : 1);
    const maxNodes = isCompactViewport()
      ? (prefetch ? 420 : 240)
      : (prefetch ? 1500 : 900);
    const clipAabb = viewingBox.enabled ? getViewingBoxAabb() : null;
    const candidates = [];

    for (const node of octreeCloud.nodes) {
      if (!prefetch && frustum && !frustum.intersectsBox(node.box)) continue;
      if (clipAabb && !clipAabb.intersectsBox(node.box)) continue;
      const screenWeight = camera.screenWeightForRadius(node.radius, node.center);
      const focusWeight = 1 / Math.max(1e-9, node.center.distanceToSquared(camera.target));
      const loadedBoost = octreeCloud.loaded.has(node.id) ? 0.25 : 0;
      candidates.push({ node, score: screenWeight * (prefetch ? 2.5 : 4) + focusWeight + loadedBoost });
    }

    candidates.sort((a, b) => b.score - a.score);
    const selected = [];
    let selectedPoints = 0;
    for (const item of candidates) {
      if (selected.length >= maxNodes) break;
      if (selectedPoints > budget && selected.length > 12) break;
      selected.push(item.node);
      selectedPoints += item.node.count;
    }
    return selected;
  }

  function mergeNodeLists(primary, secondary) {
    const out = [];
    const seen = new Set();
    for (const list of [primary, secondary]) {
      for (const node of list || []) {
        if (!node || seen.has(node.id)) continue;
        seen.add(node.id);
        out.push(node);
      }
    }
    return out;
  }

  function getOctreeLoadLimit() {
    const mobile = isCompactViewport();
    const target = mobile ? PERF_TARGET_FRAME_MS_MOBILE : PERF_TARGET_FRAME_MS_DESKTOP;
    const avg = perfState.avgFrameMs || target;
    const base = mobile ? 10 : OCTREE_MAX_LOADS_PER_TICK;
    const max = mobile ? 16 : 36;
    if (avg > target * 1.45) return Math.max(3, Math.floor(base * 0.45));
    if (avg > target * 1.18) return Math.max(4, Math.floor(base * 0.7));
    if (avg < target * 0.82) return max;
    return base;
  }

  function getCameraFrustum() {
    if (!camera?.camera) return null;
    camera.camera.updateMatrixWorld(true);
    const matrix = new THREE.Matrix4().multiplyMatrices(
      camera.camera.projectionMatrix,
      camera.camera.matrixWorldInverse,
    );
    return new THREE.Frustum().setFromProjectionMatrix(matrix);
  }

  function getViewingBoxAabb() {
    if (!viewingBox.enabled || !ensureViewingBoxState()) return null;
    return new THREE.Box3().setFromPoints(getViewingBoxCorners());
  }

  async function loadOctreeNode(node) {
    if (!octreeCloud || octreeCloud.loading.has(node.id)) return;
    const cloud = octreeCloud;
    const loadVersion = cloud.loadVersion || 0;
    cloud.loading.set(node.id, loadVersion);
    try {
      const geometry = await loadOctreeGeometry(node, false);
      if (!octreeCloud
        || octreeCloud !== cloud
        || cloud.loadVersion !== loadVersion) {
        geometry.dispose?.();
        return;
      }
      const object = new THREE.Points(geometry, pointMaterial);
      object.name = `pcv-octree-${node.id}`;
      object.frustumCulled = true;
      octreeCloud.group.add(object);
      octreeCloud.loaded.set(node.id, { node, object });
      recalcOctreeRenderedCount();
      rebuildOctreeSamplePoints();
    } catch (err) {
      console.warn('[pointcloud-viewer] failed to load octree node', node.id, err);
    } finally {
      if (cloud.loading.get(node.id) === loadVersion) cloud.loading.delete(node.id);
      if (octreeCloud && !octreeCloud.loading.size && octreeCloud.pruneWhenIdle && !octreeCloud.interacting) {
        // Let the streaming pass fill every newly wanted tile before it evicts
        // old ones. Removing first is what exposed holes during camera moves.
        octreeCloud.lastStreamUpdate = 0;
        updateOctreeStreaming(true);
      } else {
        updatePointStatus();
      }
    }
  }

  function getOctreeRetentionIds(visible, prefetch) {
    if (!octreeCloud) return new Set();
    return collectOctreeRetentionIds(
      [visible, prefetch],
      octreeCloud.loaded.entries(),
      isNodeInRetentionView,
    );
  }

  function isNodeInRetentionView(node) {
    if (!node?.box) return false;
    const clipAabb = viewingBox.enabled ? getViewingBoxAabb() : null;
    if (clipAabb && !clipAabb.intersectsBox(node.box)) return false;
    const frustum = getCameraFrustum();
    if (!frustum) return true;
    const padded = node.box.clone().expandByScalar(node.radius * OCTREE_RETENTION_FRUSTUM_MARGIN);
    return frustum.intersectsBox(padded);
  }

  function pruneOctreeLoaded(wantedIds) {
    if (!octreeCloud || !wantedIds) return;
    const loadedPoints = [...octreeCloud.loaded.values()]
      .reduce((sum, item) => sum + (Number(item.node?.count) || 0), 0);
    const pointLimit = getRenderBudget('full') * (isCompactViewport() ? 2.6 : 3.2);
    const nodeLimit = isCompactViewport() ? 560 : 2200;
    if (loadedPoints <= pointLimit && octreeCloud.loaded.size <= nodeLimit) {
      recalcOctreeRenderedCount();
      rebuildOctreeSamplePoints();
      return;
    }
    let changed = false;
    let remainingPoints = loadedPoints;
    const removable = [...octreeCloud.loaded.entries()]
      .filter(([id]) => !wantedIds.has(id))
      .sort((a, b) => (b[1].node?.count || 0) - (a[1].node?.count || 0));
    for (const [id, item] of removable) {
      if (remainingPoints <= pointLimit && octreeCloud.loaded.size <= nodeLimit) break;
      remainingPoints -= Number(item.node?.count) || 0;
      unloadOctreeNode(id, item);
      changed = true;
    }
    if (!changed && octreeCloud.loaded.size > nodeLimit) {
      for (const [id, item] of [...octreeCloud.loaded.entries()]) {
        if (wantedIds.has(id)) continue;
        if (octreeCloud.loaded.size <= nodeLimit) break;
        unloadOctreeNode(id, item);
        changed = true;
      }
    }
    if (changed) {
      recalcOctreeRenderedCount();
      rebuildOctreeSamplePoints();
    }
  }

  function unloadOctreeNode(id, item) {
    if (!octreeCloud || !item?.object) return;
    octreeCloud.group.remove(item.object);
    item.object.geometry?.dispose?.();
    octreeCloud.loaded.delete(id);
  }

  function recalcOctreeRenderedCount() {
    if (!octreeCloud) return;
    let rendered = octreeCloud.rootObject?.geometry?.userData?.renderedCount || 0;
    for (const item of octreeCloud.loaded.values()) {
      rendered += item.object?.geometry?.userData?.renderedCount || 0;
    }
    octreeCloud.renderedCount = rendered;
  }

  function rebuildOctreeSamplePoints() {
    if (!octreeCloud || !THREE) return;
    const objects = [];
    if (octreeCloud.rootObject?.visible !== false) objects.push(octreeCloud.rootObject);
    for (const item of octreeCloud.loaded.values()) objects.push(item.object);
    const total = objects.reduce((sum, object) => sum + (object?.geometry?.attributes?.position?.count || 0), 0);
    const stride = Math.max(1, Math.ceil(total / MAX_PICK_SAMPLE));
    const out = [];
    for (const object of objects) {
      const pos = object?.geometry?.attributes?.position;
      if (!pos) continue;
      for (let i = 0; i < pos.count; i += stride) {
        out.push(new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
      }
    }
    sampleStride = stride;
    samplePoints = out;
  }

  function reloadOctreeDisplay() {
    if (!octreeCloud) return;
    const cloud = octreeCloud;
    cloud.clipVersion = clipVersion;
    cloud.loadVersion = (cloud.loadVersion || 0) + 1;
    cloud.loading.clear();
    const loadVersion = cloud.loadVersion;
    if (cloud.rootObject) {
      const rootObject = cloud.rootObject;
      void loadOctreeGeometry(cloud.metadata.root, true).then((geometry) => {
        if (!octreeCloud || octreeCloud !== cloud || cloud.loadVersion !== loadVersion) {
          geometry.dispose?.();
          return;
        }
        const oldGeometry = rootObject.geometry;
        rootObject.geometry = geometry;
        oldGeometry?.dispose?.();

        for (const [id, item] of [...cloud.loaded.entries()]) unloadOctreeNode(id, item);
        cloud.loaded.clear();
        cloud.rootRenderedCount = geometry.userData.renderedCount || 0;
        recalcOctreeRenderedCount();
        rebuildOctreeSamplePoints();
        cloud.lastStreamUpdate = 0;
        updateOctreeStreaming(true);
        updatePointStatus(true);
      }).catch((err) => console.warn('[pointcloud-viewer] failed to reload octree root', err));
    }
  }

  function disposeOctreeCloud() {
    if (!octreeCloud) return;
    for (const item of octreeCloud.loaded.values()) {
      item.object?.geometry?.dispose?.();
    }
    octreeCloud.rootObject?.geometry?.dispose?.();
    if (octreeCloud.group) {
      scene?.remove(octreeCloud.group);
      octreeCloud.group.clear();
    }
    octreeCloud = null;
  }

  function createSourceCloud(geometry) {
    const pos = geometry.attributes.position;
    const color = geometry.attributes.color || null;
    geometry.computeBoundingBox();
    const bbox = geometry.boundingBox;
    const offset = bbox.getCenter(new THREE.Vector3());
    const count = pos.count;
    const positions = new Float32Array(count * 3);
    const colors = color ? new Float32Array(count * 3) : null;
    const localMin = new THREE.Vector3(Infinity, Infinity, Infinity);
    const localMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);

    for (let i = 0; i < count; i++) {
      const x = pos.getX(i) - offset.x;
      const y = pos.getY(i) - offset.y;
      const z = pos.getZ(i) - offset.z;
      const j = i * 3;
      positions[j] = x;
      positions[j + 1] = y;
      positions[j + 2] = z;
      localMin.x = Math.min(localMin.x, x);
      localMin.y = Math.min(localMin.y, y);
      localMin.z = Math.min(localMin.z, z);
      localMax.x = Math.max(localMax.x, x);
      localMax.y = Math.max(localMax.y, y);
      localMax.z = Math.max(localMax.z, z);
      if (colors) {
        colors[j] = color.getX(i);
        colors[j + 1] = color.getY(i);
        colors[j + 2] = color.getZ(i);
      }
    }

    return {
      positions,
      colors,
      count,
      offset,
      box: new THREE.Box3(localMin, localMax),
    };
  }

  function applyRenderGeometry(mode = 'full') {
    if (!points || !sourceCloud) return;
    activeRenderMode = mode;
    const budget = getRenderBudget(mode);
    const cacheKey = `${mode}:${budget}`;
    if (activeGeometryKey === cacheKey && points.geometry) {
      updatePointStatus();
      updateViewingBoxReadout();
      return;
    }
    let geometry = displayGeometryCache.get(cacheKey);
    if (!geometry) {
      geometry = makeDisplayGeometry(sourceCloud, budget, null);
      displayGeometryCache.set(cacheKey, geometry);
    }
    points.geometry = geometry;
    activeGeometryKey = cacheKey;
    sampleStride = Math.max(1, Math.ceil(geometry.userData.renderedCount / MAX_PICK_SAMPLE));
    samplePoints = buildPointSample(geometry, sampleStride);
    updatePointStatus();
    updateViewingBoxReadout();
  }

  function makeDisplayGeometry(cloud, budget, clipBox) {
    const stride = Math.max(1, Math.ceil(cloud.count / Math.max(1, budget)));
    const includeAll = !clipBox;
    const maxSampleCount = Math.ceil(cloud.count / stride);
    const positions = new Float32Array(maxSampleCount * 3);
    const colors = cloud.colors ? new Float32Array(maxSampleCount * 3) : null;
    let accepted = 0;
    let write = 0;
    const center = clipBox?.center || null;
    const half = clipBox?.size ? {
      x: clipBox.size.x / 2,
      y: clipBox.size.y / 2,
      z: clipBox.size.z / 2,
    } : null;
    const invQ = clipBox?.rotation ? clipBox.rotation.clone().invert() : null;
    for (let i = 0; i < cloud.count; i += stride) {
      const j = i * 3;
      const x = cloud.positions[j];
      const y = cloud.positions[j + 1];
      const z = cloud.positions[j + 2];
      if (!includeAll && !pointInsideViewingBox(x, y, z, center, half, invQ)) continue;
      accepted += 1;
      positions[write] = x;
      positions[write + 1] = y;
      positions[write + 2] = z;
      if (colors) {
        colors[write] = cloud.colors[j];
        colors[write + 1] = cloud.colors[j + 1];
        colors[write + 2] = cloud.colors[j + 2];
      }
      write += 3;
    }
    const geometry = new THREE.BufferGeometry();
    const positionSlice = write === positions.length ? positions : positions.slice(0, write);
    geometry.setAttribute('position', new THREE.BufferAttribute(positionSlice, 3));
    if (colors) {
      const colorSlice = write === colors.length ? colors : colors.slice(0, write);
      geometry.setAttribute('color', new THREE.BufferAttribute(colorSlice, 3));
    }
    geometry.computeBoundingBox();
    geometry.userData = {
      renderedCount: write / 3,
      sourceCount: cloud.count,
      sampledStride: stride,
      clipped: !!clipBox,
      clippedSourceCount: Math.min(cloud.count, accepted * stride),
    };
    return applyPointColorModeToGeometry(geometry);
  }

  function updatePointMaterialClipping() {
    if (!pointMaterial) return;
    const planes = viewingBox.enabled && ensureViewingBoxState()
      ? getViewingBoxClippingPlanes()
      : [];
    pointMaterial.clippingPlanes = planes;
    pointMaterial.clipIntersection = false;
    pointMaterial.needsUpdate = true;
  }

  function getViewingBoxClippingPlanes() {
    if (!viewingBox.enabled || !ensureViewingBoxState()) return [];
    const center = viewingBox.center;
    const size = viewingBox.size;
    const axes = [
      [getBoxAxis('x'), size.x / 2],
      [getBoxAxis('y'), size.y / 2],
      [getBoxAxis('z'), size.z / 2],
    ];
    const planes = [];
    for (const [axis, half] of axes) {
      const positiveFace = center.clone().addScaledVector(axis, half);
      const negativeFace = center.clone().addScaledVector(axis, -half);
      const positiveNormal = axis.clone().multiplyScalar(-1);
      planes.push(new THREE.Plane(positiveNormal, -positiveNormal.dot(positiveFace)));
      planes.push(new THREE.Plane(axis.clone(), -axis.dot(negativeFace)));
    }
    return planes;
  }

  function pointInsideViewingBox(x, y, z, center, half, invQ) {
    if (!center || !half || !invQ) return true;
    const local = rotateVectorByQuaternion(
      x - center.x,
      y - center.y,
      z - center.z,
      invQ.x,
      invQ.y,
      invQ.z,
      invQ.w,
    );
    return Math.abs(local.x) <= half.x
      && Math.abs(local.y) <= half.y
      && Math.abs(local.z) <= half.z;
  }

  function rotateVectorByQuaternion(x, y, z, qx, qy, qz, qw) {
    const tx = 2 * (qy * z - qz * y);
    const ty = 2 * (qz * x - qx * z);
    const tz = 2 * (qx * y - qy * x);
    return {
      x: x + qw * tx + (qy * tz - qz * ty),
      y: y + qw * ty + (qz * tx - qx * tz),
      z: z + qw * tz + (qx * ty - qy * tx),
    };
  }

  function getRenderBudget(mode) {
    const mobile = window.matchMedia?.('(max-width: 767px)').matches || window.innerWidth <= 767;
    const scaleMax = mobile ? PERF_BUDGET_SCALE_MAX_MOBILE : PERF_BUDGET_SCALE_MAX_DESKTOP;
    const scale = clamp(perfState.budgetScale, PERF_BUDGET_SCALE_MIN, scaleMax);
    const quantize = (value) => {
      const step = mobile ? 50_000 : 100_000;
      return Math.max(step, Math.round(value / step) * step);
    };
    if (mode === 'interactive') {
      const base = mobile ? MAX_INTERACTIVE_POINTS_MOBILE : MAX_INTERACTIVE_POINTS_DESKTOP;
      return quantize(base * clamp(scale, PERF_BUDGET_SCALE_MIN, mobile ? 1.05 : 1.25));
    }
    const base = mobile ? MAX_RENDER_POINTS_MOBILE : MAX_RENDER_POINTS_DESKTOP;
    return quantize(base * scale);
  }

  function updateAdaptivePointBudget(now) {
    if (!renderer || document.hidden) {
      perfState.lastFrame = now;
      return;
    }
    if (perfState.lastFrame) {
      const dt = clamp(now - perfState.lastFrame, 1, 250);
      perfState.avgFrameMs = perfState.avgFrameMs * 0.92 + dt * 0.08;
    }
    perfState.lastFrame = now;

    if (!octreeCloud || octreeCloud.interacting || octreeCloud.loading.size) return;
    if (now - perfState.lastAdjust < PERF_ADJUST_INTERVAL_MS) return;
    perfState.lastAdjust = now;

    const mobile = isCompactViewport();
    const target = mobile ? PERF_TARGET_FRAME_MS_MOBILE : PERF_TARGET_FRAME_MS_DESKTOP;
    const maxScale = mobile ? PERF_BUDGET_SCALE_MAX_MOBILE : PERF_BUDGET_SCALE_MAX_DESKTOP;
    const previous = perfState.budgetScale;
    let next = previous;

    if (perfState.avgFrameMs > target * 1.28) {
      next = previous * 0.84;
    } else if (perfState.avgFrameMs < target * 0.74) {
      next = previous * 1.12;
    }

    next = clamp(next, PERF_BUDGET_SCALE_MIN, maxScale);
    if (Math.abs(next - previous) < 0.035) return;

    perfState.budgetScale = next;
    localStorage.setItem(LS_POINT_BUDGET_SCALE, next.toFixed(3));
    activeRenderMode = 'full';
    // Apply the learned budget on the next camera change. Re-selecting tiles
    // while the camera is still is visible as load/unload flicker.
  }

  function disposeDisplayGeometries() {
    for (const geometry of displayGeometryCache.values()) geometry.dispose?.();
    displayGeometryCache.clear();
    activeGeometryKey = '';
  }

  function markInteractiveRendering(interactionKind = 'orbit') {
    if (octreeCloud) {
      activeRenderMode = 'interactive';
      octreeCloud.interacting = true;
      octreeCloud.evictionRequested = octreeInteractionAllowsEviction(interactionKind);
      if (!octreeCloud.evictionRequested) octreeCloud.pruneWhenIdle = false;
      scheduleOctreeRefine(OCTREE_REFINE_AFTER_MOVE_MS);
      return;
    }
    if (!sourceCloud || !points) return;
    if (sourceCloud.count > getRenderBudget('interactive')) applyRenderGeometry('interactive');
    if (restoreQualityTimer) clearTimeout(restoreQualityTimer);
    restoreQualityTimer = setTimeout(() => {
      restoreQualityTimer = null;
      applyRenderGeometry('full');
    }, 220);
  }

  function restoreFullRenderingSoon() {
    if (octreeCloud) {
      scheduleOctreeRefine(OCTREE_REFINE_AFTER_RELEASE_MS);
      return;
    }
    if (!sourceCloud || !points) return;
    if (restoreQualityTimer) clearTimeout(restoreQualityTimer);
    restoreQualityTimer = setTimeout(() => {
      restoreQualityTimer = null;
      applyRenderGeometry('full');
    }, 80);
  }

  function scheduleOctreeRefine(delayMs) {
    if (restoreQualityTimer) clearTimeout(restoreQualityTimer);
    restoreQualityTimer = setTimeout(() => {
      restoreQualityTimer = null;
      activeRenderMode = 'full';
      if (octreeCloud) {
        octreeCloud.interacting = false;
        octreeCloud.lastStreamUpdate = 0;
        updateOctreeStreaming(true);
        updatePointStatus(true);
      }
    }, delayMs);
  }

  function updatePointStatus(force = false) {
    if (octreeCloud) {
      const now = performance.now();
      if (!force && now - lastOctreeStatusUpdate < OCTREE_STATUS_THROTTLE_MS) return;
      lastOctreeStatusUpdate = now;
      const rendered = octreeCloud.renderedCount || octreeCloud.rootRenderedCount || 0;
      const loaded = octreeCloud.loaded?.size || 0;
      const clipped = viewingBox.enabled ? ' · clipped' : '';
      const compact = isCompactViewport();
      const unit = compact ? 'pts' : 'points';
      const tiles = compact ? `${loaded} tiles` : `${loaded.toLocaleString('en-US')} tiles`;
      const sample = compact ? '' : ` · ${samplePoints.length.toLocaleString('en-US')} pick sample`;
      statusEl.textContent = `${formatCount(pointCount, compact)} ${unit} · ${formatCount(rendered, compact)} visible · ${tiles}${sample}${clipped}`;
      return;
    }
    if (!sourceCloud || !points) {
      statusEl.textContent = '';
      return;
    }
    const rendered = points.geometry?.userData?.renderedCount || 0;
    const suffix = activeRenderMode === 'interactive' ? ' · interactive' : '';
    const clipped = viewingBox.enabled ? ' · clipped' : '';
    const compact = isCompactViewport();
    const unit = compact ? 'pts' : 'points';
    const sample = compact ? '' : ` · ${samplePoints.length.toLocaleString('en-US')} pick sample`;
    statusEl.textContent = `${formatCount(pointCount, compact)} ${unit} · ${formatCount(rendered, compact)} visible${sample}${clipped}${suffix}`;
  }

  function resetViewingBox(renderNow = true) {
    viewingBox.enabled = false;
    viewingBox.visible = true;
    viewingBox.editMode = 'resize';
    if (localBox && THREE) {
      viewingBox.center = localBox.getCenter(new THREE.Vector3());
      viewingBox.size = localBox.getSize(new THREE.Vector3());
      viewingBox.rotation = new THREE.Quaternion();
    } else {
      viewingBox.center = null;
      viewingBox.size = null;
      viewingBox.rotation = null;
    }
    syncViewingBoxControls();
    updateBoxHelper();
    if (renderNow) invalidateViewingBox();
  }

  function syncViewingBoxControls() {
    boxToggleBtn?.classList.toggle('active', viewingBox.enabled);
    boxToggleBtn?.setAttribute('aria-pressed', String(!!viewingBox.enabled));
    boxVisibilityBtn?.setAttribute('aria-pressed', String(!!(viewingBox.enabled && viewingBox.visible)));
    boxVisibilityBtn?.classList.toggle('active', viewingBox.enabled && viewingBox.visible);
    boxVisibilityBtn?.classList.toggle('disabled', !viewingBox.enabled);
    if (boxVisibilityBtn) boxVisibilityBtn.disabled = !viewingBox.enabled;
    const visLabel = boxVisibilityBtn?.querySelector('span');
    if (visLabel) visLabel.textContent = !viewingBox.enabled || !viewingBox.visible ? 'Show' : 'Hide';
    boxToggleBtn?.setAttribute(
      'title',
      viewingBox.enabled
        ? 'Viewing box active: click handles to switch resize/rotate'
        : 'Clip visible points to a viewing box',
    );
  }

  function updateViewingBoxFromState(renderNow = true) {
    ensureViewingBoxState();
    updateBoxHelper();
    updateViewingBoxReadout();
    if (renderNow) invalidateViewingBox();
  }

  function setViewingBoxEnabled(enabled) {
    if (enabled) prepareViewingBoxForEditing();
    viewingBox.enabled = !!enabled;
    if (viewingBox.enabled) viewingBox.visible = true;
    syncViewingBoxControls();
    updateViewingBoxFromState();
  }

  function prepareViewingBoxForEditing() {
    if (!localBox || !THREE) return;
    const boundsSize = localBox.getSize(new THREE.Vector3());
    const boundsCenter = localBox.getCenter(new THREE.Vector3());
    const isFullSize = !viewingBox.size
      || (viewingBox.size.x >= boundsSize.x * 0.99
        && viewingBox.size.y >= boundsSize.y * 0.99
        && viewingBox.size.z >= boundsSize.z * 0.99);
    if (!isFullSize) return;
    const focus = isUsableBoxFocus(lastHover)
      ? lastHover
      : isUsableBoxFocus(camera?.target)
        ? camera.target
        : boundsCenter;
    const size = new THREE.Vector3(DEFAULT_VIEWING_BOX_SIZE, DEFAULT_VIEWING_BOX_SIZE, DEFAULT_VIEWING_BOX_SIZE);
    viewingBox.center = findInitialViewingBoxCenter(focus.clone(), size);
    viewingBox.size = size;
    viewingBox.rotation = new THREE.Quaternion();
    viewingBox.editMode = 'resize';
  }

  function isUsableBoxFocus(point) {
    if (!isFiniteVector(point) || !localBox) return false;
    return localBox.containsPoint(point);
  }

  function findInitialViewingBoxCenter(preferred, size) {
    if (!samplePoints.length || countSamplePointsInsideBox(preferred, size) >= 8) return preferred;
    let best = null;
    let bestD2 = Infinity;
    const limit = Math.min(samplePoints.length, 2400);
    const stride = Math.max(1, Math.floor(samplePoints.length / limit));
    for (let i = 0; i < samplePoints.length; i += stride) {
      const p = samplePoints[i];
      const d2 = p.distanceToSquared(preferred);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = p;
      }
    }
    return best ? best.clone() : preferred;
  }

  function countSamplePointsInsideBox(center, size) {
    const half = size.clone().multiplyScalar(0.5);
    let inside = 0;
    const limit = Math.min(samplePoints.length, 1500);
    const stride = Math.max(1, Math.floor(samplePoints.length / limit));
    for (let i = 0; i < samplePoints.length; i += stride) {
      const p = samplePoints[i];
      if (
        Math.abs(p.x - center.x) <= half.x
        && Math.abs(p.y - center.y) <= half.y
        && Math.abs(p.z - center.z) <= half.z
      ) {
        inside += 1;
        if (inside >= 20) return inside;
      }
    }
    return inside;
  }

  function invalidateViewingBox(mode = 'full') {
    if (!sourceCloud && !octreeCloud) return;
    clipVersion += 1;
    updatePointMaterialClipping();
    if (octreeCloud) {
      updateBoxHelper();
      updateViewingBoxReadout();
      if (mode === 'interactive') {
        octreeCloud.interacting = true;
        scheduleOctreeRefine(OCTREE_REFINE_AFTER_MOVE_MS);
        return;
      }
      if (restoreQualityTimer) {
        clearTimeout(restoreQualityTimer);
        restoreQualityTimer = null;
      }
      octreeCloud.interacting = false;
      octreeCloud.clipVersion = clipVersion;
      updateOctreeStreaming(true);
      return;
    }
    if (mode !== 'interactive') {
      applyRenderGeometry('full');
    } else {
      updatePointStatus();
      updateViewingBoxReadout();
    }
  }

  function updateBoxHelper() {
    if (!scene || !THREE) return;
    if (boxHelper) {
      scene.remove(boxHelper);
      boxHelper.geometry?.dispose?.();
      boxHelper.material?.dispose?.();
      boxHelper = null;
    }
    if (!viewingBox.enabled || !viewingBox.visible || !ensureViewingBoxState()) {
      clearBoxGizmo();
      return;
    }
    const corners = getViewingBoxCorners();
    const edgePairs = [
      [0, 1], [1, 3], [3, 2], [2, 0],
      [4, 5], [5, 7], [7, 6], [6, 4],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ];
    const positions = new Float32Array(edgePairs.length * 2 * 3);
    let write = 0;
    for (const [a, b] of edgePairs) {
      for (const p of [corners[a], corners[b]]) {
        positions[write++] = p.x;
        positions[write++] = p.y;
        positions[write++] = p.z;
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({ color: 0xff5a00, depthTest: false });
    boxHelper = new THREE.LineSegments(geometry, material);
    boxHelper.renderOrder = 10;
    scene.add(boxHelper);
    updateBoxGizmo();
  }

  function updateBoxGizmo() {
    if (!boxGizmoGroup || !THREE || !localBox || !ensureViewingBoxState()) return;
    clearBoxGizmo();
    boxGizmoGroup.visible = viewingBox.enabled && viewingBox.visible;
    if (!viewingBox.enabled || !viewingBox.visible) return;

    const center = viewingBox.center;
    const size = viewingBox.size;
    const touch = isCompactViewport();
    const handleSize = screenPixelsToWorld(center, touch ? BOX_HANDLE_PIXELS_TOUCH : BOX_HANDLE_PIXELS_DESKTOP);
    const centerHandleSize = screenPixelsToWorld(center, touch ? BOX_CENTER_PIXELS_TOUCH : BOX_CENTER_PIXELS_DESKTOP);
    boxGizmoSizeKey = getBoxGizmoSizeKey(handleSize, centerHandleSize);
    if (viewingBox.editMode === 'rotate') {
      addRotationRings(center, Math.max(size.x, size.y, size.z) * 0.72, handleSize);
      return;
    }

    const handleMaterial = new THREE.MeshBasicMaterial({ color: 0xff5a00, depthTest: false });
    const centerMaterial = new THREE.MeshBasicMaterial({ color: 0x12c2ff, depthTest: false });

    const handleGeom = new THREE.SphereGeometry(handleSize, 12, 8);
    const specs = getResizeHandleSpecs();
    for (const [handle, position] of specs) {
      const mesh = new THREE.Mesh(handleGeom, handleMaterial);
      mesh.position.copy(position);
      mesh.userData.boxHandle = { type: 'resize', handle };
      mesh.renderOrder = 20;
      boxGizmoGroup.add(mesh);
    }

    const centerGeom = new THREE.SphereGeometry(centerHandleSize, 14, 10);
    const centerHandle = new THREE.Mesh(centerGeom, centerMaterial);
    centerHandle.position.copy(center);
    centerHandle.userData.boxHandle = { type: 'move' };
    centerHandle.renderOrder = 21;
    boxGizmoGroup.add(centerHandle);
  }

  function addRotationRings(center, radius, handleSize) {
    const axes = [
      ['z', 0xff5a00],
      ['x', 0x12c2ff],
      ['y', 0x8ccf00],
    ];
    for (const [axis, color] of axes) {
      const quaternion = new THREE.Quaternion().setFromUnitVectors(
        new THREE.Vector3(0, 0, 1),
        getBoxAxis(axis),
      );
      const visibleGeometry = new THREE.TorusGeometry(radius, Math.max(handleSize * 0.18, 1e-9), 8, 128);
      const visibleMaterial = new THREE.MeshBasicMaterial({ color, depthTest: false });
      const mesh = new THREE.Mesh(visibleGeometry, visibleMaterial);
      mesh.position.copy(center);
      mesh.quaternion.copy(quaternion);
      mesh.userData.boxHandle = { type: 'rotate', axis };
      mesh.renderOrder = 22;
      boxGizmoGroup.add(mesh);

      const hitGeometry = new THREE.TorusGeometry(radius, Math.max(handleSize * 1.9, radius * 0.028, 1e-9), 8, 96);
      const hitMaterial = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.001,
        depthTest: false,
        depthWrite: false,
      });
      const hitMesh = new THREE.Mesh(hitGeometry, hitMaterial);
      hitMesh.position.copy(center);
      hitMesh.quaternion.copy(quaternion);
      hitMesh.userData.boxHandle = { type: 'rotate', axis };
      hitMesh.renderOrder = 23;
      boxGizmoGroup.add(hitMesh);
    }
  }

  function clearBoxGizmo() {
    if (!boxGizmoGroup) return;
    for (const child of boxGizmoGroup.children) {
      child.geometry?.dispose?.();
      if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose?.());
      else child.material?.dispose?.();
    }
    boxGizmoGroup.clear();
    boxGizmoSizeKey = '';
  }

  function updateAdaptiveSceneHelpers() {
    if (!viewingBox.enabled || !viewingBox.visible || !boxGizmoGroup || !camera || !viewingBox.center) return;
    const touch = isCompactViewport();
    const handleSize = screenPixelsToWorld(viewingBox.center, touch ? BOX_HANDLE_PIXELS_TOUCH : BOX_HANDLE_PIXELS_DESKTOP);
    const centerHandleSize = screenPixelsToWorld(viewingBox.center, touch ? BOX_CENTER_PIXELS_TOUCH : BOX_CENTER_PIXELS_DESKTOP);
    const key = getBoxGizmoSizeKey(handleSize, centerHandleSize);
    if (key !== boxGizmoSizeKey) updateBoxGizmo();
  }

  function updateMeasurementSceneHelpers() {
    if (!measureGroup || !camera) return;
    measureGroup.traverse((object) => {
      if (object.userData?.measureMarker) updateScreenMarkerScale(object);
      if (object.userData?.measureLabel) updateMeasureLabelScale(object);
    });
    updateStationMarkerScales();
  }

  function updateStationMarkerScales() {
    if (!stationGroup || !camera) return;
    stationGroup.children.forEach((object) => {
      if (object.userData?.stationMarker) updateScreenMarkerScale(object);
    });
  }

  function updateScreenMarkerScale(marker) {
    if (!camera || !marker?.position) return;
    const radiusPx = marker.userData?.screenRadiusPx || 4.5;
    const world = viewPixelsToWorld(marker.position, radiusPx);
    marker.scale.setScalar(world);
  }

  function updateMeasureLabelScale(sprite) {
    if (!camera || !sprite?.position) return;
    const widthPx = sprite.userData?.labelWidthPx || 160;
    const heightPx = sprite.userData?.labelHeightPx || 30;
    const maxWorld = (localBox?.getSize(new THREE.Vector3()).length() || 1) * 0.08;
    const width = viewPixelsToWorld(sprite.position, widthPx, maxWorld);
    const height = viewPixelsToWorld(sprite.position, heightPx, maxWorld);
    sprite.scale.set(width, height, 1);
  }

  function viewPixelsToWorld(point, pixels, maxWorld = Infinity) {
    const px = Math.max(1, Number(pixels) || 1);
    if (!camera) return px * 0.01;
    const worldPerPixel = typeof camera.worldPerPixelAt === 'function'
      ? camera.worldPerPixelAt(point)
      : camera.worldPerPixel();
    return clamp(worldPerPixel * px, 1e-9, maxWorld);
  }

  function screenPixelsToWorld(point, pixels) {
    const px = Math.max(1, Number(pixels) || 1);
    if (!camera) return px * 0.01;
    const worldPerPixel = typeof camera.worldPerPixelAt === 'function'
      ? camera.worldPerPixelAt(point)
      : camera.worldPerPixel();
    const boxMax = viewingBox.size ? Math.max(viewingBox.size.x, viewingBox.size.y, viewingBox.size.z) : Infinity;
    return clamp(worldPerPixel * px, 1e-9, Math.max(1e-9, boxMax * 0.08));
  }

  function getBoxGizmoSizeKey(handleSize, centerHandleSize) {
    const mode = viewingBox.editMode || 'resize';
    const scale = Math.max(1e-12, handleSize, centerHandleSize);
    const bucket = Math.round(Math.log10(scale) * 48);
    return `${mode}:${bucket}:${isCompactViewport() ? 'touch' : 'desktop'}`;
  }

  function pickBoxHandle(clientX, clientY) {
    if (!viewingBox.enabled || !viewingBox.visible || !boxGizmoGroup || !raycaster || !camera) return null;
    const ndc = clientToNdc(clientX, clientY);
    raycaster.setFromCamera(ndc, camera.camera);
    const hits = raycaster.intersectObjects(boxGizmoGroup.children, false);
    const hit = hits.find((h) => h.object?.userData?.boxHandle?.type === 'rotate')
      || hits.find((h) => h.object?.userData?.boxHandle?.type === 'resize')
      || hits.find((h) => h.object?.userData?.boxHandle);
    if (!hit) return null;
    return {
      ...hit.object.userData.boxHandle,
      point: hit.point.clone(),
    };
  }

  function setViewingBoxTransform(center, size, rotation, mode = 'full') {
    viewingBox.center = center.clone();
    viewingBox.size = new THREE.Vector3(
      Math.max(size.x, getMinViewingBoxSize()),
      Math.max(size.y, getMinViewingBoxSize()),
      Math.max(size.z, getMinViewingBoxSize()),
    );
    viewingBox.rotation = rotation.clone().normalize();
    syncViewingBoxControls();
    updateBoxHelper();
    updateViewingBoxReadout();
    invalidateViewingBox(mode);
  }

  function ensureViewingBoxState() {
    if (!localBox || !THREE) return false;
    if (!viewingBox.center) viewingBox.center = localBox.getCenter(new THREE.Vector3());
    if (!viewingBox.size) viewingBox.size = localBox.getSize(new THREE.Vector3());
    if (!viewingBox.rotation) viewingBox.rotation = new THREE.Quaternion();
    return true;
  }

  function getMinViewingBoxSize() {
    return Math.max((localBox?.getSize(new THREE.Vector3()).length() || 1) * 0.002, 1e-9);
  }

  function getBoxAxis(axis, rotation = viewingBox.rotation) {
    const v = axis === 'x'
      ? new THREE.Vector3(1, 0, 0)
      : axis === 'y'
        ? new THREE.Vector3(0, 1, 0)
        : new THREE.Vector3(0, 0, 1);
    return v.applyQuaternion(rotation || new THREE.Quaternion()).normalize();
  }

  function localBoxPoint(x, y, z) {
    return new THREE.Vector3(x, y, z)
      .applyQuaternion(viewingBox.rotation || new THREE.Quaternion())
      .add(viewingBox.center);
  }

  function getViewingBoxCorners() {
    const h = viewingBox.size.clone().multiplyScalar(0.5);
    return [
      localBoxPoint(-h.x, -h.y, -h.z),
      localBoxPoint(h.x, -h.y, -h.z),
      localBoxPoint(-h.x, h.y, -h.z),
      localBoxPoint(h.x, h.y, -h.z),
      localBoxPoint(-h.x, -h.y, h.z),
      localBoxPoint(h.x, -h.y, h.z),
      localBoxPoint(-h.x, h.y, h.z),
      localBoxPoint(h.x, h.y, h.z),
    ];
  }

  function getResizeHandleSpecs() {
    const h = viewingBox.size.clone().multiplyScalar(0.5);
    return [
      ['x-', localBoxPoint(-h.x, 0, 0)],
      ['x+', localBoxPoint(h.x, 0, 0)],
      ['y-', localBoxPoint(0, -h.y, 0)],
      ['y+', localBoxPoint(0, h.y, 0)],
      ['z-', localBoxPoint(0, 0, -h.z)],
      ['z+', localBoxPoint(0, 0, h.z)],
    ];
  }

  function cloneViewingBoxTransform() {
    ensureViewingBoxState();
    return {
      center: viewingBox.center.clone(),
      size: viewingBox.size.clone(),
      rotation: viewingBox.rotation.clone(),
    };
  }

  function toggleViewingBoxEditMode() {
    viewingBox.editMode = viewingBox.editMode === 'rotate' ? 'resize' : 'rotate';
    updateBoxHelper();
  }

  function updateViewingBoxReadout() {
    updatePointStatus();
  }

  function clearSceneData() {
    cancelStationPanoramaPrebuild();
    stationPanoramaGenerationId += 1;
    revokeEmbeddedStationPanoramas();
    clearGeneratedStationPanoramas();
    activeE57Task?.cancel?.();
    activeE57Task = null;
    activeOctreeTask?.cancel?.();
    activeOctreeTask = null;
    if (restoreQualityTimer) {
      clearTimeout(restoreQualityTimer);
      restoreQualityTimer = null;
    }
    disposeOctreeCloud();
    if (points) {
      scene.remove(points);
      points.geometry?.dispose?.();
      points.material?.dispose?.();
      points = null;
    }
    disposeDisplayGeometries();
    if (boxHelper) {
      scene.remove(boxHelper);
      boxHelper.geometry?.dispose?.();
      boxHelper.material?.dispose?.();
      boxHelper = null;
    }
    clearBoxGizmo();
    sourceCloud = null;
    pointMaterial = null;
    stationGroup?.clear();
    measureGroup?.clear();
    samplePoints = [];
    pointCount = 0;
    localBox = null;
    worldOffset = null;
    resetViewingBox(false);
    measurements = [];
    stations = [];
    selectedStationId = null;
    activePanoStationId = null;
    measureDraft = null;
    panoMeasureDraft = null;
    renderStations();
    renderMeasurements();
    renderMeta({});
    closePanorama();
  }

  function fitToCloud() {
    if (!localBox || !camera) return;
    setActiveView('cloud');
    camera.frame(localBox.min, localBox.max);
    if (topViewLocked) camera.setTopView();
  }

  function setActiveView(view) {
    activeView = view === 'station' ? 'station' : 'cloud';
    if (activeView === 'station' && activeTool === 'measure') setActiveTool('navigate');
    viewCloudBtn.classList.toggle('active', activeView === 'cloud');
    viewStationBtn.classList.toggle('active', activeView === 'station');
    wrap.classList.toggle('hidden', activeView !== 'cloud');
    pano.classList.toggle('hidden', activeView !== 'station');
    side.classList.toggle('hidden', activeView === 'station');
    panelToggleBtn.classList.toggle('hidden', activeView === 'station');
    measureToolBtn.disabled = activeView === 'station';
    measureToolBtn.classList.toggle('disabled', activeView === 'station');
    syncModeSeg();
    if (activeView === 'cloud') onResize();
    else resizePanoOverlay();
  }

  // The frame's Orbit / Measure / Station segment mirrors view + tool.
  function syncModeSeg() {
    const mode = activeView === 'station' ? 'station' : activeTool === 'measure' ? 'measure' : 'cloud';
    c.querySelectorAll('[data-seg="pcv-mode"] .fw-seg__opt').forEach((o) => o.setAttribute('aria-checked', String(o.dataset.value === mode)));
    measureToolBtn.setAttribute('aria-pressed', String(activeTool === 'measure'));
  }

  function setTopViewLocked(enabled) {
    topViewLocked = !!enabled;
    topViewBtn.classList.toggle('active', topViewLocked);
    topViewBtn.setAttribute('aria-pressed', topViewLocked ? 'true' : 'false');
    if (!camera || !topViewLocked) return;
    setActiveView('cloud');
    camera.setTopView();
  }

  function setActiveTool(tool) {
    activeTool = activeTool === tool ? 'navigate' : tool;
    measureToolBtn.classList.toggle('active', activeTool === 'measure');
    toolEl.textContent = TOOL_LABELS[activeTool] || activeTool;
    measureDraft = null;
    updateTempMeasure(null);
    syncModeSeg();
  }

  function installCanvasEvents(canvas) {
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
    canvas.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  }

  function onPointerDown(e) {
    if (!points || !camera) return;
    e.preventDefault();
    pointerMap.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      renderer.domElement.setPointerCapture?.(e.pointerId);
    } catch {
      /* Synthetic tests and interrupted touch streams can miss capture. */
    }

    if (pointerMap.size === 2) {
      const pts = [...pointerMap.values()];
      touchState = {
        distance: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
        midX: (pts[0].x + pts[1].x) / 2,
        midY: (pts[0].y + pts[1].y) / 2,
        anchor: pickOrFallback((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2),
      };
      pointerDrag = null;
      return;
    }

    if (e.button === 0) {
      const boxHandle = pickBoxHandle(e.clientX, e.clientY);
      if (boxHandle) {
        const startTransform = cloneViewingBoxTransform();
        const axisWorld = boxHandle.type === 'rotate' ? getBoxAxis(boxHandle.axis, startTransform.rotation) : null;
        const startHit = axisWorld
          ? intersectPlane(e.clientX, e.clientY, axisWorld, startTransform.center)
          : intersectScreenPlane(e.clientX, e.clientY, boxHandle.point);
        const rotationBasis = axisWorld ? makeRotationBasis(axisWorld) : null;
        pointerDrag = {
          mode: 'box-edit',
          editType: boxHandle.type,
          handle: boxHandle.handle || '',
          axis: boxHandle.axis || '',
          x: e.clientX,
          y: e.clientY,
          moved: false,
          startTransform,
          startHit: startHit || boxHandle.point.clone(),
          startAngle: axisWorld && startHit ? angleAroundAxis(startHit, startTransform.center, rotationBasis) : 0,
          axisWorld,
          rotationBasis,
          planePoint: boxHandle.point.clone(),
        };
        return;
      }
    }

    const pick = pickAt(e.clientX, e.clientY);
    const fallback = pick || pickOrFallback(e.clientX, e.clientY);
    lastHover = fallback;

    if (activeTool === 'measure' && e.button === 0) {
      pointerDrag = { mode: 'measure-click', x: e.clientX, y: e.clientY, moved: false };
      return;
    }
    if (activeTool !== 'measure' && e.button === 0) {
      const station = pickStation(e.clientX, e.clientY);
      if (station) {
        selectedStationId = station.id;
        renderStations();
        openPanorama(station.id);
        return;
      }
    }

    const isPan = e.button === 1 || e.button === 2 || (topViewLocked && e.button === 0);
    pointerDrag = {
      mode: isPan ? 'pan' : 'orbit',
      x: e.clientX,
      y: e.clientY,
      pivot: isPan ? null : pick,
      anchor: isPan ? fallback : null,
    };
  }

  function onPointerMove(e) {
    if (!points || !camera) return;
    if (pointerMap.has(e.pointerId)) pointerMap.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointerMap.size >= 2 && touchState) {
      markInteractiveRendering('zoom');
      const pts = [...pointerMap.values()].slice(0, 2);
      const dist = Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const factor = clamp(touchState.distance / dist, 0.75, 1.35);
      if (touchState.anchor) camera.zoomAt(factor, touchState.anchor);
      camera.panPixels(midX - touchState.midX, midY - touchState.midY);
      touchState.distance = dist;
      touchState.midX = midX;
      touchState.midY = midY;
      return;
    }

    if (!pointerDrag) {
      updateHover(e.clientX, e.clientY);
      return;
    }
    markInteractiveRendering(pointerDrag.mode === 'orbit' ? 'orbit' : 'pan');
    const dx = clamp(e.clientX - pointerDrag.x, -80, 80);
    const dy = clamp(e.clientY - pointerDrag.y, -80, 80);
    if (Math.abs(dx) + Math.abs(dy) > 3) pointerDrag.moved = true;
    pointerDrag.x = e.clientX;
    pointerDrag.y = e.clientY;

    if (pointerDrag.mode === 'box-edit') {
      dragViewingBox(e.clientX, e.clientY);
    } else if (pointerDrag.mode === 'orbit') {
      if (topViewLocked) {
        camera.panPixels(dx, dy);
      } else if (pointerDrag.pivot) {
        camera.orbitAround(-dx * 0.005, dy * 0.005, pointerDrag.pivot);
      } else {
        camera.orbit(-dx * 0.005, dy * 0.005);
      }
    } else if (pointerDrag.mode === 'pan') {
      const ndc = clientToNdc(e.clientX, e.clientY);
      if (!pointerDrag.anchor || !camera.panAnchorToPointer(pointerDrag.anchor, ndc.x, ndc.y)) {
        camera.panPixels(dx, dy);
      }
    }
  }

  function onPointerUp(e) {
    pointerMap.delete(e.pointerId);
    try { renderer.domElement.releasePointerCapture?.(e.pointerId); } catch { /* ignore */ }
    if (pointerMap.size < 2) touchState = null;
    restoreFullRenderingSoon();
    if (pointerDrag?.mode === 'box-edit') {
      if (!pointerDrag.moved) {
        toggleViewingBoxEditMode();
        pointerDrag = null;
        return;
      }
      setViewingBoxTransform(viewingBox.center, viewingBox.size, viewingBox.rotation, 'full');
      pointerDrag = null;
      return;
    }
    if (pointerDrag?.mode === 'measure-click' && !pointerDrag.moved) {
      const pick = pickAt(e.clientX, e.clientY);
      if (pick) addMeasurePoint(pick, 'cloud');
    }
    pointerDrag = null;
  }

  function onPointerLeave() {
    cursorEl.classList.remove('active');
    lastHover = null;
  }

  function onWheel(e) {
    if (!camera) return;
    e.preventDefault();
    const factor = Math.pow(1.0018, e.deltaY);
    markInteractiveRendering('zoom');
    const anchor = pickOrFallback(e.clientX, e.clientY);
    if (anchor) camera.zoomAt(factor, anchor);
    else camera.zoom(factor);
    restoreFullRenderingSoon();
    updateHover(e.clientX, e.clientY);
  }

  function updateHover(clientX, clientY) {
    const pick = pickAt(clientX, clientY);
    lastHover = pick || pickOrFallback(clientX, clientY);
    if (pick) {
      const abs = localToWorld(pick);
      statusEl.textContent = `${formatVector(abs)} · ${pointCount.toLocaleString('en-US')} points`;
      if (measureDraft) updateTempMeasure(pick);
    }
  }

  function pickAt(clientX, clientY) {
    if (!points || !raycaster || !camera || !samplePoints.length) return null;
    const ray = rayFromClient(clientX, clientY);
    const threshold = computePickThreshold();
    let best = null;
    let bestD2 = threshold * threshold;
    for (const p of samplePoints) {
      const d2 = distanceSqToRay(p, ray);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = p;
      }
    }
    return best ? best.clone() : null;
  }

  function pickOrFallback(clientX, clientY) {
    const pick = pickAt(clientX, clientY);
    if (pick) return pick;
    const ray = rayFromClient(clientX, clientY);
    const normal = camera.camera.getWorldDirection(new THREE.Vector3()).normalize();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, camera.target);
    const hit = new THREE.Vector3();
    return ray.intersectPlane(plane, hit) ? hit : camera.target.clone();
  }

  function intersectScreenPlane(clientX, clientY, planePoint) {
    if (!camera || !isFiniteVector(planePoint)) return null;
    const ray = rayFromClient(clientX, clientY);
    const normal = camera.camera.getWorldDirection(new THREE.Vector3()).normalize();
    return intersectPlaneFromRay(ray, normal, planePoint);
  }

  function intersectPlane(clientX, clientY, normal, planePoint) {
    if (!camera || !isFiniteVector(normal) || !isFiniteVector(planePoint)) return null;
    return intersectPlaneFromRay(rayFromClient(clientX, clientY), normal, planePoint);
  }

  function intersectPlaneFromRay(ray, normal, planePoint) {
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, planePoint);
    const hit = new THREE.Vector3();
    return ray.intersectPlane(plane, hit) ? hit : null;
  }

  function dragViewingBox(clientX, clientY) {
    if (!pointerDrag?.startTransform) return;
    const start = pointerDrag.startTransform;
    if (pointerDrag.editType === 'rotate') {
      const hit = intersectPlane(clientX, clientY, pointerDrag.axisWorld, start.center);
      if (!hit || !pointerDrag.rotationBasis) return;
      const angle = angleAroundAxis(hit, start.center, pointerDrag.rotationBasis);
      const deltaAngle = normalizeAngle(angle - pointerDrag.startAngle);
      const deltaQ = new THREE.Quaternion().setFromAxisAngle(pointerDrag.axisWorld, deltaAngle);
      setViewingBoxTransform(start.center, start.size, deltaQ.multiply(start.rotation), 'interactive');
      return;
    }

    const hit = intersectScreenPlane(clientX, clientY, pointerDrag.planePoint);
    if (!hit) return;
    const delta = hit.sub(pointerDrag.startHit);
    const center = start.center.clone();
    const size = start.size.clone();
    if (pointerDrag.editType === 'move') {
      center.add(delta);
    } else {
      const axis = pointerDrag.handle?.[0];
      const sign = pointerDrag.handle?.[1] === '+' ? 1 : -1;
      const axisWorld = getBoxAxis(axis, start.rotation);
      const amount = delta.dot(axisWorld);
      const nextSize = Math.max(getMinViewingBoxSize(), size[axis] + sign * amount);
      const applied = (nextSize - size[axis]) * sign;
      size[axis] = nextSize;
      center.addScaledVector(axisWorld, applied / 2);
    }
    setViewingBoxTransform(center, size, start.rotation, 'interactive');
  }

  function makeRotationBasis(axisWorld) {
    const helper = Math.abs(axisWorld.z) < 0.9
      ? new THREE.Vector3(0, 0, 1)
      : new THREE.Vector3(1, 0, 0);
    const u = helper.cross(axisWorld).normalize();
    const v = axisWorld.clone().cross(u).normalize();
    return { u, v };
  }

  function angleAroundAxis(point, center, basis) {
    const v = point.clone().sub(center);
    return Math.atan2(v.dot(basis.v), v.dot(basis.u));
  }

  function normalizeAngle(angle) {
    while (angle > Math.PI) angle -= Math.PI * 2;
    while (angle < -Math.PI) angle += Math.PI * 2;
    return angle;
  }

  function pickStation(clientX, clientY) {
    if (!stationGroup || !raycaster || !camera) return null;
    const ndc = clientToNdc(clientX, clientY);
    raycaster.setFromCamera(ndc, camera.camera);
    const hits = raycaster.intersectObjects(stationGroup.children, true);
    const hit = hits.find((h) => h.object?.userData?.stationId);
    if (!hit) return null;
    return stations.find((s) => s.id === hit.object.userData.stationId) || null;
  }

  function addMeasurePoint(localPoint, mode = 'cloud') {
    if (!measureDraft) {
      measureDraft = localPoint.clone();
      updateTempMeasure(null);
      return;
    }
    const a = measureDraft.clone();
    const b = localPoint.clone();
    const measurement = {
      id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      mode,
      a,
      b,
      distance: a.distanceTo(b),
      stationId: activePanoStationId || null,
    };
    measurements.push(measurement);
    measureDraft = null;
    updateTempMeasure(null);
    renderMeasurements();
  }

  function updateTempMeasure(point) {
    if (!measureGroup) return;
    const old = measureGroup.getObjectByName('__draft');
    if (old) measureGroup.remove(old);
    if (!measureDraft || !point) return;
    const group = new THREE.Group();
    group.name = '__draft';
    group.add(makeMeasureLine(measureDraft, point, 0xff9a1f, true));
    measureGroup.add(group);
  }

  function renderMeasurements() {
    if (!measureGroup || !THREE) return;
    measureGroup.clear();
    for (const m of measurements) {
      const g = new THREE.Group();
      g.add(makeMeasureLine(m.a, m.b, 0xff5a00, false));
      g.add(makeMarker(m.a, 4.5, 0xff5a00));
      g.add(makeMarker(m.b, 4.5, 0xff5a00));
      g.add(makeMeasureLabel(m));
      measureGroup.add(g);
    }
    if (!measurements.length) {
      measuresEl.innerHTML = `<div class="pcv-muted">No measurements yet.</div>`;
      drawPanoOverlay();
      return;
    }
    measuresEl.innerHTML = measurements.map((m, i) => `
      <button type="button" class="pcv-row" data-measure="${m.id}">
        <span>#${i + 1}</span>
        <strong class="pcv-measure-values">
          <span>3D ${formatDistance(getMeasure3d(m))}</span>
          <small>2D ${formatDistance(getMeasure2d(m))}</small>
        </strong>
        <small>${m.mode === 'station' ? 'station' : 'cloud'}</small>
      </button>
    `).join('');
    drawPanoOverlay();
  }

  function getMeasure3d(measurement) {
    if (Number.isFinite(measurement?.distance)) return measurement.distance;
    return measurement?.a && measurement?.b ? measurement.a.distanceTo(measurement.b) : 0;
  }

  function getMeasure2d(measurement) {
    if (!measurement?.a || !measurement?.b) return 0;
    const dx = measurement.b.x - measurement.a.x;
    const dy = measurement.b.y - measurement.a.y;
    return Math.hypot(dx, dy);
  }

  function renderStations() {
    if (!stationGroup || !THREE) {
      return;
    }
    stationGroup.clear();
    for (const station of stations) {
      if (!station.local) continue;
      const marker = makeStationMarker(station.id, station.local, station.id === selectedStationId);
      marker.userData.stationId = station.id;
      stationGroup.add(marker);
    }
    updateStationMarkerScales();
  }

  function renderMeta(meta) {
    const rows = Object.entries(meta || {}).filter(([, v]) => v != null && v !== '');
    metaEl.innerHTML = rows.length ? rows.map(([k, v]) => `
      <div class="pcv-meta-row"><span>${escapeHtml(k)}</span><strong>${escapeHtml(String(v))}</strong></div>
    `).join('') : `<div class="pcv-muted">No metadata.</div>`;
  }

  function makeMeasureLine(a, b, color, dashed) {
    const geom = new THREE.BufferGeometry().setFromPoints([a, b]);
    const mat = dashed
      ? new THREE.LineDashedMaterial({ color, dashSize: 0.2, gapSize: 0.12 })
      : new THREE.LineBasicMaterial({ color, linewidth: 2 });
    const line = new THREE.Line(geom, mat);
    if (dashed) line.computeLineDistances();
    return line;
  }

  function makeMarker(pos, radiusPx, color) {
    const geom = new THREE.SphereGeometry(1, 12, 8);
    const mat = new THREE.MeshBasicMaterial({ color });
    const m = new THREE.Mesh(geom, mat);
    m.position.copy(pos);
    m.userData.screenRadiusPx = radiusPx;
    m.userData.measureMarker = true;
    m.renderOrder = 30;
    updateScreenMarkerScale(m);
    return m;
  }

  function makeMeasureLabel(measurement) {
    const text = `3D ${formatDistance(getMeasure3d(measurement))}  2D ${formatDistance(getMeasure2d(measurement))}`;
    const sprite = makeTextSprite(text);
    const midpoint = measurement.a.clone().add(measurement.b).multiplyScalar(0.5);
    sprite.position.copy(midpoint);
    sprite.userData.measureLabel = true;
    sprite.userData.labelWidthPx = sprite.userData.labelWidthPx || 160;
    sprite.userData.labelHeightPx = sprite.userData.labelHeightPx || 32;
    updateMeasureLabelScale(sprite);
    return sprite;
  }

  function makeTextSprite(text) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    ctx.font = `${12 * dpr}px system-ui, -apple-system, Segoe UI, sans-serif`;
    const metrics = ctx.measureText(text);
    const width = Math.ceil(Math.max(124, metrics.width / dpr + 18));
    const height = 30;
    canvas.width = Math.ceil(width * dpr);
    canvas.height = Math.ceil(height * dpr);
    ctx.scale(dpr, dpr);
    ctx.font = '12px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,0.72)';
    roundRect(ctx, 0.5, 0.5, width - 1, height - 1, 6);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,90,0,0.85)';
    ctx.lineWidth = 1;
    roundRect(ctx, 0.5, 0.5, width - 1, height - 1, 6);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, 9, height / 2);
    const texture = new THREE.CanvasTexture(canvas);
    texture.needsUpdate = true;
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false });
    const sprite = new THREE.Sprite(material);
    sprite.renderOrder = 31;
    sprite.userData.labelWidthPx = width;
    sprite.userData.labelHeightPx = height;
    return sprite;
  }

  function roundRect(ctx, x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + width, y, x + width, y + height, r);
    ctx.arcTo(x + width, y + height, x, y + height, r);
    ctx.arcTo(x, y + height, x, y, r);
    ctx.arcTo(x, y, x + width, y, r);
    ctx.closePath();
  }

  function makeStationMarker(id, pos, selected) {
    const group = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: selected ? 0xff5a00 : 0x12c2ff });
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), mat);
    sphere.userData.stationId = id;
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.65, 0.09, 8, 32),
      new THREE.MeshBasicMaterial({ color: selected ? 0xff5a00 : 0x12c2ff }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.userData.stationId = id;
    group.add(sphere, ring);
    group.position.copy(pos);
    group.userData.stationId = id;
    group.userData.stationMarker = true;
    group.userData.screenRadiusPx = selected ? 7.5 : 5.5;
    group.renderOrder = 24;
    return group;
  }

  function openPanorama(stationId) {
    const station = stations.find((s) => s.id === stationId);
    if (!station) return;
    selectedStationId = station.id;
    activePanoStationId = station.id;
    c.querySelector('#pcv-pano-title').textContent = station.name || 'Station';
    updatePanoImage(station);
    renderStations();
    setActiveView('station');
    resizePanoOverlay();
    drawPanoOverlay();
  }

  function closePanorama() {
    setActiveView('cloud');
    activePanoStationId = null;
    panoMeasureDraft = null;
    panoCanvas.classList.add('hidden');
    panoImg.removeAttribute('src');
    panoImg.classList.add('hidden');
    disposePanoramaMesh();
  }

  async function updatePanoImage(station) {
    const token = ++panoGenerationToken;
    const immediateUrl = station?.panoramaUrl || '';
    if (immediateUrl) {
      displayPanoramaUrl(
        immediateUrl,
        getStationImageHelp(station),
        station,
      );
      applyPanoTransform();
      return;
    }

    if (station?.panoramaBlob) {
      showPanoramaEmpty('Loading station panorama...', 'Reading embedded E57 image payload.');
      const embeddedUrl = await ensureEmbeddedStationPanorama(station);
      if (token !== panoGenerationToken || activePanoStationId !== station?.id) return;
      if (embeddedUrl) {
        displayPanoramaUrl(
          embeddedUrl,
          getStationImageHelp(station),
          station,
        );
        applyPanoTransform();
        return;
      }
    }

    if (token !== panoGenerationToken || activePanoStationId !== station?.id) return;
    showPanoramaEmpty('No embedded station panorama in this file.', 'This E57 has station positions but no panorama image payload we can display.');
  }

  async function ensureEmbeddedStationPanorama(station) {
    if (!station?.panoramaBlob || !station.panoramaFile) return '';
    if (station.panoramaUrl) return station.panoramaUrl;
    if (station.panoramaPromise) return station.panoramaPromise;

    const generationId = stationPanoramaGenerationId;
    station.panoramaPromise = (async () => {
      const { fileOffset, length, mime } = station.panoramaBlob;
      if (!Number.isFinite(fileOffset) || !Number.isFinite(length) || length <= 0) return '';
      const bytes = await readE57PagedBytes(
        station.panoramaFile,
        fileOffset + E57_BLOB_HEADER_BYTES,
        length,
        station.panoramaPageSize || 1024,
      );
      if (generationId !== stationPanoramaGenerationId || !stations.includes(station)) return '';
      const blob = new Blob([bytes], { type: mime || 'image/jpeg' });
      const url = URL.createObjectURL(blob);
      station.panoramaUrl = url;
      station.revokePanoramaUrl = true;
      return url;
    })().catch((err) => {
      console.warn('[pointcloud-viewer] embedded station panorama failed', station.name || station.id, err);
      return '';
    }).finally(() => {
      station.panoramaPromise = null;
    });
    return station.panoramaPromise;
  }

  function displayPanoramaUrl(url, helpText, station = null) {
    const helpEl = c.querySelector('#pcv-pano-help');
    panoMode = isStationPanoramic(station) ? 'sphere' : 'flat';
    panoYaw = 0;
    panoPitch = 0;
    panoZoom = 1;
    panoFlatZoom = 1;
    panoFlatX = 0;
    panoFlatY = 0;
    panoMeasureDraft = null;

    if (panoMode === 'sphere') {
      panoImg.removeAttribute('src');
      panoImg.classList.add('hidden');
      panoCanvas.classList.remove('hidden');
      void showSphericalPanorama(url);
    } else {
      panoCanvas.classList.add('hidden');
      panoImg.src = url;
      applyPanoTransform();
      panoImg.classList.remove('hidden');
      disposePanoramaMesh();
    }

    panoEmpty.classList.add('hidden');
    if (helpEl) helpEl.textContent = helpText;
    panoMeasureBtn.disabled = true;
    panoMeasureBtn.classList.add('disabled', 'hidden');
    resizePanoOverlay();
  }

  function showPanoramaEmpty(text, helpText) {
    const helpEl = c.querySelector('#pcv-pano-help');
    panoCanvas.classList.add('hidden');
    panoImg.removeAttribute('src');
    panoImg.classList.add('hidden');
    panoImg.style.transform = 'none';
    disposePanoramaMesh();
    panoEmpty.textContent = text;
    panoEmpty.classList.remove('hidden');
    if (helpEl) helpEl.textContent = helpText;
    panoMeasureBtn.disabled = true;
    panoMeasureBtn.classList.add('disabled');
  }

  function isStationPanoramic(station) {
    const representation = String(station?.panoramaBlob?.representation || station?.panoramaKind || '').toLowerCase();
    return representation.includes('spherical') || representation.includes('cylindrical') || !!station?.syntheticPanoramaUrl;
  }

  function getStationImageHelp(station) {
    if (isStationPanoramic(station) && station?.local) {
      return 'Embedded E57 panorama. Drag to look around, wheel or pinch to zoom.';
    }
    if (isStationPanoramic(station)) {
      return 'Embedded E57 panorama. Drag to look around, wheel or pinch to zoom.';
    }
    if (station?.local) {
      return 'Embedded E57 reference image. This is not a spherical panorama.';
    }
    return 'Embedded E57 station image.';
  }

  async function ensureSyntheticStationPanorama(station) {
    if (!station?.local || station.panoramaUrl) return station?.panoramaUrl || '';
    if (station.syntheticPanoramaUrl) return station.syntheticPanoramaUrl;
    if (station.syntheticPanoramaPromise) return station.syntheticPanoramaPromise;

    const generationId = stationPanoramaGenerationId;
    station.syntheticPanoramaStatus = 'generating';
    station.syntheticPanoramaPromise = buildSyntheticStationPanorama(station)
      .then((url) => {
        if (!url) {
          station.syntheticPanoramaStatus = 'empty';
          return '';
        }
        if (generationId !== stationPanoramaGenerationId || !stations.includes(station)) {
          revokeGeneratedStationPanorama(url);
          return '';
        }
        station.syntheticPanoramaUrl = url;
        station.syntheticPanoramaStatus = 'ready';
        return url;
      })
      .catch((err) => {
        station.syntheticPanoramaStatus = 'failed';
        throw err;
      })
      .finally(() => {
        station.syntheticPanoramaPromise = null;
      });
    return station.syntheticPanoramaPromise;
  }

  function startStationPanoramaPrebuild() {
    cancelStationPanoramaPrebuild();
    const missing = stations.filter((station) => station.local && !station.panoramaUrl && !station.syntheticPanoramaUrl);
    if (!missing.length) return;
    const task = {
      generationId: stationPanoramaGenerationId,
      cancelled: false,
    };
    stationPanoramaQueue = task;
    void (async () => {
      for (const station of missing) {
        if (task.cancelled || task.generationId !== stationPanoramaGenerationId) return;
        await waitForStationPanoramaIdle();
        if (task.cancelled || task.generationId !== stationPanoramaGenerationId) return;
        try {
          const url = await ensureSyntheticStationPanorama(station);
          if (url && activePanoStationId === station.id && activeView === 'station') {
            displayPanoramaUrl(url, 'Generated from nearby point cloud points. Drag to look around.');
            applyPanoTransform();
          }
        } catch (err) {
          console.warn('[pointcloud-viewer] station panorama prebuild failed', station.name || station.id, err);
        }
      }
      if (stationPanoramaQueue === task) stationPanoramaQueue = null;
    })();
  }

  function cancelStationPanoramaPrebuild() {
    if (stationPanoramaQueue) stationPanoramaQueue.cancelled = true;
    stationPanoramaQueue = null;
  }

  function waitForStationPanoramaIdle() {
    return new Promise((resolve) => {
      if ('requestIdleCallback' in window) {
        window.requestIdleCallback(
          () => window.setTimeout(resolve, STATION_PANO_PREBUILD_IDLE_MS),
          { timeout: 1500 },
        );
      } else {
        window.setTimeout(resolve, STATION_PANO_PREBUILD_IDLE_MS);
      }
    });
  }

  function clearGeneratedStationPanoramas() {
    for (const url of generatedStationPanoramaUrls) URL.revokeObjectURL(url);
    generatedStationPanoramaUrls.clear();
  }

  function revokeEmbeddedStationPanoramas() {
    for (const station of stations) {
      if (station.revokePanoramaUrl && station.panoramaUrl) {
        URL.revokeObjectURL(station.panoramaUrl);
      }
    }
  }

  function revokeGeneratedStationPanorama(url) {
    if (!generatedStationPanoramaUrls.delete(url)) return;
    URL.revokeObjectURL(url);
  }

  function canvasToGeneratedPanoramaUrl(canvas, type = 'image/jpeg', quality = 0.86) {
    return new Promise((resolve) => {
      if (!canvas.toBlob) {
        resolve(canvas.toDataURL(type, quality));
        return;
      }
      canvas.toBlob((blob) => {
        if (!blob) {
          resolve('');
          return;
        }
        const url = URL.createObjectURL(blob);
        generatedStationPanoramaUrls.add(url);
        resolve(url);
      }, type, quality);
    });
  }

  function yieldToBrowser() {
    return new Promise((resolve) => window.setTimeout(resolve, 0));
  }

  async function buildSyntheticStationPanorama(station) {
    if (!station?.local || !THREE) return '';
    const transient = [];
    const sources = await collectStationPanoramaSources(station, transient);
    const total = sources.reduce((sum, src) => sum + (src.position?.count || 0), 0);
    if (!total) {
      transient.forEach((geometry) => geometry.dispose?.());
      return '';
    }

    const width = SYNTH_PANO_WIDTH;
    const height = SYNTH_PANO_HEIGHT;
    const pixelCount = width * height;
    const depth = new Float32Array(pixelCount);
    depth.fill(Infinity);
    const rgba = new Uint8ClampedArray(pixelCount * 4);
    for (let i = 0; i < pixelCount; i += 1) {
      const j = i * 4;
      rgba[j] = 10;
      rgba[j + 1] = 10;
      rgba[j + 2] = 10;
      rgba[j + 3] = 255;
    }

    const origin = station.local;
    const stride = Math.max(1, Math.ceil(total / SYNTH_PANO_MAX_POINTS));
    let globalIndex = 0;
    let written = 0;
    let minDistance = Infinity;
    let maxDistance = 0;

    try {
      for (const source of sources) {
        const pos = source.position;
        const color = source.color || null;
        if (!pos) continue;
        for (let i = 0; i < pos.count; i += 1, globalIndex += 1) {
          if (globalIndex > 0 && globalIndex % 262144 === 0) await yieldToBrowser();
          if (globalIndex % stride !== 0) continue;
          const dx = pos.getX(i) - origin.x;
          const dy = pos.getY(i) - origin.y;
          const dz = pos.getZ(i) - origin.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (!Number.isFinite(d2) || d2 < 1e-8) continue;
          const dist = Math.sqrt(d2);
          const yaw = Math.atan2(dx, dy);
          const pitch = Math.asin(clamp(dz / dist, -1, 1));
          let x = Math.floor(((yaw + Math.PI) / (Math.PI * 2)) * width);
          const y = Math.floor(((Math.PI / 2 - pitch) / Math.PI) * height);
          if (x < 0) x += width;
          if (x >= width) x -= width;
          if (y < 0 || y >= height) continue;
          const index = y * width + x;
          if (dist >= depth[index]) continue;
          depth[index] = dist;
          minDistance = Math.min(minDistance, dist);
          maxDistance = Math.max(maxDistance, dist);
          const j = index * 4;
          if (color) {
            const r = clamp(color.getX(i), 0, 1);
            const g = clamp(color.getY(i), 0, 1);
            const b = clamp(color.getZ(i), 0, 1);
            const lum = Math.round((0.2126 * r + 0.7152 * g + 0.0722 * b) * 255);
            rgba[j] = lum;
            rgba[j + 1] = lum;
            rgba[j + 2] = lum;
          } else {
            rgba[j] = 180;
            rgba[j + 1] = 180;
            rgba[j + 2] = 180;
          }
          written += 1;
        }
      }
    } finally {
      transient.forEach((geometry) => geometry.dispose?.());
    }

    if (written < 64) return '';
    if (Number.isFinite(minDistance) && maxDistance > minDistance) {
      applyDepthContrastToSyntheticPanorama(rgba, depth, minDistance, maxDistance);
    }
    dilateSyntheticPanorama(rgba, depth, width, height);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
    return canvasToGeneratedPanoramaUrl(canvas, 'image/jpeg', 0.86);
  }

  async function collectStationPanoramaSources(station, transient = []) {
    const sources = collectVisiblePointSources();
    let total = sources.reduce((sum, src) => sum + (src.position?.count || 0), 0);
    if (!octreeCloud || !station?.local || total >= SYNTH_PANO_OCTREE_TARGET_POINTS) return sources;

    const loaded = new Set(octreeCloud.loaded.keys());
    const nearest = octreeCloud.nodes
      .filter((node) => !loaded.has(node.id))
      .map((node) => ({ node, d2: distanceSqToBox(station.local, node.box) }))
      .sort((a, b) => a.d2 - b.d2)
      .slice(0, 96);

    for (const { node } of nearest) {
      if (total >= SYNTH_PANO_OCTREE_TARGET_POINTS) break;
      try {
        const geometry = await loadOctreeGeometry(node, false);
        transient.push(geometry);
        const position = geometry.attributes?.position || null;
        if (!position?.count) continue;
        sources.push({ position, color: geometry.attributes?.color || null });
        total += position.count;
      } catch (err) {
        console.warn('[pointcloud-viewer] station panorama tile failed', node.id, err);
      }
    }
    return sources;
  }

  function distanceSqToBox(point, box) {
    if (!point || !box) return Infinity;
    const x = Math.max(box.min.x, Math.min(point.x, box.max.x));
    const y = Math.max(box.min.y, Math.min(point.y, box.max.y));
    const z = Math.max(box.min.z, Math.min(point.z, box.max.z));
    const dx = point.x - x;
    const dy = point.y - y;
    const dz = point.z - z;
    return dx * dx + dy * dy + dz * dz;
  }

  function collectVisiblePointSources() {
    const sources = [];
    const pushGeometry = (geometry) => {
      const position = geometry?.attributes?.position || null;
      if (!position?.count) return;
      sources.push({ position, color: geometry.attributes?.color || null });
    };
    if (octreeCloud) {
      pushGeometry(octreeCloud.rootObject?.geometry);
      for (const item of octreeCloud.loaded.values()) pushGeometry(item.object?.geometry);
    } else {
      pushGeometry(points?.geometry);
    }
    return sources;
  }

  function applyDepthContrastToSyntheticPanorama(rgba, depth, minDistance, maxDistance) {
    const logMin = Math.log(Math.max(1e-6, minDistance));
    const logSpan = Math.max(1e-6, Math.log(Math.max(minDistance + 1e-6, maxDistance)) - logMin);
    for (let i = 0; i < depth.length; i += 1) {
      if (!Number.isFinite(depth[i])) continue;
      const j = i * 4;
      const existing = rgba[j];
      const depthShade = 255 - clamp(((Math.log(Math.max(1e-6, depth[i])) - logMin) / logSpan) * 175, 0, 175);
      const value = Math.round(existing * 0.72 + depthShade * 0.28);
      rgba[j] = value;
      rgba[j + 1] = value;
      rgba[j + 2] = value;
    }
  }

  function dilateSyntheticPanorama(rgba, depth, width, height) {
    const copy = rgba.slice();
    const hasDepth = (x, y) => Number.isFinite(depth[y * width + ((x + width) % width)]);
    const sample = (x, y) => (y * width + ((x + width) % width)) * 4;
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = y * width + x;
        if (Number.isFinite(depth[idx])) continue;
        let sum = 0;
        let count = 0;
        for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const sx = x + ox;
          const sy = y + oy;
          if (!hasDepth(sx, sy)) continue;
          sum += copy[sample(sx, sy)];
          count += 1;
        }
        if (!count) continue;
        const value = Math.round(sum / count);
        const j = idx * 4;
        rgba[j] = value;
        rgba[j + 1] = value;
        rgba[j + 2] = value;
      }
    }
  }

  function applyPanoTransform() {
    if (panoMode === 'sphere') {
      renderPanoramaScene();
      return;
    }
    panoImg.style.transform = `translate(${panoFlatX}px, ${panoFlatY}px) scale(${panoFlatZoom})`;
  }

  async function showSphericalPanorama(url) {
    await setupPanoramaRenderer();
    if (panoMode !== 'sphere') return;
    disposePanoramaMesh();

    const texture = await loadPanoramaTexture(url).catch((err) => {
      console.warn('[pointcloud-viewer] station panorama texture failed', err);
      showPanoramaEmpty('Could not display station panorama.', 'The embedded image could not be decoded as a panorama texture.');
      return null;
    });
    if (!texture || panoMode !== 'sphere') return;

    panoTexture = texture;

    const geometry = new THREE.SphereGeometry(10, 96, 48);
    geometry.scale(-1, 1, 1);
    const material = new THREE.MeshBasicMaterial({ map: texture });
    panoMesh = new THREE.Mesh(geometry, material);
    panoScene.add(panoMesh);
    resizePanoOverlay();
    renderPanoramaScene();
  }

  function loadPanoramaTexture(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        try {
          const maxTexture = Math.max(1024, panoRenderer?.capabilities?.maxTextureSize || 4096);
          const scale = Math.min(1, maxTexture / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
          let source = img;
          if (scale < 1) {
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.floor((img.naturalWidth || img.width) * scale));
            canvas.height = Math.max(1, Math.floor((img.naturalHeight || img.height) * scale));
            const ctx = canvas.getContext('2d', { alpha: false });
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            source = canvas;
          }
          const texture = new THREE.Texture(source);
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.minFilter = THREE.LinearFilter;
          texture.magFilter = THREE.LinearFilter;
          texture.generateMipmaps = false;
          texture.needsUpdate = true;
          texture.userData = {
            sourceWidth: img.naturalWidth || img.width,
            sourceHeight: img.naturalHeight || img.height,
            textureWidth: source.width || img.width,
            textureHeight: source.height || img.height,
          };
          resolve(texture);
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => reject(new Error('Panorama image failed to load.'));
      img.decoding = 'async';
      img.src = url;
    });
  }

  async function setupPanoramaRenderer() {
    if (!THREE) {
      const libs = await loadLibs();
      THREE = libs.THREE;
    }
    if (!panoRenderer) {
      panoRenderer = new THREE.WebGLRenderer({
        canvas: panoCanvas,
        antialias: true,
        powerPreference: 'high-performance',
      });
      panoRenderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      panoScene = new THREE.Scene();
      panoCamera = new THREE.PerspectiveCamera(75, 1, 0.01, 100);
      panoCamera.rotation.order = 'YXZ';
    }
    resizePanoramaRenderer();
  }

  function resizePanoramaRenderer() {
    if (!panoRenderer || !panoCamera) return;
    const rect = panoStage.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width || 1));
    const height = Math.max(1, Math.floor(rect.height || 1));
    const current = panoRenderer.getSize(new THREE.Vector2());
    if (current.x !== width || current.y !== height) {
      panoRenderer.setSize(width, height, false);
    }
    panoCamera.aspect = width / Math.max(1, height);
    panoCamera.updateProjectionMatrix();
  }

  function renderPanoramaScene() {
    if (!panoRenderer || !panoScene || !panoCamera || panoMode !== 'sphere') return;
    updatePanoramaCamera();
    panoRenderer.render(panoScene, panoCamera);
  }

  function updatePanoramaCamera() {
    if (!panoCamera) return;
    panoCamera.fov = clamp(75 / Math.max(0.65, panoZoom), 22, 105);
    panoCamera.rotation.set(panoPitch, panoYaw, 0, 'YXZ');
    panoCamera.updateProjectionMatrix();
    panoCamera.updateMatrixWorld(true);
  }

  function requestPanoramaRender() {
    if (panoRenderRequested) return;
    panoRenderRequested = true;
    requestAnimationFrame(() => {
      panoRenderRequested = false;
      renderPanoramaScene();
    });
  }

  function disposePanoramaMesh() {
    if (panoMesh) {
      panoScene?.remove(panoMesh);
      panoMesh.geometry?.dispose?.();
      if (Array.isArray(panoMesh.material)) panoMesh.material.forEach((m) => m.dispose?.());
      else panoMesh.material?.dispose?.();
      panoMesh = null;
    }
    panoTexture?.dispose?.();
    panoTexture = null;
  }

  function disposePanoramaRenderer() {
    disposePanoramaMesh();
    panoRenderer?.dispose?.();
    panoRenderer = null;
    panoScene = null;
    panoCamera = null;
    panoCanvas.classList.add('hidden');
  }

  function resizePanoOverlay() {
    if (!panoOverlay || pano.classList.contains('hidden')) return;
    const rect = panoStage.getBoundingClientRect();
    panoOverlay.width = Math.max(1, Math.floor(rect.width * (window.devicePixelRatio || 1)));
    panoOverlay.height = Math.max(1, Math.floor(rect.height * (window.devicePixelRatio || 1)));
    panoOverlay.style.width = `${rect.width}px`;
    panoOverlay.style.height = `${rect.height}px`;
    resizePanoramaRenderer();
    renderPanoramaScene();
    drawPanoOverlay();
  }

  function drawPanoOverlay() {
    const ctx = panoOverlay.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const w = panoOverlay.width / dpr;
    const h = panoOverlay.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
  }

  function panoPointToDir(clientX, clientY) {
    if (panoMode === 'sphere' && panoCamera) {
      updatePanoramaCamera();
      const rect = panoStage.getBoundingClientRect();
      const ndc = new THREE.Vector3(
        ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
        -(((clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1),
        0.5,
      );
      const sceneDir = ndc.unproject(panoCamera).sub(panoCamera.position).normalize();
      const station = stations.find((s) => s.id === activePanoStationId);
      const localDir = panoSceneDirToE57Local(sceneDir, station);
      return panoLocalDirToWorld(localDir, station);
    }

    const rect = panoStage.getBoundingClientRect();
    const x = (clientX - rect.left) / Math.max(1, rect.width);
    const y = (clientY - rect.top) / Math.max(1, rect.height);
    const fovX = (Math.PI / 2) / panoZoom;
    const fovY = fovX * (rect.height / Math.max(1, rect.width));
    const yaw = panoYaw + (x - 0.5) * fovX;
    const pitch = clamp(panoPitch + (0.5 - y) * fovY, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);
    return new THREE.Vector3(
      Math.sin(yaw) * Math.cos(pitch),
      Math.cos(yaw) * Math.cos(pitch),
      Math.sin(pitch),
    ).normalize();
  }

  function worldDirToPanoPoint(dir, w, h) {
    if (panoMode === 'sphere' && panoCamera) {
      updatePanoramaCamera();
      const station = stations.find((s) => s.id === activePanoStationId);
      const localDir = panoWorldDirToLocal(dir, station);
      const sceneDir = e57LocalDirToPanoScene(localDir, station);
      const cameraForward = new THREE.Vector3(0, 0, -1).applyQuaternion(panoCamera.quaternion).normalize();
      if (sceneDir.dot(cameraForward) <= 0.01) return null;
      const projected = sceneDir.clone().project(panoCamera);
      if (projected.z < -1 || projected.z > 1 || Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1) return null;
      return { x: (projected.x * 0.5 + 0.5) * w, y: (-projected.y * 0.5 + 0.5) * h };
    }

    const yaw = Math.atan2(dir.x, dir.y);
    const pitch = Math.asin(clamp(dir.z, -1, 1));
    const fovX = (Math.PI / 2) / panoZoom;
    const fovY = fovX * (h / Math.max(1, w));
    let dx = yaw - panoYaw;
    while (dx > Math.PI) dx -= Math.PI * 2;
    while (dx < -Math.PI) dx += Math.PI * 2;
    const dy = pitch - panoPitch;
    if (Math.abs(dx) > fovX / 2 || Math.abs(dy) > fovY / 2) return null;
    return { x: (dx / fovX + 0.5) * w, y: (0.5 - dy / fovY) * h };
  }

  function panoSceneDirToE57Local(dir, station) {
    const uv = panoSceneDirToUv(dir);
    return e57UvToLocalDir(uv.u, uv.v, station);
  }

  function e57LocalDirToPanoScene(dir, station) {
    const uv = e57LocalDirToUv(dir, station);
    return panoUvToSceneDir(uv.u, uv.v);
  }

  function panoSceneDirToUv(dir) {
    const d = dir.clone().normalize();
    let u = Math.atan2(d.z, d.x) / TWO_PI;
    if (u < 0) u += 1;
    const v = Math.acos(clamp(d.y, -1, 1)) / Math.PI;
    return { u, v };
  }

  function panoUvToSceneDir(u, v) {
    const phi = u * TWO_PI;
    const theta = v * Math.PI;
    const sinTheta = Math.sin(theta);
    return new THREE.Vector3(
      Math.cos(phi) * sinTheta,
      Math.cos(theta),
      Math.sin(phi) * sinTheta,
    ).normalize();
  }

  function e57UvToLocalDir(u, v, station) {
    const spherical = getStationSphericalImageInfo(station);
    const azimuth = (u * spherical.width - spherical.width / 2) * spherical.pixelWidth;
    const elevation = (spherical.height / 2 - v * spherical.height) * spherical.pixelHeight;
    const cosElevation = Math.cos(elevation);
    return new THREE.Vector3(
      Math.cos(azimuth) * cosElevation,
      Math.sin(azimuth) * cosElevation,
      Math.sin(elevation),
    ).normalize();
  }

  function e57LocalDirToUv(dir, station) {
    const spherical = getStationSphericalImageInfo(station);
    const d = dir.clone().normalize();
    const azimuth = Math.atan2(d.y, d.x);
    const elevation = Math.asin(clamp(d.z, -1, 1));
    let u = (azimuth / spherical.pixelWidth + spherical.width / 2) / spherical.width;
    u = ((u % 1) + 1) % 1;
    const v = clamp((spherical.height / 2 - elevation / spherical.pixelHeight) / spherical.height, 0, 1);
    return { u, v };
  }

  function getStationSphericalImageInfo(station) {
    const blob = station?.panoramaBlob || {};
    const width = Math.max(1, Number(blob.width) || Number(panoTexture?.userData?.sourceWidth) || 1);
    const height = Math.max(1, Number(blob.height) || Number(panoTexture?.userData?.sourceHeight) || 1);
    const pixelWidth = Number(blob.pixelWidth) > 0 ? Number(blob.pixelWidth) : TWO_PI / width;
    const pixelHeight = Number(blob.pixelHeight) > 0 ? Number(blob.pixelHeight) : Math.PI / height;
    return { width, height, pixelWidth, pixelHeight };
  }

  function panoLocalDirToWorld(dir, station) {
    const q = stationQuaternion(station);
    return q ? dir.clone().applyQuaternion(q).normalize() : dir.clone().normalize();
  }

  function panoWorldDirToLocal(dir, station) {
    const q = stationQuaternion(station);
    return q ? dir.clone().applyQuaternion(q.clone().invert()).normalize() : dir.clone().normalize();
  }

  function stationQuaternion(station) {
    const r = station?.rotation;
    if (!r) return null;
    const q = new THREE.Quaternion(Number(r.x) || 0, Number(r.y) || 0, Number(r.z) || 0, Number(r.w) || 1);
    return q.lengthSq() > 0 ? q.normalize() : null;
  }

  function pickAlongRay(origin, dir, threshold) {
    const geometryPick = pickAlongRayFromRenderedGeometry(origin, dir, threshold);
    if (geometryPick) return geometryPick;

    let best = null;
    let bestScore = Infinity;
    const maxDistance = localBox ? localBox.getSize(new THREE.Vector3()).length() * 2 : Infinity;
    const thresholdSq = threshold * threshold;
    for (const p of samplePoints) {
      const op = p.clone().sub(origin);
      const t = op.dot(dir);
      if (t <= 0 || t > maxDistance) continue;
      const closest = origin.clone().addScaledVector(dir, t);
      const distSq = closest.distanceToSquared(p);
      if (distSq < thresholdSq) {
        const score = t + distSq / Math.max(threshold, 1e-9);
        if (score >= bestScore) continue;
        bestScore = score;
        best = p;
      }
    }
    return best ? best.clone() : null;
  }

  function pickAlongRayFromRenderedGeometry(origin, dir, threshold) {
    const pos = points?.geometry?.attributes?.position;
    if (!pos?.array || pos.count > FULL_GEOMETRY_STATION_PICK_LIMIT) return null;
    const arr = pos.array;
    const ox = origin.x;
    const oy = origin.y;
    const oz = origin.z;
    const dx = dir.x;
    const dy = dir.y;
    const dz = dir.z;
    const maxDistance = localBox ? localBox.getSize(new THREE.Vector3()).length() * 2 : Infinity;
    const thresholdSq = threshold * threshold;
    let bestIndex = -1;
    let bestScore = Infinity;
    for (let i = 0; i < pos.count; i += 1) {
      const j = i * 3;
      const vx = arr[j] - ox;
      const vy = arr[j + 1] - oy;
      const vz = arr[j + 2] - oz;
      const t = vx * dx + vy * dy + vz * dz;
      if (t <= 0 || t > maxDistance) continue;
      const lenSq = vx * vx + vy * vy + vz * vz;
      const distSq = Math.max(0, lenSq - t * t);
      if (distSq > thresholdSq) continue;
      const score = t + distSq / Math.max(threshold, 1e-9);
      if (score >= bestScore) continue;
      bestScore = score;
      bestIndex = j;
    }
    return bestIndex >= 0
      ? new THREE.Vector3(arr[bestIndex], arr[bestIndex + 1], arr[bestIndex + 2])
      : null;
  }

  function updateCursorOverlay() {
    if (!lastHover || !camera || !renderer) {
      cursorEl.classList.remove('active');
      return;
    }
    const p = lastHover.clone().project(camera.camera);
    if (p.z < -1 || p.z > 1) {
      cursorEl.classList.remove('active');
      return;
    }
    const rect = wrap.getBoundingClientRect();
    cursorEl.style.left = `${((p.x + 1) / 2) * rect.width}px`;
    cursorEl.style.top = `${((-p.y + 1) / 2) * rect.height}px`;
    cursorEl.classList.add('active');
  }

  function rayFromClient(clientX, clientY) {
    const ndc = clientToNdc(clientX, clientY);
    raycaster.setFromCamera(ndc, camera.camera);
    return raycaster.ray.clone();
  }

  function clientToNdc(clientX, clientY) {
    const rect = renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(
      ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
      -(((clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1),
    );
  }

  function computePickThreshold() {
    if (!camera || !localBox) return 0.1;
    const diag = localBox.getSize(new THREE.Vector3()).length() || 1;
    const worldPerPixel = camera.worldPerPixel();
    return Math.max(worldPerPixel * Math.max(10, Number(pointSizeInput.value) || DEFAULT_POINT_SIZE), diag / 4000);
  }

  function localToWorld(local) {
    return local.clone().add(worldOffset || new THREE.Vector3());
  }

  function formatDistance(v) {
    if (!Number.isFinite(v)) return '-';
    if (v >= 1000) return `${(v / 1000).toFixed(3)} km`;
    if (v >= 1) return `${v.toFixed(3)} m`;
    return `${(v * 1000).toFixed(1)} mm`;
  }

  function closeFile() {
    if (document.fullscreenElement === viewStack) {
      document.exitFullscreen().catch(() => {});
    }
    stopRender();
    clearSceneData();
    disposePanoramaRenderer();
    if (renderer) {
      renderer.dispose();
      renderer.domElement.remove();
    }
    resizeObserver?.dispose?.();
    resizeObserver = null;
    window.removeEventListener('resize', onResize);
    scene = null;
    renderer = null;
    camera = null;
    raycaster = null;
    shell.classList.add('hidden');
    dropEl.classList.remove('hidden');
    fileEl.textContent = 'No file';
    frame.setFile('');
    frame.closeSheet();
    statusEl.textContent = '';
    clearViewerFile('pointcloud');
  }

  function setMeasurementsPanelOpen(open) {
    side.classList.toggle('collapsed', !open);
    panelToggleBtn.classList.toggle('active', open);
    panelToggleBtn.setAttribute('aria-pressed', open ? 'true' : 'false');
  }

  function syncFullscreenButton() {
    const active = document.fullscreenElement === viewStack;
    fullscreenBtn.classList.toggle('active', active);
    const label = fullscreenBtn.querySelector('span');
    if (label) label.textContent = active ? 'Exit' : 'Full';
    requestAnimationFrame(onResize);
  }

  async function togglePointCloudFullscreen() {
    if (!viewStack) return;
    try {
      if (document.fullscreenElement === viewStack) await document.exitFullscreen();
      else await viewStack.requestFullscreen();
    } catch (err) {
      console.warn('[pointcloud-viewer] fullscreen failed', err);
    }
    syncFullscreenButton();
  }

  c.querySelector('[data-seg="pcv-mode"]').addEventListener('fw-change', (e) => {
    const mode = e.detail.value;
    if (mode === 'station') { openStationView(); return; }
    if (activeView === 'station') setActiveView('cloud');
    if ((mode === 'measure') !== (activeTool === 'measure')) setActiveTool('measure');
    syncModeSeg();
  });
  c.querySelector('#pcv-fit').addEventListener('click', fitToCloud);
  topViewBtn.addEventListener('click', () => setTopViewLocked(!topViewLocked));
  boxToggleBtn.addEventListener('click', () => setViewingBoxEnabled(!viewingBox.enabled));
  boxVisibilityBtn.addEventListener('click', () => {
    if (!viewingBox.enabled) return;
    viewingBox.visible = !viewingBox.visible;
    syncViewingBoxControls();
    updateBoxHelper();
  });
  c.querySelector('#pcv-close').addEventListener('click', closeFile);
  panelToggleBtn.addEventListener('click', () => setMeasurementsPanelOpen(side.classList.contains('collapsed')));
  fullscreenBtn.addEventListener('click', togglePointCloudFullscreen);
  document.addEventListener('fullscreenchange', syncFullscreenButton);
  setMeasurementsPanelOpen(!isCompactViewport());
  c.querySelector('#pcv-clear-measures').addEventListener('click', () => {
    measurements = [];
    measureDraft = null;
    renderMeasurements();
  });
  pointSizeInput.addEventListener('input', () => {
    if (pointMaterial) pointMaterial.size = Number(pointSizeInput.value) || DEFAULT_POINT_SIZE;
    localStorage.setItem(LS_POINT_SIZE, pointSizeInput.value);
  });
  colorModeSelect.addEventListener('change', () => {
    colorModeUserSet = true;
    pointColorMode = ['source', 'solid', 'height'].includes(colorModeSelect.value)
      ? colorModeSelect.value
      : 'source';
    if (pointColorMode === 'source' && !sourceColorAvailable) pointColorMode = 'height';
    applyPointColorMode();
  });
  solidColorInput.addEventListener('input', () => {
    solidPointColor = /^#[0-9a-f]{6}$/i.test(solidColorInput.value) ? solidColorInput.value : DEFAULT_SOLID_COLOR;
    localStorage.setItem(LS_SOLID_COLOR, solidPointColor);
    if (pointColorMode === 'solid') applyPointColorMode();
  });
  solidColorInput.disabled = pointColorMode !== 'solid';
  bgBtn.addEventListener('click', () => {
    setBackgroundStyle(bgStyle === 'light' ? 'dark' : 'light', { persist: true, userSet: true });
  });
  measuresEl.addEventListener('click', (e) => {
    const row = e.target.closest('[data-measure]');
    if (!row || !camera) return;
    const m = measurements.find((item) => item.id === row.dataset.measure);
    if (!m) return;
    const box = new THREE.Box3().setFromPoints([m.a, m.b]);
    camera.frame(box.min, box.max);
  });
  function openStationView() {
    const stationId = activePanoStationId || selectedStationId || stations[0]?.id || null;
    if (stationId) openPanorama(stationId);
    else {
      c.querySelector('#pcv-pano-title').textContent = 'Station';
      panoImg.removeAttribute('src');
      panoImg.classList.add('hidden');
      panoEmpty.textContent = 'No stations in this file.';
      panoEmpty.classList.remove('hidden');
      setActiveView('station');
    }
  }
  installPanoEvents();

  // ─── Fernwork One frame: file chip, panels, Display popover, Export, mobile bottom bar ───
  const frame = mountFrame(c, {
    viewerId: 'pointcloud',
    onClose: () => closeFile(),
    exportItems: () => [
      { group: 'Image', items: [
        { label: 'View as PNG', icon: 'image', sub: `${baseName(loadedFileName)}.png · the cloud as shown, without tools`, onSelect: () => void exportPng() },
      ] },
      { group: 'Data', items: [
        { label: 'Measurements as CSV', icon: 'file-spreadsheet', sub: measurements.length ? `${measurements.length} measurement${measurements.length === 1 ? '' : 's'}` : 'Measure something first', onSelect: () => exportMeasurementsCsv() },
      ] },
    ],
  });
  mirrorButtons(c);
  const displayBody = c.querySelector('[data-pcv-display-body]');
  const parking = c.querySelector('.gv-parking');
  c.querySelectorAll('[data-pcv-display]').forEach((btn) => btn.addEventListener('click', () => {
    openPopover(btn, displayBody, {
      label: 'Display', width: 260, placement: btn.closest('.gv-bottombar') ? 'top-end' : 'bottom-end',
      onClose: () => parking.prepend(displayBody),
    });
  }));
  // Phones: "Full screen" sits in this popover (the kit closes open popovers when full screen starts or ends and
  // opens new ones inside the full-screen frame); name the button after what it does now.
  const fullscreenMirror = displayBody.querySelector('[data-mirror="#pcv-fullscreen"]');
  document.addEventListener('fullscreenchange', () => {
    const label = fullscreenMirror?.querySelector('span');
    if (label) label.textContent = document.fullscreenElement === viewStack ? 'Exit full screen' : 'Full screen';
  });
  // Fit is also on the keyboard, like every other viewer (scoped to the visible tab).
  window.addEventListener('keydown', (e) => {
    if (!frame.isActive() || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
    if ((e.key === 'f' || e.key === 'F') && points) fitToCloud();
  });

  async function exportPng() {
    if (!renderer || !scene || !camera) return;
    // Render one clean frame (no cursor marker, no box handles) and read it back right away.
    const hidden = [];
    for (const obj of [boxGizmoGroup, boxHelper, measureGroup, stationGroup]) {
      if (obj && obj.visible) { obj.visible = false; hidden.push(obj); }
    }
    renderer.render(scene, camera.camera);
    const pending = new Promise((resolve) => renderer.domElement.toBlob(resolve, 'image/png'));
    for (const obj of hidden) obj.visible = true;
    const blob = await pending;
    if (!blob) { showToast('Could not export the view.', 'error'); return; }
    downloadBlob(blob, `${baseName(loadedFileName)}.png`);
  }
  function exportMeasurementsCsv() {
    if (!measurements.length) { showToast('No measurements to export yet.', 'info'); return; }
    const rows = [['#', '3D (m)', '2D (m)', 'dZ (m)', 'A x', 'A y', 'A z', 'B x', 'B y', 'B z', 'Source']];
    measurements.forEach((m, i) => {
      const a = localToWorld(m.a), b = localToWorld(m.b);
      rows.push([String(i + 1), getMeasure3d(m).toFixed(3), getMeasure2d(m).toFixed(3), (m.b.z - m.a.z).toFixed(3),
        a.x.toFixed(3), a.y.toFixed(3), a.z.toFixed(3), b.x.toFixed(3), b.y.toFixed(3), b.z.toFixed(3), m.mode === 'station' ? 'station' : 'cloud']);
    });
    const csv = rows.map((r) => r.join(',')).join('\n') + '\n';
    downloadBlob(new Blob([csv], { type: 'text/csv' }), `${baseName(loadedFileName)}-measurements.csv`);
  }

  createDropzone(dropEl, {
    message: dropMessage(),
    accept: ['.e57', '.ply', '.pcd', '.xyz', '.pts', '.txt', '.las', '.laz'],
    acceptLabel: 'E57, LAS, PLY, PCD, XYZ, PTS',
    multiple: false,
    viewerId: 'pointcloud',
    onFiles: async (files) => {
      try {
        await openFile(files[0]);
      } catch (err) {
        console.error('[pointcloud-viewer] load failed', err);
        const message = viewerFileErrorMessage(err, { fileName: files[0]?.name, format: 'point cloud' });
        emptyEl.textContent = message;
        emptyEl.classList.remove('hidden');
        showToast(message, 'error');
      }
    },
  });

  void bootstrapViewerWithRestore({
    viewerId: 'pointcloud',
    dropEl,
    shell,
    label: 'Loading point cloud viewer...',
    restoreLabel: 'Loading saved point cloud...',
    restore: (file) => openFile(file, { restore: true }),
    showSpinner: false,
  });

  function installPanoEvents() {
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let movedPx = 0;
    panoStage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (panoMode !== 'sphere' && panoMode !== 'flat') return;
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      movedPx = 0;
      panoStage.setPointerCapture?.(e.pointerId);
    });
    panoStage.addEventListener('pointermove', (e) => {
      if (!dragging || (panoMode !== 'sphere' && panoMode !== 'flat')) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      movedPx += Math.abs(dx) + Math.abs(dy);
      if (e.buttons === 1 && (Math.abs(dx) > 1 || Math.abs(dy) > 1)) {
        if (panoMode === 'sphere') {
          panoYaw += dx * 0.004 / panoZoom;
          panoPitch = clamp(panoPitch + dy * 0.004 / panoZoom, -Math.PI / 2 + 0.02, Math.PI / 2 - 0.02);
          requestPanoramaRender();
        } else {
          panoFlatX += dx;
          panoFlatY += dy;
          applyPanoTransform();
        }
        drawPanoOverlay();
      }
    });
    panoStage.addEventListener('pointerup', (e) => {
      if (panoMode !== 'sphere' && panoMode !== 'flat') return;
      dragging = false;
    });
    panoStage.addEventListener('pointercancel', () => {
      dragging = false;
    });
    panoStage.addEventListener('wheel', (e) => {
      if (panoMode !== 'sphere' && panoMode !== 'flat') return;
      e.preventDefault();
      if (panoMode === 'sphere') {
        panoZoom = clamp(panoZoom * Math.pow(1.001, -e.deltaY), 0.7, 4);
        requestPanoramaRender();
      } else {
        const prev = panoFlatZoom;
        panoFlatZoom = clamp(panoFlatZoom * Math.pow(1.001, -e.deltaY), 0.35, 8);
        const rect = panoStage.getBoundingClientRect();
        const dx = e.clientX - rect.left - rect.width / 2 - panoFlatX;
        const dy = e.clientY - rect.top - rect.height / 2 - panoFlatY;
        const ratio = panoFlatZoom / Math.max(0.001, prev);
        panoFlatX -= dx * (ratio - 1);
        panoFlatY -= dy * (ratio - 1);
        applyPanoTransform();
      }
      drawPanoOverlay();
    }, { passive: false });
  }
}

function parseTextPointCloud(buf, ext) {
  const text = new TextDecoder().decode(buf);
  const lines = text.split(/\r?\n/);
  const positions = [];
  const colors = [];
  let accepted = 0;
  let lineIndex = 0;
  if (ext === 'pts' && /^\s*\d+\s*$/.test(lines[0] || '')) lineIndex = 1;
  const stride = Math.max(1, Math.ceil(lines.length / MAX_TEXT_POINTS));
  for (; lineIndex < lines.length; lineIndex += stride) {
    const line = lines[lineIndex].trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/[\s,;]+/).map(Number);
    if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n))) continue;
    positions.push(parts[0], parts[1], parts[2]);
    if (parts.length >= 6 && parts.slice(3, 6).every((n) => Number.isFinite(n))) {
      colors.push(clamp(parts[3] / 255, 0, 1), clamp(parts[4] / 255, 0, 1), clamp(parts[5] / 255, 0, 1));
    }
    accepted += 1;
  }
  if (!accepted) throw new Error('No XYZ points found in text file');
  const THREE = window.THREE;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (colors.length === positions.length) {
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  }
  return geometry;
}

function buildPointSample(geometry, stride) {
  const pos = geometry.attributes.position;
  const out = [];
  const THREE = window.THREE;
  for (let i = 0; i < pos.count; i += stride) {
    out.push(new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
  }
  return out;
}

async function extractE57Metadata(file) {
  try {
    const header = await readE57Header(file);
    const xmlBytes = await readE57PagedBytes(file, header.xmlOffset, header.xmlLength, header.pageSize);
    const xml = new TextDecoder().decode(xmlBytes);
    const summary = parseE57SummaryFromXml(xml);
    const stations = xml ? parseE57StationsFromXml(xml, file, header) : [];
    return {
      stations,
      pointCount: summary.pointCount,
      scans: summary.scans,
      fields: summary.fields,
      hasSourceColors: fieldsIncludeColor(summary.fields),
      meta: {
        version: `${header.major}.${header.minor}`,
        scans: summary.scans.length ? String(summary.scans.length) : '',
        points: summary.pointCount ? summary.pointCount.toLocaleString('en-US') : '',
        fields: summary.fields.length ? summary.fields.join(', ') : '',
        stations: stations.length ? String(stations.length) : '',
        e57Metadata: xml ? 'XML parsed from file header' : '',
      },
    };
  } catch (err) {
    console.warn('[pointcloud-viewer] E57 metadata unavailable', err);
    return null;
  }
}

function fieldsIncludeColor(fields = []) {
  const names = new Set(fields.map((field) => String(field).toLowerCase()));
  return names.has('colorred') && names.has('colorgreen') && names.has('colorblue');
}

async function readE57Header(file) {
  const buf = await file.slice(0, 48).arrayBuffer();
  if (buf.byteLength < 48) throw new Error('Invalid E57 header');
  const bytes = new Uint8Array(buf);
  const signature = new TextDecoder('ascii').decode(bytes.slice(0, 8));
  if (signature !== 'ASTM-E57') throw new Error('Invalid E57 signature');
  const view = new DataView(buf);
  const major = view.getUint32(8, true);
  const minor = view.getUint32(12, true);
  const fileLength = getUint64(view, 16);
  const xmlOffset = getUint64(view, 24);
  const xmlLength = getUint64(view, 32);
  const pageSize = view.getUint32(40, true) || 1024;
  if (!Number.isFinite(xmlOffset) || !Number.isFinite(xmlLength) || xmlOffset <= 0 || xmlLength <= 0) {
    throw new Error('E57 XML section is missing');
  }
  return { major, minor, fileLength, xmlOffset, xmlLength, pageSize };
}

function getUint64(view, offset) {
  if (typeof view.getBigUint64 === 'function') {
    return Number(view.getBigUint64(offset, true));
  }
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 0x100000000 + lo;
}

async function readE57PagedBytes(file, physicalOffset, logicalLength, pageSize) {
  const payloadSize = Math.max(1, pageSize - 4);
  const chunks = [];
  let remaining = logicalLength;
  let position = physicalOffset;
  let total = 0;

  while (remaining > 0) {
    const pageStart = Math.floor(position / pageSize) * pageSize;
    const pageDataEnd = pageStart + payloadSize;
    if (position >= pageDataEnd) {
      position = pageStart + pageSize;
      continue;
    }
    const take = Math.min(remaining, pageDataEnd - position);
    const chunk = new Uint8Array(await file.slice(position, position + take).arrayBuffer());
    chunks.push(chunk);
    remaining -= take;
    total += chunk.byteLength;
    position += take;
    if (position >= pageDataEnd) position = pageStart + pageSize;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function parseE57SummaryFromXml(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const data3D = [...doc.getElementsByTagName('*')].find((el) => localName(el) === 'data3d');
  const scans = [];
  const fields = new Set();
  if (!data3D) return { scans, fields: [], pointCount: 0 };

  for (const scanEl of childElements(data3D).filter((el) => localName(el) === 'vectorchild')) {
    const pointsEl = directChild(scanEl, 'points');
    if (!pointsEl) continue;
    const recordCount = Number(pointsEl.getAttribute('recordCount') || 0) || 0;
    const fileOffset = Number(pointsEl.getAttribute('fileOffset') || 0) || 0;
    const prototype = directChild(pointsEl, 'prototype');
    if (prototype) {
      for (const field of childElements(prototype)) fields.add(localName(field));
    }
    scans.push({
      name: textOf(directChild(scanEl, 'name')) || `Scan ${scans.length + 1}`,
      points: recordCount,
      fileOffset,
    });
  }

  return {
    scans,
    fields: [...fields],
    pointCount: scans.reduce((sum, scan) => sum + scan.points, 0),
  };
}

function parseE57StationsFromXml(xml, file = null, header = null) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const all = [...doc.getElementsByTagName('*')];
  const data3D = all.find((el) => localName(el) === 'data3d');
  const candidates = data3D
    ? childElements(data3D).filter((el) => localName(el) === 'vectorchild' && findDesc(el, 'pose'))
    : all.filter((el) => localName(el) === 'vectorchild' && findDesc(el, 'pose'));
  const THREE = window.THREE;
  const scanStations = candidates.map((el, i) => {
    const pose = readE57Pose(el, THREE);
    return {
      id: `e57-station-${i + 1}`,
      name: textOf(findDesc(el, 'name')) || textOf(findDesc(el, 'guid')) || `Station ${i + 1}`,
      local: pose.local,
      rotation: pose.rotation,
    };
  });
  return [...scanStations, ...parseE57ImageStations(doc, file, header, scanStations.length)];
}

function parseE57ImageStations(doc, file, header, offset = 0) {
  const images2D = [...doc.getElementsByTagName('*')].find((el) => localName(el) === 'images2d');
  if (!images2D) return [];
  const THREE = window.THREE;
  const stations = [];

  for (const imageEl of childElements(images2D).filter((el) => localName(el) === 'vectorchild')) {
    const representation = findE57ImageRepresentation(imageEl);
    const blobEl = representation ? findE57ImageBlob(representation) : null;
    const fileOffset = Number(blobEl?.getAttribute('fileOffset') || NaN);
    const length = Number(blobEl?.getAttribute('length') || NaN);
    if (!blobEl || !Number.isFinite(fileOffset) || !Number.isFinite(length) || length <= 0) continue;

    const pose = findDesc(imageEl, 'pose') ? readE57Pose(imageEl, THREE) : null;
    const index = offset + stations.length + 1;
    stations.push({
      id: `e57-image-${index}`,
      name: textOf(findDesc(imageEl, 'name')) || textOf(findDesc(imageEl, 'guid')) || `Station image ${index}`,
      ...(pose ? { local: pose.local, rotation: pose.rotation } : {}),
      panoramaBlob: {
        fileOffset,
        length,
        mime: localName(blobEl) === 'pngimage' ? 'image/png' : 'image/jpeg',
        width: numberText(findDesc(representation, 'imageWidth'), 0),
        height: numberText(findDesc(representation, 'imageHeight'), 0),
        pixelWidth: numberText(findDesc(representation, 'pixelWidth'), 0),
        pixelHeight: numberText(findDesc(representation, 'pixelHeight'), 0),
        representation: localName(representation),
      },
      panoramaFile: file,
      panoramaPageSize: header?.pageSize || 1024,
    });
  }

  return stations;
}

function findE57ImageRepresentation(imageEl) {
  return childElements(imageEl).find((el) => localName(el).endsWith('representation')) || null;
}

function findE57ImageBlob(representation) {
  return [...representation.getElementsByTagName('*')].find((el) => {
    const name = localName(el);
    return (name === 'jpegimage' || name === 'pngimage') && el.getAttribute('fileOffset');
  });
}

function readE57Pose(el, THREE) {
  const pose = findDesc(el, 'pose');
  const t = findDesc(pose, 'translation');
  const r = findDesc(pose, 'rotation');
  const x = numberText(findDesc(t, 'x'), 0);
  const y = numberText(findDesc(t, 'y'), 0);
  const z = numberText(findDesc(t, 'z'), 0);
  const qx = numberText(findDesc(r, 'x'), 0);
  const qy = numberText(findDesc(r, 'y'), 0);
  const qz = numberText(findDesc(r, 'z'), 0);
  const qw = numberText(findDesc(r, 'w'), 1);
  return {
    local: new THREE.Vector3(x, y, z),
    rotation: { x: qx, y: qy, z: qz, w: qw },
  };
}

function mergeStations(existing, incoming) {
  const base = incoming.length ? existing.filter((s) => !s.generated) : existing;
  const byKey = new Map(base.map((s) => [stationKey(s), s]));
  for (const s of incoming) {
    const key = stationKey(s);
    if (byKey.has(key)) byKey.set(key, mergeStationData(byKey.get(key), s));
    else byKey.set(key, s);
  }
  return [...byKey.values()];
}

function stationKey(s) {
  if (!s.local) return `image:${s.panoramaBlob?.fileOffset || s.id || s.name || ''}`;
  return `${s.name || ''}:${s.local.x.toFixed(3)}:${s.local.y.toFixed(3)}:${s.local.z.toFixed(3)}`;
}

function mergeStationData(a, b) {
  if (!a) return b;
  if (!b) return a;
  return {
    ...a,
    ...b,
    id: a.id || b.id,
    name: a.name || b.name,
    local: a.local || b.local,
    rotation: b.panoramaBlob ? (b.rotation || a.rotation) : (a.rotation || b.rotation),
    panoramaBlob: a.panoramaBlob || b.panoramaBlob,
    panoramaFile: a.panoramaFile || b.panoramaFile,
    panoramaPageSize: a.panoramaPageSize || b.panoramaPageSize,
    panoramaUrl: a.panoramaUrl || b.panoramaUrl,
    revokePanoramaUrl: a.revokePanoramaUrl || b.revokePanoramaUrl,
    syntheticPanoramaUrl: a.syntheticPanoramaUrl || b.syntheticPanoramaUrl,
    syntheticPanoramaStatus: a.syntheticPanoramaStatus || b.syntheticPanoramaStatus,
  };
}

function localName(el) {
  return String(el?.localName || el?.nodeName || '').toLowerCase();
}

function childElements(el) {
  return [...(el?.children || [])];
}

function directChild(el, name) {
  name = name.toLowerCase();
  return childElements(el).find((child) => localName(child) === name) || null;
}

function findDesc(el, name) {
  if (!el) return null;
  name = name.toLowerCase();
  return [...el.getElementsByTagName('*')].find((child) => localName(child) === name) || null;
}

function textOf(el) {
  return (el?.textContent || '').trim();
}

function numberText(el, fallback) {
  const n = Number(textOf(el));
  return Number.isFinite(n) ? n : fallback;
}

function distanceSqToRay(point, ray) {
  const v = point.clone().sub(ray.origin);
  const t = v.dot(ray.direction);
  if (t < 0) return Infinity;
  const closest = ray.origin.clone().addScaledVector(ray.direction, t);
  return closest.distanceToSquared(point);
}

function isCompactViewport() {
  return window.innerWidth <= 620;
}

function formatCount(value, compact = false) {
  const n = Number(value) || 0;
  if (!compact) return n.toLocaleString('en-US');
  if (Math.abs(n) >= 1_000_000) return `${trimFixed(n / 1_000_000, Math.abs(n) >= 10_000_000 ? 0 : 1)}M`;
  if (Math.abs(n) >= 1_000) return `${trimFixed(n / 1_000, Math.abs(n) >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(n));
}

function trimFixed(value, digits) {
  return value.toFixed(digits).replace(/\.0$/, '');
}

function formatVector(v) {
  if (!v) return '-';
  return `${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)}`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

class CursorCameraController {
  constructor(THREE, width, height) {
    this.THREE = THREE;
    this.isoYaw = Math.PI / 4;
    this.isoPitch = Math.atan(1 / Math.sqrt(2));
    this.topPitch = Math.PI / 2 - 0.01;
    this.target = new THREE.Vector3();
    this.lastGoodTarget = new THREE.Vector3();
    this.lastGoodCameraPosition = new THREE.Vector3();
    this.yaw = this.isoYaw;
    this.pitch = this.isoPitch;
    this.distance = 50;
    this.orthoHeight = 50;
    this.sceneScale = 50;
    this.lastGoodYaw = this.isoYaw;
    this.lastGoodPitch = this.isoPitch;
    this.lastGoodDistance = 50;
    this.lastGoodOrthoHeight = 50;
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.001, 1e9);
    this.updateProjectionFrustum();
    this.update();
  }

  setViewportSize(width, height) {
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    this.updateProjectionFrustum();
  }

  orbit(deltaYaw, deltaPitch) {
    this.yaw += deltaYaw;
    this.pitch = clamp(this.pitch + deltaPitch, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);
    this.update();
  }

  orbitAround(deltaYaw, deltaPitch, pivot) {
    if (!isFiniteVector(pivot)) return;
    let effectivePitch = deltaPitch;
    const limit = Math.PI / 2 - 0.01;
    if (this.pitch + deltaPitch > limit) effectivePitch = limit - this.pitch;
    if (this.pitch + deltaPitch < -limit) effectivePitch = -limit - this.pitch;
    const rightAxis = new this.THREE.Vector3(Math.cos(this.yaw), Math.sin(this.yaw), 0);
    const pitchQuat = new this.THREE.Quaternion().setFromAxisAngle(rightAxis, -effectivePitch);
    const yawQuat = new this.THREE.Quaternion().setFromAxisAngle(new this.THREE.Vector3(0, 0, 1), deltaYaw);
    const quat = yawQuat.multiply(pitchQuat);
    this.target.sub(pivot).applyQuaternion(quat).add(pivot);
    this.yaw += deltaYaw;
    this.pitch += effectivePitch;
    this.update();
  }

  panPixels(deltaX, deltaY) {
    this.camera.updateMatrixWorld();
    const right = new this.THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    const up = new this.THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();
    const worldPerPixel = this.worldPerPixel();
    this.target.addScaledVector(right, -deltaX * worldPerPixel);
    this.target.addScaledVector(up, deltaY * worldPerPixel);
    this.update();
  }

  panAnchorToPointer(anchor, ndcX, ndcY) {
    if (!isFiniteVector(anchor)) return false;
    this.camera.updateMatrixWorld();
    const viewDir = new this.THREE.Vector3();
    this.camera.getWorldDirection(viewDir);
    const plane = new this.THREE.Plane().setFromNormalAndCoplanarPoint(viewDir, anchor);
    const ndc = new this.THREE.Vector3(clamp(ndcX, -3, 3), clamp(ndcY, -3, 3), 0).unproject(this.camera);
    const isOrtho = this.camera.isOrthographicCamera;
    const ray = new this.THREE.Ray(
      isOrtho ? ndc.clone() : this.camera.position.clone(),
      isOrtho ? viewDir.clone().normalize() : ndc.sub(this.camera.position).normalize(),
    );
    const hit = new this.THREE.Vector3();
    if (!ray.intersectPlane(plane, hit)) return false;
    this.target.add(anchor.clone().sub(hit));
    this.update();
    return true;
  }

  zoom(factor) {
    if (!Number.isFinite(factor) || factor <= 0) return;
    this.orthoHeight = this.nextZoomHeight(factor);
    this.updateProjectionFrustum();
    this.update();
  }

  zoomAt(factor, anchor) {
    if (!Number.isFinite(factor) || factor <= 0 || !isFiniteVector(anchor)) return;
    const next = this.nextZoomHeight(factor);
    if (next === this.orthoHeight) return;
    const actual = next / this.orthoHeight;
    this.target.sub(anchor).multiplyScalar(actual).add(anchor);
    this.orthoHeight = next;
    this.updateProjectionFrustum();
    this.update();
  }

  frame(min, max) {
    if (!isFiniteVector(min) || !isFiniteVector(max)) return;
    this.target.set((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2);
    const size = new this.THREE.Vector3().subVectors(max, min).length();
    this.sceneScale = Math.max(1e-6, size);
    this.distance = clamp(Math.max(1, size * 1.8), 1e-5, 1e8);
    // Fit the cloud's width too: on a portrait phone stage the view is narrower than it is high.
    const aspect = this.viewportWidth / Math.max(1, this.viewportHeight);
    this.orthoHeight = clamp(Math.max(1e-6, size * 1.08 * Math.max(1, 1 / aspect)), 1e-5, 1e8);
    this.pitch = this.isoPitch;
    this.yaw = this.isoYaw;
    this.updateProjectionFrustum();
    this.update();
  }

  setTopView() {
    this.pitch = this.topPitch;
    this.yaw = 0;
    this.update();
  }

  worldPerPixel() {
    return this.orthoHeight / this.viewportHeight;
  }

  worldPerPixelAt(point) {
    return this.worldPerPixel();
  }

  screenWeightForRadius(radius, center) {
    return Math.max(1e-9, radius) / Math.max(1e-9, this.worldPerPixel() * 100);
  }

  getViewSize() {
    const aspect = this.viewportWidth / Math.max(1, this.viewportHeight);
    return {
      width: this.orthoHeight * aspect,
      height: this.orthoHeight,
    };
  }

  getViewQuaternion() {
    this.camera.updateMatrixWorld(true);
    const right = new this.THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    const up = new this.THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();
    const back = new this.THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 2).normalize();
    const basis = new this.THREE.Matrix4().makeBasis(right, up, back);
    return new this.THREE.Quaternion().setFromRotationMatrix(basis);
  }

  update() {
    if (!isFiniteVector(this.target) || !Number.isFinite(this.yaw) || !Number.isFinite(this.pitch)) {
      this.restoreLastGood();
      return;
    }
    this.pitch = clamp(this.pitch, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);
    this.distance = clamp(this.distance, 1e-5, 1e8);
    const cp = Math.cos(this.pitch);
    const offset = new this.THREE.Vector3(
      this.distance * cp * Math.sin(this.yaw),
      -this.distance * cp * Math.cos(this.yaw),
      this.distance * Math.sin(this.pitch),
    );
    this.camera.position.copy(this.target).add(offset);
    this.applyZUpOrientation();
    this.camera.near = Math.max(1e-5, Math.min(10, this.distance / 10000));
    this.camera.far = Math.max(1_000_000, Math.min(1e9, Math.max(this.distance, this.sceneScale) * 10000));
    this.camera.updateProjectionMatrix();
    this.lastGoodTarget.copy(this.target);
    this.lastGoodCameraPosition.copy(this.camera.position);
    this.lastGoodYaw = this.yaw;
    this.lastGoodPitch = this.pitch;
    this.lastGoodDistance = this.distance;
    this.lastGoodOrthoHeight = this.orthoHeight;
  }

  restoreLastGood() {
    this.target.copy(this.lastGoodTarget);
    this.yaw = this.lastGoodYaw;
    this.pitch = this.lastGoodPitch;
    this.distance = this.lastGoodDistance;
    this.orthoHeight = this.lastGoodOrthoHeight;
    this.updateProjectionFrustum();
    this.camera.position.copy(this.lastGoodCameraPosition);
    this.applyZUpOrientation();
  }

  applyZUpOrientation() {
    const T = this.THREE;
    const forward = this.target.clone().sub(this.camera.position).normalize();
    if (!isFiniteVector(forward) || forward.lengthSq() < 1e-12) return;
    const worldUp = new T.Vector3(0, 0, 1);
    const right = forward.clone().cross(worldUp);
    if (right.lengthSq() < 1e-12) {
      right.set(Math.cos(this.yaw), Math.sin(this.yaw), 0);
    }
    right.normalize();
    const up = right.clone().cross(forward).normalize();
    const back = forward.clone().multiplyScalar(-1);
    const basis = new T.Matrix4().makeBasis(right, up, back);
    this.camera.quaternion.setFromRotationMatrix(basis);
    this.camera.up.copy(up);
    this.camera.updateMatrixWorld(true);
  }

  nextZoomHeight(factor) {
    const minHeight = Math.max(1e-5, this.sceneScale * 1e-7);
    const maxHeight = 1e8;
    const desired = this.orthoHeight * factor;
    const minStep = Math.max(this.orthoHeight * 0.015, this.sceneScale * 1e-7);
    let next = desired;
    if (factor < 1 && desired > this.orthoHeight - minStep) {
      next = this.orthoHeight - minStep;
    } else if (factor > 1 && desired < this.orthoHeight + minStep) {
      next = this.orthoHeight + minStep;
    }
    return clamp(next, minHeight, maxHeight);
  }

  updateProjectionFrustum() {
    if (!this.camera?.isOrthographicCamera) return;
    const aspect = this.viewportWidth / Math.max(1, this.viewportHeight);
    const halfH = Math.max(1e-9, this.orthoHeight) / 2;
    const halfW = halfH * aspect;
    this.camera.left = -halfW;
    this.camera.right = halfW;
    this.camera.top = halfH;
    this.camera.bottom = -halfH;
    this.camera.updateProjectionMatrix();
  }
}

function isFiniteVector(v) {
  return !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}
