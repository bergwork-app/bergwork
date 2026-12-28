// @ts-check

export function nonWhitespaceFrameText(value) {
  return String(value ?? '').replace(/\s/gu, '');
}

/**
 * Treat persisted FWTextFrame marks as claims, not authority. A non-empty
 * frame is editable only when PDFium extracted every direct visible Text
 * child's actual glyph string and both carriers agree with those glyphs.
 */
export function textFrameCarrierMatchesVisibleChildren({
  semanticText,
  visualText,
  directTextChildren,
  block,
}) {
  const children = Array.isArray(directTextChildren) ? directTextChildren : [];
  const explicitEmptyFrame = semanticText === '' && children.length === 0 &&
    Number.isFinite(Number(block?.width)) && Number(block.width) > 0 &&
    Number.isFinite(Number(block?.height)) && Number(block.height) > 0;
  if (explicitEmptyFrame) return true;
  if (!children.length || !children.every(child => typeof child?.text === 'string')) return false;
  const extractedVisualText = children.map(child => child.text).join('');
  return typeof semanticText === 'string' && typeof visualText === 'string' &&
    nonWhitespaceFrameText(semanticText) === nonWhitespaceFrameText(visualText) &&
    nonWhitespaceFrameText(visualText) === nonWhitespaceFrameText(extractedVisualText);
}
