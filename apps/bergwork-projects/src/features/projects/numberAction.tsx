// „Nummer vergeben“ (Projektleiste, Projekttabelle, Projekteinstellungen): nächste freie Nummer nach Schema eintragen.
// Ordner, Outlook-Ordner, Kanal, OneNote heißen weiter wie bisher – angeglichen wird nur auf Wunsch (Umbenennen-Dialog).

import { Hash } from "../../ui/icons";
import type { ID, Project, State } from "../../domain/types";
import { getState, mutate, undoThis } from "../../store/store";
import { openDialog, toast } from "../../store/ui";
import { assignNumber, canAssignNumber } from "../../domain/numbering";
import { renamePlan } from "../../domain/naming";
import type { MenuEntry } from "../../ui/menu";
import { t as tr } from "../../i18n";

export function assignNumberAction(projectId: ID) {
  let number = "";
  mutate(tr("projectNumber.assign"), (d) => void (number = assignNumber(d, projectId)));
  if (!number) return;
  const differ = renamePlan(getState(), [projectId]).length > 0;
  toast(tr("projectNumber.assigned", { number }), differ ? { label: tr("projectNumber.alignNames"), run: () => openDialog({ type: "rename-objects", projectIds: [projectId] }) } : { label: tr("common.undo"), run: undoThis() });
}

/** Menüeintrag (nur für Projekte ohne Nummer, wenn das Schema eine vorsieht) */
export function numberEntry(s: State, p: Project): MenuEntry {
  if (!canAssignNumber(s, p.id)) return null;
  return { label: tr("projectNumber.assign"), icon: <Hash size={16} />, onSelect: () => assignNumberAction(p.id) };
}
