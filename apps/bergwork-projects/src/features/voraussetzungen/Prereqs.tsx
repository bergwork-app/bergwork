// Voraussetzungen an der Stelle, an der es klemmt (Projekt-Chat, Team-Übersicht der Einrichtung): dieselbe Zeile wie in
// der Aktivitätsanzeige (gemeinsamer Hinweis-Typ, ui/Hinweis.tsx), mit genau einem Knopf. Verschwindet von selbst,
// sobald die Voraussetzung erfüllt ist (domain/voraussetzungen.ts).

import type { Prereq } from "../../domain/voraussetzungen";
import type { Hinweis } from "../../platform/hinweise";
import { HinweisZeile } from "../../ui/Hinweis";
import { prereqHinweis } from "./texte";
import "./voraussetzungen.css";

/** Hinweis zur Anzeige (nicht gemeldet: die Aktivitätsanzeige meldet nur, was gerade klemmt; features/voraussetzungen/melden.ts) */
// i18n-ignore (Kennung)
export const prereqAlsHinweis = (p: Prereq): Hinweis => ({ ...prereqHinweis(p), id: `vor-${p.id}`, seit: 0, at: 0, anzahl: 1 });

/** Liste; leer = nichts */
export function PrereqList({ list }: { list: Prereq[] }) {
  if (!list.length) return null;
  return (
    <ul className="vor-list">
      {list.map((p) => (
        <li key={p.id}>
          <HinweisZeile h={prereqAlsHinweis(p)} />
        </li>
      ))}
    </ul>
  );
}
