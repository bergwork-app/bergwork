/**
 * Fernwork — Vector 3D View
 *
 * A lightweight three.js layer on top of the already-parsed & normalised
 * entities produced by either dxf-loader.js or shapefile-loader.js.
 * This is intentionally *not* a separate viewer — it hooks into the
 * same entity array the 2D canvas uses and just renders it with a
 * WebGL scene instead, so the "switch to 3D" toggle can flip between
 * the two without re-parsing the file.
 *
 * What we render:
 *   - LINE / LWPOLYLINE / POLYLINE / SPLINE (already polylined)  → LineSegments
 *   - CIRCLE / ARC / ELLIPSE                                     → tessellated LineSegments
 *   - POINT                                                      → Points
 *   - HATCH                                                      → triangulated Mesh via THREE.Shape (supports holes)
 *   - 3DFACE / SOLID                                             → triangulated Mesh
 *
 * What we deliberately do NOT render as faces (user explicitly requested
 * this): closed LWPOLYLINE/POLYLINE. A closed polyline in a DXF is usually
 * just an outline — treating it as a filled region leads to spurious
 * opaque "decks" covering the drawing. Only real HATCH / SOLID / 3DFACE
 * entities are surfaced as meshes.
 *
 * Z is treated as "up" so the default top-down view matches the 2D
 * presentation. We consume real z-coordinates from the normalized entity
 * stream produced by dxf-loader.js / shapefile-loader.js — 3D polylines (POLYLINE with per-vertex
 * z), 3DFACEs with non-coplanar corners, elevated circles/arcs/hatches, and
 * lines with start.z ≠ end.z all render at their true height. Entities that
 * lack z data (LWPOLYLINEs etc.) sit at z=0. Orbit controls let the user
 * tilt into a perspective view; there are no extra interaction modes (no
 * picking, measuring, etc.) — this is a viewer, not a tool.
 */

import { stableResize } from '../../../assets/kit/stable-resize.js';
import { fitCameraToBox } from './geo-frame.js';

let _libs = null;
async function loadLibs() {
  if (_libs) return _libs;
  _libs = (async () => {
    const { THREE, OrbitControls } = await import('../../vendor/three-0.160.0/three-viewers.js');
    return { THREE, OrbitControls };
  })();
  return _libs;
}

// ─── Tessellation of curved primitives ──────────────────────────────
// Kept local to this module because the 2D path uses Canvas2D's native
// `ctx.arc` / `ctx.ellipse` and doesn't need explicit point arrays.
// Segment counts are tuned for "readable at orbit zoom", not "pixel
// perfect at 1000×" — a DXF typically has thousands of entities and
// overcommitting segments balloons GPU memory for little visual gain.
// Curved primitives (CIRCLE/ARC/ELLIPSE) in DXF are planar — they sit on a
// single z-plane. We tessellate in XY and lift all segments to that plane.
// The OCS extrusion normal would tilt this plane for non-axis-aligned circles,
// but in practice virtually all 2D+3D mechanical drawings keep extrusion = +Z,
// so we stay pragmatic.
function tessCircle(cx, cy, cz, r, segments = 64) {
  const pts = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const b = ((i + 1) / segments) * Math.PI * 2;
    pts.push(cx + r * Math.cos(a), cy + r * Math.sin(a), cz);
    pts.push(cx + r * Math.cos(b), cy + r * Math.sin(b), cz);
  }
  return pts;
}
function tessArc(cx, cy, cz, r, startDeg, endDeg, segments = 48) {
  let s = startDeg, e = endDeg;
  while (e < s) e += 360;
  const total = e - s;
  const n = Math.max(8, Math.ceil((segments * total) / 360));
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a1 = ((s + (total * i) / n) * Math.PI) / 180;
    const a2 = ((s + (total * (i + 1)) / n) * Math.PI) / 180;
    pts.push(cx + r * Math.cos(a1), cy + r * Math.sin(a1), cz);
    pts.push(cx + r * Math.cos(a2), cy + r * Math.sin(a2), cz);
  }
  return pts;
}
function tessEllipse(cx, cy, cz, majX, majY, ratio, aStart, aEnd, segments = 64) {
  const rx = Math.hypot(majX, majY);
  const ry = rx * (ratio || 1);
  const rot = Math.atan2(majY, majX);
  let s = aStart, e = aEnd ?? Math.PI * 2;
  while (e < s) e += Math.PI * 2;
  const total = e - s;
  const n = Math.max(16, Math.ceil((segments * total) / (Math.PI * 2)));
  const pts = [];
  const toWorld = (a) => {
    const lx = rx * Math.cos(a), ly = ry * Math.sin(a);
    return [cx + lx * Math.cos(rot) - ly * Math.sin(rot), cy + lx * Math.sin(rot) + ly * Math.cos(rot)];
  };
  for (let i = 0; i < n; i++) {
    const a1 = s + (total * i) / n;
    const a2 = s + (total * (i + 1)) / n;
    const [x1, y1] = toWorld(a1);
    const [x2, y2] = toWorld(a2);
    pts.push(x1, y1, cz, x2, y2, cz);
  }
  return pts;
}

