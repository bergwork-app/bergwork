// Aufgabe für jemanden, der nicht im Firmenteam ist (Planner-Pläne liegen dort): angelegt wird trotzdem, dazu die
// Voraussetzung „nicht im Firmenteam“ als gemeinsamer Hinweis (platform/hinweise.ts) mit demselben Schlüssel wie in
// der Aktivitätsanzeige (features/voraussetzungen/melden.ts) – nie zweimal. Wer das Team ändern darf, bekommt
// „Aufnehmen“, sonst Teams bzw. Firmenteam (wie bei „nicht im Firmenteam“ für sich selbst, features/tasks/gap.tsx).

import type { ID, State } from "../../domain/types";
import { outsideTeam } from "../../domain/task-pick";
import { canFixTeam, companyTeam, type Prereq } from "../../domain/voraussetzungen";
import { meldeLaut } from "../../platform/hinweis-melden";
import { runPrereq } from "../voraussetzungen/actions";
import { t } from "../../i18n";
import "../../i18n/aufgabe-anlegen";
import "../../i18n/voraussetzungen";
import { kurz } from "../../platform/applog";

export function meldeAusserhalb(s: State, taskId: ID, assigneeIds: ID[]): void {
  const team = companyTeam(s);
  const fixer = canFixTeam(s);
  for (const id of assigneeIds) {
    if (!outsideTeam(s, id)) continue;
    const p = s.people.find((x) => x.id === id);
    const aad = p?.graph?.id;
    if (!p || !aad) continue;
    const prereq: Prereq = { id: `memberMissing:${aad}`, kind: "memberMissing", activity: true, aad, personId: p.id, name: p.name, email: p.email, team: team.name, teamId: team.id };
    meldeLaut({
      // i18n-ignore-start (Schlüssel und Arten, keine Texte)
      key: `vor:${prereq.id}`,
      bereich: "aufgaben",
      wer: fixer ? "du" : "teambesitzer",
      schwere: "warnung",
      // i18n-ignore-end
      was: t("tp.outsideHint", { name: p.name }),
      protokoll: t("tp.outsideHint", { name: kurz(p.id) }),
      vonSelbst: true,
      refs: [taskId],
      aktionen: fixer ? [{ label: t("vor.add"), run: () => runPrereq(prereq) }] : [{ id: "teams" }, { id: "firmenteam" }],
    });
  }
}
