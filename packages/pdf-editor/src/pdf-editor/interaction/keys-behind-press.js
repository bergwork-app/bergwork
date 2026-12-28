// A key that acts on what is chosen (Delete, F2, an arrow, Ctrl+B …) must never meet the choice from before the last click into the view. That click
// may not have decided yet: a click on a page whose objects are not known is held and played later (deferPressUntilInspected), and a page not
// built yet is an empty sheet that takes no click at all. Delete then took the object chosen before, often one out of sight.
//
// So every press on a page opens a question, and the page answers it through its own selecting (pressDecided). Until then such keys wait. When the click
// chose something they are played on it, in their order; when it chose nothing they are dropped. A press that reaches no page is a click into the empty:
// it takes the choice back itself.
//
// The answer is the last word until the user does something else. A choice that comes back without a new click or key (a line takes the focus again while its
// page is read once more, a selection from the click before arrives late) is an echo: no key changes it. F2 and Enter only open it and may: a screen reader, too,
// puts the focus on a line without a click or key.
//
// The events themselves can come in the wrong order. WebKitGTK hands the page one mouse event at a time and waits for its answer, but a key at once: while the
// page is busy (reading 60,000 objects, seconds), a key overtakes the clicks made before it. Measured on 2026-12-27: down on paper, Delete, up; or Delete before the
// whole click. The time stamps tell the true order. A key that was late, or came with the button down, waits until the mouse events older than it are through, and
// belongs to the click after which it was pressed. One pressed before a click that came first is dropped.
let held = null;
let lastWord = null;
let playing = null;
let pointer = { at: 0, late: false, busy: false, done: 0 };
let choiceAtPress = null;
let view = { tool: () => '', choice: () => [], choose: () => {} };

const FIELDS = 'input, textarea, select, [contenteditable="true"], [role="dialog"], dialog[open]';
// What lies on a page and answers for itself at once, as before: what is chosen already, its handles, links, fields, measurements, guides.
const ANSWERS_ITSELF = `.is-selected, button, a[href], .oo-pdf-link, .oo-pdf-resize, .oo-pdf-rotate-handle, .oo-pdf-form-layer,
  [class*="handle"], [class*="measure"], [class*="guide"], [class*="path-editor"], [class*="popover"], ${FIELDS}`;
// After its release a press on a built page has been through every handler; a few frames for what they put on the screen.
const FRAMES_TO_ANSWER = 6;
// An event handled this long after it was made has waited for a busy page; others may wait behind it. The stamps are the moment of the input, on one clock for mouse and
// keys (WebKitGTK 2.52.6: within 3 ms of the X event). A key 20 ms late had overtaken a click whose events were 1.3 s late: a late mouse event counts for a second.
const LATE_MS = 60;
// A stamp further off than this comes from another clock (some compositor, a remote control): it says nothing about the order. The longest standstill measured was 5.5 s.
const BELIEVABLE_MS = 8_000;
const LATE_POINTER_MS = 1_000;
const DONE_MARGIN_MS = 50;
// So many frames in a row without any mouse event and without the page being busy: none is waiting any more. Every further standstill starts the count again.
const QUIET_FRAMES = 12;
// So many are enough when the user goes on meanwhile and the key would be lost: an ordinary Delete, then Ctrl+V 150 ms later on a busy machine.
const CALM_FRAMES = 3;
const FRAMES_TO_WAIT = 900;
const BUSY_FRAME_MS = 120;
const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));

const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
// Undo, Redo, Save, Open, Print, Find, Replace, Select all, New, Close, zoom, Paste: they do not ask what is chosen.
const NOT_FOR_THE_CHOICE = ['z', 'y', 's', 'o', 'p', 'f', 'h', 'a', 'n', 'w', 't', 'k', 'v', '+', '-', '=', '0', '1', '2'];

/** Whether a key acts on what is chosen. A letter does when something was chosen before (it types into a text), else it chooses a tool. */
export function keyActsOnChoice(event, chosenBefore = false) {
  const { key } = event;
  if (event.isComposing) return false;
  if (event.ctrlKey || event.metaKey) return key.length === 1 ? !NOT_FOR_THE_CHOICE.includes(key.toLowerCase()) : ARROWS.includes(key) || key === 'Backspace' || key === 'Delete';
  if (['F2', 'Enter', 'Delete', 'Backspace'].includes(key)) return true;
  return chosenBefore && (ARROWS.includes(key) || (key.length === 1 && key !== ' ' && key !== '?'));
}

