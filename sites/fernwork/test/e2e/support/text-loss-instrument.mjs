#!/usr/bin/env node
/**
 * Diagnosis "text loss after several commits" (docs/pdf/UMBAU-2026-11.md, U4): builds a copy of the editor bundle with
 * read-only trace points (window.__tvTrace) where a text commit's rich-text document and texts are chosen, where the
 * bar's Bold/Italic decides its path and where a rich-text command is refused. Each trace goes at the end of its source
 * line, so line numbers stay those of the source. The source stays untouched.
 * Usage: node text-loss-instrument.mjs --out <dir>
 */
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const editor = path.resolve(here, '../../../../../packages/pdf-editor');
const shellFile = path.join(editor, 'src/pdf-tools-shell.jsx');
const commandsFile = path.join(editor, 'src/pdf-editor/model/commands.js');

const t = s => (s == null ? s : String(s));
const SHELL = [
  [/^function richTextDocumentForSourceCommit\(nextEdit, currentObject, previousText, nextText, legacyTextCommit\) \{$/, 'richTextDocumentForSourceCommit',
    '{ legacyTextCommit, previousText, nextText, editDocText: nextEdit?.richTextDocument?.text, objDocText: currentObject?.richTextDocument?.text, objText: currentObject?.text, objTypeName: currentObject?.typeName, objTextFrame: currentObject?.textFrame, objNative: currentObject?.nativeTypeName, editText: nextEdit?.text, editCurrentText: nextEdit?.currentText }'],
  [/^\s*: textWithPreservedNativeSuffix\(previousText, uiPreviousText, semanticNextText\);\s*$/, 'textCommitSourceTexts',
    '{ uiPreviousText, nativePreviousText, previousText, semanticNextText, semanticNativeNextText, prevDocText: previous?.richTextDocument?.text, prevCurrentText: previous?.currentText, prevLiveText: previous?.liveCommitted?.text, prevText: previous?.text, objDocText: currentObject?.richTextDocument?.text, objText: currentObject?.text }'],
  [/^\s*const widthPatch = textWidthPatchForEdit\(nextText, current, sourceText\);\s*$/, 'TextItem.finishEdit',
    '{ nextText, curText: current?.text, curCurrentText: current?.currentText, curDocText: current?.richTextDocument?.text, curTextFrame: current?.textFrame, curLiveText: current?.liveCommitted?.text }'],
  [/^\s*const commitTextFrameStep = \(nextDocument, gestureReason\) => \{\s*$/, 'commitTextFrameStep',
    '{ gestureReason, docText: nextDocument?.text, itemText: propertyItem?.text, itemCurrentText: propertyItem?.currentText }'],
  [/^\s*traceStyleStep\('click-font-style'/, 'click-font-style',
    '{ trait, frameDoc: Boolean(richTextDocument), frameDocText: richTextDocument?.text, itemText: propertyItem?.text, itemCurrentText: propertyItem?.currentText, itemDocText: propertyItem?.richTextDocument?.text, layerDocText: layer?.item?.richTextDocument?.text, textFrame: propertyItem?.textFrame, complexText: propertyItem?.complexText, nativeTypeName: propertyItem?.nativeTypeName, capability: propertyItem?.richTextCapability, uniform: propertyItem?.uniformTextAppearance, frameResources: (propertyItem?.richTextFontResources || []).length, weight: propertyItem?.fontWeight, style: propertyItem?.fontStyle, viewWaiting: Boolean(textView?.waiting), nativeBusy, uploadFn: typeof onUploadTextFont }'],
  [/^\s*const \{ patch, hint: unavailable \} = resolveFontStyleToggle\(trait, propertyItem, canToggleLegacyFontVariant\);\s*$/, 'font-style-legacy',
    '{ trait, patch, unavailable, direct: patch ? canToggleRealFontVariant(doc.fontCatalog || [], propertyItem, patch, true) : null, library: patch ? Boolean(bundledLibraryStyleFace(doc.fontCatalog || [], propertyItem, patch)) : null, substitute: patch ? Boolean(legacyTextLibrarySubstitution(legacySourceItem, patch)) : null }'],
  [/^\s*if \(applied !== true\) \{\s*$/, 'font-upload-applied',
    '{ applied, sourceId, prevText: previous?.text, prevDocText: previous?.richTextDocument?.text, replacementDocText: replacementRichTextDocument?.text }'],
  [/^\s*const miniFaceStyle = \(trait, patch\) => \{\s*$/, 'miniFaceStyle',
    'isSelected ? { trait, typing: Boolean(typingStyle), lineRange: Boolean(miniLineRange), frameDoc: Boolean(richTextDocument), offered: fontStyleOffered(patch), canToggle: canToggleLegacyFontVariant(patch), itemText: propertyItem?.text, itemDocText: propertyItem?.richTextDocument?.text, textFrame: propertyItem?.textFrame, complexText: propertyItem?.complexText, nativeTypeName: propertyItem?.nativeTypeName, capability: propertyItem?.richTextCapability, uniform: propertyItem?.uniformTextAppearance, frameResources: (propertyItem?.richTextFontResources || []).length, weight: propertyItem?.fontWeight, viewWaiting: Boolean(textView?.waiting), nativeBusy, fontOverride: propertyItem?.fontOverride, fontResourceHash: propertyItem?.fontResourceHash, family: propertyItem?.fontFamily || propertyItem?.embeddedFontFamily, sourceFontName: propertyItem?.sourceFontName } : { skip: true }'],
  [/^\s*const legacyMini = handler => async \(\.\.\.args\) => \{\s*$/, 'legacyMini',
    '{ beforeCommit: Boolean(miniToolbar?.beforeCommit), key: layer?.key }'],
];
const COMMANDS = [
  [/^\s*if \(typeof clonedPayload.text !== 'string' \|\| clonedPayload.text !== canonical.text\) \{\s*$/, 'createPdfCommand-richtext-check',
    '{ type, text: clonedPayload.text, canonical: canonical.text, refused: clonedPayload.text !== canonical.text, stack: String(new Error().stack || "").split("\\n").slice(2, 9).map(s => s.trim()).join(" | ") }'],
];

function apply(source, traces) {
  const lines = source.split('\n');
  const sites = [];
  for (const [pattern, name, expr] of traces) {
    const hits = lines.map((line, index) => pattern.test(line) ? index : -1).filter(index => index >= 0);
    if (hits.length !== 1) throw new Error(`text-loss-instrument: ${name} matched ${hits.length} lines`);
    lines[hits[0]] += ` try { (globalThis.__tvTrace ||= []).push({ at: ${JSON.stringify(`${name}@${hits[0] + 1}`)}, t: Math.round(performance.now()), ...(${expr}) }); } catch (__e) { (globalThis.__tvTrace ||= []).push({ at: ${JSON.stringify(name)}, traceError: String(__e) }); }`;
    sites.push(`${name}@${hits[0] + 1}`);
  }
  return { code: lines.join('\n'), sites };
}

async function main() {
  const esbuild = createRequire(path.join(editor, 'package.json'))('esbuild');
  const outArg = process.argv.indexOf('--out');
  if (outArg < 0) throw new Error('text-loss-instrument: --out <dir> is required');
  const outDir = path.resolve(process.argv[outArg + 1]);
  const shell = apply(await fs.readFile(shellFile, 'utf8'), SHELL);
  const commands = apply(await fs.readFile(commandsFile, 'utf8'), COMMANDS);
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });
  // The same settings as commit-anchor-instrument.mjs / write-path-instrument.mjs.
  await esbuild.build({
    preserveSymlinks: true,
    entryPoints: [shellFile],
    outdir: path.join(outDir, 'shell'),
    entryNames: 'oo-pdf-tools',
    chunkNames: 'chunks/[name]-[hash]',
    bundle: true, splitting: true, format: 'esm', platform: 'browser', target: ['es2020'],
    plugins: [{
      name: 'text-loss-trace',
      setup(build) {
        build.onLoad({ filter: /[\\/]pdf-tools-shell\.jsx$/ }, () => ({ contents: shell.code, loader: 'jsx', resolveDir: path.dirname(shellFile) }));
        build.onLoad({ filter: /[\\/]pdf-editor[\\/]model[\\/]commands\.js$/ }, () => ({ contents: commands.code, loader: 'jsx', resolveDir: path.dirname(commandsFile) }));
        build.onResolve({ filter: /^node:/ }, args => ({ path: args.path, namespace: 'tv-node-stub' }));
        build.onLoad({ filter: /.*/, namespace: 'tv-node-stub' }, () => ({
          loader: 'js',
          contents: 'const unavailable = () => { throw new Error("Node fallback"); }; export const readFile = unavailable; export const createRequire = () => unavailable; export default {};',
        }));
      },
    }],
    minify: true, sourcemap: false, jsx: 'automatic',
    loader: { '.js': 'jsx', '.jsx': 'jsx', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl', '.png': 'dataurl', '.svg': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
    logLevel: 'warning',
  });
  console.log(`[textverlust] instrumented editor: ${[...shell.sites, ...commands.sites].join(', ')} -> ${outDir}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
