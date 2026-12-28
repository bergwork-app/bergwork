// Mobil: großer Seitentitel (iOS „Large Title“) über der Werkzeugleiste. Beim Scrollen des Inhalts schrumpft er
// in den Navigationstitel der Kopfleiste (TitleBar zeigt dann Bereich + Kontext zweizeilig); ganz oben erscheint er
// wieder. Detailansichten (ausgewähltes Objekt) haben keinen großen Titel.

import { useEffect, useSyncExternalStore } from "react";
import { TAB_LABEL, useNav } from "../store/nav";

let collapsed = false;
/** Ansichten, die den Titel gerade eingeklappt halten (je Ansicht ein Halt, siehe holdLargeTitle) */
let holds = 0;
const listeners = new Set<() => void>();
const notify = () => {
  for (const l of listeners) l();
};
function set(next: boolean) {
  if (next === collapsed) return;
  collapsed = next;
  notify();
}

/**
 * Titel eingeklappt halten, solange eine Ansicht im Auswahlmodus ist (Dateien: Häkchen gesetzt). Sonst klappte er beim
 * Wechsel von einer auf zwei ausgewählte Dateien auf (Adresse: Datei → Ordner) und schob die Zeilen unter dem Finger
 * weg (#257). Jede Ansicht bekommt ihren eigenen Halt zurück (Zähler, kein globaler Schalter): zwei Ansichten mit
 * Auswahl, eine schließt – der Titel bleibt eingeklappt, bis auch die zweite loslässt. Doppeltes Loslassen zählt einmal.
 */
export function holdLargeTitle(): () => void {
  holds += 1;
  if (holds === 1) notify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    if (holds === 0) notify();
  };
}

/** true, solange mindestens eine Ansicht den Titel hält */
export const largeTitleHeld = () => holds > 0;

/** true, wenn der große Titel eingeklappt ist (gescrollt oder Detailansicht) */
export function useLargeTitleCollapsed(): boolean {
  const nav = useNav();
  const scrolled = useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => collapsed || holds > 0,
  );
  return scrolled || !!nav.item;
}

export function LargeTitle() {
  const nav = useNav();
  const isCollapsed = useLargeTitleCollapsed();

  // Neuer Bereich oder Kontext: Titel wieder groß
  useEffect(() => set(false), [nav.tab, nav.projectId, nav.scope]);

  // Senkrechtes Scrollen irgendwo im Inhalt (Ereignis in der Capture-Phase, da scroll nicht hochsteigt).
  // Waagerechtes Scrollen (Board-Spalten, Reiter) ändert scrollTop nicht und wird übergangen.
  useEffect(() => {
    const main = document.querySelector<HTMLElement>(".main");
    if (!main) return;
    const last = new WeakMap<Element, number>();
    const onScroll = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLElement) || el.closest(".peek-sheet-backdrop")) return;
      const y = el.scrollTop;
      if (last.get(el) === y) return;
      last.set(el, y);
      if (el.scrollHeight - el.clientHeight < 48) return;
      if (y > 24) set(true);
      else if (y <= 2) set(false);
    };
    main.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => main.removeEventListener("scroll", onScroll, { capture: true });
  }, []);

  return (
    // Tippen auf den Titel: wie auf die Kopfleiste, nach oben (meist schon oben – dann nichts)
    <div className={`large-title${isCollapsed ? " is-collapsed" : ""}`} aria-hidden={isCollapsed || undefined} onClick={() => void import("../ui/scrollJump").then((m) => m.scrollToTop(document.querySelector(".main")))}>
      <h1>{TAB_LABEL[nav.tab]}</h1>
    </div>
  );
}