const keysOf = selection => (selection?.type === 'multi' ? selection.items || [] : selection ? [selection] : []).map(item => view.keyOf(item)).filter(Boolean);

/** What the press is on: 'page' decides by selecting, 'empty' is taken by nobody, '' is left alone. */
function pressedOn({ target, clientX, clientY }) {
  const viewport = target?.closest?.('.oo-pdf-viewport');
  if (!viewport || view.tool() !== 'select' || document.querySelector('.oo-picture-crop-frame')) return '';
  const sheet = target.closest('.oo-pdf-sheet');
  // Beside and between the pages, as beside a slide in PowerPoint. Right after End the pages are often not under the pointer yet. Not the scroll bars.
  if (target === viewport || target.matches('.oo-pdf-page-stack, .oo-pdf-sheet')) {
    const box = viewport.getBoundingClientRect();
    return clientX < box.left + viewport.clientLeft + viewport.clientWidth && clientY < box.top + viewport.clientTop + viewport.clientHeight ? 'empty' : '';
  }
  if (sheet?.classList.contains('oo-pdf-sheet-placeholder')) return 'empty';
  // While pages are changed or saved the view only pans: its pages choose nothing.
  if (!viewport.classList.contains('tool-select')) return sheet ? 'empty' : '';
  const surface = target.closest('.oo-pdf-page-surface');
  if (!surface || surface.classList.contains('is-path-isolation')) return '';
  // Only what lies on the page counts: a class of the page itself or of something around it (rulers, guides switched on) says nothing about the press.
  const itself = target.closest(ANSWERS_ITSELF);
  return itself && itself !== surface && surface.contains(itself) ? '' : 'page';
}

/** A new click into the view by the user, on a page or in the grey: it takes the place of one held back. Not on a bar over the page, not on the scroll bars. */
export function newPressInView(event) {
  const { target, clientX, clientY } = event, viewport = target?.closest?.('.oo-pdf-viewport');
  if (!viewport || !event.isTrusted || event.isPrimary === false || event.button !== 0 || target.closest('[role="toolbar"], [role="dialog"], [role="menu"], .oo-pdf-mini-toolbar')) return false;
  const box = viewport.getBoundingClientRect();
  return target !== viewport || (clientX < box.left + viewport.clientLeft + viewport.clientWidth && clientY < box.top + viewport.clientTop + viewport.clientHeight);
}

