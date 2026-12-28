/**
 * Fernwork — STL / OBJ / PLY / 3MF 3D Viewer
 *
 * Three.js r160 removed its UMD `examples/js/` bundle, so everything (Three
 * itself + its JSM addons) is now loaded as ES modules via esm.sh. This also
 * guarantees that THREE instances across modules share the same identity.
 *
 * Features:
 *   - Orbit / pan / zoom (damped)
 *   - Fit-to-view + camera presets (Front / Top / Iso)
 *   - Wireframe / flat-shade / axes toggles
 *   - Color picker for the mesh
 *   - Light / dark background
 *   - Triangle / vertex stats in the status row
 *   - Supports STL (ASCII + binary), OBJ, PLY (ASCII + binary), 3MF (zip)
 *
 * UI: shares the v2 viewer chrome with the DXF / IFC viewers — a
 * single-row toolbar of custom dropdowns (View / Options / Background)
 * + Close file, a status info-row beneath it, and the canvas full-
 * width below. There's no panels row because the STL viewer has no
 * per-element selection or measurements to surface.
 *
 * Camera convention: Z is up. STL / PLY / 3MF / OBJ files exported by
 * engineering / CAD / scanning tools almost always treat Z as the
 * vertical axis. Setting DEFAULT_UP and camera.up before OrbitControls
 * is constructed locks the orbit pivot to the model's vertical, so
 * the horizon stays stable when the user rotates around — without
 * this the camera flips at the up pole and the model appears to roll.
 *
 * All loaders are free-software (MIT).
 */

import { createDropzone } from '../../../assets/dropzone.js';
import { saveViewerFile, loadViewerFile, clearViewerFile, showViewerSpinner, hideViewerSpinner, bootstrapViewerWithRestore } from '../../../assets/viewer-session.js';
import { showToast } from '../../../assets/toast.js';
import { ViewerFileError, viewerFileErrorMessage } from './viewer-errors.js';
import { showToastIfVisible } from '../../../assets/viewer-session.js';
import { readFileAsArrayBuffer } from '../../../assets/utils.js';
import { frameHtml, mountFrame, btnHtml, zoomHtml, gicon, openMenu, openPopover, isMobile, downloadBlob, baseName, isTypingTarget, formatInt, fitCameraToBox, dropMessage } from './geo-frame.js';
import { stableResize } from '../../../assets/kit/stable-resize.js';

const LS_BG_KEY = 'oo-stl-bg';
const LS_COLOR_KEY = 'oo-stl-color';

let _loaded = null;
async function loadLibs() {
  if (_loaded) return _loaded;
  _loaded = (async () => {
    const { THREE, OrbitControls, STLLoader, OBJLoader, PLYLoader, ThreeMFLoader } = await import('../../vendor/three-0.160.0/three-viewers.js');
    window.THREE = window.THREE || THREE;
    return { THREE, OrbitControls, STLLoader, OBJLoader, PLYLoader, ThreeMFLoader };
  })();
  return _loaded;
}

