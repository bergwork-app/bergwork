// Protokollzeile beim Öffnen eines gespeicherten Entwurfs (#266): Bis 27.11.2026 baute die klassische Ansicht den Editor
// aus dem Text neu – Bilder, Bildgrößen, Links und Formatierung fehlten, ohne dass das Protokoll etwas zeigte. Die Zeile
// vergleicht das gespeicherte HTML mit dem, was der Editor bekommt, und warnt bei Verlust. Nur Zahlen, keine Namen,
// Betreffe oder Inhalte.

/** Bilder im HTML */
const images = (html: string) => (html.match(/<img\b/gi) ?? []).length;
/** Formatierung, die beim Neuaufbau aus Text verloren ginge: Fett/Kursiv/Unterstrichen, Links, Schrift, Stile, Listen, Tabellen */
const FORMAT = /<(b|strong|i|em|u|a|font|ul|ol|table)\b|<\w+\b[^>]*\sstyle=/gi;
const formats = (html: string) => (html.match(FORMAT) ?? []).length;
const kb = (text: string) => `${Math.round(text.length / 102.4) / 10} kB`;

export interface DraftOpenLine {
  level: "info" | "warn";
  text: string;
}

/**
 * `stored`: der Entwurf, wie er gespeichert ist; `editor`: HTML, mit dem der Editor startet (bzw. Text bei
 * Vorlagen-Entwürfen ohne Editor).
 */
export function draftOpenLine(stored: { html?: string; body: string }, editor: string): DraftOpenLine {
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (stored.html === undefined) return { level: "info", text: `Entwurf geöffnet: Text ${kb(stored.body)} → Editor ${kb(editor)}` };
  const [a, b] = [images(stored.html), images(editor)];
  const [fa, fb] = [formats(stored.html), formats(editor)];
  const kept = fb >= fa;
  const lost = b < a || !kept || (stored.html.trim() !== "" && editor.trim() === "");
  // i18n-ignore (Protokoll, nicht für Nutzer)
  const text = `Entwurf geöffnet${lost ? " mit Verlust" : ""}: html ${kb(stored.html)} → Editor ${kb(editor)}, Bilder ${a}→${b}, Formatierung erhalten ${kept ? "ja" : "nein"}`;
  return { level: lost ? "warn" : "info", text };
}
