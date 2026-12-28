// A press counts although its button was drawn anew under the pointer: the net for every control of the editor. The browser
// makes a click only when press and release meet the same element. Underline turned a line into a frame while Bold was held
// down in Properties: the new Bold stood where the old one had been, no click came and nothing said so (2026-12-24, 6 of 45
// presses on a slow machine). Properties now keep a row's fields until the press is over; where a control is replaced all
// the same, the release on its successor is the click. Never two clicks from one press, and none on a control that
// means something else: another name, another object, or another selection behind the same "Delete".
// A control that a landing change disabled between press and release is told to its panel (`oo-press-held`), which presses
// it once it is free (BW-UI-5). A press dragged to another button stays nothing, as everywhere.

export const PRESSABLE = 'button, input[type="checkbox"], [role="checkbox"], [role="radio"], [role="switch"]';

export const pressableName = control => control.getAttribute('aria-label') || control.getAttribute('title') ||
  control.textContent?.trim() || '';

// What the control acts on: its row's object, else what is selected on the page.
const objectOf = control => control.closest('[data-layer-key]')?.getAttribute('data-layer-key') ??
  [...control.ownerDocument.querySelectorAll('.oo-pdf-viewport .is-selected[data-selection-key]')].map(node => node.dataset.selectionKey).join(' ');

/** What a press on `target` holds on to, or null: no control there, or a disabled one (its panel remembers that press). */
export function pressOn(target) {
  const control = target?.closest?.(PRESSABLE);
  if (!control || control.disabled) return null;
  return { control, name: pressableName(control), tag: control.tagName, object: objectOf(control) };
}

/** The control whose click the browser leaves out when `press` is released on `target`, or null. */
export function lostClickOf(press, target) {
  const released = target?.closest?.(PRESSABLE);
  if (!press || !released) return null;
  if (released === press.control) return released.disabled ? released : null;
  if (press.control.isConnected || !press.name) return null;
  return released.tagName === press.tag && pressableName(released) === press.name && objectOf(released) === press.object
    ? released : null;
}

// A finger's own click comes a moment after its release.
const TOUCH_CLICK_MS = 350;

/** Listens on the window; returns the function that stops it. */
export function listenPressThroughRebuild(win) {
  let press = null;
  let lost = null;
  let given = null;
  const down = event => {
    given = null;
    press = event.button === 0 && event.isPrimary !== false ? pressOn(event.target) : null;
  };
  const cancel = () => { press = null; };
  const up = event => {
    if (!press) return;
    // A finger's release is told to the element it pressed, also when that is gone: what lies under it now counts.
    const under = win.document.elementFromPoint(event.clientX, event.clientY);
    const control = lostClickOf(press, under);
    press = null;
    if (!control) return;
    const mine = lost = { control };
    // The browser's own click, if it makes one after all, comes before this.
    win.setTimeout(() => {
      if (lost !== mine) return;
      lost = null;
      if (!control.isConnected) return;
      if (control.disabled) { control.dispatchEvent(new win.CustomEvent('oo-press-held', { bubbles: true })); return; }
      given = control;
      control.click();
    }, event.pointerType === 'touch' ? TOUCH_CLICK_MS : 0);
  };
  const click = event => {
    const control = event.target?.closest?.(PRESSABLE);
    if (lost && control === lost.control) lost = null;
    // The browser's click for a press that has had its click.
    if (event.isTrusted && given && control === given) {
      given = null;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  const events = { pointerdown: down, pointerup: up, pointercancel: cancel, click };
  for (const [type, run] of Object.entries(events)) win.addEventListener(type, run, true);
  return () => { for (const [type, run] of Object.entries(events)) win.removeEventListener(type, run, true); };
}
