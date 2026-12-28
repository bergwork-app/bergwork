/**
 * Real-world PDF corpus fetcher.
 *
 * Downloads a deterministic subset of the Mozilla pdf.js test corpus
 * (https://github.com/mozilla/pdf.js, MPL-2.0) into test/fixtures/corpus/
 * for use by the corpus E2E suite (test/e2e/corpus.spec.ts).
 *
 * Usage:
 *   node test/fixtures/corpus.js
 *
 * Env:
 *   CORPUS_REF     git ref of mozilla/pdf.js to pin against (default: v4.7.76)
 *   CORPUS_LIMIT   how many PDFs to download (default: 100)
 *   CORPUS_SEED    if set, shuffle the file list with this string seed before
 *                  slicing to CORPUS_LIMIT. Omit for deterministic lexicographic
 *                  selection (first N by name).
 *   CORPUS_FORCE   if "1", re-download even if cached files already exist.
 *
 * No native deps — uses global fetch (Node >= 18) and node:crypto.
 */
import {
  writeFileSync,
  readFileSync,
  mkdirSync,
  existsSync,
  statSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const CORPUS_DIR = join(here, 'corpus');
const MANIFEST_PATH = join(CORPUS_DIR, 'manifest.json');

const REF = process.env.CORPUS_REF || 'v4.7.76';
const LIMIT = Math.max(1, Number(process.env.CORPUS_LIMIT || 100));
const SEED = process.env.CORPUS_SEED || '';
const FORCE = process.env.CORPUS_FORCE === '1';

const OWNER = 'mozilla';
const REPO = 'pdf.js';
const DIR = 'test/pdfs';

const API_URL = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${DIR}?ref=${encodeURIComponent(REF)}`;

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

// Deterministic xoshiro-ish PRNG seeded by a string (cyrb128 + mulberry32).
function seededRng(seedStr) {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < seedStr.length; i++) {
    const k = seedStr.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  let a = (h1 ^ h2 ^ h3 ^ h4) >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithSeed(arr, seed) {
  const rng = seededRng(seed);
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function ghJson(url) {
  const headers = { 'User-Agent': 'fernwork-corpus-fetcher' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error(`GitHub API ${r.status} ${r.statusText} for ${url}`);
  return r.json();
}

async function listCorpusFiles() {
  const entries = await ghJson(API_URL);
  return entries
    .filter(e => e.type === 'file')
    .filter(e => /\.pdf$/i.test(e.name)) // skip *.link placeholders and misc
    .map(e => ({ name: e.name, url: e.download_url, size: e.size, sha: e.sha }));
}

async function downloadOne(entry, destPath) {
  const r = await fetch(entry.url);
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} for ${entry.url}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 4 || buf.slice(0, 4).toString('latin1') !== '%PDF') {
    throw new Error(`${entry.name}: not a PDF (magic mismatch)`);
  }
  writeFileSync(destPath, buf);
  return { sha256: sha256(buf), size: buf.length };
}

export async function fetchCorpus({
  ref = REF,
  limit = LIMIT,
  seed = SEED,
  force = FORCE,
  log = (...a) => console.log(...a),
} = {}) {
  if (!existsSync(CORPUS_DIR)) mkdirSync(CORPUS_DIR, { recursive: true });

  // Short-circuit if a valid manifest already describes the requested shape.
  if (!force && existsSync(MANIFEST_PATH)) {
    try {
      const m = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
      const matches =
        m.ref === ref &&
        m.seed === seed &&
        Array.isArray(m.files) &&
        m.files.length === limit &&
        m.files.every(f => {
          const p = join(CORPUS_DIR, f.name);
          return existsSync(p) && statSync(p).size === f.size;
        });
      if (matches) {
        log(`[corpus] cache hit: ${m.files.length} files at ${ref}`);
        return m;
      }
    } catch { /* fall through to refetch */ }
  }

  log(`[corpus] listing mozilla/pdf.js ${DIR} @ ${ref}`);
  const all = await listCorpusFiles();
  log(`[corpus]   ${all.length} PDFs available`);

  const ordered = seed ? shuffleWithSeed(all, seed) : all.slice().sort((a, b) => a.name.localeCompare(b.name));
  const picked = ordered.slice(0, limit);
  log(`[corpus] downloading ${picked.length} (${seed ? `seeded=${seed}` : 'lexicographic'})`);

  const files = [];
  let done = 0;
  for (const entry of picked) {
    const dest = join(CORPUS_DIR, entry.name);
    try {
      let info;
      if (!force && existsSync(dest) && statSync(dest).size === entry.size) {
        const buf = readFileSync(dest);
        info = { sha256: sha256(buf), size: buf.length };
      } else {
        info = await downloadOne(entry, dest);
      }
      files.push({
        name: entry.name,
        url: entry.url,
        ghSha: entry.sha,
        size: info.size,
        sha256: info.sha256,
      });
    } catch (err) {
      log(`[corpus]   SKIP ${entry.name}: ${err.message}`);
    }
    done++;
    if (done % 10 === 0) log(`[corpus]   ${done}/${picked.length}`);
  }

  const manifest = {
    source: `https://github.com/${OWNER}/${REPO}`,
    license: 'MPL-2.0',
    ref,
    seed,
    generatedAt: new Date().toISOString(),
    files,
  };
  writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
  log(`[corpus] wrote ${MANIFEST_PATH} (${files.length} entries)`);
  return manifest;
}

export function readManifest() {
  if (!existsSync(MANIFEST_PATH)) return null;
  try { return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')); }
  catch { return null; }
}

export const CORPUS_PATHS = { CORPUS_DIR, MANIFEST_PATH };

// Run directly.
const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  fetchCorpus().catch(err => {
    console.error('[corpus] FAILED:', err);
    process.exit(1);
  });
}
