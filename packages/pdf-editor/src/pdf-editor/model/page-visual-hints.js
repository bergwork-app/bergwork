// A page's visual hints (text runs, semantic text, image regions, index status) as the page reports them after
// reading its PDF.js content, merged into the open documents (App's `docs`).

// The same scene records (text runs, image regions) by content: an Undo restores them from its snapshot as copies.
const sceneRecordJson = new WeakMap();
export function sceneRecordJsonOf(value) {
  let text = sceneRecordJson.get(value);
  if (text === undefined) {
    text = JSON.stringify(value);
    sceneRecordJson.set(value, text);
  }
  return text;
}

export function sameSceneRecords(left, right) {
  if (left === right) return true;
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  return sceneRecordJsonOf(left) === sceneRecordJsonOf(right);
}

// Umbau U5e E2: hints that equal the page's current ones by content keep the current objects: the same value, or
// records with the same JSON (the PDF.js runs of a page read again).
export function sameVisualHint(before, value) {
  if (before === value) return true;
  if (!before || !value || typeof before !== 'object' || typeof value !== 'object') return false;
  if (Array.isArray(before) !== Array.isArray(value)) return false;
  if (Array.isArray(before)) return sameSceneRecords(before, value);
  return sceneRecordJsonOf(before) === sceneRecordJsonOf(value);
}

function docWithPageVisualHints(doc, pageId, scenePage, hints) {
  return {
    ...doc,
    scene: {
      ...(doc.scene || {}),
      pages: {
        ...(doc.scene?.pages || {}),
        [pageId]: { ...scenePage, ...hints },
      },
    },
  };
}

// The documents with the page's hints; the same array when every hint equals the page's (a page whose hints are all
// the same keeps its document state: before U5e E2 every change gave one more document with 3000 new runs on the
// dense test page).
export function mergePageVisualHints(docs, docId, pageId, hints) {
  let anyChanged = false;
  const next = docs.map(doc => {
    if (doc.id !== docId) return doc;
    const scenePage = doc.scene?.pages?.[pageId] || {};
    const kept = {};
    let changed = false;
    for (const [key, value] of Object.entries(hints)) {
      const before = scenePage[key];
      if (Object.prototype.hasOwnProperty.call(scenePage, key) && sameVisualHint(before, value)) {
        kept[key] = before;
      } else {
        kept[key] = value;
        changed = true;
      }
    }
    if (!changed) return doc;
    anyChanged = true;
    return docWithPageVisualHints(doc, pageId, scenePage, kept);
  });
  return anyChanged ? next : docs;
}

// The hints with every value that equals the page's by content replaced by the page's own object (the same merge
// result on any later state: equal by content is equal by content).
export function hintsAdoptingPage(docs, docId, pageId, hints) {
  const scenePage = docs.find(doc => doc.id === docId)?.scene?.pages?.[pageId];
  if (!scenePage) return hints;
  let adopted = hints;
  for (const [key, value] of Object.entries(hints)) {
    const before = scenePage[key];
    if (before === value || !Object.prototype.hasOwnProperty.call(scenePage, key) || !sameVisualHint(before, value)) continue;
    if (adopted === hints) adopted = { ...hints };
    adopted[key] = before;
  }
  return adopted;
}

// Pendel2 (heap): hands the hints to `setDocs` as an update that holds no more of them than the documents do.
// - When the state hook has no waiting update, React works an update out at once ("eager state") and never calls it
//   again (a render takes the stored result); if nothing changed, React still keeps the update queued, without a
//   render, until the component renders for another reason. That queued no-op held the page's text runs and semantic
//   items (two page-sized lists) for an open-ended time: the update lets go of the hints after the eager call.
// - When updates wait, React works it out in its render and keeps the worked-out update in the base queue of the
//   hook's previous fiber until the next render (heap snapshot: App fiber.alternate > hook.baseQueue > action >
//   hints.textRuns, one set of 3000 runs read again with equal content). After each call the update keeps the
//   document's objects for hints equal to them, so the fresh copies are garbage.
// Returns whether the hints changed the documents when React worked it out at once (false: nothing set; null: left
// for the render).
export function setPageVisualHints(setDocs, docId, pageId, hints) {
  const held = { hints };
  let dispatching = true;
  let eager = null;
  const update = docs => {
    // Only React's double call in development comes after an eager result; its value is discarded.
    if (!held.hints) return docs;
    const next = mergePageVisualHints(docs, docId, pageId, held.hints);
    if (dispatching) eager = next !== docs;
    else held.hints = hintsAdoptingPage(docs, docId, pageId, held.hints);
    return next;
  };
  try {
    setDocs(update);
  } finally {
    dispatching = false;
  }
  if (eager !== null) held.hints = null;
  return eager;
}