function entityStrokeColor(e, bgLight) {
  const rgb = e._color || [200, 200, 200];
  // Light BG → dim the default "white" color so lines stay readable.
  if (bgLight && rgb[0] > 230 && rgb[1] > 230 && rgb[2] > 230) return [0.1, 0.1, 0.1];
  return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255];
}

/**
 * Build a three.js group containing every entity's geometry. One-shot;
 * caller removes / disposes the previous group before building a new one.
 */
function buildSceneGroup(THREE, entities, bgLight) {
  const group = new THREE.Group();

  const linePositions = [];
  const lineColors = [];
  const pointPositions = [];
  const pointColors = [];

  // Push a 3D line segment with per-vertex color. z defaults to 0 so entities
  // that happen to be pure-2D (most LWPOLYLINEs, legacy drawings) still render.
  const pushSeg = (x1, y1, z1, x2, y2, z2, c) => {
    linePositions.push(x1, y1, z1 || 0, x2, y2, z2 || 0);
    lineColors.push(c[0], c[1], c[2], c[0], c[1], c[2]);
  };
  const pushSegs = (flatPts, c) => {
    for (let i = 0; i < flatPts.length; i += 3) {
      linePositions.push(flatPts[i], flatPts[i + 1], flatPts[i + 2]);
      lineColors.push(c[0], c[1], c[2]);
    }
  };

  for (const e of entities) {
    if (!e._visible) continue;
    const c = entityStrokeColor(e, bgLight);

    if (e.type === 'LINE') {
      const a = e.vertices[0], b = e.vertices[1];
      pushSeg(a.x, a.y, a.z, b.x, b.y, b.z, c);
    } else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
      const v = e.vertices || [];
      for (let i = 1; i < v.length; i++) pushSeg(v[i - 1].x, v[i - 1].y, v[i - 1].z, v[i].x, v[i].y, v[i].z, c);
      if (e.closed && v.length > 2) {
        const last = v[v.length - 1], first = v[0];
        pushSeg(last.x, last.y, last.z, first.x, first.y, first.z, c);
      }
    } else if (e.type === 'CIRCLE') {
      pushSegs(tessCircle(e.center.x, e.center.y, e.center.z || 0, e.radius), c);
    } else if (e.type === 'ARC') {
      pushSegs(tessArc(e.center.x, e.center.y, e.center.z || 0, e.radius, e.startAngle, e.endAngle), c);
    } else if (e.type === 'ELLIPSE') {
      pushSegs(tessEllipse(e.center.x, e.center.y, e.center.z || 0, e.majorAxisEndPoint.x, e.majorAxisEndPoint.y, e.axisRatio, e.startAngle, e.endAngle), c);
    } else if (e.type === 'POINT') {
      pointPositions.push(e.position.x, e.position.y, e.position.z || 0);
      pointColors.push(c[0], c[1], c[2]);
    } else if (e.type === 'HATCH') {
      // Real filled hatch → triangulate with holes via THREE.Shape.
      // Hatches are planar by definition; we triangulate in XY then lift
      // the whole mesh to the common z of the boundary loops.
      const loops = e.loops || [];
      if (!loops.length) continue;
      const outer = loops[0];
      if (outer.length < 3) continue;
      const planeZ = outer[0].z || 0;
      try {
        const shape = new THREE.Shape(outer.map((p) => new THREE.Vector2(p.x, p.y)));
        for (let i = 1; i < loops.length; i++) {
          const hole = loops[i];
          if (hole.length < 3) continue;
          const path = new THREE.Path(hole.map((p) => new THREE.Vector2(p.x, p.y)));
          shape.holes.push(path);
        }
        const geom = new THREE.ShapeGeometry(shape);
        if (planeZ) geom.translate(0, 0, planeZ);
        const mat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(c[0], c[1], c[2]),
          transparent: true,
          opacity: 0.45,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(geom, mat);
        group.add(mesh);
        // Crisp edges, independent of ShapeGeometry triangulation artifacts.
        for (let i = 0; i < outer.length; i++) {
          const a = outer[i], b = outer[(i + 1) % outer.length];
          pushSeg(a.x, a.y, a.z, b.x, b.y, b.z, c);
        }
        for (let l = 1; l < loops.length; l++) {
          const hole = loops[l];
          for (let i = 0; i < hole.length; i++) {
            const a = hole[i], b = hole[(i + 1) % hole.length];
            pushSeg(a.x, a.y, a.z, b.x, b.y, b.z, c);
          }
        }
      } catch (err) {
        console.warn('[vector-3d] hatch triangulation failed, falling back to outline', err);
        for (let i = 0; i < outer.length; i++) {
          const a = outer[i], b = outer[(i + 1) % outer.length];
          pushSeg(a.x, a.y, a.z, b.x, b.y, b.z, c);
        }
      }
    } else if (e.type === '3DFACE' || e.type === 'SOLID') {
      const pts = e.points || [];
      if (pts.length < 3) continue;
      // SOLID's point order is quad-diagonals-swapped.
      const order = e.type === 'SOLID' && pts.length >= 4
        ? [pts[0], pts[1], pts[3], pts[2]]
        : pts;
      // 3DFACE can be genuinely non-planar (each vertex has its own z).
      // BufferGeometry with triangulated position array handles that; THREE.Shape
      // would flatten to a plane which is wrong. Split the polygon into a
      // triangle fan manually and write real xyz per vertex.
      try {
        const tri = [];
        for (let i = 1; i < order.length - 1; i++) {
          const a = order[0], b = order[i], cv = order[i + 1];
          tri.push(a.x, a.y, a.z || 0, b.x, b.y, b.z || 0, cv.x, cv.y, cv.z || 0);
        }
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.Float32BufferAttribute(tri, 3));
        geom.computeVertexNormals();
        const mat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(c[0], c[1], c[2]),
          transparent: true,
          opacity: 0.55,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        group.add(new THREE.Mesh(geom, mat));
      } catch {
        // Bad polygon — skip the fill, just draw the outline below.
      }
      for (let i = 0; i < order.length; i++) {
        const a = order[i], b = order[(i + 1) % order.length];
        pushSeg(a.x, a.y, a.z, b.x, b.y, b.z, c);
      }
    }
  }

  if (linePositions.length) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(lineColors, 3));
    const mat = new THREE.LineBasicMaterial({ vertexColors: true });
    group.add(new THREE.LineSegments(geom, mat));
  }

  if (pointPositions.length) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pointPositions, 3));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(pointColors, 3));
    // sizeAttenuation:false = always N px, regardless of camera distance;
    // tiny DXF POINT entities would vanish instantly otherwise.
    const mat = new THREE.PointsMaterial({ vertexColors: true, size: 3, sizeAttenuation: false });
    group.add(new THREE.Points(geom, mat));
  }

  return group;
}