const OBJECTS = '.oo-pdf-object, .oo-pdf-native-object, .oo-pdf-textbox, .oo-pdf-imagebox';
const isLate = event => performance.now() - event.timeStamp > LATE_MS;
const types = event => event.key.length === 1 && !event.ctrlKey && !event.metaKey;
const copies = event => (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c';
const opens = event => ['F2', 'Enter'].includes(event.key) && !event.ctrlKey && !event.metaKey;
/** When the input was made, for the order; one whose stamp cannot be true counts as made now. */
function madeAt(event) {
  const now = performance.now(), age = now - event.timeStamp;
  return age > BELIEVABLE_MS || age < -LATE_MS ? now : event.timeStamp;
}

/**
 * Whether an older click can still be on its way behind this key. WebKit sends the next mouse event when the page is done with the one before, and a key at once, both on one line:
 * a key made after the page was done with the last mouse event came to a free line, and every older click is here. Being late alone says nothing: on a slow machine every key is.
 */
const mayHaveOvertaken = event => pointer.busy || madeAt(event) < pointer.done + DONE_MARGIN_MS;

/** Every mouse event: one younger than a waiting key proves that no older one is behind it. */
function onPointerSeen(event) {
  if (!event.isTrusted) return;
  const mine = pointer = { at: performance.now(), late: isLate(event), busy: true, done: pointer.done };
  // After every handler of this event, its mousedown, mouseup and click too.
  setTimeout(() => {
    pointer.done = performance.now();
    if (pointer === mine) mine.busy = false;
  });
  if (held?.keys.length && madeAt(event) >= held.keys.at(-1).at) held.inOrder = true;
}

// Once a key in this queue has been dropped, Undo and Redo behind it would change an earlier edit.
function keepShortcut(queue, init) {
  if (keyActsOnChoice(init, true)) {
    queue.dropped = true;
    return false;
  }
  return !(queue.dropped && (init.ctrlKey || init.metaKey) && ['z', 'y'].includes(init.key.toLowerCase()));
}

// A superseded choice invalidates Delete, never the Save behind it. Finish the remaining document shortcuts
// before the new gesture can change the document. During replay the cursor already points past the key in flight.
function finishShortcuts(mine) {
  if (!mine) return;
  for (const { init } of mine.keys.splice(mine.next || 0)) {
    if (keepShortcut(mine, init)) document.body.dispatchEvent(new KeyboardEvent('keydown', init));
  }
}

function onPointerDown(event) {
  onPointerSeen(event);
  if (!event.isTrusted || event.isPrimary === false) return;
  // Those pressed after it, though they came first, are for this one. The keys before it were for the press it replaces: nothing older is on its way any more, so they are played
  // now if that press is decided (Delete, at once a click on a button).
  const made = madeAt(event), keys = held ? held.keys.filter(key => key.at > made) : [];
  if (held) Object.assign(held, { keys: held.keys.filter(key => key.at <= made), inOrder: true });
  playAtOnce();
  finishShortcuts(held); // The press still has no answer. Keep the independent shortcuts.
  held = null;
  lastWord = null;
  const inView = Boolean(event.target?.closest?.('.oo-pdf-viewport'));
  if (inView) choiceAtPress = view.choice();
  const on = event.button === 0 && (pressedOn(event) || (keys.length && inView ? 'itself' : ''));
  if (on) held = open(on, event, keys);
  else finishShortcuts({ keys });
}

const open = (on, event, keys = []) => ({ on, id: event.pointerId, x: event.clientX, y: event.clientY, target: event.target, before: view.choice().join('|'), stamp: madeAt(event), keys, late: keys.length > 0,
  additive: Boolean(event.shiftKey || event.ctrlKey || event.metaKey), focus: document.activeElement });

function onPointerUp(event) {
  onPointerSeen(event);
  const mine = held;
  if (!mine || !event.isTrusted || event.pointerId !== mine.id) return;
  if (event.type === 'pointercancel') { finishShortcuts(mine); held = null; return; } // a finger scrolls: nothing was clicked
  mine.released = true;
  // Pressed after this release, though it came before it: more mouse events may follow.
  if (mine.keys.some(key => key.at > madeAt(event))) mine.late = true;
  mine.moved = Math.hypot(event.clientX - mine.x, event.clientY - mine.y) >= 5;
  if (mine.on === 'empty') {
    if (!mine.moved && !mine.additive) chooseNothing(mine);
    else { finishShortcuts(mine); held = null; return; }
  }
  // After the page's own handlers of this release.
  setTimeout(() => settle(mine));
}

// The release may never come: the window lost the focus with the button down, a system dialog took the pointer. Then keys must not wait for it. A press that
// was released and is only held back by its page stays open, without the keys pressed so far.
function onInterrupted(event) {
  if ((event.type === 'blur' && event.target === window) || (event.type === 'visibilitychange' && document.visibilityState === 'hidden')) {
    finishShortcuts(playing);
    playing = null;
  }
  if (!held || (event.type === 'visibilitychange' && document.visibilityState !== 'hidden')) return;
  if (event.type === 'lostpointercapture') {
    // It also comes with every ordinary release, before or after it.
    const mine = held;
    if (event.pointerId === mine.id) setTimeout(() => { if (held === mine && !mine.released) { finishShortcuts(mine); held = null; } });
    return;
  }
  if (event.type === 'blur' && event.target !== window) return; // a field or button lost the focus, not the window
  finishShortcuts(held);
  if (!held.released) held = null;
}

function chooseNothing(mine) {
  mine.answer = { keys: [], additive: false };
  view.choose(null);
}

/** The user goes on: what waits is played now and not a few frames later, if it is clear enough what it is for. What is still played one per frame is finished. */
function playAtOnce() {
  const mine = held;
  if (mine?.keys.length && mine.released && !mine.waiting && (!mine.late || mine.inOrder || mine.calm) &&
      (mine.answer ? answered(mine, mine.stood || 0) : mine.on === 'order' || mine.on === 'itself')) decide(mine);
  const run = playing;
  while (run && run.next < run.keys.length) playNext(run);
  playing = null;
}

// Something dropped or pasted in is chosen by the editor itself. A Delete still waiting was not for it: only document shortcuts go through.
function onBroughtIn() {
  finishShortcuts(playing);
  lastWord = null;
  playing = null;
  finishShortcuts(held);
  if (held) held.overruled = true;
}

/** Whether the choice on the screen is an echo of the time before the last click, which decided otherwise. */
function isEcho() {
  if (!lastWord || lastWord.additive) return false;
  const now = view.choice().join('|');
  return Boolean(now) && now !== lastWord.shown && (!lastWord.shown || now === lastWord.before);
}

/** A key may wait: not one for a field or a dialog. The focus may still rest on the control used before the click (Edit PDF). */
function mayWait(target) {
  if (target?.closest?.(FIELDS)) return false;
  if (target !== document.body && target !== (held || playing)?.focus && !target?.matches?.('main, [role="main"]') &&
      !(target?.closest?.('.oo-pdf-viewport') && !target.closest('button, summary, a[href]'))) return false;
  return ![...document.querySelectorAll('[role="menu"], [aria-modal="true"]')].some(open => open.checkVisibility());
}

function onKeyDown(event) {
  if (!event.isTrusted || ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
  // Page navigation needs neither the choice nor the result of a waiting Delete.
  if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && ['Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return;
  const { target } = event, paste = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v';
  // Only the browser itself can paste, so this key cannot wait; the ones waiting must not meet what it brings.
  if (paste && (playing || held?.keys.length)) { playAtOnce(); onBroughtIn(); return; }
  // Behind keys being played, too, every other one waits its turn.
  if (playing) { if (mayWait(target)) takeIn(event, playing); return; }
  const acts = keyActsOnChoice(event, held ? Boolean(held.before) : true);
  // The other way round: pressed before the click that came first. What it was for is not chosen any more, and the click's own object it does not mean.
  const press = held || lastWord;
  if (acts && press && isLate(event) && madeAt(event) < press.stamp && !target?.closest?.(FIELDS)) {
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  if (!held) {
    if (target?.closest?.(FIELDS)) return;
    const late = isLate(event) || (pointer.late && performance.now() - pointer.at < LATE_POINTER_MS);
    // A letter can overtake a click too. Only a late one that would open a selected line needs ordering. A new text box
    // has its own type-ahead until it takes focus. A late mouse move alone must never slow ordinary typing.
    const wait = types(event)
      ? isLate(event) && event.keyCode !== 229 && !event.altKey && view.canTypeOnLine()
      : late && !copies(event) && (view.choice().length || !ARROWS.includes(event.key));
    if (acts && wait && mayHaveOvertaken(event) && view.tool() === 'select' && mayWait(target)) {
      held = { ...open('order', event), late: true, released: true };
      settle(held);
    } else {
      if (acts && lastWord && !opens(event) && isEcho()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        view.choose(null);
      } else if (!acts || view.choice().length) lastWord = null; // the user goes on from here: Select all, Undo, Paste, Tab …
      return;
    }
  }
  if (!acts && !held.keys.length) {
    held.overruled = true; // Select all or Undo right behind the click has the last word
    return;
  }
  // Behind a waiting key every other one waits, too, so that Delete and Undo keep their order.
  if (!mayWait(target)) return;
  if (isLate(event)) held.late = true;
  held.inOrder = held.calm = false;
  takeIn(event, held);
}

function takeIn(event, mine) {
  event.preventDefault();
  event.stopImmediatePropagation();
  if (!event.repeat || ARROWS.includes(event.key)) mine.keys.push({ at: madeAt(event), init: initOf(event) });
}

const initOf = event => ({ key: event.key, code: event.code, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey, bubbles: true, cancelable: true });

/** The page chose (or took back) something. Called with every selecting of a page; it answers the press that is open. */
export function pressDecided(next, options = {}) {
  // Held back, only its replay can answer: what a page selects meanwhile has another reason.
  if (!held || (held.waiting && !held.replaying)) return;
  // 'order' is a key that waits for clicks it may have overtaken, no click: what is chosen meanwhile answers nothing. And a line that takes the focus again
  // while its page is read once more chooses itself, which must not take the place of the answer the click has got.
  if (held.on === 'order' || (held.answer && /^focus/u.test(window.event?.type || ''))) return;
  held.answer = { keys: keysOf(next), additive: Boolean(options.additive) };
}

/** A reread can focus a line again and supply a fresh object for it. Only a different choice supersedes the press. */
export function choiceChanged() {
  if (!choiceAtPress) return;
  const now = view.choice();
  if (now.length !== choiceAtPress.length || now.some((key, index) => key !== choiceAtPress[index])) choiceAtPress = null;
}

/**
 * A second net under the rule above, for Delete and Cut: something was clicked in the view since this was chosen, and its page is out of sight altogether.
 * Nobody means that object any more. What Select all or the Layers list chose was chosen after the click.
 */
export function choiceLeftBehind(selection) {
  const viewport = document.querySelector('.oo-pdf-viewport');
  if (!viewport || !choiceAtPress?.length) return false;
  const box = viewport.getBoundingClientRect();
  const pages = (selection?.type === 'multi' ? selection.items || [] : [selection]).map(item => item?.pageId || selection?.pageId).filter(Boolean);
  return pages.length > 0 && pages.every(id => {
    const sheet = viewport.querySelector(`.oo-pdf-sheet[data-page-id="${CSS.escape(id)}"]`)?.getBoundingClientRect();
    return Boolean(sheet) && (sheet.bottom <= box.top || sheet.top >= box.bottom || sheet.right <= box.left || sheet.left >= box.right);
  });
}

/** The open press is held back by its page; `waiting` is the page's own record of it. */
export function holdKeysBehind(waiting) {
  if (held) held.waiting = waiting;
}

/** Plays the held press. `run` returns the element it was played on, or nothing when the page does not lie there any more (a notice came over it, it was
 *  scrolled away): then the click went into the empty. */
export function playHeldPress(waiting, run) {
  const mine = held?.waiting === waiting ? held : null;
  if (mine) mine.replaying = true;
  const target = run();
  if (!mine || held !== mine) return;
  mine.replaying = false;
  mine.waiting = null;
  if (target) mine.target = target;
  else chooseNothing(mine);
  if (mine.released) settle(mine);
}

/** The held press will never be played (its page is gone or could not be read): a click into the empty. */
export function heldPressLost(waiting) {
  const mine = held;
  if (!mine || mine.waiting !== waiting) return;
  mine.waiting = null;
  chooseNothing(mine);
  if (mine.released) settle(mine);
}

/** Waits until the older mouse events are through and the answer is on the screen, then lets the keys go: on what was chosen, or nowhere. */
async function settle(mine) {
  if (held !== mine || mine.waiting || mine.settling) return;
  mine.settling = true;
  let shown = null, last = performance.now(), through = false;
  for (let frame = 0, stood = 0, quiet = 0; frame < FRAMES_TO_WAIT; frame += 1) {
    await nextFrame();
    if (held !== mine) return;
    const at = performance.now();
    quiet = at - last > BUSY_FRAME_MS || pointer.at > last ? 0 : quiet + 1;
    last = at;
    const now = view.choice().join('|');
    stood = now === shown ? stood + 1 : 0;
    shown = now;
    mine.stood = stood;
    if (quiet >= CALM_FRAMES) mine.calm = true;
    if (mine.late && !mine.inOrder && quiet < QUIET_FRAMES) continue;
    if (mine.answer ? (stood > 0 && answered(mine, stood)) || stood > 60 : frame >= FRAMES_TO_ANSWER) { through = true; break; }
  }
  // Still not sure after all that time: better no Delete than one on the wrong object.
  if (!through) mine.keys = mine.keys.filter(key => keepShortcut(mine, key.init));
  decide(mine);
}

/** The press is over: what it chose is the last word, and the keys behind it are played on that, or nowhere. */
function decide(mine) {
  // A click on bare paper nobody answered (the page dropped its gesture between press and release) chose nothing. One with Shift or Ctrl adds nothing and takes nothing
  // away, and one on an object says nothing: the second press of a double click on a line chosen already.
  const object = mine.target?.closest?.(OBJECTS), writing = document.activeElement?.closest?.('.oo-pdf-viewport textarea');
  if (['page', 'empty'].includes(mine.on) && !mine.answer && !object && !writing && !mine.moved && !mine.additive && !mine.overruled) chooseNothing(mine);
  held = null;
  // What stands there now is the last word, also when less was clicked (one of a group, which is chosen whole again).
  // When something else stands there than was answered (the old choice again), the answer is.
  if (mine.answer && !mine.overruled) lastWord = { additive: mine.answer.additive, before: mine.before, stamp: mine.stamp,
    shown: mine.answer.keys.length && answered(mine, FRAMES_TO_ANSWER) ? view.choice().join('|') : mine.answer.keys.join('|') };
  if (!mine.keys.length) return;
  const itself = object && view.choice().includes(object.dataset?.selectionKey);
  const nothing = mine.answer ? !answered(mine, FRAMES_TO_ANSWER) : (mine.on === 'page' || mine.on === 'empty') && !itself;
  const echo = isEcho() && !mine.keys.every(key => opens(key.init));
  if (echo) view.choose(null);
  // No click came after all, or one on something that answers for itself: the keys act as usual, also without a choice (a measurement has its own).
  const usual = !nothing && !echo && ['order', 'itself'].includes(mine.on);
  void play(mine, nothing || echo ? [] : view.choice(), usual);
}

/** The choice on the screen is the answer: nothing for nothing, else what was chosen. */
function answered({ answer, before }, stood) {
  const now = view.choice(), shown = now.join('|');
  if (answer.additive) return true;
  if (!answer.keys.length) return !now.length;
  if (!now.length) return false;
  if (shown === answer.keys.join('|') || shown !== before) return true;
  // The same as before though less was clicked: one of a group, which is chosen whole again, or the old choice for one more moment.
  return stood >= FRAMES_TO_ANSWER && answer.keys.some(key => now.includes(key));
}

async function play(mine, chosen, usual) {
  const run = playing = { keys: mine.keys, focus: mine.focus, target: mine.target, chosen, usual, next: 0 };
  while (run.next < run.keys.length) {
    // One frame for each, as from the keyboard, so that the editor has taken in one before the next comes. A click or a paste meanwhile plays the rest at once.
    if (run.next) await nextFrame();
    if (playing !== run) return;
    playNext(run);
    // A shape opens its field with the next picture only.
    for (let frame = 0; run.rest && frame < 60 && playing === run; frame += 1) {
      await nextFrame();
      putRest(run);
    }
  }
  if (playing === run) playing = null;
}

function playNext(run) {
  const { keys, chosen, target } = run, { init } = keys[run.next];
  run.next += 1;
  if (!chosen.length && !run.usual && !keepShortcut(run, init)) return;
  const node = chosen.length === 1 && document.querySelector(`.oo-pdf-viewport [data-selection-key="${CSS.escape(chosen[0])}"]`);
  const active = document.activeElement;
  const at = node || (active?.closest('.oo-pdf-viewport') && !active.closest('button') ? active : null) ||
    (target.isConnected && target.closest?.('.oo-pdf-viewport') ? target : document.querySelector('.oo-pdf-viewport'));
  // Cut and Copy are clipboard events, no key played by script brings them about.
  const clip = (init.ctrlKey || init.metaKey) && !init.shiftKey && !init.altKey ? { x: 'cut', c: 'copy' }[init.key.toLowerCase()] : '';
  if (clip) {
    // WebKit cuts and copies from script only where the page says that it will: by preventing `beforecut`. Else a Cut that waited was lost there, always.
    const allow = event => event.preventDefault();
    window.addEventListener(`before${clip}`, allow, true);
    document.execCommand(clip);
    window.removeEventListener(`before${clip}`, allow, true);
    return;
  }
  at?.dispatchEvent(new KeyboardEvent('keydown', init));
  if (!types(init)) return;
  // The first letter opens the text and lands in it; the ones after it follow into the open field.
  run.letter = init.key;
  run.rest = '';
  while (keys[run.next] && types(keys[run.next].init)) { run.rest += keys[run.next].init.key; run.next += 1; }
  putRest(run);
}

function putRest(run) {
  const field = document.activeElement;
  if (!run.rest || !field?.matches('.oo-pdf-viewport textarea') || !field.value.endsWith(run.letter)) return;
  // The caret may still be at the start of a field that has just opened.
  field.setSelectionRange(field.value.length, field.value.length);
  document.execCommand('insertText', false, run.rest);
  run.rest = '';
}

/**
 * Before the editor's own key handlers are registered, so that a key that waits reaches none of them. `editor`: tool() is the chosen tool, choice() the
 * keys of what is chosen, keyOf(item) the key of one, choose(it) sets the choice.
 */
export function listenForKeysBehindPress(editor) {
  view = editor;
  const listeners = { keydown: onKeyDown, pointerdown: onPointerDown, pointermove: onPointerSeen, pointerup: onPointerUp, pointercancel: onPointerUp,
    lostpointercapture: onInterrupted, blur: onInterrupted, visibilitychange: onInterrupted, drop: onBroughtIn, paste: onBroughtIn };
  for (const [type, listener] of Object.entries(listeners)) window.addEventListener(type, listener, true);
  return () => { for (const [type, listener] of Object.entries(listeners)) window.removeEventListener(type, listener, true); };
}
