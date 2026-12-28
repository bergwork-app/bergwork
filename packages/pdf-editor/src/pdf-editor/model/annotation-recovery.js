// A checkpoint contains the annotations still on the page. PDFium drops detached objects on save.
// If Undo needs one of those, start from the original and let the journal detach it again. A normal
// insert undone by deletion has its full insert payload for Redo and does not need this.
export function needsDetachedAnnotations(record) {
  const revision = record?.checkpointRevision;
  if (!(revision > 0)) return false;
  const detached = new Set();
  let next = 1;
  for (const entry of record.entries || []) {
    if (entry.status !== 'committed' || entry.committedRevision > revision) continue;
    // Never trade a working checkpoint for a partial history.
    if (entry.committedRevision !== next++) return false;
    for (const command of entry.commands || []) {
      if (command.type !== 'annotation.set') continue;
      const { payload, targetId } = command;
      if (payload?.deleted && entry.inverseCommands?.some(inverse =>
        inverse.targetId === targetId && inverse.payload?.reattach?.length)) detached.add(targetId);
      else if (payload?.reattach?.length) detached.delete(targetId);
    }
  }
  return next === revision + 1 && detached.size > 0;
}

// The editor recorded the whole reply chain to remove. The parent might be from the original
// document and keep its number while the replies have new ones. Resolve the chain on this page.
// The inverse uses the exact objects and positions that the worker actually removed.
export function replayAnnotationPayload(command, before) {
  const { payload } = command;
  if (payload?.deleted && payload.removeObjectNumbers?.length > 1 && payload.removeObjectNumbers.includes(payload.annotationObjectNumber)) {
    const { removeObjectNumbers, ...parent } = payload;
    return parent;
  }
  return payload?.inReplyTo ? savedReplyTarget(command, before).payload : payload;
}

// A reply used to carry only the object number of its parent. The UI snapshot of that step also
// identifies a comment or measurement created in this session. A foreign parent keeps its PDF number.
export function savedReplyTarget(command, before) {
  const { pageIndex, inReplyTo } = command.payload || {};
  if (!inReplyTo?.objectNumber || inReplyTo.stableId || !before) return command;
  const page = before.pages?.find(item => item.sourceIndex === pageIndex);
  if (!page) return command;
  const ids = new Set();
  for (const item of before.annotations || []) {
    if (!item.imported && item.pageId === page.id && item.annotationObjectNumber === inReplyTo.objectNumber &&
        item.liveStableId) ids.add(item.liveStableId);
  }
  for (const list of [before.pageMarkup?.items, before.pageMarkup?.markups]) {
    for (const item of list || []) {
      if (item.pageId === page.id && item.objectNumber === inReplyTo.objectNumber && item.stableId) ids.add(item.stableId);
    }
  }
  if (ids.size !== 1) return command;
  return { ...command, payload: { ...command.payload, inReplyTo: { ...inReplyTo, stableId: [...ids][0] } } };
}
