#!/usr/bin/env node
/**
 * Umbau U3b, phase 1 (docs/pdf/UMBAU-2026-11.md, "U3", Risiko): builds a copy of the editor bundle with trace points
 * on every way into writing, for pdf-write-path-protocol.spec.ts. The source stays untouched; the copy is written to
 * <out>/oo-pdf-tools.js + <out>/chunks/ and the spec serves it in place of tools/vendor/pdf-tools/oo-pdf-tools.js
 * (everything else, the worker, the WASM files and the CSS, comes from the normal build).
 *
 * Trace points, each with its source line of pdf-tools-shell.jsx:
 *   - every call of onStartEdit / setEditingText / onStartTextEdit / startTextEdit (globalThis.__u3bT),
 *   - every dispatchEvent of the shell (EventTarget.prototype.__u3bDispatch; the spec logs the synthetic dblclicks,
 *     the forwarded pointerdowns and the "fernwork:pdf-text-edit-start" event),
 *   - the start of startDrag in TextItem (a source line) and TextEditObject (a frame): editing, selected, detail,
 *   - the props selected / editing of each TextItem and TextEditObject at render (globalThis.__u3bState).
 *
 * Usage: node write-path-instrument.mjs --out <dir>
 */
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const editor = path.resolve(here, '../../../../../packages/pdf-editor');
const shellFile = path.join(editor, 'src/pdf-tools-shell.jsx');

const CALLS = /(?<![\w$.])(onStartEdit|setEditingText|onStartTextEdit|startTextEdit|stableStartTextEdit)(\?\.)?\(/g;
const ID_OF = { TextItem: 'itemId', TextEditObject: 'sourceId' };

/** The shell with trace points; every change stays on its own line, so line numbers are those of the source. */
export function instrument(source) {
  let component = '';
  const sites = { calls: [], dispatches: [], drags: [], states: [] };
  const lines = source.split('\n').map((line, index) => {
    const n = index + 1;
    const fn = /^(?:export\s+)?function\s+([A-Z][\w$]*)\s*\(/.exec(line);
    if (fn) component = fn[1];
    if (/^\s*(\/\/|\*)/.test(line)) return line;
    let next = line.replace(CALLS, (match, name, optional) => {
      sites.calls.push(`${name}@${n}`);
      return `globalThis.__u3bT(${JSON.stringify(`${name}@${n}`)}, ${name})${optional || ''}(`;
    });
    next = next.replace(/(\??\.)dispatchEvent\(/g, (match, dot) => {
      sites.dispatches.push(n);
      return `${dot}__u3bDispatch(${JSON.stringify(`L${n}`)}, `;
    });
    if (fn && ID_OF[fn[1]] && /\)\s*\{\s*$/.test(line)) {
      sites.states.push(`${fn[1]}@${n}`);
      next += ` globalThis.__u3bState?.(${JSON.stringify(fn[1])}, ${ID_OF[fn[1]]}, { selected: !!selected, editing: !!editing, locked: !!locked });`;
    }
    if (ID_OF[component] && /^\s*const startDrag = \(event\) => \{\s*$/.test(line)) {
      sites.drags.push(`${component}@${n}`);
      next += ` globalThis.__u3bLog?.({ k: 'startDrag', comp: ${JSON.stringify(component)}, line: ${n}, id: ${ID_OF[component]}, editing: !!editing, selected: !!selected, detail: event.detail, type: event.type, trusted: event.isTrusted });`;
    }
    return next;
  });
  return { code: lines.join('\n'), sites };
}

const BANNER = `
if (!globalThis.__u3bT) {
  const summary = a => a === null ? null : a && typeof a === 'object'
    ? { type: a.type, sourceId: a.sourceId, id: a.id } : typeof a;
  globalThis.__u3bT = (site, fn) => typeof fn !== 'function' ? fn : function (...args) {
    try { globalThis.__u3bLog?.({ k: 'call', site, arg: summary(args[0]) }); } catch {}
    return fn.apply(this, args);
  };
  EventTarget.prototype.__u3bDispatch = function (site, event) {
    try { globalThis.__u3bDispatchLog?.(site, event, this, 'before'); } catch {}
    const result = this.dispatchEvent(event);
    try { globalThis.__u3bDispatchLog?.(site, event, this, 'after'); } catch {}
    return result;
  };
}`;

async function main() {
  const esbuild = createRequire(path.join(editor, 'package.json'))('esbuild');
  const outArg = process.argv.indexOf('--out');
  if (outArg < 0) throw new Error('write-path-instrument: --out <dir> is required');
  const outDir = path.resolve(process.argv[outArg + 1]);
  const source = await fs.readFile(shellFile, 'utf8');
  const { code, sites } = instrument(source);
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });
  const shellPlugin = {
    name: 'u3b-write-path-trace',
    setup(build) {
      build.onLoad({ filter: /[\\/]pdf-tools-shell\.jsx$/ }, () => ({ contents: code, loader: 'jsx', resolveDir: path.dirname(shellFile) }));
      build.onResolve({ filter: /^node:/ }, args => ({ path: args.path, namespace: 'u3b-node-stub' }));
      build.onLoad({ filter: /.*/, namespace: 'u3b-node-stub' }, () => ({
        loader: 'js',
        contents: 'const unavailable = () => { throw new Error("Node fallback"); }; export const readFile = unavailable; export const createRequire = () => unavailable; export default {};',
      }));
    },
  };
  await esbuild.build({
    preserveSymlinks: true,
    entryPoints: [shellFile],
    outdir: outDir,
    entryNames: 'oo-pdf-tools',
    chunkNames: 'chunks/[name]-[hash]',
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2020'],
    plugins: [shellPlugin],
    minify: true,
    sourcemap: false,
    jsx: 'automatic',
    banner: { js: BANNER },
    loader: { '.js': 'jsx', '.jsx': 'jsx', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl', '.png': 'dataurl', '.svg': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
    logLevel: 'warning',
  });
  await fs.writeFile(path.join(outDir, 'sites.json'), JSON.stringify(sites, null, 1));
  console.log(`[u3b] instrumented: ${sites.calls.length} calls, ${sites.dispatches.length} dispatches, ${sites.drags.length} drag starts, ${sites.states.length} states -> ${outDir}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
