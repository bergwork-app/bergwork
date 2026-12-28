// Actual PDF objects for checking the direct-MOVE native-AABB guard.
// Usage: node test/helpers/create-native-aabb-guard-fixture.mjs <output-dir>
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { PDFDocument, PDFName, clip, concatTransformationMatrix, degrees,
  drawObject, endPath, popGraphicsState, pushGraphicsState, rectangle, rgb } from 'pdf-lib';

const out = path.resolve(process.argv[2] || 'test/artifacts/native-aabb-guard');
const scenarios = [
  { name: 'rotated-image', kind: 'image', viewBox: [0, 0, 460, 330] },
  { name: 'right-angle-image', kind: 'image', viewBox: [0, 0, 460, 330] },
  { name: 'clipped-image', kind: 'image', viewBox: [0, 0, 460, 330] },
  { name: 'wrapped-image', kind: 'form', viewBox: [0, 0, 460, 330] },
  { name: 'stroked-path', kind: 'path', viewBox: [0, 0, 460, 330] },
  { name: 'shifted-viewbox-image', kind: 'image', viewBox: [17, 11, 477, 341] },
];

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = value >>> 1 ^
      (value & 1 ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}
function chunk(name, content) {
  const kind = Buffer.from(name);
  const size = Buffer.alloc(4); size.writeUInt32BE(content.length);
  const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc32(Buffer.concat([kind, content])));
  return Buffer.concat([size, kind, content, checksum]);
}
function imagePng() {
  const width = 24, height = 18;
  const rows = Buffer.alloc(height * (1 + 3 * width));
  for (let y = 0; y < height; y++) {
    const offset = y * (1 + 3 * width);
    for (let x = 0; x < width; x++) {
      const pixel = offset + 1 + 3 * x;
      rows[pixel] = 194 + (x % 5) * 9;
      rows[pixel + 1] = 72 + (y % 6) * 8;
      rows[pixel + 2] = 30 + ((x + y) % 4) * 7;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

await mkdir(out, { recursive: true });
const files = {};
for (const scenario of scenarios) {
  const document = await PDFDocument.create();
  const source = document.addPage([460, 330]);
  document.addPage([460, 330]);
  if (scenario.name === 'shifted-viewbox-image') source.setMediaBox(17, 11, 460, 330);
  if (scenario.kind === 'path') {
    source.drawRectangle({ x: 118, y: 116, width: 96, height: 61,
      color: rgb(0.93, 0.24, 0.13), borderColor: rgb(0.13, 0.06, 0.04), borderWidth: 8 });
  } else {
    const image = await document.embedPng(imagePng());
    if (scenario.name === 'rotated-image') {
      source.drawImage(image, { x: 136, y: 110, width: 96, height: 62,
        rotate: degrees(25) });
    } else if (scenario.name === 'right-angle-image') {
      source.drawImage(image, { x: 208, y: 105, width: 96, height: 62,
        rotate: degrees(90) });
    } else if (scenario.name === 'clipped-image') {
      source.pushOperators(pushGraphicsState(), rectangle(110, 115, 74, 63), clip(), endPath());
      source.drawImage(image, { x: 94, y: 103, width: 106, height: 82 });
      source.pushOperators(popGraphicsState());
    } else if (scenario.name === 'wrapped-image') {
      const form = document.context.formXObject([
        pushGraphicsState(), concatTransformationMatrix(94, 0, 0, 61, 0, 0),
        drawObject(PDFName.of('WrappedImage')), popGraphicsState(),
      ], { Resources: { XObject: { WrappedImage: image.ref } },
        BBox: document.context.obj([0, 0, 94, 61]),
        Matrix: document.context.obj([1, 0, 0, 1, 0, 0]) });
      const formName = source.node.newXObject('Wrapped', document.context.register(form));
      source.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 113, 117),
        drawObject(formName), popGraphicsState());
    } else {
      source.drawImage(image, { x: 118, y: 118, width: 94, height: 61 });
    }
  }
  const filename = path.join(out, `${scenario.name}.pdf`);
  await writeFile(filename, await document.save({ useObjectStreams: false }));
  files[scenario.name] = { file: filename, kind: scenario.kind, viewBox: scenario.viewBox };
}
await writeFile(path.join(out, 'metadata.json'), JSON.stringify(files, null, 2));
