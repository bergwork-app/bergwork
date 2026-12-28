import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { imageEditorPageConfig } from '../../packages/image-editor/vite.shared';
import { commitDefine } from '../../packages/ui-bergwork/schliff/agents/buildInfo.mjs';

// berg:work Image for the web. On bergwork.app it lives under /app/image/ (sites/bergwork/build.mjs sets
// BERGWORK_BASE); the desktop app builds src-tauri/frontend/ instead.
export default defineConfig({
  ...imageEditorPageConfig({
    root: fileURLToPath(new URL('.', import.meta.url)),
    base: process.env.BERGWORK_BASE ?? '/',
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
  }),
  // Commit in Help › Create bug report (schliff/agents/report.ts)
  define: commitDefine(),
});
