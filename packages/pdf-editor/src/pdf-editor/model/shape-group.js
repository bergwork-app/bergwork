// Drawn shapes grouped as in PowerPoint (Rückmeldung 2026-12-22): a click takes the whole group, a second click the shape
// under the pointer. Every member carries the group's id (/FWGroup in the file). The standard's own annotation groups
// (/IRT with /RT /Group) make every member but one a reply, which viewers and our own tiles hide or list as a comment.
export const SHAPE_GROUP_KEY = 'FWGroup';
const GROUPABLE = new Set(['rect', 'ellipse', 'arrow', 'draw']);
const ID = /^[\w-]{1,64}$/u;

export const shapeGroupId = value => (typeof value === 'string' && ID.test(value) ? value : '');
export const groupableShape = ann => Boolean(ann && GROUPABLE.has(ann.type));

/** The shapes of `ann`'s group on its page, in paint order; one shape left alone is no group. */
export function shapeGroupMembers(annotations, ann) {
  const id = shapeGroupId(ann?.shapeGroup);
  if (!id) return [];
  const members = (annotations || []).filter(item => item.pageId === ann.pageId && item.shapeGroup === id && groupableShape(item));
  return members.length > 1 ? members : [];
}

/** Whether the shapes are exactly one whole group (then they can be ungrouped, not grouped again). */
export function wholeShapeGroup(annotations, shapes) {
  const members = shapeGroupMembers(annotations, shapes?.[0]);
  return members.length > 1 && members.length === shapes.length && members.every(member => shapes.some(shape => shape.id === member.id));
}

/** The entry a shape's group id is written as; null takes it away. */
export const shapeGroupEntry = id => ({ [SHAPE_GROUP_KEY]: shapeGroupId(id) ? `(${id})` : null });

/** Copies that were made together keep together, in groups of their own: old group id → new one. */
export function copiedShapeGroups(newId) {
  const ids = new Map();
  return id => {
    if (!shapeGroupId(id)) return undefined;
    if (!ids.has(id)) ids.set(id, newId());
    return ids.get(id);
  };
}

/**
 * A selection with every group in it whole. However it came about (Undo and Redo, the keyboard, a frame drawn around some of them): one
 * shape of a group is chosen alone only when the user went into the group for it (`inside`) or picked it in Layers.
 */
export function withWholeShapeGroups(annotations, selection) {
  if (!selection || selection.inside || selection.selectionOrigin === 'layers') return selection;
  const items = selection.type === 'multi' ? selection.items || [] : [selection];
  const chosen = new Set(items.filter(item => item.type === 'annotation').map(item => item.id));
  if (!chosen.size) return selection;
  const missing = [];
  for (const ann of annotations || []) {
    if (!chosen.has(ann.id) || !shapeGroupId(ann.shapeGroup)) continue;
    for (const member of shapeGroupMembers(annotations, ann)) {
      if (chosen.has(member.id)) continue;
      chosen.add(member.id);
      missing.push({ type: 'annotation', id: member.id, pageId: member.pageId });
    }
  }
  return missing.length ? { type: 'multi', pageId: selection.pageId || missing[0].pageId, items: [...items, ...missing] } : selection;
}

/**
 * The moves that take the layers `keys` of a stack (front first) to the front or the back, or one step (-1 forward, 1 backward), each
 * as { from, to }: the layer and the one whose place it takes then. They keep their order among themselves.
 */
export function stackMoves(stack, keys, dir) {
  const chosen = new Set(keys), own = stack.filter(key => chosen.has(key)), rest = stack.filter(key => !chosen.has(key));
  if (!own.length) return [];
  let at = dir === 'front' ? 0 : rest.length; // how many of the others lie before them
  if (dir === -1) at = Math.max(0, rest.indexOf(stack.slice(0, stack.indexOf(own[0])).filter(key => !chosen.has(key)).at(-1)));
  if (dir === 1) {
    const behind = stack.slice(stack.indexOf(own.at(-1)) + 1).find(key => !chosen.has(key));
    at = behind == null ? rest.length : rest.indexOf(behind) + 1;
  }
  const wanted = [...rest.slice(0, at), ...own, ...rest.slice(at)], ways = [];
  for (const indices of [[...stack.keys()], [...stack.keys()].reverse()]) {
    const now = [...stack], moves = [];
    for (const index of indices) {
      if (now[index] === wanted[index]) continue;
      moves.push({ from: wanted[index], to: now[index] });
      now.splice(now.indexOf(wanted[index]), 1);
      now.splice(index, 0, wanted[index]);
    }
    ways.push(moves);
  }
  return ways[0].length <= ways[1].length ? ways[0] : ways[1];
}

/**
 * A snapshot's bindings after `moves` ({ fromIndex, toIndex }, one after another) in the /Annots of a page: a Stable ID goes with its
 * annotation. Left at its old place it named another one, and the next Delete took the wrong shape.
 */
export function movedAnnotationBindings(bindings, pageIndex, moves) {
  const placeOf = index => moves.reduce((at, { fromIndex, toIndex }) => (at === fromIndex ? toIndex
    : fromIndex < at && at <= toIndex ? at - 1 : toIndex <= at && at < fromIndex ? at + 1 : at), index);
  return (bindings || []).map(binding => (binding.kind === 'annotation' && binding.pageIndex === pageIndex && Number.isInteger(binding.locator?.annotationIndex)
    ? { ...binding, locator: { ...binding.locator, annotationIndex: placeOf(binding.locator.annotationIndex) } } : binding));
}
