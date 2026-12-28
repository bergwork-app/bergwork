// TIFF input. Only Safari shows TIFF natively, so the converters and Image Tools decode it to a PNG first.

// Absolute and not analysable on purpose: the Image Tools bundle must keep this as a runtime import.
const UTIF_MODULE = '/tools/vendor/utif2-4.1.0/utif2.js';

let utif = null;

export async function getUtif() {
  if (utif) return utif;
  utif = (await import(UTIF_MODULE)).default;
  return utif;
}

export async function decodeTiffToPng(file) {
  const UTIF = await getUtif();
  const buf = await file.arrayBuffer();
  const ifds = UTIF.decode(buf);
  if (!ifds.length) throw new Error('TIFF: no image found');
  UTIF.decodeImage(buf, ifds[0]);
  const rgba = UTIF.toRGBA8(ifds[0]);
  const canvas = document.createElement('canvas');
  canvas.width = ifds[0].width;
  canvas.height = ifds[0].height;
  const ctx = canvas.getContext('2d');
  const id = ctx.createImageData(canvas.width, canvas.height);
  id.data.set(rgba);
  ctx.putImageData(id, 0, 0);
  return await new Promise((res) => canvas.toBlob(res, 'image/png'));
}

export async function normalizeTiffFile(file) {
  if (!/\.tiff?$/i.test(file.name || '') && file.type !== 'image/tiff') return file;
  const blob = await decodeTiffToPng(file);
  return new File([blob], file.name.replace(/\.tiff?$/i, '.png'), { type: 'image/png' });
}
