/**
 * Fernwork — Shapefile Viewer
 *
 * Thin wrapper around the generic vector viewer. Reuses the same
 * 2D / 3D canvas, pan / zoom / pick / measure / snap, layer panel and
 * calibration UI as the DXF viewer — only the parser is different.
 * See `shapefile-loader.js` for the file-format specifics.
 */

import { initVectorViewer } from './vector-viewer.js';
import { loadShapefileEntities } from './shapefile-loader.js';

export function initShapefileViewer(containerId) {
  return initVectorViewer(containerId, {
    viewerId: 'shape',
    fileLabel: 'Shapefile',
    // .zip is the canonical distribution form (you need .shp + .dbf
    // + ideally .prj to get anything useful out of a shapefile, and
    // they're almost always shipped together as one archive). We
    // also accept a bare .shp so users can drop an isolated geometry
    // file and at least see the shapes — they'll lose attributes but
    // get the layout.
    acceptExt: ['.zip', '.shp'],
    loadFile: loadShapefileEntities,
  });
}
