import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { bergworkResolve } from './vite.bergwork';
import { bundleReport, fullResponsesForWorkers, gzipOversizedWasm, isolationHeaders, optimizeDepsInclude } from './vite.shared';

// The editor's development page (index.html) and the build the bundle-budget gate measures. The products build their
// own pages with imageEditorPageConfig (vite.shared.ts): apps/bergwork-image, sites/fernwork/image-pro.
export default defineConfig({
  base: '/',
  plugins: [fullResponsesForWorkers(), react(), bundleReport()],
  resolve: bergworkResolve,
  server: { host: '127.0.0.1', headers: isolationHeaders },
  preview: { headers: isolationHeaders },
  worker: { format: 'es', plugins: () => [gzipOversizedWasm()] },
  // Worktrees share one symlinked node_modules; a per-server cache keeps one dev server's re-optimisation from
  // breaking another server's already-loaded chunks (the e2e webServer sets VITE_CACHE_DIR per port).
  cacheDir: process.env.VITE_CACHE_DIR ?? 'node_modules/.vite',
  optimizeDeps: { include: optimizeDepsInclude },
  build: { target: 'es2022', sourcemap: true, manifest: true },
});
