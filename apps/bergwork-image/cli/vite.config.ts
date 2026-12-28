// Build of the CLI engine page (cli/page/): the image editor's sources like every product page, but no window –
// only the controller, the decoders and the export pipeline (page/entry.ts). Built on demand by lib/engine-host.mjs.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { imageEditorPageConfig } from '../../../packages/image-editor/vite.shared';

export default defineConfig({
  ...imageEditorPageConfig({
    root: fileURLToPath(new URL('./page', import.meta.url)),
    base: './',
    outDir: fileURLToPath(new URL('./.build', import.meta.url)),
  }),
  logLevel: 'warn',
});
