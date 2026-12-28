#!/usr/bin/env node
/**
 * Umbau U4a0 (docs/pdf/UMBAU-2026-11.md, "U4"): builds a copy of the PDFium worker with one read-only trace point in
 * the frame writer's placement (createComplexTextForm, just before the Form replaces the source objects), for
 * pdf-u4a0-commit-anchor.spec.ts. The source stays untouched; the copy is written to <out>/pdfium-worker.js and the
 * spec serves it in place of tools/vendor/pdf-tools/pdfium-worker.js (the editor, harfbuzz, WASM and CSS come from the
 * normal build).
 *
 * The trace point records, per call, what the writer got and where it anchored the frame:
 *   - the caller (commit, preview, insert), command type and target, whether a prior frame of this id exists,
 *   - the edit's rectangles as sent (targetSource*, source*, x/y/w/h, block, baseline fields),
 *   - targetFrameBounds (the sent rectangle in PDF space), frameAnchorBounds (the frame's own logical rectangle at
 *     zero translation), beforeBounds, the baseline anchor of the first conversion, the translation applied and the
 *     frame's logical rectangle after it (placedFrameBounds),
 *   - shaped.height, frameWidth/frameHeight, the page height.
 * It only reads values; the Form's matrix is read back with readPageObjectMatrix.
 *
 * With --shell it also builds a copy of the editor bundle (<out>/shell/oo-pdf-tools.js + chunks/) with read-only trace
 * points in the UI's text commit (UI_TRACES below).
 *
 * Usage: node commit-anchor-instrument.mjs --out <dir> [--shell]
 */
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const editor = path.resolve(here, '../../../../../packages/pdf-editor');
const workerFile = path.join(editor, 'src/pdfium-worker.js');

const TRACE = [
  'try {',
  '  const __r = b => b ? { left: +Number(b.left).toFixed(3), bottom: +Number(b.bottom).toFixed(3), right: +Number(b.right).toFixed(3), top: +Number(b.top).toFixed(3) } : null;',
  '  const __pick = o => Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => /^(targetSource|source)/.test(k) || /^[xywh]$/.test(k) ? (typeof v === "number" || v == null) : false));',
  '  const __d = baselineAnchor ? { x: baselineAnchor.x, y: baselineAnchor.y, via: "baseline" }',
  '    : frameAnchorBounds && targetFrameBounds ? { x: targetFrameBounds.left - frameAnchorBounds.left, y: targetFrameBounds.bottom - frameAnchorBounds.bottom, via: "targetSource" } : { x: 0, y: 0, via: "none" };',
  '  const __placed = frameAnchorBounds ? { left: frameAnchorBounds.left + __d.x, bottom: frameAnchorBounds.bottom + __d.y, right: frameAnchorBounds.right + __d.x, top: frameAnchorBounds.top + __d.y } : null;',
  '  const __stack = String(new Error().stack || "").split("\\n").slice(2, 5).map(s => (/at (?:async )?([\\w$.]+)/.exec(s) || [])[1]).filter(Boolean);',
  '  (globalThis.__u4a0 ||= []).push({',
  '    seq: (globalThis.__u4a0Seq = (globalThis.__u4a0Seq || 0) + 1), callers: __stack,',
  '    command: command?.type, targetId: command?.targetId, prior: !!prior, matchType: match?.typeName, matchNative: match?.nativeTypeName,',
  '    pageHeight: Number(pdfium.FPDF_GetPageHeightF(pageHandle) || 0),',
  '    edit: { ...__pick(edit), block: edit?.block ? { width: edit.block.width, height: edit.block.height } : null, fontSize: edit?.fontSize },',
  '    shapedHeight: shaped?.height, frameWidth, frameHeight, localFrameBottom,',
  '    targetFrameBounds: __r(targetFrameBounds), frameAnchorBounds: __r(frameAnchorBounds), beforeBounds: __r(beforeBounds),',
  '    baselineAnchor: baselineAnchor ? { x: baselineAnchor.x, y: baselineAnchor.y } : null, applied: __d, placedFrameBounds: __r(__placed),',
  '    matrixAfter: readPageObjectMatrix(pdfium, formHandle),',
  '  });',
  '} catch (__e) { (globalThis.__u4a0 ||= []).push({ traceError: String(__e) }); }',
].join(' ');

/** The worker with the trace point; it goes on the line before the replacement, so line numbers stay those of the source. */
export function instrument(source) {
  const lines = source.split('\n');
  const anchor = lines.findIndex(line => /const baselineAnchor = !prior && command\.type === 'text\.replace'/.test(line));
  if (anchor < 0) throw new Error('commit-anchor-instrument: baselineAnchor line not found');
  const at = lines.findIndex((line, index) => index > anchor && /^\s*diagnosticPhase = 'page-object-replace';\s*$/.test(line));
  if (at < 0 || at - anchor > 40) throw new Error('commit-anchor-instrument: page-object-replace line not found after the anchor');
  lines[at] = `${TRACE} ${lines[at]}`;
  return { code: lines.join('\n'), site: at + 1 };
}

