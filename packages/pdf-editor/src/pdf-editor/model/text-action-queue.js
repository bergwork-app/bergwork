import { t as tr } from '../i18n.js';
// Umbau U2b: text actions (Underline, Bold, Italic) that wait for a text object's data from PDFium. Pure: the Inspector
// keeps the queue and the runners and acts on what `stepTextActions` returns.
//
// Rules (review U2b F1-F3, F5):
// - An action belongs to the object it was started on (document, page, layer key and sourceId). It runs only there; another text,
//   even the one now selected, never receives it. When its row is gone (deselected, list changed) it ends with a hint.
// - Umbau U2c0 (A17): the actions of one object form a row. A further click while one waits (for the page's data or
//   for a running change) queues behind it and runs, in click order, from a render after the previous one has run,
//   so it takes the object as the previous change left it (a frame, if that made one). A run starts at most one
//   action per object and step. Beyond TEXT_ACTION_QUEUE_MAX waiting actions a click is refused with a hint.
//   None is lost silently, none runs twice.
// - A live value (kind 'property': colour, … `args[0]` names it) of a picker that still moves replaces the one of the
//   same gesture that waits, so a drag in the colour picker ends with the colour chosen last and one change, not a row
//   of intermediate ones (review U2c0 F1); it moves behind the clicks made since (Umbau Reihe 3). A value right behind
//   a waiting one of its field (no click between) replaces it too (one edit of the field, Nachtrag N1). A value after
//   another click is one step of its own, in click order (kind verlauf, 28.11.: U, red, B, blue are four Undo steps).
//   Toggles (B/I/U/S) stay one each, in order.
//   A live value (`holdUntil`: the picker still moves) waits until then, or until the picker's change event releases
//   it (`releaseTextValue`; that event carries no value of its own: a controlled field reads back the old one).
// - When the head of a row ends at the time limit (data or a running change did not come), the rest of the row ends
//   with it, under the same one-line hint (review U2c0 F5).
// - An action whose data are there but whose control is blocked (another edit running, locked) waits for it, and ends
//   with that reason as a hint at the limit; it never ends silently.
// - Every end other than a run carries a one-line hint.
// - Kind 'range' (`args`: [{ start, end, text }, step]): the same steps on characters marked in the text, in the same row.
//   A style on a marked word went past the row: the next one built on the text as it was before and dropped it. `wait`
//   holds it until the on-page editor has closed (`releaseRangeActions`). A size or colour of a range is a field of its
//   own (`textActionField`).
// - A waiting action runs under the same conditions as a click with the data there (review N1): what that click could
//   not do (Bold/Italic without the matching face) ends with the same hint and changes nothing.
// - Bold/Italic waits as "toggle"; the patch comes from the object's value once it is known (review F6).
// - Undo or Redo while an action waits drops it with a hint (review F7): it was meant for the text before the step.

export const TEXT_DATA_WAIT_LIMIT_MS = 10_000;
/** How long one waits for a running change: on a slow computer or a dense page one change takes longer than 10 s. */
export const TEXT_BUSY_WAIT_LIMIT_MS = 60_000;
/** A row not rendered for this long is taken as gone (the panel renders every 200 ms while something waits). */
export const TEXT_ROW_GONE_MS = 1_000;
/** Waiting actions per object; a further click is refused with `TEXT_ACTION_HINTS.full`. */
export const TEXT_ACTION_QUEUE_MAX = 64;

export const TEXT_ACTION_HINTS = Object.freeze({
  get gone() { return tr("The text is no longer selected, so the change was not applied."); },
  // Still selected, but the controls it waited in went away (Properties closed, the text opened for writing).
  get hidden() { return tr("The panel was closed or the text opened for writing, so the waiting change was not applied; repeat it."); },
  get late() { return tr("PDFium has not read this text yet, so the change was not applied; try again in a moment."); },
  get busy() { return tr("Another change is still running, so this one was not applied; try again in a moment."); },
  get second() { return tr("A change to this text is already waiting for the page; repeat this one once it is applied."); },
  get full() { return tr("Several changes to this text are still waiting; repeat this one once they are applied."); },
  get history() { return tr("Undo or Redo changed the text meanwhile, so the waiting change was not applied; repeat it if you still want it."); },
});

/** Why Bold/Italic is not offered for a text: the hint of the disabled control, also the end of a waiting toggle. */
export const FONT_STYLE_UNAVAILABLE_HINTS = Object.freeze({
  get bold() { return tr("Import or upload the matching regular/bold font file to enable this real face."); },
  get italic() { return tr("Import or upload the matching upright/italic font file to enable this real face."); },
});

