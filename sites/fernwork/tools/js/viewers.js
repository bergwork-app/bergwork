/**
 * Fernwork — File Viewers
 *
 * Each viewer is self-contained in its own module under ./viewers/ and takes
 * a container element id. The only job of this file is to wire them up.
 */

import { initDxfViewer } from './viewers/dxf-viewer.js';
import { initShapefileViewer } from './viewers/shapefile-viewer.js';
import { initIfcViewer } from './viewers/ifc-viewer.js';
import { initMarkdownViewer } from './viewers/markdown-viewer.js';
import { initSvgViewer } from './viewers/svg-viewer.js';
import { initTableViewer } from './viewers/table-viewer.js?v=20261022a';
import { initStlViewer } from './viewers/stl-viewer.js';
import { initDatabaseViewer } from './viewers/database-viewer.js';
import { initPointCloudViewer } from './viewers/pointcloud-viewer.js?v=20261022a';

export function init() {
  initMarkdownViewer('tab-markdown');
  initSvgViewer('tab-svg');
  initTableViewer('tab-table');
  initDxfViewer('tab-dxf');
  initShapefileViewer('tab-shape');
  initIfcViewer('tab-ifc');
  initStlViewer('tab-stl');
  initPointCloudViewer('tab-pointcloud');
  initDatabaseViewer('tab-database');
}
