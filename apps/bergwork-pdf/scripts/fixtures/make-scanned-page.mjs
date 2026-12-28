#!/usr/bin/env node
// Writes scanned-page.pdf: page 1 of smoke.pdf as a scanner would deliver it — one grey, slightly noisy JPEG at 110 dpi,
// turned by 0.8°, no text layer. For the OCR tests and the OCR picture on bergwork.app. Needs poppler and ImageMagick 7:
// `node scripts/fixtures/make-scanned-page.mjs`, after make-smoke-pdf.mjs.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(path.join(os.tmpdir(), 'scanned-page-'));
try {
  execFileSync('pdftoppm', ['-r', '220', '-f', '1', '-l', '1', '-singlefile', '-png', path.join(here, 'smoke.pdf'), path.join(dir, 'page')]);
  execFileSync('magick', [path.join(dir, 'page.png'), '-colorspace', 'Gray', '-background', '#f7f7f7', '-rotate', '0.8', '-gravity', 'center',
    '-crop', '1820x2574+0+0', '+repage', '-resize', '910x1287!', '-level', '-4%,102%', '-seed', '7', '-attenuate', '0.12', '+noise', 'Gaussian',
    '-colorspace', 'sRGB', '-type', 'TrueColor', '-strip', '-quality', '82', path.join(dir, 'page.jpg')]);
  const doc = await PDFDocument.create();
  doc.setCreationDate(new Date('2026-10-01T09:00:00Z'));
  doc.setModificationDate(new Date('2026-10-01T09:00:00Z'));
  const image = await doc.embedJpg(readFileSync(path.join(dir, 'page.jpg')));
  doc.addPage([595.28, 841.89]).drawImage(image, { x: 0, y: 0, width: 595.28, height: 841.89 });
  writeFileSync(path.join(here, 'scanned-page.pdf'), await doc.save({ useObjectStreams: false }));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log('scanned-page.pdf written');
