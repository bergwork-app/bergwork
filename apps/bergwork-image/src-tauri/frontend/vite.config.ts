import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { bergworkResolve, bergworkRoot } from '../../../../packages/image-editor/vite.bergwork';
import { commitDefine } from '../../../../packages/ui-bergwork/schliff/agents/buildInfo.mjs';
// @ts-expect-error plain ES module without types
import { manifest } from '../../cli/lib/manifest.mjs';

/** `bergwork-image --mcp-stdio` (crates/agent-mcp): the tool list Rust answers `tools/list` with, next to mcp.html. */
const mcpManifest = {
  name: 'bergwork-image-mcp-manifest',
  apply: 'build' as const,
  generateBundle(this: { emitFile(file: { type: 'asset'; fileName: string; source: string }): void }) {
    this.emitFile({ type: 'asset', fileName: 'mcp/tools.json', source: JSON.stringify(manifest()) });
  },
};

const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react(), mcpManifest],
  // Commit in Help › Create bug report (schliff/agents/report.ts)
  define: commitDefine(),
  resolve: {
    ...bergworkResolve,
    alias: [
      ...bergworkResolve.alias,
      { find: /^\.\/objectSelectOrt$/, replacement: fileURLToPath(
        new URL('../../../../packages/image-editor/src/workers/objectSelectOrt.cpu.ts', import.meta.url)) },
    ],
  },
  base: './',
  // The shared public/ folder (bundled OFL fonts, U²-Netp model, …): root is src-tauri/frontend, so Vite would look there.
  publicDir: fileURLToPath(new URL('../../../../packages/image-editor/public', import.meta.url)),
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    headers: isolationHeaders,
    fs: { allow: [fileURLToPath(new URL('../..', import.meta.url)), fileURLToPath(new URL('../../../../packages/image-editor', import.meta.url)), bergworkRoot] },
  },
  preview: { headers: isolationHeaders },
  worker: { format: 'es' },
  optimizeDeps: { include: ['react', 'react-dom', 'react-dom/client', 'zustand', 'zustand/vanilla', 'immer', 'idb', 'fflate', 'pixi.js', 'onnxruntime-web/webgpu'] },
  build: {
    target: 'es2022', sourcemap: true, outDir: '../../dist-tauri', emptyOutDir: true,
    // the app window and the hidden MCP engine window (mcp.html) share every chunk and asset
    rollupOptions: { input: { main: fileURLToPath(new URL('./index.html', import.meta.url)), mcp: fileURLToPath(new URL('./mcp.html', import.meta.url)) } },
  },
});
