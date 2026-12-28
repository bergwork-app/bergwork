export function cloneElements(elements) {
  return Array.isArray(elements) ? elements.map((element) => ({ ...element })) : [];
}

export function appendVersion(versions, version, limit = 30) {
  const current = Array.isArray(versions) ? versions : [];
  const max = Math.max(2, Math.floor(Number(limit) || 30));
  if (current.length < max) return [...current, version];
  return [current[0], ...current.slice(-(max - 2)), version];
}

export function versionWithDocumentState(version, doc, overrides = {}) {
  const elements = overrides.elements ?? doc?.elements ?? version?.elements ?? [];
  const layerOrder = overrides.layerOrder ?? doc?.layerOrder ?? version?.layerOrder;
  return {
    ...version,
    title: overrides.title ?? doc?.title ?? version?.title,
    elements: cloneElements(elements),
    layerOrder: Array.isArray(layerOrder) ? [...layerOrder] : undefined,
    imageOpacity: overrides.imageOpacity ?? doc?.imageOpacity ?? version?.imageOpacity ?? 100,
  };
}

export function restoreDocumentState(doc, version) {
  return {
    ...doc,
    title: version?.title || doc?.title,
    elements: cloneElements(version?.elements ?? doc?.elements),
    layerOrder: Array.isArray(version?.layerOrder)
      ? [...version.layerOrder]
      : doc?.layerOrder,
    imageOpacity: version?.imageOpacity ?? doc?.imageOpacity ?? 100,
  };
}
