#!/usr/bin/env node
/**
 * Bundles the PDF editor's UI gallery (packages/pdf-editor/src/pdf-editor/ui/gallery/gallery.jsx) for
 * test/ui-gallery/index.html. The spec test/e2e/pdf-ui-gallery.spec.ts calls `bundleUiGallery()` and serves the
 * result from memory; run this script to look at the gallery yourself:
 *
 *   node scripts/build-ui-gallery.mjs && python3 serve.py 8765
 *   → http://127.0.0.1:8765/test/ui-gallery/  (?theme=light, ?entry=button, ?playground)
 */
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const editor = path.resolve(site, '../../packages/pdf-editor');
export const GALLERY_ENTRY = path.join(editor, 'src/pdf-editor/ui/gallery/gallery.jsx');
export const GALLERY_BUNDLE = path.join(site, 'test/ui-gallery/gallery.bundle.js');

/** The gallery as one browser script, with React from the editor package (one copy, as in the editor). */
export async function bundleUiGallery() {
  const { build } = createRequire(path.join(editor, 'package.json'))('esbuild');
  const result = await build({ entryPoints: [GALLERY_ENTRY], absWorkingDir: editor, bundle: true, write: false,
    platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.js': 'jsx' }, target: ['es2020'],
    // Office's components import react from the repo root; the gallery must have one copy (the editor's).
    alias: { react: path.join(editor, 'node_modules/react'), 'react-dom': path.join(editor, 'node_modules/react-dom') },
    define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'warning' });
  return result.outputFiles[0].text;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await writeFile(GALLERY_BUNDLE, await bundleUiGallery());
  console.log(`build-ui-gallery: wrote ${path.relative(site, GALLERY_BUNDLE)}`);
}
