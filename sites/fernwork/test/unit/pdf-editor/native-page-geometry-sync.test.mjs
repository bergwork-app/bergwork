import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
// Pendel: PdfPageContent's effects with a cleanup are module functions right before it (renderPageCanvasEffect …).
const pdfPage = shell.match(/\nfunction lazyObjectHitIndex\([\s\S]*?\nfunction textGeometryFromPdfItem/u)?.[0];

assert.ok(pdfPage, 'PdfPageContent source must remain inspectable');

test('native sheet and hit geometry follow the committed page before the debounced raster', () => {
  assert.match(pdfPage, /const \[rasterPageSize, setRasterPageSize\] = useState/u);
  assert.match(pdfPage, /const canonicalNativePageSize = useMemo\(\s*\(\) => pageDimensions\(page\),\s*\[page\.height, page\.rotation, page\.width\],\s*\)/u);
  assert.match(pdfPage, /const pageSize = pdfiumRuntime && !renderPreviewPdf\s*\? canonicalNativePageSize\s*: rasterPageSize/u);
  assert.match(pdfPage, /className=\{`oo-pdf-page-surface[\s\S]*?style=\{\{ width: pageSize\.width \* zoom, height: pageSize\.height \* zoom \}\}/u);

  const nativeRasterBranch = pdfPage.match(
    /if \(pdfiumRuntime && !renderPreviewPdf\) \{[\s\S]*?\n\s*const source = renderPreviewPdf/u,
  )?.[0];
  assert.ok(nativeRasterBranch, 'native overview render branch must remain inspectable');
  assert.doesNotMatch(nativeRasterBranch, /setRasterPageSize|setPageSize/u);
});

test('the focused browser regression can hold repaint without holding native page geometry', () => {
  assert.match(pdfPage, /window\.__fernworkPdfPageRenderDelayMs/u);
  assert.match(pdfPage, /Math\.max\(PAGE_RENDER_ZOOM_DEBOUNCE_MS, Number\.isFinite\(testRenderDelay\) \? testRenderDelay : 0\)/u);
});
