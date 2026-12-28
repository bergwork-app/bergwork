// Deterministic, independently rendered references for native drag composition.
// Usage: node test/helpers/create-drag-composition-fixture.mjs [output-directory]
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { BlendMode, PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const PAGE = { width: 460, height: 330 };
const DELTAS = [{ x: 0, y: 0 }, { x: 80, y: 5 }, { x: 170, y: -32 }];
const LEASE_PHASES = [
  { text: { x: 0, y: 0 }, image: { x: 0, y: 0 } },
  { text: { x: 80, y: 5 }, image: { x: 0, y: 0 } },
  { text: { x: 80, y: 5 }, image: { x: 50, y: 70 } },
  { text: { x: 170, y: -32 }, image: { x: 50, y: 70 } },
];
// Same native text is moved three times while the separate image creates a
// foreign pending page edit. P3/P4 distinguish that foreign edit from C's move.
const SAME_KEY_PHASES = [
  { text: { x: 0, y: 0 }, image: { x: 0, y: 0 } },
  { text: { x: 185, y: 0 }, image: { x: 0, y: 0 } },
  { text: { x: 185, y: -74 }, image: { x: 0, y: 0 } },
  { text: { x: 185, y: -74 }, image: { x: 6, y: -4 } },
  { text: { x: 0, y: -74 }, image: { x: 6, y: -4 } },
  { text: { x: 185, y: 0 }, image: { x: 6, y: -4 } },
  // B rejects, the foreign image is dependency-rejected, and C re-expresses
  // its absolute destination from the confirmed state.
  { text: { x: 0, y: -74 }, image: { x: 0, y: 0 } },
];
const DEFAULT_DIR = path.resolve('test/artifacts/drag-composition');

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(name, data) {
  const kind = Buffer.from(name);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([kind, data])));
  return Buffer.concat([length, kind, data, checksum]);
}

