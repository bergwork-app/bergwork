// Beschriftung „ins Projekt verschieben“ (Projektleiste): leicht, ohne die Ablageziele (features/dnd/targets.tsx)
// mitzuziehen – die Projektleiste liegt im Startpfad, die Ziele nicht (#253, scripts/bundle-budget.mjs).

import type { MovableKind } from "../../domain/dnd";
import type { DragItem, DragPayload } from "../../ui/dnd";
import { t as tr } from "../../i18n";

export const MOVABLE: Partial<Record<DragItem["kind"], MovableKind>> = { task: "task", event: "event", contact: "contact", note: "note" };

export function projectMoveLabel(p: DragPayload): string | null {
  // Outlook-Ordner aus der Mail-Ordnerleiste: Ordner (alle Mails darin + künftige) dem Projekt zuordnen
  if (p.kind === "mailFolder") return tr("mailview.dropFolderOnProject");
  const k = MOVABLE[p.kind];
  if (!k) return null;
  return k === "contact" ? tr("dnd.assignToProject") : tr("dnd.moveToThisProject");
}
