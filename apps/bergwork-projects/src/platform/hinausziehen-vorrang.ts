// Mails aus der App hinausziehen (#323, Windows-Abnahme 0.1.73): Windows bekommt das Ziehen erst, wenn die Originale
// als .eml bereitliegen – das muss geschehen, solange die Maus gedrückt ist. Ein Abgleich, der genau dann von selbst
// beginnt (Takt, Puls, „wieder sichtbar“ nach dem Fensterwechsel zum Explorer, nach der Nachlese), teilt sich mit dem
// Vorbereiten Leitung, Outlook-Ampel und den einen JS-Thread; im Feld dauerte das Vorbereiten dann länger als das
// Ziehen. Solange gezogen wird, wartet ein solcher Abgleich (graph/sync.ts `syncBald`); was jemand ausdrücklich
// anstößt, nicht.

/** länger hält kein Ziehen einen Abgleich auf (hängende Bridge, vergessenes Ende) */
export const ZIEHEN_HOECHSTENS_MS = 120_000;

let offen = 0;
const danach = new Set<() => void>();

/** Ziehen beginnt (Zugschwelle überschritten); liefert das Ende (mehrfacher Aufruf harmlos) */
export function ziehenBeginnt(): () => void {
  offen += 1;
  let aktiv = true;
  const ende = () => {
    if (!aktiv) return;
    aktiv = false;
    clearTimeout(notbremse);
    offen -= 1;
    if (offen > 0) return;
    const wartende = [...danach];
    danach.clear();
    for (const fn of wartende) fn();
  };
  const notbremse = setTimeout(ende, ZIEHEN_HOECHSTENS_MS);
  return ende;
}

/** wird gerade aus der App hinausgezogen (vorbereitet oder an Windows übergeben) */
export function ziehenLaeuft(): boolean {
  return offen > 0;
}

/** nach dem Ziehen ausführen (sofort, wenn keins läuft) */
export function nachDemZiehen(fn: () => void): void {
  if (!offen) return fn();
  danach.add(fn);
}
