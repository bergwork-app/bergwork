// Projekt von Hand als erledigt (#141, Rückmeldung 23.11.2026: ein Projekt ohne erledigte Rechnungsaufgabe gilt zu
// Recht nicht als erledigt; von Hand abhaken soll aber möglich sein).
//
// Die automatischen Regeln bleiben (Unternehmen: hat Aufgaben, keine offen; persönlich: „Nichts offen“). Das Häkchen
// gilt fürs ganze Team und steht in `.bergwork/projekt-team.json` (`done`, wann und wer); es lässt sich zurücknehmen.
// Kommt danach Neues und Offenes dazu (Aufgabe, Mail), bleibt das Projekt erledigt und zeigt das dezent an – es öffnet
// sich nicht von selbst wieder. Nur laufende Zeit holt es in „Aktiv“ (wie bei der automatischen Regel: woran gerade
// gearbeitet wird, steht nie unter „Erledigt“). Gruppen und `newSinceDone`: domain/selectors.ts.

import type { ID, Project, ProjectDone, State } from "./types";

/** Von Hand erledigt (nicht zurückgenommen)? */
export const doneByHand = (p: Pick<Project, "manualDone"> | undefined): ProjectDone | undefined => (p?.manualDone?.on ? p.manualDone : undefined);

/** Häkchen setzen bzw. zurücknehmen (fürs Team; der Abgleich schreibt es in projekt-team.json) */
export function setProjectDone(s: State, projectId: ID, on: boolean, now = new Date()) {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p || !!doneByHand(p) === on) return;
  const me = s.people.find((x) => x.id === s.me);
  p.manualDone = { on, at: now.toISOString(), by: s.me, ...(me?.graph?.id ? { aad: me.graph.id } : {}), ...(me?.name ? { byName: me.name } : {}) };
}
