// Langes Drücken (Handy-Etappe 1): ein Wert für die ganze App statt drei Eigenbauten (Dateien 480, Board 320,
// Kalender 350 ms). Vorbild iOS/Material: 450 ms ruhig halten (10 px Spiel), kurze Vibration, die Zeile hebt sich ab;
// das Menü öffnet erst nach dem Loslassen – so löst das Loslassen nie einen Eintrag aus (Geister-Tipp).
//
// `installLongPress()` macht aus jedem langen Druck mit dem Finger ein `contextmenu` am gedrückten Element. Damit
// funktionieren alle Kontextmenüs der App auch auf iOS (Safari/WKWebView melden langes Drücken nie als
// `contextmenu`), und Android verhält sich gleich (sein eigenes `contextmenu` während des Haltens wird geschluckt).
// Flächen mit eigener Langdruck-Bedienung (Ziehen im Board/Kalender, Auswahl in Dateien) tragen
// `data-own-longpress` und nutzen `LONG_PRESS_MS`; Eingabefelder behalten das System-Verhalten (Text markieren).
// Menüeinträge haben kein eigenes Menü: dort bleibt auch ein langer Druck ein Tippen (#395).

import { useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";

export const LONG_PRESS_MS = 450;
export const LONG_PRESS_SLOP = 10;

const EDITABLE = "input, textarea, select, [contenteditable='true'], [contenteditable='']";
const MENU_ITEM = "[role='menuitem'], [role='menuitemcheckbox'], [role='menuitemradio']";
/** Was beim Halten hervorgehoben wird: die Zeile bzw. das Element, das gedrückt wurde */
const LIFT = "[role='option'], [role='row'], [role='button'], [role='treeitem'], li, button, a, [data-clip-id], [tabindex]";

let installed = false;

/** Ersetzt langes Drücken mit dem Finger app-weit durch ein `contextmenu` nach dem Loslassen */
export function installLongPress(root: Document = document): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  // `at`: Zeit des Aufsetzens (Ereigniszeit). Entscheidet beim Loslassen mit, nicht nur der Timer: ist der Hauptfaden
  // belegt (Start), kommt das Loslassen vor dem überfälligen Timer an – sonst würde aus langem Drücken ein Tippen
  // (0.1.54 mobil-rest.spec.ts:397)
  let press: { x: number; y: number; at: number; target: Element; timer: ReturnType<typeof setTimeout>; fired: boolean; lifted: Element | null } | null = null;
  let synthetic = false;
  let swallowClickUntil = 0;
  /** Windows schickt sein eigenes `contextmenu` erst nach dem Loslassen (Abnahme 22.12.2026): bis dahin schlucken */
  let swallowMenuUntil = 0;

  const end = () => {
    if (!press) return;
    clearTimeout(press.timer);
    press.lifted?.removeAttribute("data-longpress");
    press = null;
  };

  root.addEventListener(
    "pointerdown",
    (e) => {
      end();
      // neuer Druck: sein Klick zählt, auch kurz nach einem langen
      swallowClickUntil = 0;
      swallowMenuUntil = 0;
      if (e.pointerType !== "touch" || !e.isPrimary) return;
      const target = e.target as Element | null;
      if (!target || target.closest(EDITABLE) || target.closest("[data-own-longpress]")) return;
      const p = { x: e.clientX, y: e.clientY, at: e.timeStamp, target, fired: false, lifted: null as Element | null, timer: 0 as unknown as ReturnType<typeof setTimeout> };
      press = p;
      // Menüeintrag: weder Vibration noch Abheben, es gibt nichts zu öffnen als den Eintrag selbst
      if (target.closest(MENU_ITEM)) return;
      p.timer = setTimeout(() => {
        p.fired = true;
        navigator.vibrate?.(10);
        p.lifted = target.closest(LIFT) ?? target;
        p.lifted.setAttribute("data-longpress", "");
      }, LONG_PRESS_MS);
    },
    { capture: true, passive: true },
  );
  root.addEventListener(
    "pointermove",
    (e) => {
      if (press && e.pointerType === "touch" && Math.hypot(e.clientX - press.x, e.clientY - press.y) > LONG_PRESS_SLOP) end();
    },
    { capture: true, passive: true },
  );
  root.addEventListener("pointercancel", end, { capture: true, passive: true });
  root.addEventListener(
    "pointerup",
    (e) => {
      const p = press;
      if (!p || e.pointerType !== "touch") return end();
      const fired = p.fired || e.timeStamp - p.at >= LONG_PRESS_MS;
      end();
      if (!fired) return;
      swallowMenuUntil = Date.now() + 600;
      if (p.target.closest(MENU_ITEM)) {
        // Der Klick kommt immer von hier und genau einmal: ob der Browser nach langem Halten selbst noch einen schickt,
        // hängt vom System ab. `detail` 1 = Zeiger (0 hieße Tastatur, MenuSub setzt dann den Fokus ins Untermenü)
        p.target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, clientX: p.x, clientY: p.y, detail: 1 }));
        swallowClickUntil = Date.now() + 600;
        return;
      }
      // Menü erst jetzt; der Klick, den das Loslassen gleich auslöst, gehört nicht zur Zeile
      swallowClickUntil = Date.now() + 600;
      synthetic = true;
      try {
        p.target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, composed: true, clientX: p.x, clientY: p.y, button: 2 }));
      } finally {
        synthetic = false;
      }
    },
    { capture: true },
  );
  root.addEventListener(
    "click",
    (e) => {
      if (Date.now() < swallowClickUntil) {
        swallowClickUntil = 0;
        e.preventDefault();
        e.stopPropagation();
      }
    },
    { capture: true },
  );
  // Eigenes Kontextmenü-Ereignis des Systems schlucken (Android während des Haltens, Windows kurz nach dem Loslassen) –
  // unseres kommt beim Loslassen
  root.addEventListener(
    "contextmenu",
    (e) => {
      if (synthetic || (!press && Date.now() >= swallowMenuUntil)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true },
  );
}

