// @ts-check

/**
 * The marks and measurements a file has are read after it opened, sometimes after the changes of the last session are back.
 * They were there before every step, so each step to go back or forward to gets them as well: an Undo that went to a
 * state from before the reading took them out of the document's list, though the file still had them.
 * @param {any} doc
 * @param {{ id: string }[]} imported
 * @param {object | null} [pageMarkup]
 */
export function withImportedMarks(doc, imported, pageMarkup = null) {
  const add = holder => {
    const existing = new Set((holder.annotations || []).map(annotation => annotation.id));
    const additions = (imported || []).filter(annotation => !existing.has(annotation.id));
    // What is there already (kept with the workspace, or read from the live pages) is newer than the file.
    const markup = pageMarkup && !holder.pageMarkup;
    if (!additions.length && !markup) return holder;
    return {
      ...holder,
      annotations: additions.length ? [...(holder.annotations || []), ...additions] : (holder.annotations || []),
      ...(markup ? { pageMarkup } : {}),
    };
  };
  const current = add(doc);
  return {
    ...current,
    annotations: current.annotations || [],
    historyPast: (doc.historyPast || []).map(add),
    historyFuture: (doc.historyFuture || []).map(add),
  };
}
