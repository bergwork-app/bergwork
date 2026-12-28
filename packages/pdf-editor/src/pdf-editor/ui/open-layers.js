// @ts-check
// What lies open above the page (popovers, menus, sheets, dialogs of the building blocks), innermost last. Escape and
// the Back key close the innermost one; a new panel built on the blocks needs no line of its own for that.

/** @typedef {{ close: (reason: string) => void }} OpenLayer */

/** @type {OpenLayer[]} */
const layers = [];

/** @param {OpenLayer} layer @returns {() => void} */
export function pushLayer(layer) {
  layers.push(layer);
  return () => {
    const index = layers.indexOf(layer);
    if (index >= 0) layers.splice(index, 1);
  };
}

export const isTopLayer = layer => layers.at(-1) === layer;

/** The Back key: closes the innermost layer; false when none is open. */
export function closeTopLayer() {
  const layer = layers.at(-1);
  if (!layer) return false;
  layer.close('back');
  return true;
}
