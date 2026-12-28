// Private PDFs and everything taken from them, behind neutral keys. Neither a file name nor a sentence of a private
// document may stand in a spec, a test title or an error: the code is public, and so is its output (CI logs).
//
// test/pdfs/private-docs.json (gitignored; linked from the private side repository) says what a key means:
//   { "<key>": { "file": "<real name>.pdf", "texts": { "<name>": "<text in the document>" } } }
// Without it, or without the PDF, `ready` is false and the spec skips with MISSING_PRIVATE_PDF; the run counts it.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MISSING_PRIVATE_PDF = 'Missing private PDF';
const PDFS = fileURLToPath(new URL('../pdfs/', import.meta.url));

export function readPrivateDocs(dir = PDFS) {
  try { return JSON.parse(readFileSync(path.join(dir, 'private-docs.json'), 'utf8')); } catch { return {}; }
}

/**
 * @param {string} key neutral name, e.g. 'dense-plan'
 * @returns {{ key: string, path: string, ready: boolean, text: (name: string) => string }}
 *   path: the PDF; when it is missing a neutral path that does not exist, so a forgotten skip reveals nothing.
 *   text: a text of the document; a placeholder when missing, so titles and locators can be built before the skip.
 */
export function privateDoc(key, { dir = PDFS, docs = readPrivateDocs(dir) } = {}) {
  if (!/^[a-z0-9-]+$/.test(key)) throw new Error('privateDoc: a neutral key, not a file name');
  const entry = docs[key];
  const file = entry && path.join(dir, entry.file);
  const ready = Boolean(file && existsSync(file));
  return {
    key,
    ready,
    path: ready ? file : path.join(dir, 'missing-private.pdf'),
    text(name) {
      const value = entry?.texts?.[name];
      if (value !== undefined) return value;
      if (ready) throw new Error(`privateDoc ${key}: no text "${name}" in private-docs.json`);
      return `missing private text ${name}`;
    },
  };
}

/** The neutral key of a file in test/pdfs, for titles of sweeps over the folder; unknown files get a number. */
export function privateAlias(fileName, index, docs = readPrivateDocs()) {
  return Object.keys(docs).find(key => docs[key].file === fileName) ?? `private file ${index + 1}`;
}
