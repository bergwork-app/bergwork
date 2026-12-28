#!/usr/bin/env node
// Private test PDFs live outside this repository. When the private side repository lies next to this one
// (../fernwork-private, or FERNWORK_PRIVATE_DIR), link its test-pdfs/ (the PDFs and private-docs.json, which maps the
// neutral keys of the specs to file names and texts, test/support/private-docs.mjs) into test/pdfs/ (gitignored).
// Without the side repository nothing happens and the specs skip, counted at the end of the run.
//
// Usage: node scripts/link-private-pdfs.mjs   (the Playwright setup runs it)
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, symlinkSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Links the files and returns { found, linked }; found is false when there is no private side repository. */
export function linkPrivatePdfs({
  privateDir = process.env.FERNWORK_PRIVATE_DIR || path.resolve(site, '..', '..', '..', 'fernwork-private'),
  target = path.join(site, 'test', 'pdfs'),
} = {}) {
  const source = path.join(privateDir, 'test-pdfs');
  if (!existsSync(source)) return { found: false, linked: 0 };
  mkdirSync(target, { recursive: true });
  let linked = 0;
  for (const name of readdirSync(source).filter(file => /\.pdf$/i.test(file) || file === 'private-docs.json')) {
    const from = path.join(source, name);
    const to = path.join(target, name);
    const old = lstatSync(to, { throwIfNoEntry: false });
    if (old && !old.isSymbolicLink()) continue; // a real file someone put there: never replaced
    if (old) unlinkSync(to);
    try { symlinkSync(from, to); } catch { copyFileSync(from, to); } // Windows without the right to create links
    linked += 1;
  }
  return { found: true, linked };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { found, linked } = linkPrivatePdfs();
  console.log(found ? `link-private-pdfs: ${linked} private files linked.` : 'link-private-pdfs: no private side repository; specs that need private PDFs will skip.');
}
