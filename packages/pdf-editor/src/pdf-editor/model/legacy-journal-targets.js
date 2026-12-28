// Before the journal recorded the members of a line, a click could make the same PDF object mean either
// itself or a whole line. The editor kept the text and baseline. On a first edit these are the source
// fields of the new entry, on later edits they are the previous entry's committed text and target baseline.
export function savedTextTarget(transition, command) {
  const { before, after } = transition || {};
  const { targetId, payload } = command;
  const pages = before?.pages || after?.pages;
  if (!Array.isArray(pages) || !targetId) return null;
  const key = payload?.semanticSourceId || pages.map(page => page.id + ':txt:native:' + targetId)
    .find(id => before?.textEdits?.[id] || after?.textEdits?.[id]);
  if (!key) return null;
  const previous = before?.textEdits?.[key];
  const edit = previous || after?.textEdits?.[key];
  if (!edit || (edit.liveStableId ? edit.liveStableId !== targetId : !key.endsWith(':txt:native:' + targetId))) return null;
  const pageIndex = pages.findIndex(page => page.id === edit.pageId);
  if (pageIndex < 0) return null;
  return {
    pageId: edit.pageId, pageIndex,
    text: previous ? previous.currentText ?? previous.text : edit.sourceText ?? edit.originalText,
    x: previous ? previous.targetSourceBaselineX : edit.sourceBaselineX,
    y: previous ? previous.targetSourceBaselineY : edit.sourceBaselineY,
  };
}

// A float read back from PDFium can differ from the editor's double by a fraction of a thousandth of a point.
// Never search by distance. The saved ID, page, text and both coordinates must all agree.
function exactPieces(inspection, targetId, { pageId, text, x, y }) {
  if (inspection?.pageId !== pageId || !text || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const atBaseline = (left, bottom) => Math.abs(left - x) <= 0.001 && Math.abs(inspection.height - bottom - y) <= 0.001;
  const matches = (inspection.textLines || []).filter(line => line.stableId === targetId && line.text === text &&
    atBaseline(line.baseline?.x, line.baseline?.y));
  if (matches.length > 1) return null;
  const members = matches[0]?.members?.map(member => member.stableId);
  const object = inspection.objects?.find(item => item.stableId === targetId);
  const matrix = object?.pageMatrix || object?.matrix;
  const single = object?.text === text && atBaseline(matrix?.e, matrix?.f);
  if (members?.length > 1 && single) return null;
  if (members?.includes(targetId) && members.every(Boolean)) return members;
  return single ? [targetId] : null;
}

export async function legacyJournalTargets(commands, transition, engine, lastInspection = null) {
  if (!transition || typeof engine.inspectPage !== 'function') return {};
  const targetPageIds = {};
  const linePieces = {};
  const pages = new Map();
  for (const command of commands) {
    if (!['object.transform', 'object.delete', 'object.set-properties', 'text.replace', 'text-block.replace'].includes(command.type)) continue;
    const target = savedTextTarget(transition, command);
    if (!target) continue;
    const { pageId } = target;
    targetPageIds[command.targetId] = pageId;
    if (!pages.has(pageId)) {
      const current = lastInspection?.pageId === pageId && lastInspection.textLines;
      pages.set(pageId, current ? lastInspection : await engine.inspectPage({ pageId, textOnly: true }));
    }
    const ids = exactPieces(pages.get(pageId), command.targetId, target);
    if (ids) linePieces[command.targetId] = ids;
  }
  return {
    ...(Object.keys(targetPageIds).length ? { targetPageIds } : {}),
    ...(Object.keys(linePieces).length ? { linePieces } : {}),
  };
}

// What the user did, without internal command names, revision numbers or object IDs.
export function describeSavedChange(entry) {
  const command = entry.commands?.[0];
  const edit = command && savedTextTarget(entry.uiTransition, command);
  const payload = command?.payload || {};
  const text = String(edit?.text || payload.sourceText || payload.text || payload.contents || '')
    .replace(/\s+/gu, ' ').trim();
  const detail = text ? ' “' + (text.length > 44 ? text.slice(0, 43) + '…' : text) + '”' : '';
  // An unbound target can still be described by the page of the original text entry.
  const source = entry.uiTransition?.after?.textEdits?.[payload.semanticSourceId];
  const pageId = edit?.pageId || source?.pageId || entry.targetPageIds?.[command?.targetId] || payload.pageId;
  const pageIndex = edit?.pageIndex ?? payload.pageIndex ?? entry.uiTransition?.before?.pages?.findIndex(page => page.id === pageId);
  const page = Number.isSafeInteger(pageIndex) && pageIndex >= 0 ? ' on page ' + (pageIndex + 1) : '';
  const label = entry.historyLabel || entry.label || '';
  const object = edit || payload.sourceText ? 'text' : 'an object';
  const annotation = /chain measurement/iu.test(label) ? 'a dimension chain' : /measurement/iu.test(label) ? 'a measurement'
    : /\bcomment\b/iu.test(label) ? 'a comment' : 'an annotation';
  const actions = {
    'object.delete': 'Deleted ' + object,
    'object.transform': (/rotate/u.test(label) ? 'Rotated ' : /resize/u.test(label) ? 'Resized ' : 'Moved ') + object,
    'object.set-properties': 'Changed the appearance of ' + object,
    'text.replace': 'Edited text',
    'text-block.replace': /resize/u.test(label) ? 'Resized text' : 'Edited text',
    'annotation.set': (payload.deleted ? 'Deleted ' : /^(?:insert|add)\b/iu.test(label) ? 'Added ' : 'Changed ') + annotation,
    'form.set-value': 'Filled in a form field',
    'object.insert': 'Added an object',
    'group.set': 'Changed a group',
  };
  const subject = command?.type === 'annotation.set' ? ' to ' + annotation : '';
  const action = entry.historyMode === 'undo' ? 'Undid a change' + subject : entry.historyMode === 'redo' ? 'Redid a change' + subject
    : actions[command?.type] || (command?.type?.startsWith('page.') ? 'Changed the page layout' : 'Edited the PDF');
  return action + detail + page;
}
