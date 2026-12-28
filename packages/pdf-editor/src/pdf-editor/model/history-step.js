// Which entry of the editor's history an Undo or Redo is about, and how it lands when something new was done meanwhile
// (undo-while-the-next-change-is-made). A step runs in the queue of the native changes: it starts when the changes before
// it are done and lands when the file has it, up to seconds later. The editor used to take the top entry both times. A
// drag or an arrow key in between puts its own entry there: the step then took that one away, the text it was about stayed
// on screen, and the file had it no longer. From then on every Undo took back one thing on screen and another in the file.

// The history to go back to when a change made during an Undo or Redo is refused by the engine, by its entry.
const futureWhenRefused = new WeakMap();

const optimisticIdOf = entry => entry?.__historyTransition?.optimisticId || '';

/** Index of the entry an Undo that starts now takes: the last one whose change is not still waiting behind it; -1 if none. */
export function undoStepIndex(past, waitingIds) {
  for (let index = (past?.length || 0) - 1; index >= 0; index -= 1) {
    if (!waitingIds?.has(optimisticIdOf(past[index]))) return index;
  }
  return -1;
}

/** Where the entry stands now; other updates may have copied it (its optimistic id stays). -1: gone. */
export function historyEntryIndex(past, entry) {
  const same = (past || []).lastIndexOf(entry);
  if (same >= 0 || !optimisticIdOf(entry)) return same;
  return (past || []).findLastIndex(item => optimisticIdOf(item) === optimisticIdOf(entry));
}

/**
 * The history after a step that lands under changes made meanwhile. `below`: the entries under them once the step is done;
 * `later`: the entries of those changes, moved by `moved` (state → state) onto the document as the step leaves it.
 * `future`: the Redo steps if the first of them is refused after all (it had cleared them).
 */
export function pastWithLaterEntries({ below, later, moved, future }) {
  const entries = later.map(({ __historyTransition, ...state }) => ({
    ...moved(state), ...(__historyTransition ? { __historyTransition } : {}),
  }));
  if (entries.length) futureWhenRefused.set(entries[0], future);
  return [...below, ...entries];
}

/**
 * A draft (a comment being typed, a slider being pulled) has one entry, made with its first letter; the file gets it when it
 * is finished. A change that lands meanwhile, a style whose font was still loading, puts its own entry above it and is in the
 * file first. The next letter then made a second entry for the one draft: Undo stopped one step before the start, Redo one
 * before the end, and each step took back one thing on screen and another in the file. So the draft's entry goes on top
 * again, and the entries it was under no longer hold what was typed. `ids`: the draft's; `current`: the state now;
 * `moved(state, before, after)`: the state with that difference applied.
 */
export function pastWithDraftOnTop(past, ids, current, moved) {
  let result = past;
  for (const id of ids) {
    const at = id ? result.findIndex(entry => optimisticIdOf(entry) === id) : -1;
    if (at < 0 || at === result.length - 1) continue;
    const { __historyTransition: transition, ...without } = result[at];
    const { __historyTransition: _next, ...shown } = result[at + 1];
    const later = result.slice(at + 1).map(entry => {
      const { __historyTransition, ...state } = entry;
      const copy = { ...moved(state, shown, without), ...(__historyTransition ? { __historyTransition } : {}) };
      if (futureWhenRefused.has(entry)) futureWhenRefused.set(copy, futureWhenRefused.get(entry));
      return copy;
    });
    result = [...result.slice(0, at), ...later, { ...moved(current(), shown, without), __historyTransition: transition }];
  }
  return result;
}

/**
 * An Undo was refused, and the change before it goes back together with it: the index of the entry to go back to, so that
 * `together` changes of the file (`kernelBacked`) lie from there to the top; -1 when the history has fewer.
 */
export function togetherStepIndex(past, together) {
  let left = together;
  for (let index = (past?.length || 0) - 1; index >= 0; index -= 1) {
    if (past[index].__historyTransition?.kernelBacked === true && (left -= 1) === 0) return index;
  }
  return -1;
}

