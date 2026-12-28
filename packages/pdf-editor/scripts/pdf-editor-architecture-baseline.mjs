import { readFile } from 'node:fs/promises';
import process from 'node:process';

const shellPath = new URL('../src/pdf-tools-shell.jsx', import.meta.url);
const workerPath = new URL('../src/pdfium-worker.js', import.meta.url);
const [shell, worker] = await Promise.all([
  readFile(shellPath, 'utf8'),
  readFile(workerPath, 'utf8'),
]);

function count(source, pattern) {
  return [...source.matchAll(pattern)].length;
}

function section(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  if (start < 0) return '';
  const end = source.indexOf(endMarker, start + startMarker.length);
  return source.slice(start, end < 0 ? source.length : end);
}

const normalEditSection = section(
  shell,
  'const commitLiveSourceEdit',
  'const clipboardPayloadForSelection',
);
const sessionOpenSection = section(
  worker,
  'function openEngineSession',
  'function closeEngineSession',
);
const normalTransactionSection = section(
  worker,
  'async function applySessionTransaction',
  'function supportsIsolatedImagePreview',
);
const forwardPromotionSection = section(
  worker,
  'function commitVerifiedForwardPromotion',
  'async function applySessionTransaction',
);

const metrics = {
  shell: {
    fullRebaseDefinitions: count(shell, /function\s+rebasePdfDocToAppliedBytes/g),
    fullRebaseAwaitCalls: count(shell, /await\s+rebasePdfDocToAppliedBytes/g),
    autoApplyTrueOptions: count(shell, /autoApply:\s*true/g),
    deepJsonHistoryClones: count(shell, /JSON\.parse\(JSON\.stringify\(value\)\)/g),
    appendedPdfSources: count(shell, /sources:\s*\[\.\.\.doc\.sources/g),
    normalEditFullRebaseCalls: count(normalEditSection, /rebasePdfDocToAppliedBytes|applyPendingEdits/g),
    normalEditSessionTransactions: count(normalEditSection, /runtime\.kernel\.execute/g),
    normalEditBoundsTransforms: count(
      normalEditSection,
      /CommandType\.OBJECT_TRANSFORM[\s\S]{0,180}?\bbounds\s*:/g,
    ),
    textFontSizeFromBoxFallbacks: count(
      shell,
      /(?:fontSize|sourceFontSize)\s*:\s*firstFinite\([^)]*(?:sourceH|\bh\b)[^)]*\)/g,
    ),
  },
  worker: {
    loadDocumentCalls: count(worker, /FPDF_LoadMemDocument/g),
    closeDocumentCalls: count(worker, /FPDF_CloseDocument/g),
    renderPageBitmapCalls: count(worker, /FPDF_RenderPageBitmap/g),
    generateContentCalls: count(worker, /FPDFPage_GenerateContent/g),
    exposedLegacyActions: count(
      worker,
      /if\s*\(type\s*===\s*'(?:inspect|extractAnnotations|replaceText|applyObjectEdits)'\)/g,
    ),
    exposedSessionActions: new Set(
      [...worker.matchAll(/EngineRequestType\.(OPEN_SESSION|CLOSE_SESSION|APPLY_TRANSACTION|RENDER|GET_TRANSACTION_STATUS)/g)]
        .map(match => match[1]),
    ).size,
    sessionDocumentLoadCalls: count(sessionOpenSection, /FPDF_LoadMemDocument/g),
    // Keeping the JavaScript session ID is not proof that its native document
    // stays alive. Count actual document-swapping helpers in normal commits,
    // including the forward-promotion path, separately from recovery/Undo.
    normalTransactionDocumentReloadCalls: count(
      normalTransactionSection,
      /\breloadSessionDocument\s*\(/g,
    ) + count(forwardPromotionSection, /\breloadSessionDocument\s*\(/g),
  },
};

const modernViolations = {
  normalEditFullRebaseCalls: metrics.shell.normalEditFullRebaseCalls,
  missingNormalEditSessionTransaction: metrics.shell.normalEditSessionTransactions === 0 ? 1 : 0,
  autoApplyTrueOptions: metrics.shell.autoApplyTrueOptions,
  deepJsonHistoryClones: metrics.shell.deepJsonHistoryClones,
  appendedPdfSources: metrics.shell.appendedPdfSources,
  invalidSessionDocumentLoadCount: metrics.worker.sessionDocumentLoadCalls === 1 ? 0 : 1,
  missingPdfiumRenderer: metrics.worker.renderPageBitmapCalls === 0 ? 1 : 0,
  missingSessionProtocol: metrics.worker.exposedSessionActions === 0 ? 1 : 0,
  normalEditBoundsTransforms: metrics.shell.normalEditBoundsTransforms,
  textFontSizeFromBoxFallbacks: metrics.shell.textFontSizeFromBoxFallbacks,
  normalTransactionDocumentReloadCalls: metrics.worker.normalTransactionDocumentReloadCalls,
};

console.log(JSON.stringify({ metrics, modernViolations }, null, 2));

if (process.argv.includes('--assert-modern')) {
  const total = Object.values(modernViolations).reduce((sum, value) => sum + value, 0);
  if (total !== 0) {
    console.error(`PDF editor architecture gate failed with ${total} violation(s).`);
    process.exitCode = 1;
  }
}