// Read-only trace points in the UI (pdf-tools-shell.jsx): where the rectangle of a text commit comes from. Each entry
// is the regex of one source line (it must occur once) and the expression logged right after it.
const UI_TRACES = [
  [/^\s*const nextSourceRect = textTargetSourceRectForPatch\(page, edit, widthPatch\);\s*$/, 'TextEditObject.finishEdit',
    '{ textFrame: edit.textFrame, textBlock: edit.textBlock, nativeTypeName: edit.nativeTypeName, richTextAutoWidth: edit.richTextAutoWidth, fontSize: edit.fontSize, x: edit.x, y: edit.y, w: edit.w, h: edit.h, tY: edit.targetSourceY, tH: edit.targetSourceH, sY: edit.sourceY, sH: edit.sourceH, inlineSize: edit.inlineSize, blockSize: edit.blockSize, widthPatch, nextSourceRect }'],
  [/^\s*const widthPatch = textWidthPatchForEdit\(nextText, current, sourceText\);\s*$/, 'TextItem.finishEdit',
    '{ textFrame: current.textFrame, textBlock: current.textBlock, fontSize: current.fontSize, h: current.h, tY: current.targetSourceY, tH: current.targetSourceH, sH: current.sourceH, widthPatch }'],
  [/^\s*const commitLiveSourceEdit = useCallback\(async \(kind, sourceId, previous, nextEdit, options = \{\}\) => \{\s*$/, 'commitLiveSourceEdit',
    '{ kind, sourceId, gestureReason: options.gestureReason, gestureKind: options.gestureKind, textFrame: nextEdit?.textFrame, fontWeight: nextEdit?.fontWeight, fontStyle: nextEdit?.fontStyle, tY: nextEdit?.targetSourceY, tH: nextEdit?.targetSourceH, h: nextEdit?.h, prevTH: previous?.targetSourceH, prevLiveH: previous?.liveCommitted?.h }'],
  [/^\s*inlineTextCommit = false \}\) \{\s*$/, 'textCommandForEdit',
    '{ tY: nextEdit.targetSourceY, tH: nextEdit.targetSourceH, sH: nextEdit.sourceH, h: nextEdit.h, blockSize: nextEdit.blockSize, textBlock: nextEdit.textBlock, textFrame: nextEdit.textFrame, currentTextFrame: currentObject?.textFrame }'],
];

/** The shell with the UI trace points; each goes at the end of its line, so line numbers stay those of the source. */
export function instrumentShell(source) {
  const lines = source.split('\n');
  const sites = [];
  for (const [pattern, name, expr] of UI_TRACES) {
    const hits = lines.map((line, index) => pattern.test(line) ? index : -1).filter(index => index >= 0);
    if (hits.length !== 1) throw new Error(`commit-anchor-instrument: ${name} matched ${hits.length} lines`);
    lines[hits[0]] += ` try { (globalThis.__u4aUi ||= []).push({ at: ${JSON.stringify(`${name}@${hits[0] + 1}`)}, t: Math.round(performance.now()), ...(${expr}) }); } catch {}`;
    sites.push(`${name}@${hits[0] + 1}`);
  }
  return { code: lines.join('\n'), sites };
}

async function buildShell(esbuild, outDir) {
  const shellFile = path.join(editor, 'src/pdf-tools-shell.jsx');
  const { code, sites } = instrumentShell(await fs.readFile(shellFile, 'utf8'));
  // The same settings as write-path-instrument.mjs (the U3b protocol bundle).
  await esbuild.build({
    preserveSymlinks: true,
    entryPoints: [shellFile],
    outdir: path.join(outDir, 'shell'),
    entryNames: 'oo-pdf-tools',
    chunkNames: 'chunks/[name]-[hash]',
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2020'],
    plugins: [{
      name: 'u4a-ui-trace',
      setup(build) {
        build.onLoad({ filter: /[\\/]pdf-tools-shell\.jsx$/ }, () => ({ contents: code, loader: 'jsx', resolveDir: path.dirname(shellFile) }));
        build.onResolve({ filter: /^node:/ }, args => ({ path: args.path, namespace: 'u4a-node-stub' }));
        build.onLoad({ filter: /.*/, namespace: 'u4a-node-stub' }, () => ({
          loader: 'js',
          contents: 'const unavailable = () => { throw new Error("Node fallback"); }; export const readFile = unavailable; export const createRequire = () => unavailable; export default {};',
        }));
      },
    }],
    minify: true,
    sourcemap: false,
    jsx: 'automatic',
    loader: { '.js': 'jsx', '.jsx': 'jsx', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl', '.png': 'dataurl', '.svg': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
    logLevel: 'warning',
  });
  return sites;
}

async function main() {
  const esbuild = createRequire(path.join(editor, 'package.json'))('esbuild');
  const outArg = process.argv.indexOf('--out');
  if (outArg < 0) throw new Error('commit-anchor-instrument: --out <dir> is required');
  const outDir = path.resolve(process.argv[outArg + 1]);
  const { code, site } = instrument(await fs.readFile(workerFile, 'utf8'));
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });
  // The same settings as build.mjs (buildPdfiumWorker), unminified so the trace names its callers.
  await esbuild.build({
    preserveSymlinks: true,
    entryPoints: [workerFile],
    outfile: path.join(outDir, 'pdfium-worker.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    external: ['module'],
    plugins: [{
      name: 'u4a0-commit-anchor-trace',
      setup(build) {
        build.onResolve({ filter: /^harfbuzzjs$/ }, () => ({ path: './harfbuzz/index.mjs', external: true }));
        build.onLoad({ filter: /[\\/]pdfium-worker\.js$/ }, () => ({ contents: code, loader: 'js', resolveDir: path.dirname(workerFile) }));
      },
    }],
    target: ['es2022'],
    minify: false,
    sourcemap: false,
    define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
    logLevel: 'warning',
  });
  const uiSites = process.argv.includes('--shell') ? await buildShell(esbuild, outDir) : [];
  console.log(`[u4a0] instrumented worker: trace at pdfium-worker.js:${site}${uiSites.length ? `; UI: ${uiSites.join(', ')}` : ''} -> ${outDir}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
