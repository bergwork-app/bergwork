/** PDFium may regenerate the second trailer /ID on each save, even without a
 * document mutation. Normalize only that final native trailer instance ID.
 * The permanent first ID, object streams, xref and every other byte remain
 * part of the equality proof. Unknown trailer layouts are left untouched.
 *
 * Repacked exports carry the trailer as a cross-reference stream, so the ID
 * then lives in the dictionary of the last XRef stream object instead of a
 * `trailer` keyword; only that final dictionary's instance ID is normalized. */
export function stablePdfContainer(bytes) {
  const text = Buffer.from(bytes).toString('latin1');
  const classic = text.replace(
    /(\ntrailer\s*<<[^\r\n]*\/ID\s*\[\s*<[a-f0-9]+>\s*)<[a-f0-9]+>(\s*\][^\r\n]*>>\s*startxref\s+\d+\s+%%EOF\s*)$/iu,
    '$1<volatile-instance-id>$2',
  );
  if (classic !== text) return Buffer.from(classic, 'latin1');
  const startxref = /startxref\s+(\d+)\s+%%EOF\s*$/u.exec(text);
  if (!startxref) return Buffer.from(text, 'latin1');
  const xrefOffset = Number(startxref[1]);
  const streamKeyword = text.indexOf('stream', xrefOffset);
  if (!Number.isSafeInteger(xrefOffset) || streamKeyword < 0) return Buffer.from(text, 'latin1');
  const dictionary = text.slice(xrefOffset, streamKeyword);
  if (!/\/Type\s*\/XRef\b/u.test(dictionary)) return Buffer.from(text, 'latin1');
  const normalized = dictionary.replace(
    /(\/ID\s*\[\s*<[a-f0-9]+>\s*)<[a-f0-9]+>(\s*\])/iu,
    '$1<volatile-instance-id>$2',
  );
  return Buffer.from(text.slice(0, xrefOffset) + normalized + text.slice(streamKeyword), 'latin1');
}
