// A hatch that a program wrote as pictures (Ghostscript and PDF24 turn a pattern fill into thousands of small stencils):
// equal small pictures, painted one after the other, each touching the next. One of them means nothing to the user:
// they have no frame of their own, and a click on one takes the whole hatched area.

const MAX_SIDE = 16; // points: a logo or an icon is larger, or stands apart from its neighbours
const MIN_TILES = 3;
const EVEN = 0.05; // how much two tiles may differ, as a part of their side

const small = picture => picture.w > 0 && picture.h > 0 && Math.max(picture.w, picture.h) <= MAX_SIDE;
const follows = (previous, next) => Number(next.objectIndex) === Number(previous.objectIndex) + 1 &&
  (previous.parentObjectId || '') === (next.parentObjectId || '') &&
  Math.abs(previous.w - next.w) <= EVEN * previous.w && Math.abs(previous.h - next.h) <= EVEN * previous.h;

/** Each tile of a hatched area with all tiles of that area: `Map(picture -> pictures)`. Pictures in paint order. */
export function hatchTileGroups(pictures = []) {
  const groups = new Map();
  for (let start = 0; start < pictures.length;) {
    let end = start + 1;
    if (small(pictures[start])) while (end < pictures.length && follows(pictures[end - 1], pictures[end])) end += 1;
    if (end - start >= MIN_TILES) addTouching(pictures.slice(start, end), groups);
    start = end;
  }
  return joinCopies(groups);
}

// Programs paint a hatch twice at the same place (once under the lines, once under the label): both copies are one area.
function joinCopies(groups) {
  const byPlace = new Map();
  for (const area of new Set(groups.values())) {
    const place = [Math.min(...area.map(tile => tile.x)), Math.min(...area.map(tile => tile.y)), area.length, area[0].w, area[0].h]
      .map(value => Math.round(value * 10)).join();
    if (byPlace.has(place)) byPlace.get(place).push(area); else byPlace.set(place, [area]);
  }
  for (const copies of byPlace.values()) {
    if (copies.length < 2) continue;
    const all = copies.flat();
    for (const tile of all) groups.set(tile, all);
  }
  return groups;
}

// The areas in one run of equal tiles. Every tile is entered in a grid of its own size, so only neighbours are compared.
function addTouching(run, groups) {
  const { w, h } = run[0];
  const cells = new Map();
  const parent = run.map((_, index) => index);
  const root = index => {
    while (parent[index] !== index) index = parent[index] = parent[parent[index]];
    return index;
  };
  run.forEach((tile, index) => {
    const col = Math.floor(tile.x / w), row = Math.floor(tile.y / h);
    for (let dx = -2; dx <= 2; dx += 1) for (let dy = -2; dy <= 2; dy += 1) {
      for (const other of cells.get(`${col + dx},${row + dy}`) || []) {
        if (Math.abs(run[other].x - tile.x) <= w * (1 + 2 * EVEN) && Math.abs(run[other].y - tile.y) <= h * (1 + 2 * EVEN)) {
          parent[root(index)] = root(other);
        }
      }
    }
    const key = `${col},${row}`;
    if (cells.has(key)) cells.get(key).push(index); else cells.set(key, [index]);
  });
  const areas = new Map();
  run.forEach((tile, index) => {
    const at = root(index);
    if (areas.has(at)) areas.get(at).push(tile); else areas.set(at, [tile]);
  });
  for (const area of areas.values()) if (area.length >= MIN_TILES) for (const tile of area) groups.set(tile, area);
}
