// What a landing page asks of the files it hands over, read from the deep link once (M1, R1): `#merge` makes one PDF
// of several files, in the order chosen there; `#redact` starts with the Redact tool.
export function landingIntentFromHash(hash = '') {
  const id = String(hash).replace(/^#/u, '').toLowerCase();
  return id === 'merge' || id === 'redact' ? id : null;
}

/** "a.pdf" + "b.pdf" → "a + b.pdf"; three or more → "a + 2 more.pdf". */
export function mergedPdfName(files) {
  const base = name => String(name || 'document').replace(/\.pdf$/iu, '') || 'document';
  if (files.length === 2) return `${base(files[0].name)} + ${base(files[1].name)}.pdf`;
  return `${base(files[0]?.name)} + ${Math.max(0, files.length - 1)} more.pdf`;
}

/** One PDF of `files` in their order. `merge(byteArrays)` is the PDF toolkit's merge. */
export async function mergePdfFiles(files, merge) {
  const parts = [];
  for (const file of files) parts.push(new Uint8Array(await file.arrayBuffer()));
  const merged = await merge(parts);
  return new File([merged], mergedPdfName(files), { type: 'application/pdf' });
}