/** The patch that toggles Bold or Italic from the object's value (`item.fontWeight` / `item.fontStyle`). */
export function fontStyleTogglePatch(trait, item = {}) {
  if (trait === 'bold') return { fontWeight: (item.fontWeight || '400') === '700' ? '400' : '700' };
  if (trait === 'italic') return { fontStyle: (item.fontStyle || 'normal') === 'italic' ? 'normal' : 'italic' };
  return null;
}

/**
 * A Bold/Italic toggle against the object as it is now: `{ patch }` when the face is available
 * (`canToggle(patch)`, the control's own condition), else `{ patch: null, hint }`, and nothing may change.
 */
export function resolveFontStyleToggle(trait, item, canToggle) {
  const patch = fontStyleTogglePatch(trait, item);
  if (!patch) return { patch: null, hint: '' };
  return canToggle(patch) ? { patch, hint: '' } : { patch: null, hint: FONT_STYLE_UNAVAILABLE_HINTS[trait] };
}

/**
 * Whether the document's history took an Undo or Redo step between two looks
 * (`{ id, past, future }` = the document's id, `historyPast`, `historyFuture`). A new edit appends to the past and
 * empties the future; Undo moves the last past entry to the front of the future, Redo the other way. Returns
 * 'undo', 'redo' or ''.
 */
export function historyStepBetween(before, after) {
  if (!before || !after || before.id !== after.id) return '';
  const pastBefore = before.past || [];
  const pastAfter = after.past || [];
  const futureBefore = before.future || [];
  const futureAfter = after.future || [];
  if (pastBefore === pastAfter && futureBefore === futureAfter) return '';
  // An edit never shortens the past nor lengthens the future.
  if (pastAfter.length < pastBefore.length || futureAfter.length > futureBefore.length) return 'undo';
  if (futureAfter.length === futureBefore.length - 1 && futureAfter.every((entry, i) => entry === futureBefore[i + 1])) {
    // A Redo of the last future entry and a new edit both leave the future empty: the Redo carries the step's
    // transition over to the past.
    if (futureAfter.length) return 'redo';
    const moved = futureBefore[0]?.__historyTransition?.optimisticId;
    if (moved && pastAfter.at(-1)?.__historyTransition?.optimisticId === moved) return 'redo';
  }
  return '';
}

/**
 * Ends the waiting actions with `hint` (e.g. after Undo/Redo); returns them as `drop` entries. `until`: when the Undo was asked
 * for. What was asked for after it was meant for the text the Undo leaves, and goes on waiting.
 */
export function dropAllTextActions(queue, hint, { until = Infinity } = {}) {
  const drop = [];
  for (const [key, entry] of [...queue]) {
    const stays = entry.actions.filter(action => action.startedAt > until);
    for (const action of entry.actions) if (!stays.includes(action)) drop.push({ key, action, hint });
    if (stays.length) entry.actions = stays;
    else queue.delete(key);
  }
  return drop;
}

/** The name of a marked range's size or colour in the row and in the records of shown values. */
export const rangeValueName = (range, name) => `${name}@${range.start}:${range.end}`;

/** The field an action sets (its values replace each other, see above); '' for a toggle. */
function textActionField(action) {
  if (action.kind === 'property') return action.args?.[0] || '';
  const [range, step] = action.kind === 'range' ? action.args : [];
  return step?.kind === 'property' ? rangeValueName(range, step.name) : '';
}

/** The on-page editor has closed: the range steps that waited for it may run. */
export function releaseRangeActions(queue, key) {
  for (const each of queue.get(key)?.actions || []) if (each.kind === 'range') each.wait = false;
}

// Layer and source keys can also occur in another PDF, including a copy of this one.
function sameTextOwner(a, b) {
  return a.documentId === b.documentId && a.pageId === b.pageId && a.sourceId === b.sourceId;
}

/**
 * Queues an action for its object (`owner` = { documentId, pageId, key, sourceId }) behind those already waiting for it. Returns '' when
 * queued, or the hint when refused (the key's row holds another object, or the row is full).
 */