/**
 * Attach a 3D scene to `container`. Returns a handle the viewer code uses
 * to feed entities in and to start/stop the animation loop.
 */
export async function createVector3DView(container) {
  const { THREE, OrbitControls } = await loadLibs();

  // Z-up so the default "looking down" view matches the 2D drawing.
  THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

  const scene = new THREE.Scene();
  let bgLight = false;
  scene.background = new THREE.Color(0x141414);

  let w = container.clientWidth || 800;
  let h = container.clientHeight || 500;
  const camera = new THREE.PerspectiveCamera(45, w / h, 0.01, 1e9);
  camera.up.set(0, 0, 1);
  camera.position.set(0, 0, 100);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  // The canvas is sized by CSS (100 % of the wrap); only its bitmap
  // follows the wrap, once a resize has settled (see stableResize below).
  renderer.setSize(w, h, false);
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  renderer.domElement.style.display = 'block';
  container.innerHTML = '';
  container.appendChild(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.target.set(0, 0, 0);
  // Start in a top-down view; orbiting gets the user into 3D.
  controls.minDistance = 0.01;
  controls.maxDistance = 1e9;

  let contentGroup = null;
  let animHandle = null;
  let running = false;

  function animate() {
    if (!running) return;
    animHandle = requestAnimationFrame(animate);
    controls.update();
    renderer.render(scene, camera);
  }

  function start() {
    if (running) return;
    running = true;
    animate();
  }
  function stop() {
    running = false;
    if (animHandle) {
      cancelAnimationFrame(animHandle);
      animHandle = null;
    }
  }

  function resize() {
    const nw = container.clientWidth, nh = container.clientHeight;
    if (nw < 10 || nh < 10) return;
    w = nw; h = nh;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }

  function disposeGroup(group) {
    if (!group) return;
    group.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => m.dispose());
      }
    });
    scene.remove(group);
  }

  function fit() {
    if (!contentGroup) return;
    const box = new THREE.Box3().setFromObject(contentGroup);
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1);
    const cw = container.clientWidth, ch = container.clientHeight;
    if (cw >= 10 && ch >= 10) camera.aspect = cw / ch;
    // Top-down by default (+Z up, camera above); the plan fits width and height of the stage.
    const fit = fitCameraToBox(THREE, camera, box, new THREE.Vector3(0, 0, 1));
    camera.position.copy(fit.position);
    camera.near = Math.max(maxDim / 1000, 0.001);
    camera.far = Math.max(maxDim * 1000, fit.distance * 10, 1000);
    camera.updateProjectionMatrix();
    controls.target.copy(fit.target);
    // Zooming out stops at 8× the fitted distance (unlimited, the model shrank to a dot and was lost).
    controls.maxDistance = fit.distance * 8;
    controls.update();
  }

  function setEntities(entities) {
    disposeGroup(contentGroup);
    contentGroup = buildSceneGroup(THREE, entities || [], bgLight);
    scene.add(contentGroup);
    fit();
  }

  function setBgLight(light) {
    bgLight = !!light;
    scene.background = new THREE.Color(bgLight ? 0xf5f5f5 : 0x141414);
  }

  // G1: keep the last frame while a panel slides or the window resizes,
  // re-render at the new size once it settled.
  const ro = stableResize(renderer.domElement, { observe: container, onSettle: () => resize(), fit: 'none', anchor: 'center' });

  /** Dolly toward the orbit target (HUD zoom buttons), like the mouse wheel. */
  function zoom(factor) {
    camera.position.sub(controls.target).multiplyScalar(factor).add(controls.target);
    controls.update();
  }

  /** PNG of the current view (no UI chrome: only the WebGL canvas). */
  function snapshot() {
    controls.update();
    renderer.render(scene, camera);
    return new Promise((resolve) => renderer.domElement.toBlob(resolve, 'image/png'));
  }

  function dispose() {
    stop();
    ro?.dispose();
    disposeGroup(contentGroup);
    renderer.dispose();
    container.innerHTML = '';
  }

  return { setEntities, setBgLight, start, stop, resize, fit, dispose, snapshot, zoom };
}