export function initStlViewer(containerId) {
  const c = document.getElementById(containerId);
  if (!c) return;

  // Initial colour: restore the user's last pick or fall back to the
  // accent teal. Stashed before innerHTML so the markup template can
  // bake it into the colour input's `value`.
  let initialColor = '#1599b8';
  try {
    const saved = localStorage.getItem(LS_COLOR_KEY);
    if (typeof saved === 'string' && /^#[0-9a-fA-F]{6}$/.test(saved)) initialColor = saved;
  } catch { /* ignore */ }

  c.innerHTML = frameHtml({
    id: 'stl',
    label: '3D model',
    fileIcon: 'box',
    dropAttrs: 'id="stlv-drop" class="gv-empty hidden"',
    shellAttrs: 'id="stlv-shell" class="stlv-shell gv-frame fw-workbench hidden"',
    tools: `
      <div class="gv-tools gv-hide-mobile" role="group" aria-label="Camera presets">
        ${btnHtml({ icon: 'box', label: 'Iso', title: 'Iso: 3/4 view', attrs: 'data-action="iso"' })}
        ${btnHtml({ label: 'Front', title: 'Front view', attrs: 'data-action="front"' })}
        ${btnHtml({ label: 'Top', title: 'Top view', attrs: 'data-action="top"' })}
      </div>`,
    end: `
      ${btnHtml({ cls: 'gv-hide-mobile', icon: 'sliders-horizontal', label: 'Options', title: 'Display options', attrs: 'data-stl-options aria-haspopup="dialog" aria-expanded="false"' })}
      ${btnHtml({ icon: 'download', label: 'Export', title: 'Export', attrs: 'data-export aria-haspopup="menu" aria-expanded="false"', cls: 'gv-export' })}`,
    stage: `
      <div class="xv-canvas-wrap gv-canvas-wrap" id="stlv-canvas-wrap"></div>
      ${zoomHtml({ value: '' }).replace('<span class="fw-zoom__pct gv-zoom__value" aria-live="off"></span>', '')}
      <div class="gv-parking" hidden>
        <div class="gv-options" data-stl-options-body>
          <label class="fw-toggle gv-toggle"><input type="checkbox" id="stlv-wireframe"><span>Wireframe <span class="gv-muted">edges only</span></span></label>
          <label class="fw-toggle gv-toggle"><input type="checkbox" id="stlv-flat" checked><span>Flat shading <span class="gv-muted">faceted look</span></span></label>
          <label class="fw-toggle gv-toggle"><input type="checkbox" id="stlv-axes"><span>Axes <span class="gv-muted">XYZ helper</span></span></label>
          <label class="gv-options__row"><span class="fw-field__label">Mesh colour</span>
            <input type="color" id="stlv-color" value="${initialColor}" aria-label="Mesh colour" class="gv-color"></label>
          <div class="gv-options__row"><span class="fw-field__label">Background</span>
            <div class="fw-seg gv-seg" role="radiogroup" aria-label="Background">
              <button type="button" class="fw-seg__opt xv-dd-item" role="radio" data-value="dark" aria-checked="false">Dark</button>
              <button type="button" class="fw-seg__opt xv-dd-item" role="radio" data-value="light" aria-checked="false">Light</button>
            </div></div>
        </div>
        <button type="button" id="stlv-close" tabindex="-1" aria-hidden="true">Close file</button>
      </div>`,
    status: `<span class="fw-statusbar__item xv-coords stlv-status" id="stlv-status" aria-live="polite"></span>`,
    bottom: [
      { id: 'view', icon: 'box', label: 'View', attrs: 'data-stl-view-mobile aria-haspopup="menu" aria-expanded="false"' },
      { id: 'options', icon: 'sliders-horizontal', label: 'Options', attrs: 'data-stl-options aria-haspopup="dialog" aria-expanded="false"' },
    ],
  });

  const shell = c.querySelector('#stlv-shell');
  const dropEl = c.querySelector('#stlv-drop');
  const wrap = c.querySelector('#stlv-canvas-wrap');
  const statusEl = c.querySelector('#stlv-status');

  let scene, camera, renderer, controls, mesh, axesHelper, resizeCtl;
  let THREE = null;
  let animationHandle = null;

  // Background. Defaults to global theme; restored from localStorage
  // below once the dropdown helper exists.
  let bgStyle = (document.documentElement.getAttribute('data-theme') || '') === 'light' ? 'light' : 'dark';
  try {
    const saved = localStorage.getItem(LS_BG_KEY);
    if (saved === 'light' || saved === 'dark') bgStyle = saved;
  } catch { /* ignore */ }

  // ─── Frame wiring (the old dropdown API drives the frame controls) ───
  const optionsMenu = c.querySelector('[data-stl-options-body]');
  const bgMenu      = optionsMenu;
  const parking     = c.querySelector('.gv-parking');
  const dds = {
    closeAll() {},
    setLabel() {},
    setActive(name, value) {
      if (name === 'bg') optionsMenu.querySelectorAll('.xv-dd-item[data-value]').forEach((o) => o.setAttribute('aria-checked', String(o.dataset.value === value)));
    },
  };
  const wireCb  = optionsMenu.querySelector('#stlv-wireframe');
  const flatCb  = optionsMenu.querySelector('#stlv-flat');
  const axesCb  = optionsMenu.querySelector('#stlv-axes');
  const colorIn = optionsMenu.querySelector('#stlv-color');
  c.querySelectorAll('[data-stl-options]').forEach((btn) => btn.addEventListener('click', () => openPopover(btn, optionsMenu, {
    label: 'Display options', width: 270, placement: btn.closest('.gv-bottombar') ? 'top-end' : 'bottom-end',
    onClose: () => parking.prepend(optionsMenu),
  })));
  const frame = mountFrame(c, {
    viewerId: 'stl',
    onClose: () => c.querySelector('#stlv-close').click(),
    exportItems: () => [
      { group: 'Image', items: [{ label: 'View as PNG', icon: 'image', sub: `${baseName(currentFileName)}.png · the model as shown, without tools`, onSelect: () => void exportPng() }] },
    ],
  });
  let currentFileName = '';
  let currentFileSize = 0;
  async function exportPng() {
    if (!renderer || !scene || !camera) return;
    renderer.render(scene, camera);
    const blob = await new Promise((resolve) => renderer.domElement.toBlob(resolve, 'image/png'));
    if (!blob) { showToast('Could not export the view.', 'error'); return; }
    downloadBlob(blob, `${baseName(currentFileName)}.png`);
  }

  function bgLightFromStyle(s) { return s === 'light'; }

  async function setupScene() {
    if (scene) return;
    const libs = await loadLibs();
    THREE = libs.THREE;
    // If loadBuffer is triggered right when the tab is first shown,
    // clientWidth can still be 0 before layout. Fall back to a sensible
    // default so the renderer isn't created at 0×0 (which would leave
    // the canvas invisible forever).
    let w = wrap.clientWidth, h = wrap.clientHeight;
    if (!w || !h) {
      await new Promise((r) => requestAnimationFrame(r));
      w = wrap.clientWidth || 800;
      h = wrap.clientHeight || 500;
    }

    // Z-up world. STL / PLY / 3MF / OBJ files almost always export
    // with Z as the vertical axis. OrbitControls captures the up
    // vector at construction time, so DEFAULT_UP and camera.up must
    // be set BEFORE we build the controls — without that the orbit
    // would pivot around the wrong axis and the horizon would roll.
    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(bgStyle === 'light' ? 0xeeeeee : 0x141414);
    camera = new THREE.PerspectiveCamera(45, w / h, 0.01, 1e6);
    camera.up.set(0, 0, 1);
    camera.position.set(5, -5, 4);

    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(w, h, false);
    wrap.style.background = bgStyle === 'light' ? '#eeeeee' : '#141414';
    // Drop any stray content (e.g. a "loading" placeholder) that might
    // be sitting in the wrap before the renderer's canvas takes over.
    wrap.querySelectorAll('canvas').forEach((el) => el.remove());
    wrap.appendChild(renderer.domElement);

    controls = new libs.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 0, 0);

    scene.add(new THREE.AmbientLight(0xffffff, 0.45));
    const key = new THREE.DirectionalLight(0xffffff, 0.9);
    key.position.set(1, 1, 1);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.4);
    fill.position.set(-1, 0.5, -1);
    scene.add(fill);
    scene.add(new THREE.HemisphereLight(0x88a5ff, 0x334455, 0.5));

    // G1: keep the last frame while panels slide / the window resizes; resize once it settled.
    resizeCtl = stableResize(renderer.domElement, { observe: wrap, onSettle: () => onResize(), fit: 'none', anchor: 'center' });
  }

  /** The camera aspect follows the stage at once (the bitmap resize waits until a resize settled). */
  function syncCameraAspect() {
    const w = wrap.clientWidth, h = wrap.clientHeight;
    if (w < 10 || h < 10 || !camera) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  function onResize() {
    if (!renderer || !camera) return;
    const w = wrap.clientWidth, h = wrap.clientHeight;
    if (w < 10 || h < 10) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }

  function animate() {
    if (!renderer || !scene || !camera) return;
    animationHandle = requestAnimationFrame(animate);
    controls?.update();
    renderer.render(scene, camera);
  }

  function fitToView(direction = null) {
    if (!mesh || !camera || !controls || !THREE) return;
    const box = new THREE.Box3().setFromObject(mesh);
    if (box.isEmpty()) return;
    const size = Math.max(box.getSize(new THREE.Vector3()).length(), 0.1);
    syncCameraAspect();
    // Default iso direction in Z-up world: above, in front, to the right.
    const dir = direction ? direction.clone().normalize() : new THREE.Vector3(1, -1, 0.8).normalize();
    const fit = fitCameraToBox(THREE, camera, box, dir);
    camera.position.copy(fit.position);
    camera.near = Math.max(size / 1000, 0.001);
    camera.far = Math.max(size * 100, fit.distance * 10, 1000);
    camera.updateProjectionMatrix();
    controls.target.copy(fit.target);
    // Zooming out stops at 8× the fitted distance (unlimited, the model shrank to a dot and was lost).
    controls.maxDistance = fit.distance * 8;
    controls.update();
  }

  async function loadBuffer(file) {
    // Show the shell first so the canvas wrap has a real size before we
    // build the WebGL context. Setting up Three.js against a hidden element
    // yields a 0×0 canvas and nothing will ever be visible.
    const previous = mesh ? { name: currentFileName, size: currentFileSize } : null;
    dropEl.classList.add('hidden');
    shell.classList.remove('hidden');
    frame.setFile(file.name, file.size);
    currentFileName = file.name;
    currentFileSize = file.size;
    const busy = frame.progress(_loaded ? `Opening ${file.name}…` : 'Loading the 3D engine…');
    try {
      await setupScene();
      busy.label(`Opening ${file.name}…`);
      await loadBufferInner(file);
    } catch (err) {
      // A file that does not open leaves the model that was open, or the empty drop zone — never an empty scene.
      if (previous) {
        frame.setFile(previous.name, previous.size);
        currentFileName = previous.name;
        currentFileSize = previous.size;
      } else {
        shell.classList.add('hidden');
        dropEl.classList.remove('hidden');
        frame.setFile('');
        currentFileName = '';
      }
      throw err;
    } finally {
      busy.done();
    }
  }
  async function loadBufferInner(file) {
    const libs = await loadLibs();
    const ext = file.name.split('.').pop().toLowerCase();
    const buf = await readFileAsArrayBuffer(file);
    let geometry = null;
    let group = null;

    if (ext === 'stl') {
      geometry = new libs.STLLoader().parse(buf);
    } else if (ext === 'obj') {
      const text = new TextDecoder().decode(buf);
      group = new libs.OBJLoader().parse(text);
    } else if (ext === 'ply') {
      geometry = new libs.PLYLoader().parse(buf);
    } else if (ext === '3mf') {
      group = new libs.ThreeMFLoader().parse(buf);
    } else {
      throw new Error(`Unsupported format: .${ext}`);
    }
    let faces = geometry?.attributes?.position?.count || 0;
    group?.traverse?.((child) => { if (child.isMesh) faces += child.geometry?.attributes?.position?.count || 0; });
    if (!faces) throw new ViewerFileError('it contains no 3D geometry. The file is empty or is not a 3D model.');

    if (mesh) {
      scene.remove(mesh);
      mesh.traverse?.((child) => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) (Array.isArray(child.material) ? child.material : [child.material]).forEach((m) => m.dispose());
      });
      if (mesh.geometry) mesh.geometry.dispose();
      if (mesh.material) mesh.material.dispose();
    }

    const color = parseInt((colorIn.value || '#1599b8').slice(1), 16);
    const flat = flatCb.checked;
    const wire = wireCb.checked;

    if (geometry) {
      geometry.computeVertexNormals?.();
      const material = new THREE.MeshStandardMaterial({
        color,
        flatShading: flat,
        wireframe: wire,
        metalness: 0.1,
        roughness: 0.7,
        vertexColors: !!geometry.attributes.color
      });
      mesh = new THREE.Mesh(geometry, material);
    } else if (group) {
      mesh = group;
      group.traverse((child) => {
        if (child.isMesh) {
          if (!child.material || child.material.type === 'MeshBasicMaterial') {
            child.material = new THREE.MeshStandardMaterial({ color, flatShading: flat, wireframe: wire, metalness: 0.1, roughness: 0.7 });
          } else {
            child.material.wireframe = wire;
            child.material.flatShading = flat;
            child.material.needsUpdate = true;
          }
          child.geometry?.computeVertexNormals?.();
        }
      });
    }

    scene.add(mesh);

    // Stats
    let triCount = 0, vertCount = 0;
    mesh.traverse?.((child) => {
      if (child.isMesh && child.geometry) {
        const g = child.geometry;
        const pos = g.attributes.position;
        if (pos) {
          vertCount += pos.count;
          triCount += (g.index ? g.index.count : pos.count) / 3;
        }
      }
    });
    if (geometry && !mesh.traverse) {
      const pos = geometry.attributes.position;
      vertCount = pos.count;
      triCount = (geometry.index ? geometry.index.count : pos.count) / 3;
    }
    statusEl.textContent = `${Math.round(triCount).toLocaleString('en-US')} triangles · ${vertCount.toLocaleString('en-US')} vertices`;

    onResize();
    fitToView();
    if (!animationHandle) animate();
  }

  function updateMaterial() {
    if (!mesh) return;
    const color = parseInt((colorIn.value || '#1599b8').slice(1), 16);
    const flat = flatCb.checked;
    const wire = wireCb.checked;
    mesh.traverse?.((child) => {
      if (child.isMesh && child.material) {
        const m = Array.isArray(child.material) ? child.material : [child.material];
        m.forEach((mat) => {
          mat.color?.setHex?.(color);
          mat.flatShading = flat;
          mat.wireframe = wire;
          mat.needsUpdate = true;
        });
        child.geometry?.computeVertexNormals?.();
      }
    });
    if (mesh.isMesh) {
      mesh.material.color?.setHex?.(color);
      mesh.material.flatShading = flat;
      mesh.material.wireframe = wire;
      mesh.material.needsUpdate = true;
    }
  }

  function applyBg(style) {
    bgStyle = style;
    dds.setActive('bg', style);
    dds.setLabel('bg', style === 'light' ? 'Light' : 'Dark');
    if (scene) scene.background = new THREE.Color(style === 'light' ? 0xeeeeee : 0x141414);
    if (wrap) wrap.style.background = style === 'light' ? '#eeeeee' : '#141414';
    try { localStorage.setItem(LS_BG_KEY, style); } catch { /* ignore */ }
  }

  // ─── Wire up dropdowns ───────────────────────────────────────────
  // Z-up view presets: "Top" looks straight down along -Z, "Front"
  // looks along +Y (toward the model from the -Y side), "Iso" is the
  // classic front-right-above 3/4 view.
  function applyViewPreset(a) {
    if (!THREE) return;
    if (a === 'fit') fitToView();
    else if (a === 'front') fitToView(new THREE.Vector3(0, -1, 0));
    else if (a === 'top') fitToView(new THREE.Vector3(0, 0, 1));
    else if (a === 'iso') fitToView(new THREE.Vector3(1, -1, 0.8).normalize());
  }
  c.querySelectorAll('.gv-tools [data-action]').forEach((b) => b.addEventListener('click', () => applyViewPreset(b.dataset.action)));
  c.querySelector('[data-stl-view-mobile]').addEventListener('click', (e) => openMenu(e.currentTarget, [
    { label: 'Fit to view', kbd: 'f', onSelect: () => applyViewPreset('fit') },
    { label: 'Iso', hint: '3/4 view', onSelect: () => applyViewPreset('iso') },
    { label: 'Front', onSelect: () => applyViewPreset('front') },
    { label: 'Top', onSelect: () => applyViewPreset('top') },
  ], { label: 'Camera presets', placement: 'top-start' }));
  c.querySelector('.gv-zoom').addEventListener('click', (e) => {
    const b = e.target.closest('[data-zoom]');
    if (!b || !camera || !controls) return;
    if (b.dataset.zoom === 'fit') { fitToView(); return; }
    const f = b.dataset.zoom === 'in' ? 1 / 1.2 : 1.2;
    camera.position.sub(controls.target).multiplyScalar(f).add(controls.target);
    controls.update();
  });
  // F fits (the menu always showed the hint; now it works), only while this tab is on screen.
  window.addEventListener('keydown', (e) => {
    if (!mesh || !frame.isActive() || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isTypingTarget(document.activeElement) || document.querySelector('dialog[open]')) return;
    if (e.key === 'f' || e.key === 'F') fitToView();
  });

  wireCb.addEventListener('change', updateMaterial);
  flatCb.addEventListener('change', updateMaterial);
  colorIn.addEventListener('input', () => {
    updateMaterial();
    try { localStorage.setItem(LS_COLOR_KEY, colorIn.value); } catch { /* ignore */ }
  });
  axesCb.addEventListener('change', (e) => {
    if (!scene || !THREE) return;
    if (e.target.checked && !axesHelper) {
      const box = new THREE.Box3().setFromObject(mesh || scene);
      const size = box.getSize(new THREE.Vector3()).length() || 10;
      axesHelper = new THREE.AxesHelper(size * 0.6);
      scene.add(axesHelper);
    } else if (!e.target.checked && axesHelper) {
      scene.remove(axesHelper); axesHelper = null;
    }
  });

  // Background segment: click and arrow keys (kit segment emits fw-change for both).
  bgMenu.addEventListener('fw-change', (e) => {
    if (e.detail.value !== 'dark' && e.detail.value !== 'light') return;
    userPickedBg = true;
    applyBg(e.detail.value);
  });

  // Initial state.
  dds.setActive('bg', bgStyle);
  dds.setLabel('bg', bgStyle === 'light' ? 'Light' : 'Dark');

  // Theme awareness — follow app theme until the user picks their own.
  let userPickedBg = false;
  // (userPickedBg is set by the background segment above)
  document.addEventListener('oo-theme-change', (e) => {
    if (userPickedBg) return;
    const themeLight = (e.detail?.effective || '') === 'light';
    applyBg(themeLight ? 'light' : 'dark');
  });

  c.querySelector('#stlv-close').addEventListener('click', () => {
    shell.classList.add('hidden');
    dropEl.classList.remove('hidden');
    if (animationHandle) { cancelAnimationFrame(animationHandle); animationHandle = null; }
    if (mesh) {
      scene?.remove(mesh);
      mesh.traverse?.((child) => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) (Array.isArray(child.material) ? child.material : [child.material]).forEach((m) => m.dispose());
      });
      mesh = null;
    }
    resizeCtl?.dispose(); resizeCtl = null;
    if (renderer) { renderer.dispose(); renderer.domElement.remove(); renderer = null; }
    scene = null; camera = null; controls = null; axesHelper = null;
    statusEl.textContent = '';
    frame.setFile('');
    clearViewerFile('stl');
  });

  createDropzone(dropEl, {
    message: dropMessage(),
    accept: ['.stl', '.obj', '.ply', '.3mf'],
    acceptLabel: 'STL, OBJ, PLY, 3MF',
    multiple: false,
    viewerId: 'stl',
    onFiles: async (files) => {
      try {
        await loadBuffer(files[0]);
        showToastIfVisible(c, '3D model loaded', 'success');
        saveViewerFile('stl', files[0]);
      } catch (err) {
        console.error('[stl-viewer] load failed', err);
        const ext = (files[0]?.name.split('.').pop() || '').toUpperCase();
        showToast(viewerFileErrorMessage(err, { fileName: files[0]?.name, format: ['STL', 'OBJ', 'PLY', '3MF'].includes(ext) ? ext : '3D model' }), 'error');
      }
    }
  });

  // Rehydrate on mount. Dropzone starts hidden in markup so the empty
  // drag-and-drop area can't flash before the saved mesh is restored.
  void bootstrapViewerWithRestore({
    viewerId: 'stl',
    dropEl,
    shell,
    label: 'Loading 3D viewer…',
    restoreLabel: 'Restoring 3D model…',
    restore: (file) => loadBuffer(file),
  });
}
