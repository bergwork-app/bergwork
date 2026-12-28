// Größen der Hauptstrukturen im Speicher (#331): Im Büro wuchs der JS-Heap des Fensters je Abgleich um etwa 5 MB
// (250–300 MB je Stunde) bis zum Absturz bei 4,2 GB; im Node-Modell des Abgleichs wuchs nichts. Damit das nächste
// Protokoll zeigt, WELCHE Struktur wächst, meldet jedes Modul seine Merklisten hier an (Name → Anzahl), und nach einem
// übernommenen Abgleich steht höchstens einmal je Stunde eine Zeile `[speicher] Größen: …` im Protokoll.
// Nur Anzahlen, keine Inhalte. Klein und ohne Abhängigkeiten außer dem Protokoll.

import { appLog, heapMb } from "./applog";

const quellen = new Map<string, () => number>();

/** Merkliste anmelden (`zaehle` liefert ihre aktuelle Größe); liefert die Abmeldung */
export function meldeGroesse(name: string, zaehle: () => number): () => void {
  quellen.set(name, zaehle);
  return () => void (quellen.get(name) === zaehle && quellen.delete(name));
}

/** Alle angemeldeten Größen als `name n`, sortiert nach Name; eine scheiternde Quelle zeigt `?` */
export function groessen(): string {
  return [...quellen.keys()]
    .sort()
    .map((name) => {
      try {
        return `${name} ${quellen.get(name)!()}`;
      } catch {
        return `${name} ?`;
      }
    })
    .join(", ");
}

/** Abstand der Zeilen */
export const GROESSEN_MS = 60 * 60_000;
let zuletzt: number | null = null;

/** Nach einem Abgleich: höchstens einmal je `GROESSEN_MS` die Größen ins Protokoll (die erste Zeile gleich beim ersten) */
export function groessenProtokoll(now = Date.now(), extra: Record<string, number> = {}): boolean {
  if (zuletzt !== null && now - zuletzt < GROESSEN_MS) return false;
  zuletzt = now;
  const heap = heapMb();
  const mehr = Object.entries(extra).map(([k, v]) => `${k} ${v}`);
  const teile = [groessen(), ...mehr].filter(Boolean).join(", ");
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "speicher", `Größen${heap ? ` bei JS-Heap ${heap} MB` : ""}: ${teile}`);
  return true;
}

/** nur Tests */
export function groessenZuruecksetzen(): void {
  zuletzt = null;
}
