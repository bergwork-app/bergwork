import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { commitDefine } from '../../packages/ui-bergwork/schliff/agents/buildInfo.mjs';

// The host page (web/) builds into dist/; scripts/build-frontend.mjs adds the editor under dist/tools/vendor/.
// A relative base, so the same build runs at the desktop app's root and under /app/pdf/ on bergwork.app.
export default defineConfig({
  root: 'web',
  base: './',
  plugins: [react()],
  // Commit im Fehlerbericht (Info › Fehlerbericht erstellen, schliff/agents/report.ts)
  define: commitDefine(),
  resolve: { dedupe: ['react', 'react-dom'] },
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022' },
});
