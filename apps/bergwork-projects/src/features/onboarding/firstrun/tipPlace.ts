// Platz eines Kontext-Tipps (features/onboarding/firstrun/Layer.tsx): rein, damit die Regel ohne Oberfläche prüfbar ist.
//
// Regel (Rückmeldung 27.11.2026, #255): Kein Tipp verdeckt je ein bedienbares Element seiner Ansicht (Knopf, Link,
// Eingabe, Reiter …) – nicht nur die obere Leiste (0.1.43: Tipp „Befehlspalette“ über „Aktivitäten“). Anlass: der Tipp
// „Einzusortieren“ an der Bereichszeile der Seitenleiste stand rechts daneben über „Kalenderliste einblenden“. Passt
// kein Platz, wartet der Tipp (null), statt zu verdecken.

export type Side = "below" | "right" | "above";

/**
 * Bedienbare Elemente, die ein Tipp nie verdecken darf: alles Fokussierbare und jede Bedien-Rolle (Textfeld zum
 * Bearbeiten `role=textbox`, Trenner zum Ziehen `role=separator`, Termin-Blöcke `role=button` …).
 */
export const CONTROL_SELECTOR = "button, a[href], input, select, textarea, summary, [contenteditable='true'], [role='button'], [role='link'], [role='tab'], [role='textbox'], [role='searchbox'], [role='combobox'], [role='spinbutton'], [role='slider'], [role='separator'], [role='checkbox'], [role='radio'], [role='switch'], [role='menuitem'], [role='menuitemcheckbox'], [role='menuitemradio'], [role='option'], [role='treeitem'], [role='row'], [role='gridcell'], [role='listitem'][tabindex], [tabindex]:not([tabindex='-1'])";

/**
 * Ausgenommen: reine Listen- bzw. Scrollflächen, die nur für die Tastatur fokussierbar sind (`tabindex="0"`) und deren
 * Einträge einzeln zählen – die Dateiliste als Ganzes (`.fx-body`) und Behälter mit Listen-Rolle (Kontaktliste,
 * Zielordner-Liste …). Als Ganzes gezählt sperrten sie ganze Spalten, obwohl dort nichts zu bedienen ist.
 */
export const SURFACE_SELECTOR = ".fx-body, [role='listbox'], [role='grid'], [role='treegrid'], [role='tree'], [role='list']";

export interface TipSpot {
  left: number;
  top: number;
  side: Side;
  /**
   * Versatz des Pfeils auf der Karte (px): von oben bei „rechts“, von links bei „darunter/darüber“ – zeigt auf den
   * Anker. null: die Karte steht abseits (nah am Anker war kein Platz), ohne Pfeil; der Anker wird hervorgehoben
   */
  arrow: number | null;
}

