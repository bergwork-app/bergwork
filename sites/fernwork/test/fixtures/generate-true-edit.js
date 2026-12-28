/**
 * Generates focused fixtures for PDF true-edit and visual-fidelity audits.
 *
 * Usage:
 *   node test/fixtures/generate-true-edit.js
 */
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
if (!existsSync(here)) mkdirSync(here, { recursive: true });

function save(name, bytes) {
  writeFileSync(join(here, name), bytes);
  console.log('  wrote', name, `(${bytes.length} bytes)`);
}

async function makeColoredBackgroundText() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([420, 260]);
  const sans = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  page.drawRectangle({ x: 0, y: 0, width: 420, height: 260, color: rgb(0.08, 0.32, 0.42) });
  page.drawRectangle({ x: 34, y: 58, width: 352, height: 138, color: rgb(0.94, 0.78, 0.24), opacity: 0.95 });
  page.drawRectangle({ x: 54, y: 78, width: 312, height: 92, color: rgb(0.1, 0.43, 0.28), opacity: 0.24 });
  page.drawText('ORIGINAL', {
    x: 72,
    y: 118,
    size: 30,
    font: bold,
    color: rgb(0.03, 0.03, 0.03),
  });
  page.drawText('background must stay continuous after edit', {
    x: 72,
    y: 96,
    size: 10,
    font: sans,
    color: rgb(0.05, 0.05, 0.05),
  });

  doc.setTitle('True edit colored background fixture');
  save('true-edit-colored-background.pdf', await doc.save());
}

async function makeVectorLogo() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([420, 260]);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  page.drawText('Vector/logo classification target', {
    x: 40,
    y: 208,
    size: 14,
    font: bold,
    color: rgb(0.1, 0.1, 0.1),
  });
  page.drawRectangle({ x: 70, y: 92, width: 190, height: 82, color: rgb(1, 0.82, 0.05) });
  page.drawSvgPath('M 0 0 L 164 0 L 150 56 L 14 56 Z', {
    x: 82,
    y: 160,
    color: rgb(0.02, 0.02, 0.02),
    opacity: 1,
  });
  page.drawText('FW', {
    x: 122,
    y: 116,
    size: 38,
    font: bold,
    color: rgb(1, 0.82, 0.05),
  });
  page.drawText('This looks like a logo but is path + text, not a single image.', {
    x: 70,
    y: 72,
    size: 10,
    font: bold,
    color: rgb(0.1, 0.1, 0.1),
  });

  doc.setTitle('True edit vector logo fixture');
  save('true-edit-vector-logo.pdf', await doc.save());
}

async function main() {
  console.log('Generating true-edit fixtures in', here);
  await makeColoredBackgroundText();
  await makeVectorLogo();
  console.log('Done.');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
