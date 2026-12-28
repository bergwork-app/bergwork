// Ladeanzeige an Ort und Stelle – App-Regel (Rückmeldung 24.11.2026: das Anzeigen dauerte Sekunden, währenddessen soll
// ein Ladezeichen stehen): Wo Inhalt nach einer Aktion ausbleibt, steht nie
// eine leere Fläche, sondern dezent ein kleiner Kreisel oder Platzhalter-Zeilen. Sichtbar erst nach 300 ms (reines
// CSS, `animation-delay`): was schneller kommt, flackert nicht. Ohne Text; „Wird geladen …“ nur als Tooltip und für
// Screenreader. Was die App im Hintergrund tut, zeigt die Aktivitäten-Anzeige oben, nicht dieser Baustein.

import type { CSSProperties, ReactNode } from "react";
import { t } from "../i18n";
import { useLaden } from "../store/laden";

export const LOADING_DELAY_MS = 300;

/**
 * Kurzer Leer-Text in einer Zeile („Keine Zeiten in diesem Zeitraum“): solange die Bereiche ihren Stand lesen
 * (store/laden.ts), Platzhalterzeilen statt des Textes (#291)
 */
export function LeerText(props: { children: ReactNode; className?: string; lines?: number }) {
  const busy = useLaden();
  if (busy) return <Loading kind="lines" lines={props.lines ?? 2} />;
  return <span className={props.className}>{props.children}</span>;
}

/** Breiten der Platzhalter-Zeilen (wie Text: lang, lang, kürzer …) */
const WIDTHS = [92, 100, 84, 96, 62, 88, 74];

export function Loading(props: {
  /** spinner: kleiner Kreisel (Standard) · lines: Platzhalter-Zeilen wie Text · block: Fläche mit Kreisel (Vorschau) */
  kind?: "spinner" | "lines" | "block";
  /** Anzahl Zeilen bei `lines` */
  lines?: number;
  /** füllt die Fläche und mittet (ganze Ansicht oder Liste) */
  fill?: boolean;
  /** im Textfluss (neben einer Beschriftung, in der Ecke eines Inhalts) */
  inline?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const kind = props.kind ?? "spinner";
  const label = t("common.loading");
  const cls = `app-loading is-${kind}${props.fill ? " is-fill" : ""}${props.inline ? " is-inline" : ""}${props.className ? ` ${props.className}` : ""}`;
  return (
    <span className={cls} role="status" aria-busy="true" aria-label={label} data-tip={label} style={props.style}>
      {kind === "lines" ? (
        Array.from({ length: props.lines ?? 3 }, (_, i) => <span key={i} className="app-loading-line" style={{ width: `${WIDTHS[i % WIDTHS.length]}%` }} />)
      ) : (
        <span className="app-btn-spin app-loading-spin" aria-hidden />
      )}
    </span>
  );
}
