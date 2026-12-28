const EVICTING_INTERACTIONS = new Set(['orbit', 'zoom']);

export function octreeInteractionAllowsEviction(kind) {
  return EVICTING_INTERACTIONS.has(String(kind || '').toLowerCase());
}

export function collectOctreeRetentionIds(nodeLists, loadedEntries, isInRetentionView) {
  const retained = new Set();
  for (const list of nodeLists || []) {
    for (const node of list || []) {
      if (node?.id != null) retained.add(node.id);
    }
  }
  if (typeof isInRetentionView !== 'function') return retained;
  for (const [id, item] of loadedEntries || []) {
    if (item?.node && isInRetentionView(item.node)) retained.add(id);
  }
  return retained;
}
