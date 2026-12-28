#!/usr/bin/env node
// Loads the PDFs of external-pdfs.json from their original sources into test/fixtures/external-*.pdf (gitignored).
// `npm run fixtures` and the Playwright setup call it; files that are there and match are not loaded again.
//
// Usage: node test/fixtures/fetch-external-pdfs.mjs [--optional]
//   --optional  a source that is down or changed is reported, but the exit code stays 0 (its tests skip, listed at the
//               end of the run as "file missing")
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadPinned, isPinned, storePinned } from './pinned-download.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** @returns {Promise<{ready: string[], missing: {name: string, reason: string}[]}>} never throws for a single file */
export async function fetchExternalPdfs({ dir = here, manifest = JSON.parse(readFileSync(join(here, 'external-pdfs.json'), 'utf8')), fetchImpl, log = () => {} } = {}) {
  const ready = [];
  const missing = [];
  for (const entry of manifest.files) {
    const path = join(dir, entry.name);
    try {
      if (!isPinned(entry, path)) {
        // a cut file comes from its complete original, listed before it
        const bytes = entry.cutFrom
          ? readFileSync(join(dir, entry.cutFrom)).subarray(0, entry.bytes)
          : await downloadPinned(entry, { fetchImpl });
        storePinned(entry, bytes, path);
        log(`[external-pdfs] ${entry.cutFrom ? 'made' : 'downloaded'} ${entry.name}`);
      }
      ready.push(entry.name);
    } catch (error) {
      missing.push({ name: entry.name, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { ready, missing };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { ready, missing } = await fetchExternalPdfs({ log: console.log });
  for (const { name, reason } of missing) console.error(`[external-pdfs] MISSING ${name}: ${reason}`);
  console.log(`[external-pdfs] ready: ${ready.length} of ${ready.length + missing.length}`);
  if (missing.length && !process.argv.includes('--optional')) process.exitCode = 1;
}
