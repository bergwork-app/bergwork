// Zentrale Icon-Quelle der App. Alle Ansichten importieren Icons von hier (nicht direkt aus lucide-react),
// damit das Icon-Set an einer Stelle auf die Notion-Anmutung abgestimmt werden kann. Einzelne Namen können
// hier durch eigene Komponenten überschrieben werden (benannte Exporte haben Vorrang vor `export *`).
//
// Stil (Notion): dünnere Linien. lucide setzt `stroke-width="2"` als Attribut; base.css überschreibt das für
// alle Icons ohne eigene Strichstärke auf `--app-icon-stroke` (1.6). Wer bewusst `strokeWidth` setzt (Häkchen,
// Bucket-Symbole), behält seinen Wert.
export * from "lucide-react";

/** Strichstärke der App-Icons (für Stellen, die sie explizit brauchen, z. B. eigene SVGs). */
export const ICON_STROKE = 1.6;

// Play und Pause als eigene Emoji-Zeichen (ui/statusEmoji.tsx, Rückmeldung 21.12.2026); benannte Exporte schlagen `export *`.
export { PlayEmoji as Play, PauseEmoji as Pause } from "./statusEmoji";
