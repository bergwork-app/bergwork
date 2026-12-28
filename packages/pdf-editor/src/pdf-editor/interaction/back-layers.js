// @ts-check
// The Back key (Android, the browser's Back, an app's WebView) closes what is open in the editor, one layer per
// press, before it leaves the page (mobile concept, group D). The browser gives no Back event of its own: a guard
// entry in the tab's history (`history.pushState`) is popped by Back, `popstate` tells the editor. Chrome skips an entry
// pushed without a user gesture ("history manipulation intervention"), so the guard is pushed only from a press or a
// key, and again after each Back on the next press.
//
// `installBackGuard({ active, closeTop, leaving })`:
//   active()   true while a document is open (no guard without one: Back leaves the empty editor at once);
//   closeTop() closes the topmost layer (a menu, the search, a panel, writing, the selection, a tool) and returns true,
//              or returns false when nothing is open;
//   leaving()  Back with nothing open: return true to stay (the editor asks first, e.g. about unsaved changes), false
//              to let the page go.
// `host`     an app that gets the Back key itself (`shell.back` in the host contract): `onPress(handler)` calls the
//              handler per press, which returns true when the editor used it, and `leave()` closes the app. No history then.
// Returns { dispose, rearm, leave }: rearm() pushes the guard again (call it from a click, e.g. "Keep editing");
// leave() goes back past the page (where the tab has an earlier entry; else the next Back leaves).

//
// Choosing another tool of the page (the site's menu, a link) changes the address's hash. That fires `popstate` as well,
// but nobody goes back (back-guard-asks-on-tool-change). Every entry therefore carries its position in the page: only a
// step to a lower position is Back.

const GUARD_KEY = 'fwPdfBackGuard';
const POSITION_KEY = 'fwPdfBackPosition';
// When the user answered the editor's own question, the browser's "Leave site?" must not ask again.
let leaveConfirmedAt = 0;
export function backLeaveConfirmed(now = Date.now()) { return now - leaveConfirmedAt < 5000; }

/** @param {{ active: () => boolean, closeTop: () => boolean, leaving: () => boolean, win?: Window,
 *   host?: null | { onPress: (handler: () => boolean) => () => void, leave: () => void } }} options */
export function installBackGuard({ active, closeTop, leaving, win = globalThis.window, host = null }) {
  if (host) {
    let pressing = false;
    const stop = host.onPress(() => {
      pressing = true;
      try { return active() && (closeTop() || leaving()); } finally { pressing = false; }
    });
    return {
      dispose: () => stop?.(),
      rearm() {},
      leave() {
        leaveConfirmedAt = Date.now();
        if (!pressing) host.leave(); // during a press the handler's false says it
      },
    };
  }
  const history = win.history;
  // Whether the entry the tab is on is our guard.
  let armed = Boolean(history.state?.[GUARD_KEY]);
  // The entry's position, counted from the one the page was opened with; kept over a reload.
  const positionOf = state => (Number.isInteger(state?.[POSITION_KEY]) ? state[POSITION_KEY] : null);
  let position = positionOf(history.state) ?? 0;
  const mark = () => {
    if (positionOf(history.state) === position) return;
    try { history.replaceState({ ...(history.state || {}), [POSITION_KEY]: position }, ''); } catch { /* as in arm() */ }
  };
  // An entry before the page: leave() can go back to it.
  const hadEarlierEntry = history.length - 1 > position;
  let leavingNow = false;
  const arm = () => {
    if (armed || leavingNow || !active()) return;
    try {
      mark();
      history.pushState({ ...(history.state || {}), [GUARD_KEY]: true, [POSITION_KEY]: position + 1 }, '');
      position += 1;
      armed = true;
    } catch { /* a sandboxed frame without history */ }
  };
  const onGesture = () => arm();
  const onPopState = event => {
    if (leavingNow) return;
    const to = positionOf(event.state);
    if (to === null) {
      // A new entry: the hash changed to another tool. The next press puts the guard on top of it.
      position += 1;
      armed = false;
      mark();
      return;
    }
    const wentBack = to < position;
    position = to;
    if (event.state?.[GUARD_KEY]) { armed = true; return; } // Forward onto the guard, or back to the tool before.
    if (!armed || !wentBack) return;
    armed = false;
    if (!active()) return;
    if (closeTop()) return;
    leaving();
  };
  win.addEventListener('pointerdown', onGesture, { capture: true, passive: true });
  win.addEventListener('keydown', onGesture, { capture: true, passive: true });
  win.addEventListener('popstate', onPopState);
  return {
    dispose() {
      win.removeEventListener('pointerdown', onGesture, { capture: true });
      win.removeEventListener('keydown', onGesture, { capture: true });
      win.removeEventListener('popstate', onPopState);
    },
    rearm: arm,
    leave() {
      leavingNow = true;
      leaveConfirmedAt = Date.now();
      // Past every entry of the page: the guard the press on the answer pushed again, the tools chosen since.
      if (hadEarlierEntry) history.go(-(position + 1));
      else {
        // Nothing to go back to: the next Back press leaves (the guard stays down).
        if (armed) history.back();
        leavingNow = false;
      }
      armed = false;
    },
  };
}
