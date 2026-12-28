const CP1252 = [0x20ac,0x81,0x201a,0x192,0x201e,0x2026,0x2020,0x2021,0x2c6,0x2030,0x160,0x2039,0x152,0x8d,0x17d,0x8f,0x90,0x2018,0x2019,0x201c,0x201d,0x2022,0x2013,0x2014,0x2dc,0x2122,0x161,0x203a,0x153,0x9d,0x17e,0x178];
const decodeWinAnsi = code => String.fromCodePoint(code >= 0x80 && code <= 0x9f ? CP1252[code - 0x80] : code);

export function inspectBase14RichQdf(source, exactText, children) {
  if (typeof source !== 'string' || source.length > 32 * 1024 * 1024) throw new Error('Decoded PDF exceeds the Base14 inspection limit.');
  const ownerIds = [...source.matchAll(/\/FWTextFrameOwner_([0-9a-f]{32})\s+BMC/gu)].map(match => match[1]);
  if (ownerIds.length !== 1) throw new Error('Expected exactly one owned Base14 frame.');
  const objects = new Map();
  for (const match of source.matchAll(/(?:^|\n)(\d+)\s+0\s+obj\b([\s\S]*?)\nendobj\b/gu)) objects.set(Number(match[1]), match[2]);
  const frameObjects = [...objects.values()].filter(body => body.includes('/FWTextFrameBounds') && body.includes(`/FrameResourceId(${ownerIds[0]})`));
  if (frameObjects.length !== 1) throw new Error('The owner mark does not resolve to one Base14 Form stream.');
  const frame = frameObjects[0];
  const fontRefs = new Map([...frame.matchAll(/\/(FXF\d+)\s+(\d+)\s+0\s+R/gu)].map(match => [match[1], Number(match[2])]));
  const physical = [];
  for (const [index, block] of [...frame.matchAll(/\/FWBase14GlyphV1\s*<<([\s\S]*?)>>\s*BDC([\s\S]*?)\nEMC/gu)].entries()) {
    const metadata = block[1];
    const paint = block[2];
    const code = Number(metadata.match(/\/Code\s+(\d+)/u)?.[1]);
    const ordinal = Number(metadata.match(/\/Ordinal\s+(\d+)/u)?.[1]);
    const sourceStart = Number(metadata.match(/\/SourceStart\s+(\d+)/u)?.[1]);
    const resourceId = metadata.match(/\/ResourceId\((base14:[^)]+)\)/u)?.[1] || '';
    const operators = [...paint.matchAll(/\/(FXF\d+)\s+([0-9.]+)\s+Tf[\s\S]*?<([0-9a-fA-F]{2})>\s+Tj/gu)];
    const operator = operators[0];
    if (!Number.isSafeInteger(code) || ordinal !== index || !Number.isSafeInteger(sourceStart) || operators.length !== 1 ||
        (paint.match(/\bTj\b/gu) || []).length !== 1) throw new Error('Malformed Base14 glyph metadata or text-show operator.');
    const shownCode = Number.parseInt(operator[3], 16);
    if (shownCode !== code || decodeWinAnsi(code) !== exactText.slice(sourceStart, sourceStart + 1)) throw new Error('Base14 glyph metadata does not match the physical WinAnsi text-show code.');
    const fontBody = objects.get(fontRefs.get(operator[1]));
    const baseFont = fontBody?.match(/\/BaseFont\s+\/([^\s/<>()]+)/u)?.[1] || '';
    if (!fontBody || !fontBody.includes('/Subtype /Type1') || !fontBody.includes('/Encoding /WinAnsiEncoding') || resourceId !== `base14:${baseFont}`) throw new Error('Base14 glyph does not resolve to its exact Type1 WinAnsi font resource.');
    physical.push({ text: decodeWinAnsi(code), baseFont, sourceStart, fontSize: Number(operator[2]) });
  }
  // Paragraph separators participate in semantic source offsets but do not
  // paint a glyph. Require every other source code unit exactly once, in
  // order, so multiline provenance remains strict without inventing newline
  // text-show operators or collapsing their offsets.
  const paintedSource = Array.from({ length: exactText.length }, (_, sourceStart) => ({ text: exactText[sourceStart], sourceStart }))
    .filter(item => item.text !== '\n' && item.text !== '\r');
  if (physical.length !== children.length || physical.length !== paintedSource.length ||
      physical.some((item, index) => item.text !== paintedSource[index].text ||
        item.sourceStart !== paintedSource[index].sourceStart)) {
    throw new Error('Physical Base14 glyph sequence does not exactly match the requested semantic text.');
  }
  return physical.map((item, index) => {
    const native = children[index];
    if (native.baseFont !== item.baseFont || Math.abs(Number(native.fontSize) - item.fontSize) > 0.0001) {
      throw new Error('Native glyph face or size disagrees with the physical Base14 text operator.');
    }
    return { ...native, ...item };
  });
}
