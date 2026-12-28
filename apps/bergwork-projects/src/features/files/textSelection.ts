// Text aus der Vorschau kopieren (#176, Rückmeldung 25.11.2026: aus der Dateivorschau lässt sich kein Text kopieren). Wie im Vorschaufenster des Explorers: ist dort Text markiert, kopiert Strg C den Text, nicht die
// gewählten Dateien; ein Doppelklick markiert ein Wort, statt die Vollansicht zu öffnen.

/** Ist außerhalb der Dateiliste Text markiert? (Vorschau, Eigenschaften, Vollansicht) */
export function textSelected(doc: Document = document): boolean {
  const sel = doc.getSelection();
  // nicht `isCollapsed`: Markierung im Shadow-Root gilt dem Dokument als zusammengefallen (#286)
  if (!sel || !sel.rangeCount || !sel.toString().trim()) return false;
  const node = sel.anchorNode;
  const el = node && node.nodeType === 1 ? (node as Element) : node?.parentElement;
  return !!el && !el.closest('[role="grid"]');
}

/**
 * Tastenkürzel der Dateiliste, die dem markierten Text gehören: Strg C/Strg X bei markiertem Text, Strg A/Strg C im
 * Vorschaubereich selbst (Fokus dort). Die Liste mit dem Fokus behält ihre Kürzel.
 */
export function keyBelongsToText(e: { key: string; ctrlKey: boolean; metaKey: boolean; target: EventTarget | null }, doc: Document = document): boolean {
  if (!(e.ctrlKey || e.metaKey)) return false;
  const key = e.key.toLowerCase();
  const target = e.target as Element | null;
  if (target?.closest?.('[role="grid"]')) return false;
  if (key === "a") return !!target?.closest?.(".fx-peek-content, .pv-text, .pv-md, .fx-csv");
  return (key === "c" || key === "x") && textSelected(doc);
}
