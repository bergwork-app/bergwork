// Synthetic PDF for the selection checks (PDF-A16, PDF-A17): turned objects of every kind with known geometry, a
// stack of objects at one point and a page-sized plan image at the bottom of page 2. Built with pdf-lib on demand
// into test/fixtures/ (gitignored). Geometry is in PDF user space (origin bottom left, 842 × 595 pt pages); the
// selection oracle (pdf-selection-shape.spec.ts) compares the drawn selection frame with these outlines.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { SYSTEM_FIXTURES } from './system-fixtures.mjs';

const VERSION = 'v3';

const rotate = (point, centre, angle) => {
  const r = angle * Math.PI / 180;
  const x = point.x - centre.x;
  const y = point.y - centre.y;
  return { x: centre.x + x * Math.cos(r) - y * Math.sin(r), y: centre.y + x * Math.sin(r) + y * Math.cos(r) };
};
/** Corners of a w × h box at (x, y) turned by `angle` degrees about (x, y) (pdf-lib's `rotate` turns about the origin corner). */
const turnedBox = (x, y, w, h, angle) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
  .map(point => rotate(point, { x, y }, angle));

/** The objects of page 1, with the outline the selection frame must follow (PDF points). */
export const SELECTION_OBJECTS = {
  // A rectangle drawn with a turned matrix (cm): its own frame turns with it.
  turnedRect: { at: { x: 0, y: 0 }, outline: turnedBox(120, 330, 150, 70, 25) },
  // A road-like band drawn in page coordinates (axis-aligned matrix, turned geometry): the frame follows its shape.
  turnedPath: { at: { x: 0, y: 0 }, outline: [] },
  // Turned text (Tm with a rotation).
  turnedText: { at: { x: 0, y: 0 }, outline: [] },
  // A turned image and a turned Form XObject.
  turnedImage: { at: { x: 0, y: 0 }, outline: turnedBox(600, 380, 90, 60, -35) },
  turnedForm: { at: { x: 0, y: 0 }, outline: turnedBox(660, 120, 100, 50, 40) },
  // A straight diagonal line: only its two end points.
  line: { at: { x: 0, y: 0 }, outline: [{ x: 330, y: 80 }, { x: 470, y: 180 }] },
};

// A band 260 × 26 pt turned by -32° about (330, 420), written as page-space points.
const BAND_CENTRE = { x: 380, y: 330 };
const BAND = [{ x: -130, y: -13 }, { x: 130, y: -13 }, { x: 130, y: 13 }, { x: -130, y: 13 }]
  .map(point => rotate({ x: BAND_CENTRE.x + point.x, y: BAND_CENTRE.y + point.y }, BAND_CENTRE, -32));
SELECTION_OBJECTS.turnedPath.outline = BAND;
SELECTION_OBJECTS.turnedPath.at = BAND_CENTRE;

const centroid = outline => ({
  x: outline.reduce((sum, point) => sum + point.x, 0) / outline.length,
  y: outline.reduce((sum, point) => sum + point.y, 0) / outline.length,
});
for (const object of Object.values(SELECTION_OBJECTS)) {
  if (object.outline.length) object.at = centroid(object.outline);
}
// The Form's middle holds its own text (a nested object); press its frame near a corner instead.
SELECTION_OBJECTS.turnedForm.at = rotate({ x: 660 + 8, y: 120 + 25 }, { x: 660, y: 120 }, 40);

/** Three objects stacked at one point on page 1 (top first) and the point itself; points for the hit rule. */
export const SELECTION_STACK = {
  at: { x: 250, y: 150 }, names: ['label', 'garage', 'parking'],
  // On the garage's outline (left edge), inside the parking area; inside the parking area away from the garage.
  garageEdge: { x: 216, y: 135 }, parking: { x: 200, y: 120 },
  // Page 2: the manhole under the zone, a spot with only the scan.
  manhole: { x: 600, y: 140 }, scanOnly: { x: 100, y: 500 },
  // The long label on the parking area.
  longLabel: { x: 220, y: 181.5 },
};

function crc32(bytes) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