/**
 * Langes Drücken an einem Element mit eigener Bedeutung (z. B. Auswahl beginnen). Gibt Zeiger-Handler zurück;
 * `onLongPress` läuft nach LONG_PRESS_MS ruhigem Halten mit dem Finger, der folgende Klick wird geschluckt.
 * Das Element sollte `data-own-longpress` tragen, damit `installLongPress` dort kein Menü öffnet.
 */
export function useLongPress(onLongPress: (target: HTMLElement) => void) {
  const state = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number; at: number; el: HTMLElement; fired: boolean } | null>(null);
  const live = useRef(onLongPress);
  live.current = onLongPress;
  const cancel = () => {
    if (state.current) clearTimeout(state.current.timer);
  };
  // bewegt bzw. abgebrochen: kein langer Druck mehr – auch nicht beim Loslassen (wie installLongPress `end()`). Schon
  // ausgelöst: Zustand bleibt, damit der Klick des Loslassens weiter geschluckt wird
  const drop = () => {
    cancel();
    if (state.current && !state.current.fired) state.current = null;
  };
  const fire = (s: NonNullable<typeof state.current>) => {
    if (s.fired) return;
    s.fired = true;
    navigator.vibrate?.(10);
    live.current(s.el);
  };
  return {
    "data-own-longpress": "",
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      cancel();
      if (e.pointerType !== "touch") return (state.current = null);
      const el = e.currentTarget;
      const s = { x: e.clientX, y: e.clientY, at: e.timeStamp, el, fired: false, timer: 0 as unknown as ReturnType<typeof setTimeout> };
      s.timer = setTimeout(() => fire(s), LONG_PRESS_MS);
      state.current = s;
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const s = state.current;
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > LONG_PRESS_SLOP) drop();
    },
    // lang genug gehalten, der Timer kam aber nicht dran (belegter Hauptfaden): jetzt auslösen, wie installLongPress
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      const s = state.current;
      if (s && !s.fired && e.timeStamp - s.at >= LONG_PRESS_MS) fire(s);
      cancel();
    },
    onPointerCancel: drop,
    onClickCapture: (e: ReactMouseEvent) => {
      if (state.current?.fired) {
        state.current = null;
        e.preventDefault();
        e.stopPropagation();
      }
    },
    onContextMenu: (e: ReactMouseEvent) => {
      if (state.current) e.preventDefault();
    },
  };
}
