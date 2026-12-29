import { t as tr } from '../i18n.js';
import { occurrences, SPLIT_TEXT } from './find-replace.js';
import { findGlyphTextMatches, glyphsFromTextGlyphResult } from './redaction-geometry.js';
import { layerPresentationFor } from './layer-presentation.js';
import { annotationLayerKey, sourceEditLayerKey } from './live-commit-runtime.js';
import { formFieldsHolding, normalizeFormValues } from './form-fields.js';
import { findQueryInText } from '../text/text-query.js';
import { commentsFromNative } from '../engine/native-page-markup.js';
import { hasShapeText } from './shape-text.js';

const intersects = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const byPlace = (a, b) => a.pageIndex - b.pageIndex || a.rects[0].y - b.rects[0].y || a.rects[0].x - b.rects[0].x;
const bounds = ({ x, y, w, h }) => ({ x, y, w: w || 16, h: h || 16 });

function layerReason(doc, key) {
  const layer = layerPresentationFor(doc.layerPresentation, key);
  return layer.locked ? tr("This layer is locked.") : layer.hidden ? tr("This layer is hidden.") : '';
}

// The line list supplies the identity for editing. Glyphs supply the visible marks and also find a word split
// across two lines. A match with no unique editable owner is shown and never guessed from nearby letters.
export async function searchReplacements({ doc, engine, query, options, signal, progress, itemsForPage,
  displayRect, fractions, widgets, protectedReason }) {
  const matches = [], warnings = [], revision = engine.revision;
  const byPage = new Map(doc.pages.map(page => [page.id, []]));
  for (const ann of doc.annotations || []) byPage.get(ann.pageId)?.push(ann);
  const check = () => {
    signal.throwIfAborted();
    if (engine.revision !== revision) throw new Error('The PDF changed. Find again.');
  };
  if (protectedReason) warnings.push(protectedReason);
  // The Comments panel writes replies directly to PDFium. The import-time array can be out of date.
  const comments = new Map();
  try {
    for (const entry of commentsFromNative(await engine.readAnnotations({}))) {
      if (!comments.has(entry.pageIndex)) comments.set(entry.pageIndex, []);
      comments.get(entry.pageIndex).push(entry);
    }
  } catch {
    warnings.push(tr("Some comments could not be read."));
  }
  let empty = 0;
  for (const [pageIndex, page] of doc.pages.entries()) {
    check();
    const pageId = page.id, common = { pageId, pageIndex };
    const owners = [], annotations = byPage.get(pageId);
    const obstacles = annotations.filter(item => item.w && item.h).map(bounds);
    const add = (target, onPage) => {
      for (const hit of occurrences({ ...common, ...target, reason: protectedReason || target.reason }, query, options)) {
        const rect = bounds(target.item);
        if (onPage && !target.item.angle && !target.text.includes('\n')) {
          const [a, b] = fractions({ ...target.item, str: target.text, inline: rect.w }, hit.start, hit.end);
          rect.x += rect.w * a;
          rect.w *= b - a;
        }
        hit.rects = [rect];
        if (onPage) owners.push(hit);
        matches.push(hit);
      }
    };
    for (const item of annotations) {
      if (item.type === 'redact' || item.generated) continue;
      const shape = hasShapeText(item), text = shape ? item.shapeText.text : item.text;
      const reason = layerReason(doc, annotationLayerKey(item.id)) ||
        (item.pendingNativeInsert || !item.liveCommitted ? tr("Finish editing this object first.")
          : item.type === 'text' && item.imported && item.appearanceReconstructible === false ? tr("Custom text appearance.")
          : !shape && !['comment', 'text'].includes(item.type) && !item.sourceSubtype ? tr("This object cannot be edited as text.") : '');
      if (text) add({ key: 'a-' + item.id, kind: shape ? 'shape' : 'annotation', item, text,
        richTextDocument: item.richTextDocument, reason, obstacles }, item.type === 'text' && !item.imported && !item.freeTextHost);
    }
    for (const entry of comments.get(page.sourceIndex) || []) {
      const owned = annotations.find(item => (entry.name && item.freeTextHostName === entry.name) ||
        (entry.stableId && item.liveStableId === entry.stableId) ||
        (entry.objectNumber && item.annotationObjectNumber === entry.objectNumber) ||
        (item.annotationIndex != null && item.annotationIndex === entry.annotationIndex));
      const [left, bottom, right, top] = entry.rect || [];
      if (!owned && ![left, bottom, right, top].every(Number.isFinite)) continue;
      const item = owned || displayRect(page, { left, bottom, right, top });
      const key = page.id + '-comment-' + entry.annotationIndex;
      if (!owned && entry.contents) add({ key, item, text: entry.contents, reason: tr("This comment has no editable text layer.") });
      for (const [i, reply] of entry.replies.entries()) if (reply.contents) {
        add({ key: key + '-reply-' + i, item, text: reply.contents, reason: tr("Replies cannot be replaced.") });
      }
    }
    const inspection = await engine.inspectPage({ pageId, pageIndex: page.sourceIndex });
    check();
    const objects = new Map(inspection.objects.map(object => [object.stableId, object]));
    const lines = itemsForPage(doc, page, inspection) || [];
    obstacles.push(...lines.map(bounds));
    for (const object of inspection.objects) {
      if (['path', 'image'].includes(object.typeName) && object.bounds) obstacles.push(displayRect(page, object.bounds));
    }
    for (const item of lines) {
      const object = objects.get(item.liveStableId);
      const sourceId = pageId + ':txt:' + item.id;
      // A PDF may write every character in a separate object. Only bind a continuous line with one look.
      // In particular a wide gap between two pieces can be a table column.
      const pieces = (item.textLineMemberStableIds || []).map(id => objects.get(id));
      const split = item.inkPieces?.length > 1 || pieces.some(piece => !piece || piece.nested ||
        piece.font?.name !== object?.font?.name || piece.fontSize !== object?.fontSize ||
        JSON.stringify(piece.fillColor) !== JSON.stringify(object?.fillColor));
      const reason = layerReason(doc, sourceEditLayerKey('text', sourceId)) ||
        (item.renderMode === 3 ? tr("Invisible text over a scan.") : item.identityLockedReason ||
        (!object || object.nested || split ? SPLIT_TEXT : ''));
      const text = item.logicalObjectCount > 1 ? item.text : object?.richTextDocument?.text ?? (object?.text || item.text);
      add({ kind: 'source', item, object, sourceId, text, key: 's-' + sourceId,
        richTextDocument: item.logicalObjectCount > 1 ? null : object?.richTextDocument, reason, obstacles }, true);
    }
    check();
    const glyphs = glyphsFromTextGlyphResult(await engine.pageTextGlyphs({ pageIndex: page.sourceIndex }));
    if (!glyphs.some(glyph => glyph.char?.trim()) && inspection.objects.some(object => object.typeName === 'image')) empty++;
    const used = new Set();
    for (const found of findGlyphTextMatches(glyphs, query, options)) {
      const rects = found.rects.map(rect => displayRect(page, rect));
      if (!rects.length) continue;
      const owner = owners.find(hit => !used.has(hit) && intersects(hit.target.item, rects[0]) &&
        (rects.length === 1 || hit.target.item.textFrame || hit.target.item.textBlock));
      if (owner) {
        used.add(owner);
        owner.rects = rects;
      } else matches.push({ ...common, rects, id: 'split-' + pageIndex + '-' + found.start,
        text: found.text, context: found.before + found.text + found.after, reason: SPLIT_TEXT });
    }
    // A word boundary in the middle of a styled word is not a word boundary on the page.
    if (options.wholeWord) for (const hit of owners) if (!used.has(hit) && !hit.target.item.textBlock) {
      matches.splice(matches.indexOf(hit), 1);
    }
    if (pageIndex % 4 === 0 || pageIndex === doc.pages.length - 1) progress(pageIndex + 1, doc.pages.length);
  }
  check();
  if (empty) warnings.push(empty + (empty === 1 ? tr(" page has") : tr(" pages have")) + tr(" images only. Run Make searchable first."));
  const fields = await widgets(doc);
  if (fields.failedPageIndexes?.length) warnings.push(tr("Some form fields could not be read."));
  for (const { widget, text } of formFieldsHolding(fields, normalizeFormValues(doc.formValues),
    value => findQueryInText(value, query, options).length)) {
    const target = { key: 'field-' + matches.length, text, pageId: widget.pageId, pageIndex: widget.pageIndex,
      reason: tr("Change form values in Forms.") };
    const hits = widget.password ? [{ ...target, id: target.key, context: text }] : occurrences(target, query, options);
    for (const hit of hits) matches.push({ ...hit, rects: [bounds(widget)] });
  }
  check();
  return { matches: matches.sort(byPlace), warnings, readOnly: Boolean(protectedReason), revision, docId: doc.id, engine, layers: doc.layerPresentation };
}
