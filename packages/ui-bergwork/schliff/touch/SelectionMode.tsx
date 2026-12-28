// Auswahlmodus (Handy-Etappe 2) – Gmail/Outlook/Dateien-App: langes Drücken (oder Tipp auf den Avatar) wählt eine
// Zeile und startet den Modus. Oben ersetzt ein Kopf die Kopfleiste der App („✕ 3 ausgewählt · Alle“), unten ersetzt
// eine Aktionsleiste die Reiterleiste (Symbol + Wort, höchstens fünf Plätze, der Rest unter „Mehr“). Zurück-Taste
// bzw. -Geste und ✕ beenden den Modus. Die Ansicht hält die Auswahl selbst; dieser Baustein zeigt nur Kopf und Leiste.

import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { useBackLayer } from "./backStack";
import "./touch.css";

export interface SelectionAction {
  label: string;
  icon: ReactNode;
  run: (anchor: HTMLElement) => void;
  disabled?: boolean;
  danger?: boolean;
}

export function SelectionMode(props: {
  /** z. B. „3 ausgewählt“ (Sprache der App) */
  title: string;
  /** „Alle“ bzw. „Keine“; fehlt, wenn es nichts umzuschalten gibt */
  toggleAll?: { label: string; run: () => void };
  /** Beschriftung von ✕ für Bildschirmleser („Auswahl beenden“) */
  closeLabel: string;
  onClose: () => void;
  actions: SelectionAction[];
}) {
  useBackLayer(true, props.onClose);
  return createPortal(
    <>
      <header className="bw-selmode-head" role="toolbar" aria-label={props.title}>
        <button type="button" className="bw-selmode-close" onClick={props.onClose} aria-label={props.closeLabel}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </svg>
        </button>
        <h2 className="bw-selmode-title bw-ellipsis" aria-live="polite">
          {props.title}
        </h2>
        {props.toggleAll && (
          <button type="button" className="bw-selmode-all" onClick={props.toggleAll.run}>
            {props.toggleAll.label}
          </button>
        )}
      </header>
      <nav className="bw-selmode-bar" aria-label={props.title}>
        {props.actions.slice(0, 5).map((a) => (
          <button key={a.label} type="button" className={`bw-selmode-act${a.danger ? " is-danger" : ""}`} disabled={a.disabled} onClick={(e) => a.run(e.currentTarget)}>
            {a.icon}
            <span className="bw-ellipsis">{a.label}</span>
          </button>
        ))}
      </nav>
    </>,
    document.body,
  );
}
