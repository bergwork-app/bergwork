// Kopfleiste im Detail (Handy-Etappe 1), iOS „Navigation Bar“: links „‹ <Liste>“ in Akzentfarbe, Mitte optional ein
// Titel, rechts höchstens drei Symbole. Liegt unter dem sicheren Bereich (Notch). Ersetzt am Handy im Detail die
// Kopfleiste der App (kein ☰, kein Kontext) – der Weg zurück ist eine Ebene, nicht die Navigation.

import type { ReactNode } from "react";

export function NavBar(props: {
  /** Name der Ebene darunter („Mail“, „Chat“ …) */
  backLabel: string;
  /** Bildschirmleser: „Zurück zu Mail“ in der Sprache der App */
  backAria: string;
  onBack: () => void;
  title?: ReactNode;
  actions?: ReactNode;
  /** `is-floating`: schwebt oben über einer Ebene (Center Peek), statt in der Hülle zu liegen */
  className?: string;
}) {
  return (
    <header className={`bw-navbar${props.className ? ` ${props.className}` : ""}`}>
      <button type="button" className="bw-navbar-back" onClick={props.onBack} aria-label={props.backAria}>
        {/* Lucide „chevron-left“ inline: die NavBar liegt im Startpfad, ein geteiltes Symbol wäre eine eigene Datei */}
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="m15 18-6-6 6-6" />
        </svg>
        <span className="bw-ellipsis">{props.backLabel}</span>
      </button>
      {props.title ? <h1 className="bw-navbar-title bw-ellipsis">{props.title}</h1> : <span className="bw-navbar-title" />}
      <span className="bw-navbar-actions">{props.actions}</span>
    </header>
  );
}
