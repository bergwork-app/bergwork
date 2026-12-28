// Lange Listen (Mails, Aufgaben-Tabelle, Board-Spalten, Kontakte, Notizen, Projekte, Segmente): nur den sichtbaren
// Ausschnitt der scrollenden Fläche zeichnen, Platzhalter oben/unten halten die Gesamthöhe (Bildlaufleiste, Sprünge
// stimmen). Zeilenhöhe wird an den gezeichneten Zeilen gemessen (Durchschnitt, auch bei Gruppenköpfen oder Karten
// verschiedener Höhe). Kurze Listen bleiben unverändert (alle Zeilen im DOM). Wie FileList/TreeWindow, aber allgemein:
// `render(i)` baut nur sichtbare Zeilen (mit eigenem `key`); kein umhüllendes Element – die Zeilen bleiben direkte
// Kinder ihres Containers (Raster, Flex-Abstände, Ziehen per `:scope > …`).

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Ab so vielen Zeilen wird gefenstert */
export const WINDOW_FROM = 120;

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === "auto" || o === "scroll") return p;
  }
  return null;
}

/** Abstand des Elements vom Anfang des scrollenden Inhalts */
const offsetIn = (el: HTMLElement, scroller: HTMLElement) => el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;

export function Windowed(props: {
  count: number;
  /** Zeile `index` mit eigenem `key` */
  render: (index: number) => ReactNode;
  /** Zeilenhöhe bis zur ersten Messung (inkl. Abstand) */
  estimate?: number;
  overscan?: number;
  /** diese Zeile sichtbar halten (Tastaturauswahl, neue Karte) */
  reveal?: number;
  /** ab so vielen Zeilen fenstern (Standard WINDOW_FROM) */
  from?: number;
  /** Tabellenzeilen: Platzhalter als `<tr>` mit einer Zelle über so viele Spalten */
  tableColumns?: number;
  /**
   * Scrollende Fläche als Selektor (nächster Vorfahr), falls ein näherer Vorfahr nur waagerecht scrollt
   * (`overflow-x: auto` macht auch `overflow-y` zu `auto`)
   */
  scrollRoot?: string;
}) {
  const { count, render, overscan = 10 } = props;
  const on = count > (props.from ?? WINDOW_FROM);
  const top = useRef<HTMLElement>(null);
  const bottom = useRef<HTMLElement>(null);
  const [w, setW] = useState({ start: 0, end: 50, h: props.estimate ?? 32 });
  const h = useRef(w.h);
  h.current = w.h;
  /**
   * Nachmessungen seit dem letzten Scrollen/Ändern der Größe: Zeilen verschiedener Höhe (Karten) ändern mit dem
   * Ausschnitt den Durchschnitt und damit wieder den Ausschnitt – höchstens ein paar Runden, sonst schaukelt es sich auf
   * (React bricht dann mit „Maximum update depth“ ab)
   */
  const settle = useRef(0);

  useLayoutEffect(() => {
    const el = top.current;
    const scroller = el && ((props.scrollRoot ? el.closest<HTMLElement>(props.scrollRoot) : null) ?? scrollParent(el));
    if (!on || !el || !scroller) return;
    const update = (e?: Event | ResizeObserverEntry[]) => {
      if (e) settle.current = 0;
      const rh = h.current;
      const y = scroller.scrollTop - offsetIn(el, scroller);
      const start = Math.max(0, Math.min(count - 1, Math.floor(y / rh) - overscan));
      const end = Math.min(count, Math.max(start + 1, Math.ceil((y + scroller.clientHeight) / rh) + overscan));
      setW((o) => (o.start === start && o.end === end ? o : { ...o, start, end }));
    };
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [on, count, overscan, w.h]);

  // Zeilenhöhe an den gezeichneten Zeilen messen (Durchschnitt, Abstände eingerechnet)
  useLayoutEffect(() => {
    const a = top.current;
    const b = bottom.current;
    if (!on || !a || !b) return;
    const rendered = Math.min(count, w.end) - w.start;
    if (rendered < 3) return;
    const avg = (b.offsetTop - (a.offsetTop + a.offsetHeight)) / rendered;
    if (avg > 4 && Math.abs(avg - w.h) > 0.5 && settle.current < 3) {
      settle.current += 1;
      setW((o) => ({ ...o, h: avg }));
    }
  });

  // Auswahl per Tastatur oder neue Zeile außerhalb des Ausschnitts: dorthin scrollen
  useEffect(() => {
    const el = top.current;
    const scroller = el && ((props.scrollRoot ? el.closest<HTMLElement>(props.scrollRoot) : null) ?? scrollParent(el));
    const i = props.reveal ?? -1;
    if (!on || !el || !scroller || i < 0 || i >= count) return;
    const y = offsetIn(el, scroller) + i * h.current;
    if (y < scroller.scrollTop) scroller.scrollTop = y;
    else if (y + h.current > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = y + h.current - scroller.clientHeight;
  }, [props.reveal, on, count]);

  const rows: ReactNode[] = [];
  if (!on) {
    for (let i = 0; i < count; i += 1) rows.push(render(i));
    return <>{rows}</>;
  }
  const start = Math.min(w.start, Math.max(0, count - 1));
  const end = Math.min(count, Math.max(w.end, start + 1));
  for (let i = start; i < end; i += 1) rows.push(render(i));
  const spacer = (ref: React.RefObject<HTMLElement>, height: number) =>
    props.tableColumns ? (
      <tr ref={ref as React.RefObject<HTMLTableRowElement>} aria-hidden className="app-window-spacer">
        <td colSpan={props.tableColumns} style={{ height, padding: 0, border: 0 }} />
      </tr>
    ) : (
      <div ref={ref as React.RefObject<HTMLDivElement>} aria-hidden className="app-window-spacer" style={{ height }} />
    );
  return (
    <>
      {spacer(top, start * w.h)}
      {rows}
      {spacer(bottom, Math.max(0, count - end) * w.h)}
    </>
  );
}
