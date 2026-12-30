// Printing the current document. A browser with a built-in PDF viewer prints
// the PDF itself (vector, exact); a web view without one (WKWebView,
// WebKitGTK, Android WebView) prints page images instead.

import { drawPdfJsLinkBorders } from './pdfjs-link-borders.js';

export const PRINT_RASTER_MAX_PAGES = 300;
const PRINT_RASTER_DPI = 150;
// An app that prints itself takes sharper pages; a large plan is still a picture of at most 24 million pixels.
const HOST_PRINT_DPI = { few: 300, many: 200, manyFrom: 30 };
const HOST_PRINT_MAX_PIXELS = 24e6;

// WebKitGTK (the Linux app, GNOME Web) shows a PDF with a viewer of its own and says so, but a frame with a PDF never sends
// `load` there: printing waited for it for good, without a word (measured with 2.54.3 on 2026-12-26).
export const isWebKitGtk = agent => /\b(?:Linux|X11)\b/u.test(agent) && /AppleWebKit\//u.test(agent) && !/Chrom(?:e|ium)\/|Android/u.test(agent);

// Its print puts 90 CSS pixels on an inch of paper, not 96 (a line of 100 mm came out with 106.7 mm).
const PRINT_UNIT_WEBKITGTK = 90 / 96;

export function canPrintPdfNatively(nav = globalThis.navigator) {
  // `pdfViewerEnabled` is false where an embedded PDF cannot be shown at all.
  return nav?.pdfViewerEnabled !== false && !isWebKitGtk(String(nav?.userAgent || ''));
}

function hiddenPrintFrame(doc = globalThis.document) {
  const frame = doc.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  Object.assign(frame.style, { position: 'fixed', right: '0', bottom: '0', width: '1px', height: '1px', border: '0', opacity: '0', pointerEvents: 'none' });
  return frame;
}

let freeLastFrame = null; // at most one print frame stays, for the preview that may still be open

/**
 * Prints the frame and gives the keyboard back to the page at once: `print()` returns while the preview is open or before it is, and
 * the focus stayed in the hidden frame afterwards, so every shortcut went nowhere until the next click (`returnTo`: the element that
 * had the focus). The content stays until the dialog is closed (`afterprint`), the next print, or later when no preview can be open.
 */
function printFrame(frame, cleanup, { doc = globalThis.document, returnTo = null } = {}) {
  const target = frame.contentWindow, page = doc.defaultView || globalThis.window;
  if (!target) throw new Error('The print preview could not be opened.');
  const giveBack = () => {
    if (doc.activeElement !== frame) return;
    frame.blur();
    page.focus?.();
    if (returnTo?.isConnected && returnTo !== doc.body) returnTo.focus({ preventScroll: true });
  };
  // The viewer in the frame can take the focus again when its preview opens or closes; the frame never needs it.
  const watch = () => { page.setTimeout(giveBack, 0); };
  let freed = false;
  const free = () => {
    if (freed) return;
    freed = true;
    giveBack();
    page.removeEventListener?.('blur', watch);
    page.removeEventListener?.('focus', watch);
    if (freeLastFrame === free) freeLastFrame = null;
    cleanup();
  };
  freeLastFrame = free;
  target.addEventListener?.('afterprint', () => { page.setTimeout(free, 500); }, { once: true });
  // Engines that never send it for embedded content; an open preview has the focus, then it waits on.
  const later = () => { if (!freed) page.setTimeout(() => { if (doc.hasFocus?.() === false) later(); else free(); }, 10 * 60 * 1000); };
  later();
  target.focus();
  try { target.print(); } finally { giveBack(); }
  page.addEventListener?.('blur', watch);
  page.addEventListener?.('focus', watch);
}

export function printPdfBytesNatively(bytes, { doc = globalThis.document, returnTo = null } = {}) {
  freeLastFrame?.();
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const frame = hiddenPrintFrame(doc);
    let done = false;
    const cleanup = () => { frame.remove(); URL.revokeObjectURL(url); };
    frame.addEventListener('load', () => {
      if (done) return;
      done = true;
      // The embedded viewer needs a moment after load before it can print.
      window.setTimeout(() => {
        try { printFrame(frame, cleanup, { doc, returnTo }); resolve('native'); } catch (error) { cleanup(); reject(error); }
      }, 350);
    });
    frame.addEventListener('error', () => { if (!done) { done = true; cleanup(); reject(new Error('The PDF could not be prepared for printing.')); } });
    frame.src = url;
    doc.body.appendChild(frame);
  });
}

/**
 * The pages as a document to print: each on a sheet of its own, in its true size, smaller only where the paper is smaller. A page
 * that does not fit is turned when the paper lies the other way. `height: 100%` is the paper chosen in the dialog; `vh` and
 * `orientation` in a media query are the size of the frame. Without a sheet of its own the widest page made all others smaller.
 * `unit`: how long a CSS point must be for a point on paper.
 */
