#!/usr/bin/env node

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadPinned, isPinned, storePinned, verifyPinned as verify } from './pinned-download.mjs';

const fixturesDir = dirname(fileURLToPath(import.meta.url));
const corpusDir = join(fixturesDir, 'mandatory-pdf-corpus');
const manifestPath = join(corpusDir, 'manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

async function download(entry) {
  const destination = join(corpusDir, entry.name);
  if (isPinned(entry, destination)) {
    process.stdout.write(`[mandatory-pdf-corpus] verified ${entry.name}\n`);
    return;
  }
  // A corrupt cache is replaced only after a verified download succeeds.
  storePinned(entry, await downloadPinned(entry), destination);
  process.stdout.write(`[mandatory-pdf-corpus] downloaded ${entry.name}\n`);
}

if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.files) || manifest.files.length !== 4) {
  throw new Error('Mandatory PDF corpus manifest must contain exactly four schema-v1 fixtures.');
}
if (!/^[0-9a-f]{40}$/.test(manifest.source?.revision || '')) {
  throw new Error('Mandatory PDF corpus source revision is not a pinned Git commit.');
}

for (const entry of manifest.files) await download(entry);

for (const entry of manifest.files) {
  const destination = join(corpusDir, entry.name);
  if (!existsSync(destination) || !statSync(destination).isFile()) {
    throw new Error(`${entry.name}: mandatory fixture is unavailable after acquisition`);
  }
  verify(entry, readFileSync(destination));
}

process.stdout.write(`[mandatory-pdf-corpus] ready: ${manifest.files.length} pinned PDFs\n`);
