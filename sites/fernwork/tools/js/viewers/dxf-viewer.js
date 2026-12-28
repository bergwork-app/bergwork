/**
 * Fernwork — DXF Viewer
 *
 * Thin wrapper around the generic vector viewer. All the heavy
 * lifting (canvas rendering, pan / zoom / pick / measure / snap, 3D
 * orbit, layer panel, calibration, persistence) lives in
 * `vector-viewer.js`. The DXF-specific concerns — parser, ACI palette
 * resolution, INSERT / block transform chains, HATCH boundary
 * tessellation, SPLINE control-point fallback — live in
 * `dxf-loader.js`.
 *
 * Splitting the two means we can plug a Shapefile loader (or any
 * other vector format) into the same viewer without copy-pasting the
 * entire UI.
 */

import { initVectorViewer } from './vector-viewer.js';
import { loadDxfEntities } from './dxf-loader.js';

export function initDxfViewer(containerId) {
  return initVectorViewer(containerId, {
    viewerId: 'dxf',
    fileLabel: 'DXF',
    acceptExt: ['.dxf'],
    loadFile: loadDxfEntities,
    // ACI is an AutoCAD-specific concept; only show the "(ACI N)"
    // suffix in the selection panel for DXF files. Shapefiles have
    // no equivalent.
    showAciNote: true,
  });
}