type Rect = { left: number; top: number; right: number; bottom: number };
const overlaps = (a: Rect, b: Rect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** Abstand zum Fensterrand und Schrittweite beim Ausweichen entlang des Ankers */
const EDGE = 8;
const STEP = 8;
/** Raster, wenn die Karte irgendwo im Fenster einen Platz sucht */
const GRID = 16;
/** der Pfeil bleibt so weit vom Kartenrand weg (Rundung) */
const ARROW_PAD = 14;
const ARROW = 10;

/** Positionen in `[lo, hi]`, zuerst die Wunschposition, dann abwechselnd immer weiter davon weg */
function around(ideal: number, lo: number, hi: number): number[] {
  if (hi < lo) return [];
  const start = Math.max(lo, Math.min(hi, ideal));
  const out = [start];
  for (let d = STEP; start - d >= lo || start + d <= hi; d += STEP) {
    if (start + d <= hi) out.push(start + d);
    if (start - d >= lo) out.push(start - d);
  }
  return out;
}

/**
 * Platz für einen Tipp: rechts neben dem Anker (Projektleiste, nur im linken Drittel), sonst darunter bzw. darüber.
 * Erst nah: auf jeder Seite darf die Karte am Anker entlang ausweichen, solange ihr Pfeil noch auf den Anker zeigt.
 * Dann abseits: dieselben Seiten, weiter entlang bis zum Fensterrand, ohne Pfeil (der Anker wird hervorgehoben) –
 * sonst stünde z. B. der Tipp an der Bereichszeile der Seitenleiste nie (rechts Reiter und Werkzeugleiste, darunter
 * die Knöpfe der Seitenleiste), zuletzt irgendwo im Fenster nächst dem Anker. Genommen wird jeweils die Stelle nächst
 * der Wunschposition, die ganz im Fenster liegt und kein bedienbares Element (`controls`) berührt. Gibt es keine: null
 * (der Tipp wartet).
 */
export function tipPlace(rect: Pick<DOMRect, "left" | "right" | "top" | "bottom" | "width" | "height">, box: { w: number; h: number }, view: { w: number; h: number }, controls: Rect[]): TipSpot | null {
  const free = (left: number, top: number) => !controls.some((r) => overlaps({ left, top, right: left + box.w, bottom: top + box.h }, r));
  const midY = rect.top + rect.height / 2;
  const midX = rect.left + rect.width / 2;
  const rightOk = rect.left < view.w / 3 && rect.right + 12 + box.w + EDGE <= view.w;
  const rightLeft = rect.right + 12;
  const sides = [
    ["below", rect.bottom + 10],
    ["above", rect.top - box.h - 10],
  ] as const;
  const inView = (top: number) => top >= EDGE && top + box.h <= view.h - EDGE;
  // nah: der Pfeil zeigt auf den Anker
  if (rightOk) {
    const lo = Math.max(EDGE, midY - box.h + ARROW_PAD + ARROW / 2);
    const hi = Math.min(view.h - box.h - EDGE, midY - ARROW_PAD - ARROW / 2);
    for (const top of around(midY - 24, lo, hi)) if (free(rightLeft, top)) return { left: rightLeft, top, side: "right", arrow: midY - top - ARROW / 2 };
  }
  for (const [side, top] of sides) {
    if (!inView(top)) continue;
    const lo = Math.max(EDGE, midX - box.w + ARROW_PAD + ARROW / 2);
    const hi = Math.min(view.w - box.w - EDGE, midX - ARROW_PAD - ARROW / 2);
    for (const left of around(midX - box.w / 2, lo, hi)) if (free(left, top)) return { left, top, side, arrow: midX - left - ARROW / 2 };
  }
  // abseits: weiter entlang bis zum Fensterrand, ohne Pfeil
  if (rightOk) for (const top of around(midY - 24, EDGE, view.h - box.h - EDGE)) if (free(rightLeft, top)) return { left: rightLeft, top, side: "right", arrow: null };
  for (const [side, top] of sides) {
    if (!inView(top)) continue;
    for (const left of around(midX - box.w / 2, EDGE, view.w - box.w - EDGE)) if (free(left, top)) return { left, top, side, arrow: null };
  }
  // irgendwo im Fenster: die freie Stelle, die dem Anker am nächsten liegt (sonst stünde z. B. auf der Mail-Ansicht nie
  // ein Tipp – rechts der Seitenleiste die Liste, darunter die Knöpfe der Leiste)
  const spots: { left: number; top: number; d: number }[] = [];
  const ax = rightOk ? rightLeft : midX - box.w / 2;
  const ay = midY - 24;
  for (let top = EDGE; top <= view.h - box.h - EDGE; top += GRID)
    for (let left = EDGE; left <= view.w - box.w - EDGE; left += GRID) spots.push({ left, top, d: Math.hypot(left - ax, top - ay) });
  spots.sort((a, b) => a.d - b.d);
  const hit = spots.find((p) => free(p.left, p.top));
  return hit ? { left: hit.left, top: hit.top, side: "right", arrow: null } : null;
}
