// Hinweis am Status-Editor, wenn ein Ablauf Lücken hat (`workflowGaps`): kein erledigter oder kein Startstatus.
// Bearbeiten sperrt das nie; Vorlage und Unternehmensablauf füllen die Lücken beim Anlegen eines Projekts, im Projekt
// selbst gilt das Verhalten ohne Erledigt-Spalte (Abhaken markiert nur). Rückmeldung 23.11.: beim Umbenennen einer
// neuen Vorlage sperrten zwei Meldungen (kein erledigter bzw. kein offener Status).

import type { StatusDef } from "../../domain/types";
import { canBeDefault, defaultWorkflow, workflowGaps } from "../../domain/status";
import type { StatusNotice } from "./StatusEditor";
import { t as tr } from "../../i18n";
import "../../i18n/ansichten";

/**
 * `new`: Vorlage, Unternehmensablauf – gilt für neue Projekte, Lücken werden dort gefüllt.
 * `project`: Status eines Projekts – gilt sofort.
 */
export function workflowNotice(rows: { key: string; def: StatusDef }[], scope: "new" | "project"): StatusNotice | undefined {
  const defs = rows.map((r) => r.def);
  const gaps = workflowGaps(defs);
  const builtIn = defaultWorkflow();
  const lines: string[] = [];
  const tags: StatusNotice["tags"] = {};
  if (scope === "project") {
    if (gaps.doneAt !== undefined || gaps.addDone) lines.push(tr("status.gapProjectDone"));
    if (gaps.addStart) lines.push(tr("status.gapProjectStart", { name: (defs.find(canBeDefault) ?? defs[0])?.name ?? "" }));
  } else {
    if (gaps.doneAt !== undefined) tags[rows[gaps.doneAt]!.key] = { label: tr("status.gapDoneTag"), tip: tr("status.gapDoneTip") };
    if (gaps.addDone) lines.push(tr("status.gapAddDone", { name: builtIn.find((x) => x.kind === "done")!.name }));
    if (gaps.addStart) lines.push(tr("status.gapAddStart", { name: builtIn.find((x) => x.isDefault)!.name }));
  }
  return lines.length || Object.keys(tags).length ? { lines, tags } : undefined;
}
