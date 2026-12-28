// Protokollzeile der Projektleiste (#267, Rückmeldung 27.11.2026: die Zahl der offenen Punkte am Projekt fehlt): was der Hauptblock gerade zeigt. Steht neben `[projekte] Zahl unter „Meine“` (graph/teamlog-state.ts,
// aus dem Zustand gerechnet): fehlt die Zahl nur hier, hat die Leiste nicht neu gezeichnet; zählt das offene Projekt
// einen anderen Bereich als die Liste („Meine“ gegen Unternehmen), zeigt der Reiter Aufgaben eine Zahl, die Zeile keine.
// Ohne Namen und IDs, nur bei Änderung.

import type { Project, State } from "../domain/types";
import { openCountOf, type Circle } from "../domain/selectors";
import { appLog } from "../platform/applog";

let last = "";

/** Zeile schreiben, wenn sie sich geändert hat; liefert sie zurück */
export function logDrawn(s: State, head: readonly Project[], circle: Circle, openScope: string | null): string {
  let counted = 0;
  for (const p of head) if (openCountOf(s, p.id, circle).total > 0) counted += 1;
  const list = circle === "personal" ? "mine" : circle === "company" ? "all" : "person";
  // i18n-ignore (Protokoll, nicht für Nutzer)
  const line = `gezeichnet: Liste ${list}, Bereich offenes Projekt ${openScope ?? "–"}, Hauptblock ${head.length}, mit Zahl ${counted}`;
  if (line !== last) appLog("info", "projektleiste", (last = line));
  return line;
}

/** nur Tests: gemerkte Zeile vergessen */
export const resetDrawnLog = () => void (last = "");
