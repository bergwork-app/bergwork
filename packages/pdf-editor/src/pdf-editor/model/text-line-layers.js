// U1c part 1 (Umbau "eine Identität, ein Zustand"): one line is one object everywhere. With the PDFium line list (the
// only text source since U1d2), Layers, Properties and the mini toolbar read their text entries from the
// same PDFium line list as the page (model/text-items-from-inspection.js), with the same key `<page>:txt:<token>`.
// There is no second derivation from PDF.js runs beside it: a line made of several PDF objects ("Seite" + "1") is one
// entry, its carrier object gives the live fields (colour through the Inspector's descriptor, opacity, rich text), its
// members give nothing of their own.
//
// Rückmeldung 16.11.: die Objektliste soll es als ein Objekt führen, so wie Wörter, die als Zeile erkannt sind.
//
// Pure: the shell passes its helpers (key builders, the native target fields of a bound PDFium object, the original
// text projection), so the module does not depend on the shell.

function finiteOr(value, fallback) {
  const number = Number(value);
  return value != null && Number.isFinite(number) ? number : fallback;
}

/**
 * The Layers item of one line: the page item, its edit, then the live fields of its carrier object; geometry and text
 * stay the line's (a carrier of several members covers only its own part of the line).
 * @param {{item: object, edit?: object|null, pageId: string, sourceId: string, target?: object|null,
 *   originalText?: string|null}} input
 */
export function textLineLayerItem({ item, edit = null, pageId, sourceId, target = null, originalText = null }) {
  const frame = item.textFrame === true || target?.textFrame === true;
  const lineText = String(item.text ?? item.str ?? '');
  const memberCount = Math.max(1, finiteOr(item.logicalObjectCount, 1), finiteOr(target?.logicalObjectCount, 1));
  return {
    ...item,
    ...(edit || {}),
    ...(target || { nativeLayerTarget: false }),
    ...(target ? { logicalObjectCount: memberCount } : {}),
    // The line's own members, never the carrier's group from an older binding.
    textLineMemberStableIds: item.textLineMemberStableIds || null,
    sourceId,
    pageId,
    sourcePageId: pageId,
    x: edit?.x ?? item.x ?? 0,
    y: edit?.y ?? item.y ?? 0,
    w: edit?.w ?? item.w ?? 1,
    h: edit?.h ?? item.h ?? 1,
    sourceX: edit?.sourceX ?? item.sourceX,
    sourceY: edit?.sourceY ?? item.sourceY,
    sourceW: edit?.sourceW ?? item.sourceW,
    sourceH: edit?.sourceH ?? item.sourceH,
    text: frame ? edit?.text ?? lineText : originalText || lineText,
    sourceText: frame ? edit?.sourceText ?? lineText : originalText || lineText,
  };
}

/**
 * The text layers of a page from its line items (the same list PdfPageContent shows), one per line.
 * @param {{page: {id: string}, items: object[], textEdits?: object, nativeObjects?: object[], helpers: {
 *   sourceIdFor: (item: object) => string, layerKey: (sourceId: string) => string,
 *   targetFields?: (object: object, edit: object|null) => object, originalText?: (item: object, edit: object|null) => string,
 * }}} input
 * Umbau U5e S3: with `layerCache` (a WeakMap the caller keeps with its helpers), an item read before with the same
 * edit, carrier object and target permission (`helpers.targetAllowed`) gives the same layer object; the layer is a
 * function of these, so the list equals a whole build.
 * @returns {object[]} layers `{key, type: 'text', pageId, item, label, opacity, original, deleted}`
 */
export function textLineLayers({ page, items = [], textEdits = {}, nativeObjects = [], helpers, layerCache = null }) {
  const pageId = page.id;
  const objectByStableId = new Map();
  for (const object of nativeObjects || []) {
    if (!object?.stableId || object.nested) continue;
    if (String(object.typeName || '').toLowerCase() !== 'text') continue;
    if (!objectByStableId.has(object.stableId)) objectByStableId.set(object.stableId, object);
  }
  const seen = new Set();
  const layers = [];
  for (const item of items || []) {
    if (!item) continue;
    const sourceId = helpers.sourceIdFor(item);
    const key = helpers.layerKey(sourceId);
    // One entry per key: a line the page shows once is listed once.
    if (seen.has(key)) continue;
    seen.add(key);
    const edit = textEdits?.[sourceId] || null;
    const carrier = item.identityLocked === true ? null
      : objectByStableId.get(edit?.liveStableId) || objectByStableId.get(item.liveStableId || item.stableId) || null;
    const allowed = carrier && helpers.targetAllowed ? helpers.targetAllowed(carrier, edit) : true;
    const reusable = layerCache?.get(item);
    if (reusable && reusable.pageId === pageId && reusable.sourceId === sourceId && reusable.edit === edit &&
        reusable.carrier === carrier && reusable.allowed === allowed) {
      layers.push(reusable.layer);
      continue;
    }
    const target = carrier && allowed && helpers.targetFields ? helpers.targetFields(carrier, edit) : null;
    const layerItem = textLineLayerItem({
      item, edit, pageId, sourceId, target,
      originalText: helpers.originalText ? helpers.originalText(item, edit) : null,
    });
    layers.push({
      key,
      type: 'text',
      pageId,
      item: layerItem,
      label: `Text: ${layerItem.text || layerItem.sourceText || ''}`.trim(),
      opacity: edit?.deleted ? 0.35 : (layerItem.opacity ?? 1),
      original: true,
      deleted: !!edit?.deleted,
    });
    layerCache?.set(item, { pageId, sourceId, edit, carrier, allowed, layer: layers.at(-1) });
  }
  return layers;
}

/**
 * The fields a scene page keeps of a whole-page inspection's line list (the same array the page reads), so that the
 * document-level views (Layers, Properties) derive the same lines. A progressive batch that is not the last keeps the
 * previous list; a whole inspection without one (older worker) clears it; a hit inspection changes nothing.
 */
export function sceneTextLineFields(inspection = null, current = {}) {
  if (!inspection || inspection.hitInspection) {
    return current?.textLines ? { textLines: current.textLines, textLinePageBox: current.textLinePageBox || null } : {};
  }
  if (Array.isArray(inspection.textLines)) {
    return { textLines: inspection.textLines, textLinePageBox: inspection.pageBox || inspection.mediaBox || null };
  }
  const partial = inspection.inspectionBatch?.complete === false;
  if (partial && current?.textLines) return { textLines: current.textLines, textLinePageBox: current.textLinePageBox || null };
  return { textLines: null, textLinePageBox: null };
}
