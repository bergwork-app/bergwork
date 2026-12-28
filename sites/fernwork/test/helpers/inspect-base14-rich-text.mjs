import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectBase14RichQdf } from './base14-rich-qdf-inspector.mjs';

const [pdfPath, exactText = ''] = process.argv.slice(2);
if (!pdfPath || !exactText) throw new Error('Usage: node inspect-base14-rich-text.mjs PDF EXACT_TEXT');

// Reuse the bounded native PDFium traversal used by the existing font
// provenance gate. QDF inspection below independently verifies the physical
// Base14 text operators that PDFium's per-object text heuristic can obscure.
const inspector = fileURLToPath(new URL('./inspect-target-font-provenance.mjs', import.meta.url));
const result = spawnSync(process.execPath, [inspector, pdfPath, exactText], {
  cwd: process.cwd(), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
});
if (result.status !== 0) throw new Error(result.stderr || `Native inspector exited ${result.status}.`);
const inspected = JSON.parse(result.stdout);
if (!Array.isArray(inspected.matches) || inspected.matches.length !== 1) {
  throw new Error(`Expected exactly one native Form for ${JSON.stringify(exactText)}.`);
}
const children = inspected.matches[0].children;

// PDFium's per-object GetText can infer whitespace from adjacent glyph
// positions. Read the actual one-byte WinAnsi Tj operands from the exact owned
// Form instead; native children remain authoritative for geometry and paint.
const scratch = mkdtempSync(join(tmpdir(), 'fernwork-base14-qdf-'));
let glyphs;
try {
  const qdfPath = join(scratch, 'decoded.pdf');
  const qdf = spawnSync('qpdf', ['--qdf', '--preserve-unreferenced', '--object-streams=disable', pdfPath, qdfPath], {
    cwd: process.cwd(), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  if (qdf.status !== 0) throw new Error(qdf.stderr || `qpdf exited ${qdf.status}.`);
  glyphs = inspectBase14RichQdf(readFileSync(qdfPath, 'latin1'), exactText, children);
} finally {
  try { unlinkSync(join(scratch, 'decoded.pdf')); } catch {}
  rmdirSync(scratch);
}
const runs = [];
for (const child of glyphs) {
  const color = `#${child.color.map(value => Number(value).toString(16).padStart(2, '0')).join('')}`;
  const previous = runs.at(-1);
  if (previous && previous.baseFont === child.baseFont && previous.fontSize === child.fontSize &&
      previous.color === color) {
    previous.text += child.text;
    continue;
  }
  runs.push({ text:child.text, baseFont:child.baseFont, fontSize:child.fontSize,
    color, origin:child.origin });
}
console.log(JSON.stringify({ text:exactText, runs, glyphs }));
