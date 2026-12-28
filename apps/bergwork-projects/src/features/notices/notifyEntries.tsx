// „Benachrichtigen“ als Menüeinträge (#245, Rückmeldung 27.11.2026: jetzt müsste sich die Kollegin oder der Kollege
// benachrichtigen lassen) – dieselbe Liste wie der Knopf (NotifyButton): Projektteam oben, die übrigen darunter, Auswahl = Klick.
// Im Kontextmenü der Aufgabenkarte, der Mail-Zeile und des Termins als Untermenü; ohne Projekt gesperrt mit Grund.

import { BellPlus } from "../../ui/icons";
import { Avatar } from "../../ui/primitives";
import type { MenuEntry } from "../../ui/menu";
import { noticeTarget, notifyCandidates } from "../../domain/notice-ref";
import type { ID, Notice, Person, State } from "../../domain/types";
import { t } from "../../i18n";
import "../../i18n/benachrichtigen";

/** Kollegen zum Benachrichtigen (leer, wenn das Objekt in keinem Projekt liegt) */
export function notifyEntries(s: State, kind: Notice["kind"], id: ID): MenuEntry[] {
  const target = noticeTarget(s, kind, id);
  if (!target) return [];
  const { team, others } = notifyCandidates(s, target.projectId);
  const entry = (p: Person): MenuEntry => ({ label: p.name, icon: <Avatar person={p} size={18} title={false} />, onSelect: () => void import("./live").then((m) => m.notify(kind, id, p.id)) });
  const list: MenuEntry[] = team.length ? team.map(entry) : others.map(entry);
  if (team.length && others.length) list.push("divider", { label: t("notices.others"), items: others.map(entry) });
  if (!list.length) list.push({ label: t("notices.nobody"), disabled: true });
  return list;
}

/** Untermenü „Benachrichtigen ›“ für Kontextmenüs; ohne Projekt gesperrt, der Grund als Tooltip (wie am Knopf) */
export function notifyMenuEntry(s: State, kind: Notice["kind"], id: ID): MenuEntry {
  const items = notifyEntries(s, kind, id);
  return { label: t("notices.notify"), icon: <BellPlus size={16} />, items, disabled: !noticeTarget(s, kind, id), disabledReason: t("notices.needsProject") };
}
