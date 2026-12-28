// Auslöser von Menüs und Popovern (WAI-ARIA Menu Button / Disclosure): Der Knopf, der ein Popup geöffnet hat, schließt
// es beim zweiten Klick wieder, trägt aria-expanded, und wer per Tastatur öffnet, landet im Popup. Gilt für alle
// `useMenu().openBelow` und `usePopover().open` – einzelne Knöpfe müssen dafür nichts mehr selbst tun.

let lastPress: { target: Element; time: number } | null = null;
/** Letzte Eingabe war eine Taste (Enter/Leertaste auf dem Knopf) – dann gilt das Öffnen als Tastatur-Öffnen */
let lastWasKey = false;
if (typeof document !== "undefined") {
  document.addEventListener(
    "pointerdown",
    (e) => {
      lastWasKey = false;
      if (e.target instanceof Element) lastPress = { target: e.target, time: performance.now() };
    },
    true,
  );
  document.addEventListener("keydown", () => (lastWasKey = true), true);
}

/**
 * Wohin die Tastatur zurück soll, wenn ein Popup sich schließt und dabei ein Fenster öffnet (Menüeintrag „Eigenschaften…“):
 * Das Fenster findet beim Öffnen nur noch <body> vor, weil der Menüeintrag schon weg ist.
 */
let focusReturn: { el: HTMLElement; time: number } | null = null;
export function noteFocusReturn(el: HTMLElement | null | undefined) {
  if (el) focusReturn = { el, time: performance.now() };
}
/** Fokus jetzt, sonst der eben geschlossene Auslöser (für Fenster, die nach dem Schließen dorthin zurückkehren) */
export function focusToRestore(): HTMLElement | null {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body) return active;
  if (focusReturn && performance.now() - focusReturn.time < 1000 && focusReturn.el.isConnected) return focusReturn.el;
  return null;
}

/** Ein Druck gehört zum laufenden Klick, solange er höchstens so alt ist (langsames Klicken eingeschlossen) */
const PRESS_WINDOW = 1500;
const BUTTON = "button, [role='button'], a[href], summary";

function recentPressIn(el: HTMLElement): Element | null {
  if (!lastPress || performance.now() - lastPress.time > PRESS_WINDOW) return null;
  return el.contains(lastPress.target) ? lastPress.target : null;
}

/**
 * Das bedienbare Element, das `el` (den Anker) ausgelöst hat: der gedrückte Knopf in ihm, per Tastatur der fokussierte
 * – sonst der Anker selbst. Zeilen, Felder u. ä. ohne Knopfrolle bleiben ohne aria-expanded.
 */
export function triggerOf(el: HTMLElement): { element: HTMLElement; keyboard: boolean } {
  const pressed = lastWasKey ? null : recentPressIn(el);
  if (pressed) {
    const button = pressed.closest<HTMLElement>(BUTTON);
    return { element: button && el.contains(button) ? button : el, keyboard: false };
  }
  const active = document.activeElement;
  if (active instanceof HTMLElement && el.contains(active)) return { element: active, keyboard: true };
  return { element: el, keyboard: true };
}

const isButton = (el: HTMLElement) => el.matches(BUTTON);

/**
 * Setzt aria-expanded (und, wenn nicht gesetzt, aria-haspopup) am Auslöser; die Rückgabe nimmt aria-expanded wieder
 * weg. React-verwaltete Werte stimmen damit überein. Die Library-Menüs lassen einen Druck auf
 * `[aria-haspopup][aria-expanded=true]` dem Knopf – dessen Klick schließt dann (Umschalten statt Neuöffnen).
 */
export function markExpanded(el: HTMLElement, popup: "menu" | "dialog" | "listbox"): () => void {
  if (!isButton(el)) return () => {};
  if (!el.hasAttribute("aria-haspopup")) el.setAttribute("aria-haspopup", popup);
  el.setAttribute("aria-expanded", "true");
  return () => {
    if (el.isConnected) el.setAttribute("aria-expanded", "false");
  };
}

/** Erstes bedienbares Element in einem Popup (Tastatur-Öffnen, APG) */
export function focusFirstIn(root: HTMLElement | null) {
  if (!root || root.contains(document.activeElement)) return;
  const first = root.querySelector<HTMLElement>(
    "[autofocus], [data-autofocus], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex='0']",
  );
  (first ?? root).focus({ preventScroll: true });
}
