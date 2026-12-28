// Eingabe beim Umbenennen überlebt einen Neuaufbau des Feldes (basics.spec.ts:103, seit 0.1.35 ~1/5 rot): Öffnet sich
// während der Eingabe der Vorschaubereich („3 Elemente ausgewählt“), wird die Liste schmal und zeichnet die Zeile in
// der zweizeiligen Darstellung neu – das Feld entstand neu mit dem alten Namen, Enter benannte alle markierten Dateien
// nach dem alten Namen „(1), (2) …“ um. Wie im Explorer gehört der getippte Text zum Umbenennen, nicht zum Feld:
// Entwurf je Versuch (Knoten + Versuch), samt Markierung; weg beim Bestätigen/Abbrechen.

export interface RenameDraft {
  value: string;
  start: number;
  end: number;
  /** wie oft das Feld für diesen Versuch entstand (> 1 = neu aufgebaut, fürs Protokoll) */
  mounts: number;
}

const drafts = new Map<string, RenameDraft>();
const MAX = 20;

/** Feld entsteht: vorhandenen Entwurf nehmen, sonst mit dem Namen und der Markierung beginnen */
export function openDraft(key: string, value: string, start: number, end: number): RenameDraft {
  let d = drafts.get(key);
  if (!d) {
    // abgebrochene Versuche ohne Abschluss (Ansicht gewechselt) nicht ansammeln
    if (drafts.size >= MAX) drafts.delete(drafts.keys().next().value!);
    d = { value, start, end, mounts: 0 };
    drafts.set(key, d);
  }
  d.mounts += 1;
  return d;
}

/** Tippen bzw. Markierung ändern */
export function updateDraft(key: string, value: string, start: number, end: number): void {
  const d = drafts.get(key);
  if (d) Object.assign(d, { value, start, end });
}

/** Bestätigt oder abgebrochen: Entwurf weg; liefert ihn (für das Protokoll) */
export function closeDraft(key: string): RenameDraft | undefined {
  const d = drafts.get(key);
  drafts.delete(key);
  return d;
}
