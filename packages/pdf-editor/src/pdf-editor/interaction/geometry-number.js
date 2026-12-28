export function displayGeometryNumber(value) {
  // Umbau U2b: '' is a value nobody knows (a text's size before PDFium read it); it shows empty, never as 0.
  if (value === '') return '';
  const numeric = Number(value || 0);
  const rounded = Number(numeric.toFixed(3));
  // Keep the usual compact three-decimal representation, but never turn a
  // real, positive PDF dimension into zero merely by displaying it.
  return String(rounded === 0 && numeric !== 0 ? numeric : rounded);
}

export function existingDimensionMinimum(value, standardMinimum) {
  const displayedBaseline = Number(displayGeometryNumber(value));
  return Number.isFinite(displayedBaseline) && displayedBaseline > 0
    ? Math.min(standardMinimum, displayedBaseline)
    : standardMinimum;
}

// The short form shown while a field rests: two decimals at most, no trailing zeros ("64.05"). The field shows the full
// value (displayGeometryNumber) while it has focus or a draft.
export function displayRestingNumber(text) {
  const numeric = Number(text);
  if (!String(text ?? '').trim() || !Number.isFinite(numeric)) return String(text ?? '');
  const rounded = Number(numeric.toFixed(2));
  return String(rounded === 0 && numeric !== 0 ? numeric : rounded);
}