/** A small RGB PNG with a diagonal gradient, so a turned image is visibly turned. */
function gradientPng(width = 48, height = 32) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = y * (width * 3 + 1) + 1 + x * 3;
      raw[offset] = 40 + Math.round(180 * x / width);
      raw[offset + 1] = 120;
      raw[offset + 2] = 220 - Math.round(160 * y / height);
    }
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2; header[10] = 0; header[11] = 0; header[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function selectionPdf() {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Selection fixture');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const image = await pdf.embedPng(gradientPng());
  const page = pdf.addPage([842, 595]);
  page.drawText('Selection fixture', { x: 40, y: 555, size: 16, font: bold, color: rgb(0.1, 0.1, 0.1) });
  page.drawRectangle({ x: 120, y: 330, width: 150, height: 70, rotate: degrees(25), color: rgb(1, 0.85, 0.85),
    borderColor: rgb(0.7, 0.1, 0.1), borderWidth: 1.5 });
  const band = BAND.map((point, index) => `${index ? 'L' : 'M'} ${point.x.toFixed(3)} ${(595 - point.y).toFixed(3)}`).join(' ') + ' Z';
  // drawSvgPath flips y about the given origin (its matrix stays axis-aligned): y = 595 is the page's top edge.
  page.drawSvgPath(band, { x: 0, y: 595, color: rgb(0.85, 0.8, 0.75), borderColor: rgb(0.4, 0.3, 0.2), borderWidth: 1 });
  page.drawImage(image, { x: 600, y: 380, width: 90, height: 60, rotate: degrees(-35) });
  const text = { x: 470, y: 470, size: 20, angle: -30, value: 'Zufahrt Rampe' };
  const width = font.widthOfTextAtSize(text.value, text.size);
  const ascent = font.heightAtSize(text.size, { descender: false });
  const descent = font.heightAtSize(text.size) - ascent;
  SELECTION_OBJECTS.turnedText.outline = [{ x: 0, y: -descent }, { x: width, y: -descent }, { x: width, y: ascent }, { x: 0, y: ascent }]
    .map(point => rotate({ x: text.x + point.x, y: text.y + point.y }, text, text.angle));
  SELECTION_OBJECTS.turnedText.at = centroid(SELECTION_OBJECTS.turnedText.outline);
  const source = await PDFDocument.create();
  const sheet = source.addPage([160, 90]);
  sheet.drawRectangle({ x: 4, y: 4, width: 152, height: 82, color: rgb(0.8, 0.95, 0.8), borderColor: rgb(0.1, 0.5, 0.1), borderWidth: 3 });
  sheet.drawText('FORM', { x: 40, y: 34, size: 26, font: await source.embedFont(StandardFonts.HelveticaBold), color: rgb(0.1, 0.4, 0.1) });
  const [form] = await pdf.embedPdf(await source.save(), [0]);
  page.drawText(text.value, { x: text.x, y: text.y, size: text.size, font, rotate: degrees(text.angle), color: rgb(0.1, 0.1, 0.4) });
  page.drawLine({ start: SELECTION_OBJECTS.line.outline[0], end: SELECTION_OBJECTS.line.outline[1], thickness: 2,
    color: rgb(0.8, 0.1, 0.1) });
  // Stack: a parking area, a garage on it and its label on top.
  page.drawRectangle({ x: 190, y: 110, width: 120, height: 80, color: rgb(0.98, 0.85, 0.35), opacity: 0.6 });
  page.drawRectangle({ x: 215, y: 125, width: 70, height: 50, color: rgb(0.85, 0.85, 0.88), borderColor: rgb(0.1, 0.1, 0.1), borderWidth: 1.2 });
  page.drawText('GA', { x: 240, y: 144, size: 16, font: bold, color: rgb(0.05, 0.05, 0.05) });
  // A long label on the parking area (a long name in a stack).
  page.drawText('Stellplatz Carport Nord-West, Flurstueck 4711/4', { x: 193, y: 180, size: 5, font, color: rgb(0.3, 0.2, 0) });
  // A Form XObject (a copy of a page region) drawn turned.
  page.drawPage(form, { x: 660, y: 120, xScale: 100 / 160, yScale: 50 / 90, rotate: degrees(40) });

  // Page 2: a scanned plan (page-sized image) at the bottom with line work on it.
  const plan = pdf.addPage([842, 595]);
  plan.drawImage(image, { x: 0, y: 0, width: 842, height: 595, opacity: 0.35 });
  plan.drawRectangle({ x: 300, y: 200, width: 200, height: 120, borderColor: rgb(0.1, 0.1, 0.5), borderWidth: 2 });
  plan.drawText('Plan on a scan', { x: 320, y: 250, size: 18, font: bold });
  // A small manhole under a large translucent zone painted after it: the click still takes the smaller object.
  plan.drawRectangle({ x: 592, y: 132, width: 16, height: 16, color: rgb(0.2, 0.2, 0.2) });
  plan.drawRectangle({ x: 540, y: 90, width: 140, height: 110, color: rgb(0.9, 0.3, 0.3), opacity: 0.25 });
  return pdf.save({ useObjectStreams: false });
}

/** Builds the fixture (always, so SELECTION_OBJECTS carries the text outline) and writes it once. */
export async function selectionFixture() {
  mkdirSync(SYSTEM_FIXTURES, { recursive: true });
  const path = join(SYSTEM_FIXTURES, `system-selection.${VERSION}.pdf`);
  const bytes = await selectionPdf();
  if (!existsSync(path)) writeFileSync(path, bytes);
  return path;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(await selectionFixture());
}
