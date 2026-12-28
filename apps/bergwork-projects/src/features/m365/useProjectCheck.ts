// „Nichts da“ erst, wenn feststeht, dass es nichts gibt (Rückmeldung 24.11.2026: bei Florian stand „Kanal anlegen“, während
// Martin' Kanal nur noch nicht gelesen war). Solange Microsoft 365 noch nicht gelesen bzw. gezielt geprüft ist, zeigen
// die Projektreiter einen dezenten Ladezustand statt des Anlege-Knopfs. Die Prüfung selbst läuft über den Abgleich
// (graph/sync.ts `checkProject`) und steht dort in der gemeinsamen Aktivitäten-Stelle.

import { useEffect, useState } from "react";
import type { ID, State } from "../../domain/types";

/** Microsoft 365 verbunden, der erste Abgleich aber noch nicht fertig: Leeres heißt noch nichts */
export const firstReadPending = (s: State) => !!s.graph && !s.graph.lastSync;

/** Projekt in Microsoft 365 gezielt nachsehen (Kanal, Notizbuch aus projekt.json); true, solange das läuft */
export function useProjectCheck(projectId: ID | null): boolean {
  const [doneFor, setDoneFor] = useState<ID | null>(null);
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    void import("../../graph/boot")
      .then((m) => m.graphSync()?.checkProject(projectId))
      .catch(() => undefined)
      .finally(() => live && setDoneFor(projectId));
    return () => {
      live = false;
    };
  }, [projectId]);
  return !!projectId && doneFor !== projectId;
}
