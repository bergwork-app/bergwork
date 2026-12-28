// Which specs belong to the PDF editor: the "full PDF set" (`specs` on Oracle, docs/testing/ORACLE.md). Until 2026-12-23 it took the
// files with "pdf" in their name, and 33 specs of the editor never ran in it (live-edit-operation-matrix, forms, pages …). Now the
// content decides: a spec that opens the editor, names a part of it or imports its code, itself or through a file of support/.
//
//   node test/support/editor-specs.mjs [site folder]     one file name per line
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EDITOR = /\bopenPdfTools\b|['"`.\s]oo-pdf-|packages\/pdf-editor\//;
const SUPPORT = /from\s*['"]\.\/(support\/[\w./-]+?)(?:\.[cm]?[jt]s)?['"]/g;

/** Specs that mention a PDF and are none of the editor's, each with its reason. The unit test asks for a decision on every new one. */
export const NOT_THE_EDITOR = {
  'canvas-exports': 'reads the PDF that Canvas exports',
  'canvas-fernboard': 'Canvas: PDF is an export format',
  'converters-intents': 'landing pages of the converters',
  'converters-offline': 'converters make a PDF',
  'converters-one': 'converters make a PDF',
  'enterprise-tenant': 'the enterprise page; opens the tools only to look at the frame around them',
  'image-pro': 'Image Pro; PDF Tools only in a comment',
  'image-tools-phone-sheet': 'Image Tools; PDF Tools only in a comment',
  'image-tools-wheel-zoom': 'Image Tools; PDF Tools only in a comment',
  'service-worker': 'the service worker: which addresses it answers',
  'shell-home-chooser-no-drop-frame': 'the start page: a file chosen there',
  'shell-search-result-meta': 'the search of the start page',
  'viewers-office-removed': 'where old addresses lead',
};

/** Whether a spec belongs to the editor. `support(name)`: the source of test/e2e/<name>, '' when there is none. */
export function isEditorSpec(name, source, support = () => '') {
  return /pdf/i.test(name) || EDITOR.test(source) || [...source.matchAll(SUPPORT)].some(match => EDITOR.test(support(match[1])));
}

const readIn = dir => name => { const file = ['.ts', '.mjs', '.js'].map(ext => path.join(dir, name + ext)).find(existsSync); return file ? readFileSync(file, 'utf8') : ''; };

/** The file names of the editor's specs in <site>/test/e2e. */
export function editorSpecs(site) {
  const dir = path.join(site, 'test', 'e2e');
  return readdirSync(dir).filter(name => name.endsWith('.spec.ts')).sort().filter(name => isEditorSpec(name, readFileSync(path.join(dir, name), 'utf8'), readIn(dir)));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(editorSpecs(path.resolve(process.argv[2] ?? path.resolve(import.meta.dirname, '../..'))).join('\n'));
}
