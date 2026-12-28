// One photo that a program wrote as strips (InDesign, Acrobat's flattener): pictures side by side in one row or column,
// each as long as the whole and touching the next. A click on one takes them all; anything less clear stays apart.

const MIN_STRIPS = 3;
const NARROW = 3; // a strip is at least this many times longer than wide: photos in a gallery are not
const EVEN = 2; // points the ends may differ

function chain(pictures, picture, along, size, across, length) {
  if (!(picture[length] >= NARROW * picture[size])) return [];
  const row = pictures.filter(other => Math.abs(other[across] - picture[across]) <= EVEN &&
    Math.abs(other[across] + other[length] - picture[across] - picture[length]) <= EVEN && other[length] >= NARROW * other[size])
    .sort((a, b) => a[along] - b[along]);
  const at = row.indexOf(picture);
  // The next strip begins where this one ends; programs let them overlap a little.
  const touches = (a, b) => Math.abs(b[along] - a[along] - a[size]) <= Math.max(1, 0.1 * Math.min(a[size], b[size]));
  let first = at, last = at;
  while (first > 0 && touches(row[first - 1], row[first])) first -= 1;
  while (last < row.length - 1 && touches(row[last], row[last + 1])) last += 1;
  return row.slice(first, last + 1);
}

/** The pictures (`{ x, y, w, h }`) that make up one photo with `picture`, or none. */
export function pictureStrips(pictures = [], picture) {
  if (pictures.length < MIN_STRIPS || !pictures.includes(picture)) return [];
  const columns = chain(pictures, picture, 'x', 'w', 'y', 'h');
  const strips = columns.length ? columns : chain(pictures, picture, 'y', 'h', 'x', 'w');
  return strips.length >= MIN_STRIPS ? strips : [];
}
