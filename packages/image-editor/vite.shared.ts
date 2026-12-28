/**
 * The Vite settings every page that mounts the image editor needs: the editor's own development page
 * (vite.config.ts), berg:work Image (apps/bergwork-image) and Fernwork's Image Pro (sites/fernwork/image-pro).
 * A product passes its root, base and output folder and adds its own plugins; editor workers, WebAssembly, the
 * design base (packages/ui-bergwork) and the single React copy are handled here.
 */
import type { Plugin, UserConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { constants as zlib, gzipSync } from 'node:zlib';
import { bergworkResolve, bergworkRoot } from './vite.bergwork';

/** This package's folder: product pages serve the editor's sources and public/ from here. */
export const imageEditorRoot = fileURLToPath(new URL('.', import.meta.url));
/** Fonts, the subject model and other files the editor fetches at run time. */
export const imageEditorPublicDir = fileURLToPath(new URL('./public', import.meta.url));

/** Build evidence and the source of truth for A10's generated bundle-budget gate. */
export function bundleReport(): Plugin {
  return {
    name: 'fernwork-bundle-report',
    generateBundle(_options, bundle) {
      const files = Object.entries(bundle).flatMap(([fileName, output]) => {
        if (fileName.endsWith('.map')) return [];
        const source = output.type === 'chunk' ? output.code : output.source;
        const bytes = typeof source === 'string' ? Buffer.from(source) : Buffer.from(source);
        const modules = output.type === 'chunk' ? Object.entries(output.modules).map(([id, info]) => ({
          id: id.startsWith(process.cwd()) ? id.slice(process.cwd().length + 1) : id,
          renderedBytes: info.renderedLength ?? 0,
        })).sort((a, b) => b.renderedBytes - a.renderedBytes) : [];
        return [{ fileName, bytes: bytes.byteLength, gzipBytes: gzipSync(bytes).byteLength,
          kind: output.type, isEntry: output.type === 'chunk' && output.isEntry,
          isDynamicEntry: output.type === 'chunk' && output.isDynamicEntry,
          liteStart: modules.some((module) => module.id === 'src/ui/mountEditor.tsx'), modules }];
      });
      this.emitFile({ type: 'asset', fileName: 'bundle-report.json', source: JSON.stringify({ files }, null, 2) });
    },
  };
}

/**
 * Dev only: WebKit rejects a module a worker imports when the dev server revalidates it with a bare 304 (no COEP header),
 * which stopped every worker under cross-origin isolation. Serving full responses keeps the headers on each module.
 */
export function fullResponsesForWorkers(): Plugin {
  return {
    name: 'fernwork-dev-full-responses',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => { delete req.headers['if-none-match']; delete req.headers['if-modified-since']; next(); });
    },
  };
}

/**
 * Build only: the web host serves at most 25 MiB per file, and ONNX Runtime's WebGPU binaries are ~26 MB. Such an
 * asset ships as `<name>.gz` and every chunk that names it is pointed at the compressed file, which
 * src/workers/ortWasm.ts inflates. Runs in the worker builds, where those assets are emitted.
 */
export function gzipOversizedWasm(): Plugin {
  const LIMIT = 24 * 1024 * 1024;
  return {
    name: 'bergwork-gzip-oversized-wasm',
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const [fileName, output] of Object.entries(bundle)) {
        if (output.type !== 'asset' || !fileName.endsWith('.wasm') || output.source.length <= LIMIT) continue;
        const source = typeof output.source === 'string' ? Buffer.from(output.source) : output.source;
        delete bundle[fileName];
        this.emitFile({ type: 'asset', fileName: `${fileName}.gz`, source: gzipSync(source, { level: zlib.Z_BEST_COMPRESSION }) });
        const name = fileName.slice(fileName.lastIndexOf('/') + 1);
        for (const chunk of Object.values(bundle)) {
          if (chunk.type === 'chunk' && chunk.code.includes(name)) chunk.code = chunk.code.replaceAll(name, `${name}.gz`);
        }
      }
    },
  };
}

export const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

/** Pre-bundled so the dev server never re-optimises (and reloads the page) when a feature first imports one. */
export const optimizeDepsInclude = ['react', 'react-dom', 'react-dom/client', 'zustand', 'zustand/vanilla', 'immer', 'idb', 'fflate',
  'pixi.js', 'pixi.js/unsafe-eval', 'canvaskit-wasm', 'ag-psd', 'onnxruntime-web/webgpu'];

export interface ImageEditorPageOptions {
  /** The page's folder (its index.html). */
  readonly root: string;
  /** URL path the build is served under, e.g. '/app/image/' or '/tools/image-pro/'. */
  readonly base: string;
  /** Where the build goes. */
  readonly outDir: string;
  readonly plugins?: Plugin[];
}

/** A product page that mounts the editor: its sources come from this package, its window from the product. */
export function imageEditorPageConfig({ root, base, outDir, plugins = [] }: ImageEditorPageOptions): UserConfig {
  return {
    root,
    base,
    publicDir: imageEditorPublicDir,
    plugins: [fullResponsesForWorkers(), react(), ...plugins],
    resolve: bergworkResolve,
    server: { host: '127.0.0.1', headers: isolationHeaders, fs: { allow: [root, imageEditorRoot, bergworkRoot] } },
    preview: { headers: isolationHeaders },
    worker: { format: 'es', plugins: () => [gzipOversizedWasm()] },
    optimizeDeps: { include: optimizeDepsInclude },
    build: { target: 'es2022', sourcemap: false, outDir, emptyOutDir: true },
  };
}