export function enqueueTextAction(queue, owner, action, now, { max = TEXT_ACTION_QUEUE_MAX } = {}) {
  const entry = queue.get(owner.key);
  const queued = { ...action, startedAt: now, blockedSince: null };
  if (!entry?.actions.length) {
    queue.set(owner.key, { owner: { ...owner }, actions: [queued] });
    return '';
  }
  if (!sameTextOwner(entry.owner, owner)) return TEXT_ACTION_HINTS.second;
  const field = textActionField(action);
  if (field) {
    // Kind verlauf (28.11.): a value replaces a waiting one of the same field only within one edit of that field: a
    // live value of the same picker gesture (still held: its picker moves, no change event yet, inside the quiet time),
    // or a value right behind it with no other click between (typed one larger and back: one edit, Nachtrag N1). A
    // value after another click is a step of its own: U, red, B, blue gives four steps in click order, and each
    // Ctrl+Z takes one back (before, both colours were one step).
    const same = each => textActionField(each) === field;
    const last = entry.actions.length - 1;
    const at = entry.actions.findIndex((each, index) => same(each)
      && ((action.holdUntil && each.holdUntil && now <= each.holdUntil) || index === last));
    if (at >= 0) {
      // Behind the clicks made since (Umbau Reihe 3). It keeps the time of its first value (the wait limit is not
      // stretched).
      const [waiting] = entry.actions.splice(at, 1);
      entry.actions.push({ ...waiting, args: [...action.args], holdUntil: action.holdUntil || 0, blockedSince: null });
      return '';
    }
  }
  if (entry.actions.length >= max) return TEXT_ACTION_HINTS.full;
  entry.actions.push(queued);
  return '';
}

/** Quiet time after the last live value of a picker before it is taken as chosen (no change event came). */
export const TEXT_LIVE_VALUE_QUIET_MS = 300;

/** Releases a waiting live value of `name` (the picker closed): it runs with the value it has. Returns whether one waited. */
export function releaseTextValue(queue, key, name) {
  const waiting = queue.get(key)?.actions.find(each => textActionField(each) === name);
  if (!waiting) return false;
  waiting.holdUntil = 0;
  return true;
}

/** Whether an action waits for this object (a further action must then queue behind it). */
export function textActionsWaiting(queue, key) {
  return Boolean(queue.get(key)?.actions.length);
}

/**
 * Whether a style click on a text must queue behind its row instead of committing at once (Umbau U2c0). `viewed`: the
 * text has PDFium's view (a row exists for it); `fromQueue`: the click is a queued action running now; `waiting`: its
 * data are still coming; `busy`: a change runs; `runner`: the row's latest registration; `token`: the render the
 * clicked control belongs to. A control of an earlier render queues (it would build on the object as it was then).
 * A step this row started (`stepTextActions` marks it) counts as running until the next render registers the row
 * anew with the change's busy state. With nothing running or waiting, a click goes straight through.
 * `live`: a value of a picker that still moves (a drag in the colour picker). It always queues, also with nothing
 * running (fix farbzug, 20.11.): a drag is one Undo step, as in any drawing program. Its values wait as one
 * (`enqueueTextAction` replaces a waiting value) until the picker's change event (`releaseTextValue`) or the quiet
 * time (`TEXT_LIVE_VALUE_QUIET_MS`). Before, only a value that came while a change ran was gathered, so a drag with
 * the events more than one change apart (~50 ms) gave one step per value.
 */
export function textActionMustQueue({ queue, key, runner, token, viewed, fromQueue = false, waiting = false, busy = false, live = false }) {
  if (!viewed || fromQueue) return false;
  return Boolean(live || waiting || busy || textActionsWaiting(queue, key) || runner?.started || runner?.token !== token);
}

/**
 * Pendel (2026-11-22): forgets the registrations of rows the last committed render did not show (`render` marks the
 * registrations of that render), except rows with actions still waiting (they keep theirs until they run or end, so a
 * row briefly gone during a commit still gets its grace, `TEXT_ROW_GONE_MS`). A registration holds the closures of the
 * render that made it, so an entry kept for a row long deselected kept that render's whole scope alive (the panel's
 * page-sized layer lists of an older document state). A row on screen registers again in every render, so its entry
 * and `textActionMustQueue` for it stay as they were.
 */
export function pruneTextRunners(runners, queue, render) {
  for (const [key, runner] of runners) {
    if (runner?.render !== render && !textActionsWaiting(queue, key)) runners.delete(key);
  }
}