export function printPagesHtml(pages, unit = 1) {
  const first = pages[0];
  const pt = value => `${Math.round(value * unit * 100) / 100}pt`;
  const turned = new Set(pages.filter(page => page.width !== page.height).map(page => (page.width > page.height
    ? `@container sheet (orientation: portrait) and (max-width: ${pt(page.width - 1)}) { .wide`
    : `@container sheet (orientation: landscape) and (max-height: ${pt(page.height - 1)}) { .tall`) +
    `[data-size="${pt(page.width)} ${pt(page.height)}"] img { transform: translate(-50%, -50%) rotate(-90deg); max-width: 100cqh; max-height: 100cqw; } }`));
  return `<!doctype html><html><head><meta charset="utf-8"><title>Print</title><style>
    @page { size: ${pt(first.width)} ${pt(first.height)}; margin: 0; }
    html, body { height: 100%; margin: 0; padding: 0; background: #fff; }
    div { position: relative; width: 100%; height: 100%; overflow: hidden; container: sheet / size; page-break-after: always; break-after: page; }
    div:last-child { page-break-after: auto; break-after: auto; }
    img { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); max-width: 100%; max-height: 100%; object-fit: contain; }
    ${[...turned].join('\n    ')}
  </style></head><body>${pages.map(page => `<div class="${page.width > page.height ? 'wide' : 'tall'}" data-size="${pt(page.width)} ${pt(page.height)}">` +
    `<img src="${page.url}" style="width:${pt(page.width)};height:${pt(page.height)}" alt=""></div>`).join('')}</body></html>`;
}

// Each page of a PDF.js document as an image, one after the other: `take(blob, size in points, index)`.
async function drawPages(pdf, { doc, onProgress, scaleFor, type, signal = null }, take) {
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    signal?.throwIfAborted();
    const page = await pdf.getPage(pageNumber);
    const size = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: scaleFor(size) });
    const canvas = doc.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: context, viewport, intent: 'print' }).promise;
    await drawPdfJsLinkBorders(page, context, viewport, 'print');
    const blob = await new Promise(resolve => canvas.toBlob(resolve, type, 0.92));
    canvas.width = 0;
    canvas.height = 0;
    if (!blob) throw new Error(`Page ${pageNumber} could not be prepared for printing.`);
    await take(blob, size, pageNumber - 1);
    onProgress?.(pageNumber / pdf.numPages);
  }
}

/**
 * An app that prints itself (`shell.desktop.printer`, the Linux app). Resolves to `false` when the dialog was cancelled. `signal`
 * ends the preparation; the app then lets the pages go that it already has.
 */
export async function printPdfThroughHost(pdf, printer, { title, onProgress, signal = null, doc = globalThis.document } = {}) {
  const dpi = pdf.numPages < HOST_PRINT_DPI.manyFrom ? HOST_PRINT_DPI.few : HOST_PRINT_DPI.many;
  const scaleFor = size => Math.min(dpi / 72, Math.sqrt(HOST_PRINT_MAX_PIXELS / (size.width * size.height)));
  try {
    await drawPages(pdf, { doc, onProgress, scaleFor, type: 'image/png', signal }, async (blob, size, index) => {
      await printer.sheet(new Uint8Array(await blob.arrayBuffer()), index, size.width, size.height);
    });
  } catch (error) {
    await printer.discard?.();
    throw error;
  }
  return printer.print(title);
}

// `pdf` is a PDF.js document of the bytes to print.
export async function printPdfAsImages(pdf, { onProgress, doc = globalThis.document, returnTo = null } = {}) {
  freeLastFrame?.();
  if (pdf.numPages > PRINT_RASTER_MAX_PAGES) {
    throw new Error(`This device prints page images, which is limited to ${PRINT_RASTER_MAX_PAGES} pages. Export the PDF and print it from a PDF viewer.`);
  }
  const urls = [];
  const pages = [];
  try {
    await drawPages(pdf, { doc, onProgress, scaleFor: () => PRINT_RASTER_DPI / 72, type: 'image/jpeg' }, (blob, size) => {
      const url = URL.createObjectURL(blob);
      urls.push(url);
      pages.push({ url, width: size.width, height: size.height });
    });
    const html = printPagesHtml(pages, isWebKitGtk(String(globalThis.navigator?.userAgent || '')) ? PRINT_UNIT_WEBKITGTK : 1);
    const frame = hiddenPrintFrame(doc);
    const cleanup = () => { frame.remove(); urls.forEach(url => URL.revokeObjectURL(url)); };
    await new Promise((resolve, reject) => {
      frame.addEventListener('load', async () => {
        try {
          await Promise.all([...frame.contentDocument.images].map(image => image.decode?.().catch(() => {})));
          printFrame(frame, cleanup, { doc, returnTo });
          resolve();
        } catch (error) { cleanup(); reject(error); }
      }, { once: true });
      frame.srcdoc = html;
      doc.body.appendChild(frame);
    });
    return 'images';
  } catch (error) {
    urls.forEach(url => URL.revokeObjectURL(url));
    throw error;
  }
}