function png(width, height, paint) {
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const start = y * (1 + width * 3);
    rows[start] = 0; // unfiltered RGB8 scanline
    for (let x = 0; x < width; x++) {
      const color = paint(x, y);
      const offset = start + 1 + x * 3;
      rows[offset] = color[0]; rows[offset + 1] = color[1]; rows[offset + 2] = color[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function noise(x, y) {
  let n = (Math.imul(x + 151, 374761393) + Math.imul(y + 23, 668265263)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 0xffffffff;
}

// A varied raster scene makes both a flat cover and accidentally moving backdrop pixels obvious.
const landscape = png(720, 420, (x, y) => {
  const hill = 205 + 35 * Math.sin(x / 60) + 12 * Math.cos(x / 19);
  const grain = (noise(x, y) - 0.5) * 26;
  const streak = 12 * Math.sin((x + y * 0.7) / 18);
  if (y < hill) return [85 + y * 0.19 + grain, 145 + y * 0.11 + streak + grain, 200 + grain];
  const moss = Math.sin(x / 27 + y / 43) * 20;
  return [55 + moss + grain, 94 + moss + (y - hill) * 0.18 + grain, 72 + grain];
});
const upperPhoto = png(280, 190, (x, y) => {
  const grain = (noise(x + 900, y + 500) - 0.5) * 34;
  const ring = Math.hypot(x - 150, y - 94);
  return ring < 65
    ? [175 + grain, 77 + ring * 0.5 + grain, 46 + grain]
    : [49 + x * 0.15 + grain, 104 + y * 0.22 + grain, 115 + grain];
});
const movablePhoto = png(220, 130, (x, y) => {
  const grain = (noise(x + 1700, y + 1400) - 0.5) * 28;
  const stripe = 38 * Math.sin((x + y * 0.3) / 14);
  return [175 + stripe + grain, 126 + grain, 60 + stripe * 0.5 + grain];
});

const cases = {
  'text-over-raster': {
    targetKind: 'ordinary-text', sourceText: 'MOVE TEXT', sourceBounds: { x: 65, y: 144, width: 151, height: 27 },
    sourceZone: { x: 58, y: 137, width: 165, height: 42 },
    targetZone: { x: 58, y: 137, width: 165, height: 42 },
    expectedPreview: 'native-composition',
  },
  'text-under-raster': {
    targetKind: 'ordinary-text', sourceText: 'MOVE TEXT', sourceBounds: { x: 65, y: 144, width: 151, height: 27 },
    sourceZone: { x: 58, y: 137, width: 165, height: 42 },
    targetZone: { x: 58, y: 137, width: 165, height: 42 },
    upperBounds: { x: 153, y: 106, width: 208, height: 103 }, expectedPreview: 'native-composition',
  },
  'path-under-translucent': {
    targetKind: 'native-path', sourceBounds: { x: 68, y: 116, width: 100, height: 68 },
    sourceZone: { x: 61, y: 109, width: 114, height: 82 },
    targetZone: { x: 61, y: 109, width: 114, height: 82 },
    upperBounds: { x: 143, y: 105, width: 218, height: 108 }, expectedPreview: 'native-composition',
  },
  'image-over-raster': {
    targetKind: 'native-image', sourceBounds: { x: 72, y: 116, width: 94, height: 61 },
    sourceZone: { x: 65, y: 109, width: 108, height: 75 },
    targetZone: { x: 65, y: 109, width: 108, height: 75 }, expectedPreview: 'native-composition',
  },
  'image-over-raster-empty': {
    targetKind: 'raster-without-image', sourceBounds: { x: 72, y: 116, width: 94, height: 61 },
    sourceZone: { x: 65, y: 109, width: 108, height: 75 },
    targetZone: { x: 65, y: 109, width: 108, height: 75 }, expectedPreview: 'reference-only',
  },
  'multiply-blend-outline': {
    targetKind: 'backdrop-dependent-path', sourceBounds: { x: 72, y: 119, width: 104, height: 62 },
    sourceZone: { x: 65, y: 112, width: 118, height: 76 },
    targetZone: { x: 65, y: 112, width: 118, height: 76 }, expectedPreview: 'outline',
  },
  'multi-text-image-over-raster': {
    targetKind: 'native-multiselection', sourceText: 'MOVE TEXT',
    sourceBounds: { x: 65, y: 78, width: 151, height: 93 },
    sourceZone: { x: 58, y: 71, width: 165, height: 107 },
    targetZone: { x: 58, y: 71, width: 165, height: 107 },
    expectedPreview: 'native-composition',
  },
  'independent-text-image-leases': {
    targetKind: 'independent-native-pair', sourceText: 'MOVE TEXT',
    sourceBounds: { x: 65, y: 78, width: 151, height: 93 },
    sourceZone: { x: 58, y: 71, width: 165, height: 107 },
    targetZone: { x: 58, y: 71, width: 165, height: 107 },
    expectedPreview: 'native-composition',
  },
  'same-key-foreign-edit': {
    targetKind: 'native-text-with-foreign-image-edit', sourceText: 'MOVE TEXT',
    sourceBounds: { x: 65, y: 144, width: 151, height: 27 },
    sourceZone: { x: 58, y: 137, width: 165, height: 42 },
    targetZone: { x: 58, y: 137, width: 165, height: 42 },
    expectedPreview: 'native-composition',
  },
  'cross-page-image': {
    targetKind: 'cross-page-native-image', sourceBounds: { x: 72, y: 116, width: 94, height: 61 },
    destinationBounds: { x: 185, y: 116, width: 94, height: 61 },
    sourceZone: { x: 65, y: 109, width: 108, height: 75 },
    targetZone: { x: 178, y: 109, width: 108, height: 75 },
    expectedPreview: 'outline', pageCount: 2,
  },
  'cross-page-image-spaced': {
    targetKind: 'cross-page-native-image', sourceBounds: { x: 72, y: 116, width: 94, height: 61 },
    destinationBounds: { x: 185, y: 116, width: 94, height: 61 },
    sourceZone: { x: 65, y: 109, width: 108, height: 75 },
    targetZone: { x: 178, y: 109, width: 108, height: 75 },
    expectedPreview: 'outline', pageCount: 10, destinationPageNumber: 10,
  },
};

function shift(rect, delta) {
  return { ...rect, x: rect.x + delta.x, y: rect.y + delta.y };
}
function union(rectangles) {
  const x = Math.min(...rectangles.map(rect => rect.x));
  const y = Math.min(...rectangles.map(rect => rect.y));
  return { x, y,
    width: Math.max(...rectangles.map(rect => rect.x + rect.width)) - x,
    height: Math.max(...rectangles.map(rect => rect.y + rect.height)) - y };
}

async function makePdf(name, delta, { omitText = false } = {}) {
  const textDelta = delta.text || delta;
  const imageDelta = delta.image || delta;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const background = await doc.embedPng(landscape);
  const foreground = await doc.embedPng(upperPhoto);
  const movingImage = await doc.embedPng(movablePhoto);
  if (name === 'cross-page-image' || name === 'cross-page-image-spaced') {
    const sheets = Array.from({ length: cases[name].pageCount }, () => doc.addPage([PAGE.width, PAGE.height]));
    for (const [index, sheet] of sheets.entries()) {
      sheet.drawRectangle({ x: 0, y: 0, width: PAGE.width, height: PAGE.height,
        color: index ? rgb(0.91, 0.94, 0.96) : rgb(0.96, 0.95, 0.92) });
      sheet.drawImage(background, { x: 28, y: 55, width: 404, height: 240 });
      for (let i = 0; i < 9; i++) sheet.drawCircle({
        x: 49 + i * 45, y: 74 + (i % 3) * 12, size: 3,
        color: index ? rgb(0.35, 0.88, 0.94) : rgb(0.96, 0.86, 0.38),
      });
    }
    const moved = delta.x !== 0 || delta.y !== 0;
    (moved ? sheets[(cases[name].destinationPageNumber || 2) - 1] : sheets[0]).drawImage(movingImage, {
      x: moved ? cases[name].destinationBounds.x : cases[name].sourceBounds.x,
      y: moved ? cases[name].destinationBounds.y : cases[name].sourceBounds.y,
      width: 94, height: 61,
    });
    return doc.save({ useObjectStreams: false });
  }
  const page = doc.addPage([PAGE.width, PAGE.height]);
  page.drawRectangle({ x: 0, y: 0, width: PAGE.width, height: PAGE.height, color: rgb(0.96, 0.95, 0.92) });
  page.drawImage(background, { x: 28, y: 55, width: 404, height: 240 });
  // Fine background marks make backdrop movement visible even outside the photo texture.
  for (let i = 0; i < 9; i++) {
    page.drawCircle({ x: 49 + i * 45, y: 74 + (i % 3) * 12, size: 3, color: rgb(0.96, 0.86, 0.38), opacity: 0.75 });
  }
  if (omitText) {
    // Reference for a phase in which the moving text is intentionally painted
    // nowhere (its source and stale destination are cleaned, the new
    // destination is only an outline).
  } else if (name.startsWith('text-') || name === 'multi-text-image-over-raster'
      || name === 'independent-text-image-leases' || name === 'same-key-foreign-edit') {
    page.drawText('MOVE TEXT', {
      x: 65 + textDelta.x, y: 149 + textDelta.y, size: 24, font, color: rgb(0.98, 0.93, 0.26),
    });
  } else if (name === 'path-under-translucent') {
    page.drawRectangle({
      x: 68 + delta.x, y: 116 + delta.y, width: 100, height: 68,
      color: rgb(0.96, 0.21, 0.27), borderColor: rgb(0.17, 0.08, 0.05), borderWidth: 3,
    });
  }
  if (name === 'image-over-raster' || name === 'multi-text-image-over-raster'
      || name === 'independent-text-image-leases' || name === 'same-key-foreign-edit') {
    page.drawImage(movingImage, { x: (name === 'same-key-foreign-edit' ? 355 : 72) + imageDelta.x,
      y: (name === 'multi-text-image-over-raster' || name === 'independent-text-image-leases'
        ? 78 : name === 'same-key-foreign-edit' ? 240 : 116) + imageDelta.y,
      width: name === 'same-key-foreign-edit' ? 70 : 94,
      height: name === 'same-key-foreign-edit' ? 40 : 61 });
  } else if (name === 'multiply-blend-outline') {
    page.drawRectangle({
      x: 72 + delta.x, y: 119 + delta.y, width: 104, height: 62,
      color: rgb(0.94, 0.34, 0.49), blendMode: BlendMode.Multiply,
    });
  }
  if (name === 'text-under-raster') {
    page.drawImage(foreground, { x: 153, y: 106, width: 208, height: 103 });
  } else if (name === 'path-under-translucent') {
    page.drawRectangle({
      x: 143, y: 105, width: 218, height: 108,
      color: rgb(0.08, 0.19, 0.92), opacity: 0.42,
    });
  }
  return doc.save({ useObjectStreams: false });
}

/** Generate all cases, or a named subset for a fast focused test. */
export async function createDragCompositionFixtures(outputDir = DEFAULT_DIR, selectedCases = Object.keys(cases)) {
  for (const name of selectedCases) if (!cases[name]) throw new Error(`Unknown drag composition case: ${name}`);
  await mkdir(outputDir, { recursive: true });
  const metadata = { schemaVersion: 1, page: PAGE, phases: {}, cases: {} };
  for (let phase = 0; phase < DELTAS.length; phase++) metadata.phases[`p${phase}`] = DELTAS[phase];
  for (const name of selectedCases) {
    const definition = cases[name];
    const references = {};
    const zones = {};
    const movements = name === 'independent-text-image-leases' ? LEASE_PHASES
      : name === 'same-key-foreign-edit' ? SAME_KEY_PHASES : DELTAS;
    for (let phase = 0; phase < movements.length; phase++) {
      const id = `p${phase}`;
      const file = path.join(outputDir, `${name}-${id}.pdf`);
      await writeFile(file, await makePdf(name, movements[phase]));
      references[id] = file;
      zones[id] = (name === 'cross-page-image' || name === 'cross-page-image-spaced')
        ? { source: definition.sourceZone, target: definition.targetZone }
        : name === 'same-key-foreign-edit'
        ? { source: definition.sourceZone, target: union([
          shift({ x: 58, y: 137, width: 165, height: 42 }, movements[phase].text),
          shift({ x: 348, y: 233, width: 84, height: 54 }, movements[phase].image),
        ]) }
        : name === 'independent-text-image-leases'
        ? { source: definition.sourceZone, target: union([
          shift({ x: 58, y: 137, width: 165, height: 42 }, movements[phase].text),
          shift({ x: 65, y: 71, width: 108, height: 75 }, movements[phase].image),
        ]) }
        : { source: definition.sourceZone, target: shift(definition.targetZone, movements[phase]) };
    }
    if (name === 'independent-text-image-leases') {
      // A second text gesture that takes over a parked, foreign-generation
      // text release shows P1's image and backdrop with the text cleaned from
      // both its source and its previous destination.
      const file = path.join(outputDir, `${name}-p1-textless.pdf`);
      await writeFile(file, await makePdf(name, movements[1], { omitText: true }));
      references['p1-textless'] = file;
    }
    metadata.cases[name] = { ...definition, references, zones,
      ...(name === 'independent-text-image-leases' || name === 'same-key-foreign-edit'
        ? { movements: Object.fromEntries(movements.map((movement, i) => [`p${i}`, movement])) } : {}) };
  }
  const metadataPath = path.join(outputDir, 'metadata.json');
  await writeFile(metadataPath, JSON.stringify(metadata, null, 2) + '\n');
  return { metadataPath, ...metadata };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const generated = await createDragCompositionFixtures(path.resolve(process.argv[2] ?? DEFAULT_DIR),
    process.argv[3] ? process.argv[3].split(',') : Object.keys(cases));
  console.log(generated.metadataPath);
}
