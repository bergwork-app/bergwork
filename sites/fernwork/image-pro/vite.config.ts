import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { imageEditorPageConfig } from '../../../packages/image-editor/vite.shared';

// Fernwork's Image Pro: the image editor of packages/image-editor in Fernwork's look. tools/image-pro.html is an
// ordinary Fernwork page (header, navigation, SEO); this build is the editor it loads: tools/vendor/image-pro/
// image-pro.js and image-pro.css with the editor's workers, WebAssembly, fonts and models next to them (gitignored,
// built by scripts/prepare-shared.mjs).
const base = imageEditorPageConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/tools/vendor/image-pro/',
  outDir: fileURLToPath(new URL('../tools/vendor/image-pro', import.meta.url)),
});

export default defineConfig({
  ...base,
  build: {
    ...base.build,
    rollupOptions: {
      input: fileURLToPath(new URL('./src/main.ts', import.meta.url)),
      output: {
        entryFileNames: 'image-pro.js',
        // The page links the entry's stylesheet by name; stylesheets of lazily loaded features keep hashed names.
        assetFileNames: (asset) => (asset.names?.includes('main.css') ? 'image-pro.css' : 'assets/[name]-[hash][extname]'),
      },
    },
  },
});
