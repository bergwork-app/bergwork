const TAGS = new Map([
  [0x0100, 'ImageWidth'], [0x0101, 'ImageHeight'], [0x010f, 'Make'], [0x0110, 'Model'],
  [0x0112, 'Orientation'], [0x011a, 'XResolution'], [0x011b, 'YResolution'],
  [0x0128, 'ResolutionUnit'], [0x0131, 'Software'], [0x0132, 'DateTime'],
  [0x013b, 'Artist'], [0x8298, 'Copyright'], [0x829a, 'ExposureTime'],
  [0x829d, 'FNumber'], [0x8822, 'ExposureProgram'], [0x8827, 'ISOSpeedRatings'],
  [0x9003, 'DateTimeOriginal'], [0x9004, 'DateTimeDigitized'], [0x9201, 'ShutterSpeedValue'],
  [0x9202, 'ApertureValue'], [0x9203, 'BrightnessValue'], [0x9204, 'ExposureBiasValue'],
  [0x9205, 'MaxApertureValue'], [0x9206, 'SubjectDistance'], [0x9207, 'MeteringMode'],
  [0x9209, 'Flash'], [0x920a, 'FocalLength'], [0xa001, 'ColorSpace'],
  [0xa002, 'PixelXDimension'], [0xa003, 'PixelYDimension'], [0xa217, 'SensingMethod'],
  [0xa401, 'CustomRendered'], [0xa402, 'ExposureMode'], [0xa403, 'WhiteBalance'],
  [0xa404, 'DigitalZoomRatio'], [0xa405, 'FocalLengthIn35mmFilm'],
  [0xa406, 'SceneCaptureType'], [0xa432, 'LensSpecification'], [0xa433, 'LensMake'],
  [0xa434, 'LensModel'], [0x0001, 'GPSLatitudeRef'], [0x0002, 'GPSLatitude'],
  [0x0003, 'GPSLongitudeRef'], [0x0004, 'GPSLongitude'], [0x0005, 'GPSAltitudeRef'],
  [0x0006, 'GPSAltitude'], [0x0007, 'GPSTimeStamp'], [0x001d, 'GPSDateStamp'],
]);

const TYPE_SIZE = new Map([
  [1, 1], [2, 1], [3, 2], [4, 4], [5, 8], [7, 1], [9, 4], [10, 8], [11, 4], [12, 8],
]);

function ascii(bytes, start, length) {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

function findTiff(bytes) {
  if (bytes.length >= 8 && (ascii(bytes, 0, 2) === 'II' || ascii(bytes, 0, 2) === 'MM')) return 0;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
      const marker = bytes[offset + 1];
      if (marker === 0xda || marker === 0xd9) break;
      const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (length < 2 || offset + 2 + length > bytes.length) break;
      const payload = offset + 4;
      if (marker === 0xe1 && ascii(bytes, payload, 6) === 'Exif\0\0') return payload + 6;
      offset += 2 + length;
    }
    return -1;
  }
  if (bytes.length >= 8 && ascii(bytes, 1, 3) === 'PNG') {
    let offset = 8;
    while (offset + 12 <= bytes.length) {
      const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
      if (ascii(bytes, offset + 4, 4) === 'eXIf') return offset + 8;
      offset += 12 + length;
    }
    return -1;
  }
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const length = new DataView(bytes.buffer, bytes.byteOffset + offset + 4, 4).getUint32(0, true);
      if (ascii(bytes, offset, 4) === 'EXIF') {
        const payload = offset + 8;
        return ascii(bytes, payload, 6) === 'Exif\0\0' ? payload + 6 : payload;
      }
      offset += 8 + length + (length % 2);
    }
  }
  return -1;
}

function displayValue(value) {
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'number' && Number.isFinite(value)) return Number(value.toFixed(6)).toString();
  return String(value ?? '');
}

function parseTiff(bytes, tiffStart) {
  if (tiffStart < 0 || tiffStart + 8 > bytes.length) return [];
  const byteOrder = ascii(bytes, tiffStart, 2);
  const little = byteOrder === 'II';
  if (!little && byteOrder !== 'MM') return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset) => view.getUint16(offset, little);
  const u32 = (offset) => view.getUint32(offset, little);
  if (u16(tiffStart + 2) !== 42) return [];
  const rows = [];
  const visited = new Set();

  const readValue = (type, count, entryOffset) => {
    const size = TYPE_SIZE.get(type);
    if (!size || count < 1 || count > 4096) return null;
    const byteLength = size * count;
    const valueOffset = byteLength <= 4 ? entryOffset + 8 : tiffStart + u32(entryOffset + 8);
    if (valueOffset < 0 || valueOffset + byteLength > bytes.length) return null;
    if (type === 2) return ascii(bytes, valueOffset, count).replace(/\0+$/, '').trim();
    const values = [];
    for (let index = 0; index < count; index += 1) {
      const offset = valueOffset + index * size;
      if (type === 1 || type === 7) values.push(view.getUint8(offset));
      else if (type === 3) values.push(view.getUint16(offset, little));
      else if (type === 4) values.push(view.getUint32(offset, little));
      else if (type === 5) {
        const denominator = view.getUint32(offset + 4, little);
        values.push(denominator ? view.getUint32(offset, little) / denominator : 0);
      } else if (type === 9) values.push(view.getInt32(offset, little));
      else if (type === 10) {
        const denominator = view.getInt32(offset + 4, little);
        values.push(denominator ? view.getInt32(offset, little) / denominator : 0);
      } else if (type === 11) values.push(view.getFloat32(offset, little));
      else if (type === 12) values.push(view.getFloat64(offset, little));
    }
    return values.length === 1 ? values[0] : values;
  };

  const readIfd = (relativeOffset) => {
    if (!relativeOffset || visited.has(relativeOffset)) return;
    visited.add(relativeOffset);
    const start = tiffStart + relativeOffset;
    if (start < 0 || start + 2 > bytes.length) return;
    const count = u16(start);
    if (count > 512 || start + 2 + count * 12 + 4 > bytes.length) return;
    for (let index = 0; index < count; index += 1) {
      const entry = start + 2 + index * 12;
      const tag = u16(entry);
      const type = u16(entry + 2);
      const valueCount = u32(entry + 4);
      if (tag === 0x8769 || tag === 0x8825) {
        readIfd(u32(entry + 8));
        continue;
      }
      const label = TAGS.get(tag);
      if (!label) continue;
      const value = readValue(type, valueCount, entry);
      if (value != null && displayValue(value)) rows.push([label, displayValue(value)]);
    }
  };

  readIfd(u32(tiffStart + 4));
  return rows;
}

export async function readExifRows(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return parseTiff(bytes, findTiff(bytes));
}
