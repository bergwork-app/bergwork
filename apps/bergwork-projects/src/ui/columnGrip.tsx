// Spaltenbreite wie im Explorer: Griff am rechten Rand eines Spaltenkopfs ziehen, Doppelklick passt die Spalte an
// ihren Inhalt an. Ein Baustein für die Dateiliste und die Projekttabelle; die Breite merkt sich die Ansicht.

import type { MouseEvent as ReactMouseEvent } from "react";

let lastResize = 0;
/** Klick, der das Ende eines Ziehens am Spaltenrand ist, sortiert nicht */
export const resizedJustNow = (e: ReactMouseEvent) => Date.now() - lastResize < 250 || !!(e.target as HTMLElement).closest(".app-col-grip");

/** Breite, die der Inhalt dieser Zellen braucht (abgeschnittene Texte mit ihrer vollen Breite) */
export function contentWidth(cells: (Element | null | undefined)[]): number {
  let need = 60;
  const range = document.createRange();
  for (const cell of cells) {
    if (!(cell instanceof HTMLElement)) continue;
    const cs = getComputedStyle(cell);
    const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const kids = (Array.from(cell.children) as HTMLElement[]).filter((c) => !c.classList.contains("app-col-grip"));
    let inner = 0;
    for (const child of kids) inner += child.classList.contains("app-ellipsis") ? child.scrollWidth : child.getBoundingClientRect().width;
    if (!kids.length) {
      range.selectNodeContents(cell);
      inner = range.getBoundingClientRect().width;
    }
    const gap = parseFloat(cs.columnGap) || 0;
    need = Math.max(need, inner + pad + gap * Math.max(0, kids.length - 1) + 2);
  }
  return Math.ceil(need);
}

/** `measure`: Breite für „passend“ (Doppelklick), bekommt den Griff */
export function ColumnGrip({ onWidth, measure }: { onWidth: (px: number, grip: HTMLElement) => void; measure: (grip: HTMLElement) => number }) {
  return (
    <span
      className="app-col-grip"
      aria-hidden
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation();
        lastResize = Date.now();
        onWidth(measure(e.currentTarget as HTMLElement), e.currentTarget as HTMLElement);
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const grip = e.currentTarget as HTMLElement;
        const cell = grip.closest("th, [role=columnheader]") ?? grip.parentElement!;
        const start = e.clientX;
        const from = cell.getBoundingClientRect().width;
        grip.setPointerCapture(e.pointerId);
        document.body.classList.add("app-resizing");
        const move = (ev: PointerEvent) => onWidth(Math.max(60, Math.round(from + ev.clientX - start)), grip);
        const up = () => {
          lastResize = Date.now();
          document.body.classList.remove("app-resizing");
          grip.removeEventListener("pointermove", move);
          grip.removeEventListener("pointerup", up);
          grip.removeEventListener("pointercancel", up);
        };
        grip.addEventListener("pointermove", move);
        grip.addEventListener("pointerup", up);
        grip.addEventListener("pointercancel", up);
      }}
    />
  );
}
