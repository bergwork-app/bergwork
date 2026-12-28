// Angedockte, per Trennlinie ziehbare Spalten. Breiten werden pro Ansicht gespeichert – gezeigt je Fenster bzw. Tab
// (ui/ansicht.ts): Ziehen in einem Fenster verschiebt den Teiler im anderen nicht, gemerkt wird der zuletzt gezogene.

import { useEffect, useRef, type ReactNode } from "react";
import { deviceBackend, useViewState } from "./ansicht";

export function usePaneSize(key: string, initial: number, min: number, max: number) {
  const bound = (v: number) => Math.max(min, Math.min(max, Number.isFinite(v) ? v : initial));
  const [saved, setSaved] = useViewState<number | null>(`pane:${key}`, null, deviceBackend);
  const size = saved === null ? initial : bound(Number(saved));
  return [size, (v: number) => setSaved(bound(v)), () => setSaved(initial)] as const;
}

/**
 * Vertikale Trennlinie. `side="start"`: die Spalte links davon wird breiter, wenn man nach rechts zieht;
 * `side="end"`: die Spalte rechts davon (z. B. Vorschau) wird breiter, wenn man nach links zieht.
 * Doppelklick setzt zurück, Pfeiltasten verschieben.
 */
export function Divider(props: { label: string; value: number; min: number; max: number; onChange: (v: number) => void; onReset?: () => void; side?: "start" | "end" }) {
  const drag = useRef<{ x: number; value: number } | null>(null);
  const sign = props.side === "end" ? -1 : 1;
  const bound = (v: number) => Math.max(props.min, Math.min(props.max, v));
  return (
    <div
      className="app-divider"
      role="separator"
      tabIndex={0}
      aria-label={props.label}
      aria-orientation="vertical"
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      aria-valuenow={Math.round(props.value)}
      data-tip={props.label}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        drag.current = { x: e.clientX, value: props.value };
        e.currentTarget.setPointerCapture(e.pointerId);
        document.body.classList.add("is-resizing");
      }}
      onPointerMove={(e) => {
        if (drag.current) props.onChange(bound(drag.current.value + sign * (e.clientX - drag.current.x)));
      }}
      onPointerUp={(e) => {
        drag.current = null;
        document.body.classList.remove("is-resizing");
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onPointerCancel={() => {
        drag.current = null;
        document.body.classList.remove("is-resizing");
      }}
      onDoubleClick={props.onReset}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 40 : 10;
        if (e.key === "ArrowLeft") props.onChange(bound(props.value - sign * step));
        else if (e.key === "ArrowRight") props.onChange(bound(props.value + sign * step));
        else if (e.key === "Home") props.onChange(props.min);
        else if (e.key === "End") props.onChange(props.max);
        else return;
        e.preventDefault();
      }}
    />
  );
}

/** Spalte mit fester (ziehbarer) Breite */
export function Pane({ width, children, className, label }: { width?: number; children: ReactNode; className?: string; label?: string }) {
  return (
    <section className={`app-pane${className ? ` ${className}` : ""}`} style={width !== undefined ? { width, flex: "none" } : undefined} aria-label={label}>
      {children}
    </section>
  );
}

/** Zeile aus Spalten (Pane, Divider, Pane …) */
export function Panes({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={`app-panes${className ? ` ${className}` : ""}`}>{children}</div>;
}
