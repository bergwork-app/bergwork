// Downloads a test PDF from its original source and accepts it only when size, SHA-256 and the PDF header match the
// pinned manifest entry. Used by the mandatory corpus and by the external PDFs; the bytes are untrusted until verified.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

export function verifyPinned(entry, bytes) {
  if (bytes.byteLength !== entry.bytes) {
    throw new Error(`${entry.name}: expected ${entry.bytes} bytes, received ${bytes.byteLength}`);
  }
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== entry.sha256) {
    throw new Error(`${entry.name}: SHA-256 mismatch (expected ${entry.sha256}, received ${actual})`);
  }
  if (Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') {
    throw new Error(`${entry.name}: PDF header is missing`);
  }
}

/** Is the file there, and is it the pinned version? */
export function isPinned(entry, path) {
  if (!existsSync(path)) return false;
  try { verifyPinned(entry, readFileSync(path)); return true; } catch { return false; }
}

/** Verify, then write next to the target and rename, so a reader never sees half a file. */
export function storePinned(entry, bytes, path) {
  if (entry.name !== basename(entry.name) || !entry.name.endsWith('.pdf')) throw new Error(`Unsafe PDF file name: ${entry.name}`);
  verifyPinned(entry, bytes);
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, bytes, { flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

export async function downloadPinned(entry, { fetchImpl = fetch, timeoutMs = 60_000 } = {}) {
  if (!entry.url.startsWith('https://')) throw new Error(`${entry.name}: only https sources`);
  const response = await fetchImpl(entry.url, {
    headers: { 'User-Agent': 'test-pdf-fetch/1' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`${entry.name}: download failed with HTTP ${response.status} ${response.statusText}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  verifyPinned(entry, bytes);
  return bytes;
}