/**
 * One step over the queue. `runners` maps a layer key to the latest registration of its row:
 * `{ documentId, pageId, sourceId, seenAt, waiting, dataMissing, blocked: { [kind]: reason }, refused: { [kind]: reason | (...args) => reason } }`
 * (`blocked`: passes, e.g. another edit running; `refused`: lasting, or decided from the action's arguments against
 * the object as it is now, like Bold without the matching face).
 * Returns what to do now: `run` (at most one per object, the head of its queue) and `drop` (with a hint); it removes
 * both from the queue.
 */
export function stepTextActions(queue, runners, now, {
  limit = TEXT_DATA_WAIT_LIMIT_MS, busyLimit = TEXT_BUSY_WAIT_LIMIT_MS, goneAfter = TEXT_ROW_GONE_MS, goneHint = TEXT_ACTION_HINTS.gone,
} = {}) {
  const run = [];
  const drop = [];
  for (const [key, entry] of [...queue]) {
    const runner = runners.get(key);
    const mine = runner && sameTextOwner(entry.owner, runner) ? runner : null;
    // An action can come before its row is drawn (a style key while the bar is empty): the row has the same time to appear.
    const gone = runner && !mine || now - Math.max(Number(mine?.seenAt || 0), entry.actions[0].startedAt) > goneAfter;
    if (gone) {
      for (const action of entry.actions) drop.push({ key, action, hint: goneHint });
      queue.delete(key);
      continue;
    }
    if (!mine) continue;
    const action = entry.actions[0];
    if (mine.waiting) {
      if (mine.dataMissing || now - action.startedAt > limit) {
        for (const each of entry.actions) drop.push({ key, action: each, hint: mine.dataMissing || TEXT_ACTION_HINTS.late });
        queue.delete(key);
      }
      continue;
    }
    // A lasting reason (locked, read-only, a font that cannot be converted) ends the action at once.
    const refusal = mine.refused?.[action.kind];
    const refused = (typeof refusal === 'function' ? refusal(...(action.args || [])) : refusal) || '';
    if (refused) {
      drop.push({ key, action, hint: refused });
      entry.actions.shift();
      if (!entry.actions.length) queue.delete(key);
      continue;
    }
    if (action.wait) continue;
    // A live value still moving (the picker is dragged) waits for its last value.
    if (action.holdUntil && now < action.holdUntil) continue;
    const blocked = mine.blocked?.[action.kind] || '';
    if (blocked) {
      action.blockedSince ??= now;
      if (now - action.blockedSince > busyLimit) {
        // The rest waited for the same change; it ends with the head (one hint, see `textActionNotices`).
        for (const each of entry.actions) drop.push({ key, action: each, hint: blocked || TEXT_ACTION_HINTS.busy });
        queue.delete(key);
      }
      continue;
    }
    run.push({ key, action });
    // From now on the step runs: a click handled before the next render (still not busy, the row empty, the token
    // unchanged) queues behind it instead of overtaking it (Nachtrag N2). The next render registers the row anew.
    mine.started = true;
    entry.actions.shift();
    if (!entry.actions.length) queue.delete(key);
  }
  return { run, drop };
}

/** The hints to show for dropped actions: each distinct hint once (a row that ends together says it in one line). */
export function textActionNotices(drop) {
  return [...new Set(drop.map(each => each.hint).filter(Boolean))];
}

// Nachtrag N1/M1 (Umbau U2c0): the size or colour a text's fields show while a change of it waits in the row or runs.
// `records` maps a layer key to `{ sourceId, [name]: { queued, running } }`. A slot lives exactly as long as its step:
// `queued` until the row takes it (`startTextValue`) or drops it; `running` until the change has been busy and is no
// longer (or, never busy, after `TEXT_VALUE_GRACE_MS`). Undo/Redo and a document change clear all (`records.clear()`).
// After that the fields show and step from the text's own value again.
export const TEXT_VALUE_GRACE_MS = 1_500;
const sameTextValue = (name, a, b) => (name.startsWith('size')
  ? Math.abs(Number(a) - Number(b)) <= 0.0005
  : String(a || '').slice(0, 7).toLowerCase() === String(b || '').slice(0, 7).toLowerCase());

function textValueSlot(records, key, sourceId, name) {
  let entry = records.get(key);
  if (!entry || entry.sourceId !== sourceId) {
    entry = { sourceId };
    records.set(key, entry);
  }
  entry[name] ||= { queued: null, running: null };
  return entry[name];
}

/**
 * A value queued for the text (`shown`: the text's value now). `clean`: no change of this value was running when it
 * was queued, nor while it waited; only then may it be skipped as "already there" (`textValueAlreadyThere`).
 */
