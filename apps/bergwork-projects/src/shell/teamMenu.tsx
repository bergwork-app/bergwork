// Personenauswahl neben „Meine | Alle“ (Rückmeldung 24.11.2026: die Personenwahl bestimmt, wodurch „Alle“ ersetzt wird,
// und führt auch wieder zu „Alle“ zurück): erster Eintrag „Alle“, dann die Mitarbeiter
// mit ihren offenen (und überfälligen) Aufgaben als Hinweis. Eine Wahl stellt das zweite Element um und schaltet es
// ein. Nachgeladen beim ersten Klick (Startpfad). Aufgaben je Person: Unternehmen › Aufgaben, Filter „Zugewiesen an“.

import type { ID, State } from "../domain/types";
import { teamWorkload } from "../domain/workload";
import { showListOf } from "../store/nav";
import { Avatar } from "../ui/primitives";
import { Building2 } from "../ui/icons";
import type { MenuEntry } from "../ui/menu";
import { t } from "../i18n";
import "../i18n/aufgaben-team";

/** Mitarbeiter außer mir („Meine“ ist schon das erste Element), nach Namen */
export const otherPeople = (s: State) => s.people.filter((p) => p.id !== s.me).sort((a, b) => a.name.localeCompare(b.name));

/** `current`: gewählte Person (null = alle) bei eingeschaltetem zweitem Element, sonst undefined; `after`: danach (Handy: Seitenleiste schließen) */
export function teamEntries(s: State, current: ID | null | undefined, after?: () => void): MenuEntry[] {
  const load = teamWorkload(s);
  const hint = (id: ID) => {
    const w = load.get(id);
    if (!w?.open) return "0";
    return w.overdue ? `${w.open} · ${t("team.overdueTasks", { count: w.overdue })}` : String(w.open);
  };
  const pick = (id: ID | null) => () => {
    showListOf(id);
    after?.();
  };
  return [
    { label: t("common.all"), icon: <Building2 size={16} />, checked: current === null ? true : undefined, onSelect: pick(null) },
    "divider",
    ...otherPeople(s).map((p): MenuEntry => ({ label: p.name, icon: <Avatar person={p} size={18} title={false} />, hint: hint(p.id), checked: current === p.id ? true : undefined, onSelect: pick(p.id) })),
  ];
}