/** The Redo entries of these undone entries, the first to redo first; `after`: the state above the last of them. */
export const redoEntriesOf = (undone, after) => undone.map(({ __historyTransition }, at) => {
  const { __historyTransition: _own, ...state } = undone[at + 1] || after;
  return { ...state, ...(__historyTransition ? { __historyTransition } : {}) };
});

/** The Undo entries of these entries of the Redo list once they are done again, the first one first; `before`: the state under them. */
export const undoEntriesOf = (redone, before) => redone.map(({ __historyTransition }, at) => {
  const { __historyTransition: _own, ...state } = redone[at - 1] || before;
  return { ...state, ...(__historyTransition ? { __historyTransition } : {}) };
});

/** How many entries of the Redo list hold the last `steps` changes of the file that went back at once. */
export function togetherRedoCount(future, steps) {
  let left = Math.max(1, steps || 1);
  const at = (future || []).findIndex(entry => entry.__historyTransition?.kernelBacked === true && (left -= 1) === 0);
  return at < 0 ? 1 : at + 1;
}

export const historyFutureWhenRefused = entry => futureWhenRefused.get(entry) || null;

const sameField = (one, other) => Boolean(one && other) && one.type === other.type &&
  (one.type === 'sourceText' ? one.sourceId === other.sourceId : one.id === other.id);

/**
 * The open text field once a step has landed. Ctrl+Z, a double click on a line and typing go faster than a step: it closed
 * the field that had just been opened, the keys went to the page, and Ctrl+A with Backspace there means every object.
 * `openAtRequest`: the field that was open when the step was asked for; it closes with it. Any other one stays. When the
 * step changed its text, the field takes the new one over (`rebased`), unless something is typed in it already. A line the
 * step brings back to the file's own text has no edit any more, and the page is read again only later: `rebasedText` says
 * what it is until then. Without it the commit built on the text before the step and was refused.
 * `before`, `after`: the document's states around the step.
 */
export function editingAfterHistoryStep(editing, openAtRequest, before, after) {
  if (!editing || editing === openAtRequest || sameField(editing, openAtRequest)) return null;
  const stateOf = state => (editing.type === 'sourceText' ? state?.textEdits?.[editing.sourceId]
    : (state?.annotations || []).find(item => item.id === editing.id)) || null;
  const [was, is] = [stateOf(before), stateOf(after)];
  if (was === is || JSON.stringify(was) === JSON.stringify(is)) return editing;
  if (editing.type !== 'sourceText' && !is) return null; // the step took the object itself away
  const original = editing.type === 'sourceText' && !is ? was?.originalText ?? was?.sourceText : undefined;
  return { ...editing, rebased: (editing.rebased || 0) + 1, rebasedText: typeof original === 'string' ? original : undefined };
}

/**
 * The text lines a step changed and what the file has for them after it: `[sourceId, state]`. A line brought back to the
 * file's own text has no edit any more; its state is the edit before the step with the text and place it was made from.
 * `undefined` where the step says too little about it (a style, a deleted line that is back): what an earlier step left
 * no longer holds then. Left out, a line deleted, brought back, deleted by Redo and brought back again was still
 * "deleted" for the next change, and the text typed into it was in no file (2026-12-26).
 */
export function textLinesTakenBack(before, after) {
  const [was, is] = [before?.textEdits || {}, after?.textEdits || {}], lines = [];
  for (const id of new Set([...Object.keys(was), ...Object.keys(is)])) {
    if (was[id] === is[id] || JSON.stringify(was[id]) === JSON.stringify(is[id])) continue;
    if (is[id]) { lines.push([id, is[id]]); continue; }
    const { originalText, sourceText, text, currentText, sourceX, sourceY, sourceW, sourceH } = was[id];
    const own = originalText ?? sourceText;
    // A style alone and a deletion leave the text; what the line looked like before is not known here.
    if (typeof own !== 'string' || was[id].deleted === true || own === (currentText ?? text)) { lines.push([id, undefined]); continue; }
    lines.push([id, { ...was[id], text: own, currentText: own, originalText: own, liveCommitted: undefined,
      targetSourceX: sourceX, targetSourceY: sourceY, targetSourceW: sourceW, targetSourceH: sourceH }]);
  }
  return lines;
}