export function queueTextValue(records, key, sourceId, name, value, shown) {
  const slot = textValueSlot(records, key, sourceId, name);
  const clean = !slot.running && (slot.queued ? slot.queued.clean : true);
  slot.queued = { value, shown: slot.queued && clean ? slot.queued.shown : shown, clean };
}

/**
 * The row takes the queued value: it runs now. `direct`: a click with nothing waiting commits it at once; its slot is
 * not shown (the field shows the text as before) but marks the value as changing, so a value queued meanwhile is not
 * clean. `newerWaits`: a newer value of `name` still waits in the row behind this one (a size step after another click
 * is a step of its own, kind verlauf); its queued slot stays, so the field keeps showing the newest value and the next
 * step counts from it (quick-size-clicks-on-pdf-text-lose-steps: the older step took the slot along, the field fell
 * back to it and the next "+" counted from there, a step lost without a word).
 */
export function startTextValue(records, key, sourceId, name, value, now, { shown, direct = false, newerWaits = false } = {}) {
  const slot = textValueSlot(records, key, sourceId, name);
  if (direct) {
    slot.running = { value, shown, clean: false, direct: true, startedAt: now, sawBusy: false };
    return;
  }
  if (newerWaits && slot.queued) {
    slot.running = { value, shown, clean: false, startedAt: now, sawBusy: false };
    // The newer value waits behind a change of its own: it may no longer be skipped as "already there".
    slot.queued = { ...slot.queued, clean: false };
    return;
  }
  const from = slot.queued && sameTextValue(name, slot.queued.value, value) ? slot.queued : { value, shown, clean: false };
  slot.queued = null;
  slot.running = { ...from, value, startedAt: now, sawBusy: false };
}

/** Ends a slot at once (dropped, or its step changed nothing). */
export function forgetTextValue(records, key, name, which = 'both') {
  const slot = records.get(key)?.[name];
  if (!slot) return;
  if (which !== 'running') slot.queued = null;
  if (which !== 'queued') slot.running = null;
}

/** The value the text's fields show for `name`: the queued one, else the running one; undefined otherwise. */
export function shownTextValue(records, key, sourceId, name) {
  const entry = records.get(key);
  if (!entry || entry.sourceId !== sourceId) return undefined;
  const slot = entry[name];
  return slot?.queued ? slot.queued.value : slot?.running && !slot.running.direct ? slot.running.value : undefined;
}

/**
 * The running slot of `name` ends with its step (style-queue-failed-step-lives-on): `result` is what the step's commit
 * returned. Not a promise (refused before it reached the commit queue: the layer was locked meanwhile, the session
 * changed): it ends now. A promise: it ends when that settles, also when it is rejected. Before, a step that failed
 * without ever being seen busy kept its value in the fields until a later render past `TEXT_VALUE_GRACE_MS`, and a
 * step up counted from that value. Only this slot ends: a newer step's slot stays. `onEnd` runs when it ended (the
 * panel renders the fields anew).
 */
export function endTextValueWithStep(records, key, name, result, onEnd = () => {}) {
  const running = records.get(key)?.[name]?.running;
  if (!running) return;
  const end = () => {
    const slot = records.get(key)?.[name];
    if (slot?.running !== running) return;
    slot.running = null;
    onEnd();
  };
  if (result && typeof result.then === 'function') result.then(end, end);
  else end();
}

/** Ends running slots whose change is over: it was busy and is no longer, or it never became busy within the grace. */
export function settleTextValues(records, busy, now, graceMs = TEXT_VALUE_GRACE_MS) {
  for (const [key, entry] of records) {
    let alive = false;
    for (const slot of Object.values(entry)) {
      if (typeof slot !== 'object') continue;
      if (slot?.running) {
        if (busy) slot.running.sawBusy = true;
        else if (slot.running.sawBusy || now - slot.running.startedAt > graceMs) slot.running = null;
      }
      if (slot?.queued || slot?.running) alive = true;
    }
    if (!alive) records.delete(key);
  }
}

/**
 * Whether the value now starting may be skipped as already there (Nachtrag M2): only a clean value set back to what
 * the text had when it was queued, and the text still has it. In any doubt it is committed.
 */
export function textValueAlreadyThere(records, key, name, value, current) {
  const running = records.get(key)?.[name]?.running;
  return Boolean(running?.clean) && sameTextValue(name, running.shown, value) && sameTextValue(name, current, value);
}
