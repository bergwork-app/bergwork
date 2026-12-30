// The native id is seeded with the session's page id. It cannot identify a line
// after reopening the PDF. Match the same ink box in page coordinates instead.
// Reject ambiguous duplicates rather than measuring whichever happens to be first.
export function matchProbedLine(item, nodes) {
  const matches = nodes.filter(node => {
    if (node.page !== item.page || node.source !== item.source || node.text !== item.text) return false;
    const scale = item.sheetWidth / node.sheetWidth;
    return ['x', 'y', 'w', 'h'].every(key => Math.abs(node[key] * scale - item[key]) <= 0.5);
  });
  return matches.length === 1 ? matches[0].key : null;
}

export function collectInPage({ pages }) {
  const out = [];
  [...document.querySelectorAll('.oo-pdf-sheet')].slice(0, pages).forEach((sheet, pageIndex) => {
    const sheetBox = sheet.getBoundingClientRect();
    for (const node of sheet.querySelectorAll('[data-selection-key^="text:"]')) {
      const box = node.getBoundingClientRect();
      const text = node.dataset.currentText ?? '';
      const style = node.style;
      const surface = node.querySelector(':scope > .oo-pdf-oriented-hit-surface, :scope > .oo-pdf-object-content');
      const transform = surface ? getComputedStyle(surface).transform : getComputedStyle(node).transform;
      const match = /matrix\(([^)]+)\)/.exec(transform || '');
      const values = match ? match[1].split(',').map(Number) : null;
      out.push({
        key: node.dataset.selectionKey, page: pageIndex, sheetWidth: sheetBox.width, text, source: node.dataset.sourceText ?? text,
        fontName: node.dataset.embeddedFont || '', size: Number(node.dataset.fontSize) || 0,
        weight: Number.parseInt(style.fontWeight, 10) || 400, italic: /italic|oblique/.test(style.fontStyle), color: style.color || '',
        invisible: node.classList.contains('is-invisible-text'), locked: node.className.includes('is-locked'),
        angle: values ? Math.round(Math.atan2(values[1], values[0]) * 1800 / Math.PI) / 10 : 0,
        x: box.left - sheetBox.left, y: box.top - sheetBox.top, w: box.width, h: box.height,
      });
    }
  });
  return out;
}

// Scroll first: a zoomed page may not have mounted a line that was in view during the probe.
export async function locateProbedLine(page, item) {
  await page.evaluate(({ index, x, y }) => {
    const sheet = document.querySelectorAll('.oo-pdf-sheet')[index];
    const view = sheet?.closest('.oo-pdf-viewport');
    if (!view) return;
    const rect = sheet.getBoundingClientRect();
    const viewport = view.getBoundingClientRect();
    view.scrollBy({ left: rect.left + rect.width * x - (viewport.left + viewport.width / 2),
      top: rect.top + rect.width * y - (viewport.top + viewport.height / 2), behavior: 'instant' });
  }, { index: item.page, x: (item.x + item.w / 2) / item.sheetWidth, y: (item.y + item.h / 2) / item.sheetWidth });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return matchProbedLine(item, await page.evaluate(collectInPage, { pages: item.page + 1 }));
}

// A run with missing measurements used to exit successfully even if no
// comparison could be made. Keep those rows separate from actual pixel errors.
export function summarizeTextFidelity(results) {
  // The runner used to report success when the second double click opened no editor.
  const complete = item => item.status === 'fail' ||
    (item.status === 'ok' && item.stages?.commit && !item.stages.commit.skipped);
  const measured = results.filter(complete);
  const withKinds = measured.filter(item => Object.keys(item.kinds).length);
  const errors = results.filter(item => !complete(item));
  const exitCode = measured.length && !errors.length && measured.every(item => item.status === 'ok') && !withKinds.length ? 0 : 1;
  return { measured, withKinds, errors, exitCode };
}

// Only the page itself and what the editor draws as text stay visible. Selection frame, handles, hover tint, the
// editor's own frame line, caret and text selection are hidden: they are not text.
export const TEXT_FIDELITY_CSS = `
/* Preserve which tiles and drafts the editor actually shows. Only hide siblings of the page and its ancestors. */
body *:not(:has(.oo-pdf-sheet), .oo-pdf-sheet, .oo-pdf-sheet *) { visibility: hidden !important; }
.oo-pdf-sheet .oo-pdf-mini-toolbar, .oo-pdf-sheet .oo-pdf-mini-toolbar *,
.oo-pdf-sheet .oo-pdf-resize, .oo-pdf-sheet .oo-pdf-rotate-handle, .oo-pdf-sheet .oo-pdf-multi-selection,
.oo-pdf-sheet [role="tooltip"], .oo-pdf-sheet [role="tooltip"] *, .oo-pdf-hit-cycle-hint, .oo-pdf-hit-cycle-hint * { visibility: hidden !important; }
.oo-pdf-textbox, .oo-pdf-textbox:hover, .oo-pdf-textbox.is-selected, [data-selection-key].is-overlap-candidate {
  outline: none !important; box-shadow: none !important; border-color: transparent !important; background-color: transparent !important; }
/* Tight lines use a tinted pseudo-element, turned lines have a separate hit surface. */
.oo-pdf-textbox.is-selected::before, .oo-pdf-textbox.is-invisible-text::before { display: none !important; }
.oo-pdf-textbox > .oo-pdf-oriented-hit-surface, .oo-pdf-text-overflow-warning { opacity: 0 !important; }
.oo-pdf-textbox textarea:focus { box-shadow: none !important; outline: none !important; }
.oo-pdf-textbox textarea, .oo-pdf-inline-textarea { border-color: transparent !important; caret-color: transparent !important; }
.oo-pdf-textbox textarea::selection { background-color: transparent !important; }
.oo-pdf-positioned-caret, .oo-pdf-positioned-selection { display: none !important; }
`;

// Runs inside the page. A previous edit can have the very same text, especially
// after typing and deleting. Only this action's painted preview counts.
export function previewReadyInPage(from) {
  const field = document.querySelector('.oo-pdf-textbox textarea');
  if (!field || field.dataset.textEditPending) return false;
  if (field.dataset.textEditRenderer !== 'pdfium') return true;
  const log = window.__fernworkTextEditPreviewLog || [];
  return log.slice(from).some(entry => entry.text === field.value && entry.supported && entry.paintedAt);
}
