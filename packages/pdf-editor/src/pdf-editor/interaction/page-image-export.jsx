// PDF to images: pages exported as PNG or JPG at a chosen resolution, drawn by PDFium from the current state of the
// document (the shell's `renderPage`); one page downloads as the image, several as one zip.
import { t as tr } from '../i18n.js';
import React from 'react';
import { Button, Field, Segmented } from '../ui/index.js';

export const PAGE_IMAGE_FORMATS = [
  { value: 'png', label: 'PNG', get title() { return tr("Lossless; best for text and drawings"); } },
  { value: 'jpg', label: 'JPG', get title() { return tr("Smaller files; best for photos and scans"); } },
];
export const PAGE_IMAGE_DPIS = [
  { value: 72, label: '72 dpi', get title() { return tr("Screen size"); } },
  { value: 150, label: '150 dpi', get title() { return tr("Sharp on screen, fine for printing drafts"); } },
  { value: 300, label: '300 dpi', get title() { return tr("Print quality"); } },
];
const JPEG_QUALITY = 0.9;
// One page image stays below this many pixels (about 1 GB of canvas at 300 dpi on A0 otherwise); larger pages are
// drawn at a lower resolution and the result says so.
export const PAGE_IMAGE_MAX_PIXELS = 48 * 1024 * 1024;

/** The `#to-jpg` / `#to-png` deep links preselect their format. */
export function pageImageFormatFromHash(hash = '') {
  return /(^|#)to-jpe?g$/iu.test(String(hash)) ? 'jpg' : 'png';
}

/** "report-page-03.png": the page number padded to the page count, so the files sort in page order. */
export function pageImageName(docName, pageNumber, pageCount, format) {
  const base = String(docName || 'document').replace(/\.[a-z0-9]+$/iu, '') || 'document';
  const digits = String(Math.max(1, pageCount)).length;
  return `${base}-page-${String(pageNumber).padStart(digits, '0')}.${format === 'jpg' ? 'jpg' : 'png'}`;
}

/** Render scale for a page of `width` × `height` points at `dpi`, capped by PAGE_IMAGE_MAX_PIXELS. */
export function pageImageScale(width, height, dpi) {
  const wanted = dpi / 72;
  const area = Math.max(1, width * height);
  return Math.min(wanted, Math.sqrt(PAGE_IMAGE_MAX_PIXELS / area));
}

/**
 * Exports `indices` (0-based) as image files. renderPage(index, scale) → canvas (opaque, white page);
 * pageSize(index) → { width, height } in points as shown. Returns [{ name, blob, width, height, reduced }].
 */
export async function renderPageImages({ indices, format, dpi, docName, pageCount, renderPage, pageSize, onProgress, signal }) {
  const files = [];
  for (const [position, index] of indices.entries()) {
    if (signal?.aborted) throw new DOMException('The export was cancelled.', 'AbortError');
    const size = pageSize(index);
    const scale = pageImageScale(size.width, size.height, dpi);
    const canvas = await renderPage(index, scale);
    const type = format === 'jpg' ? 'image/jpeg' : 'image/png';
    const blob = await new Promise(resolve => canvas.toBlob(resolve, type, format === 'jpg' ? JPEG_QUALITY : undefined));
    if (!blob) throw new Error(`Page ${index + 1} is too large for an image in this browser.`);
    files.push({ name: pageImageName(docName, index + 1, pageCount, format), blob, width: canvas.width, height: canvas.height,
      reduced: scale < dpi / 72 - 1e-9 });
    onProgress?.((position + 1) / indices.length);
  }
  return files;
}

/** The panel: format, resolution and which pages; `onExport({ format, dpi, indices })` does the work. */
export function PageImageExportPanel({ pageCount, activePage, selectedPages = [], pageSize, format, onFormat, dpi, onDpi,
  scope, onScope, busy = false, disabled = false, onExport }) {
  const several = selectedPages.length > 1;
  const scopes = [
    { value: 'all', label: pageCount > 1 ? tr("All {pageCount} pages", { pageCount }) : tr("The page") },
    ...(pageCount > 1 ? [{ value: 'current', label: tr("Page {v1}", { v1: activePage + 1 }) }] : []),
    ...(several ? [{ value: 'selected', label: tr("{v1} selected", { v1: selectedPages.length }) }] : []),
  ];
  const chosen = scopes.some(item => item.value === scope) ? scope : 'all';
  const indices = chosen === 'current' ? [activePage]
    : chosen === 'selected' ? [...selectedPages].sort((a, b) => a - b)
      : Array.from({ length: pageCount }, (_, index) => index);
  const firstPageSize = indices.length ? pageSize(indices[0]) : null;
  const scale = firstPageSize ? pageImageScale(firstPageSize.width, firstPageSize.height, dpi) : 0;
  const pixels = firstPageSize
    ? `${Math.ceil(firstPageSize.width * scale - 1e-6)} × ${Math.ceil(firstPageSize.height * scale - 1e-6)} px` : '';
  return <>
    <Field label={tr("Format")}>
      <Segmented label={tr("Image format")} value={format} options={PAGE_IMAGE_FORMATS} onChange={onFormat} disabled={disabled} />
    </Field>
    <Field label={tr("Resolution")}>
      <Segmented label={tr("Resolution")} value={dpi} options={PAGE_IMAGE_DPIS} onChange={onDpi} disabled={disabled} />
    </Field>
    {scopes.length > 1 && <Field label={tr("Pages")}>
      <Segmented label={tr("Pages to export")} value={chosen} options={scopes} onChange={onScope} disabled={disabled} />
    </Field>}
    <p className="oo-pdf-panel-hint" aria-label={tr("Image size")}>
      {pixels && `${indices.length === 1 ? tr("Image") : tr("Page {v1}", { v1: indices[0] + 1 })}: ${pixels}. `}
      {indices.length > 1 ? tr("{v1} images, saved as one zip.", { v1: indices.length }) : tr("One image file.")}
    </p>
    <Button variant="primary" icon="download" block busy={busy} disabled={disabled || !indices.length}
      onClick={() => onExport?.({ format, dpi, indices })}>
      {indices.length > 1 ? tr("Export {v1} images", { v1: indices.length }) : tr("Export {v1}", { v1: format === 'jpg' ? 'JPG' : 'PNG' })}
    </Button>
  </>;
}
