/**
 * Zoom and raster limits shared by the editor (pdf-tools-shell.jsx) and the PDFium worker (pdfium-worker.js). The
 * worker refuses a raster above `PDF_MAX_RENDER_SCALE`; the editor asks for tiles up to `PDF_MAX_ZOOM` times the
 * device pixel ratio it renders for. Both read these constants, so the zoom range can never outgrow what the worker
 * renders (PDF-F54: 6400 % zoom met a worker limit of 24, and every tile above 2400 % was refused: blurry pages).
 */
// 6400 %, as PDF-XChange Editor and Acrobat (PDF-A15).
export const PDF_MAX_ZOOM = 64;
// Tiles are rendered for at most this device pixel ratio (phones at 3 get 2).
export const PDF_MAX_RENDER_DEVICE_PIXEL_RATIO = 2;
// Pixels per PDF point of the sharpest tile the editor asks for.
export const PDF_MAX_RENDER_SCALE = PDF_MAX_ZOOM * PDF_MAX_RENDER_DEVICE_PIXEL_RATIO;
