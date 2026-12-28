// A touch can focus the input with its selection still at zero. Hit-test the
// original /AP before focus zooms the page or replaces the picture with /V.
export function formPictureTapOffset(field, clientX, width, inset, metrics, clientY = null, rotation = 0) {
  const { textLeft, textRight } = metrics;
  const picture = field.value;
  const box = field.getBoundingClientRect();
  if (!(textRight > textLeft && width > 2 * inset)) return null;
  let ratio;
  if (rotation === 90) {
    if (!(box.height > 0 && Number.isFinite(clientY))) return null;
    ratio = (clientY - box.top) / box.height;
  } else if (rotation === 180) {
    if (!(box.width > 0)) return null;
    ratio = (box.right - clientX) / box.width;
  } else if (rotation === 270) {
    if (!(box.height > 0 && Number.isFinite(clientY))) return null;
    ratio = (box.bottom - clientY) / box.height;
  } else {
    if (!(box.width > 0)) return null;
    ratio = (clientX - box.left) / box.width;
  }
  const x = inset + ratio * (width - 2 * inset);
  const style = getComputedStyle(field);
  if (style.direction !== 'ltr' || !/^[\p{Script=Latin}\p{Number}\p{Punctuation}\p{Sc}\s+−]+$/u.test(picture)) return null;
  if (x <= textLeft) return 0;
  if (x >= textRight) return picture.length;
  // Use the appearance bounds for alignment and the loaded face for the
  // relative widths of digits, separators and currency symbols.
  const context = field.ownerDocument.createElement('canvas').getContext('2d');
  if (!context) return null;
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const advance = end => context.measureText(picture.slice(0, end)).width;
  const target = advance(picture.length) * (x - textLeft) / (textRight - textLeft);
  let low = 0, high = picture.length;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (advance(mid) < target) low = mid;
    else high = mid;
  }
  return target - advance(low) < advance(high) - target ? low : high;
}

// The same for a multiline field (form-click-caret-own-picture): the picture's rows (text, origin x and baseline y in the
// field's local points, from the appearance) decide the row by the press's height and the place in it by the advance of the
// row's text from its own origin. Rows are found in the value in order, so wrapped rows map as well as explicit line breaks.
export function formPictureRowsOffset(field, clientX, clientY, { width, height, inset, rotation = 0, metrics }) {
  const rows = (metrics?.rows || []).filter(row => typeof row.text === 'string' && Number.isFinite(row.x) && Number.isFinite(row.y));
  const fontSize = Number(metrics?.fontSize);
  const box = field.getBoundingClientRect();
  if (!rows.length || !(fontSize > 0) || !(box.width > 0 && box.height > 0) || !(width > 2 * inset && height > 2 * inset)) return null;
  let along, across, length;
  if (rotation === 90) { along = (clientY - box.top) / box.height; across = (box.right - clientX) / box.width; length = box.height; }
  else if (rotation === 180) { along = (box.right - clientX) / box.width; across = (box.bottom - clientY) / box.height; length = box.width; }
  else if (rotation === 270) { along = (box.bottom - clientY) / box.height; across = (clientX - box.left) / box.width; length = box.height; }
  else { along = (clientX - box.left) / box.width; across = (clientY - box.top) / box.height; length = box.width; }
  if (![along, across].every(Number.isFinite)) return null;
  const scale = length / (width - 2 * inset);
  const x = inset + along * (width - 2 * inset);
  const y = height - (inset + across * (height - 2 * inset));
  // The row whose line box holds the press: from the baseline a descent below to an ascent above, else the nearest.
  const middle = row => row.y + fontSize * 0.3;
  const row = rows.find(item => y >= item.y - fontSize * 0.25 && y < item.y + fontSize * 0.85)
    || rows.reduce((best, item) => (Math.abs(y - middle(item)) < Math.abs(y - middle(best)) ? item : best));
  const value = field.value;
  let start = 0;
  let found = -1;
  for (const item of rows) {
    const at = value.indexOf(item.text, start);
    if (at < 0) return null;
    if (item === row) { found = at; break; }
    start = at + item.text.length;
  }
  if (found < 0) return null;
  const style = getComputedStyle(field);
  const context = field.ownerDocument.createElement('canvas').getContext('2d');
  if (!context) return null;
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const text = row.text;
  const advance = end => context.measureText(text.slice(0, end)).width;
  const target = (x - row.x) * scale;
  if (target <= 0) return found;
  if (target >= advance(text.length)) return found + text.length;
  let low = 0, high = text.length;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (advance(mid) < target) low = mid;
    else high = mid;
  }
  return found + (target - advance(low) < advance(high) - target ? low : high);
}
