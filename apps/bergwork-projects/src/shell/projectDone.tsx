// Projekt von Hand als erledigt (#141, domain/project-done.ts): Eintrag im Projektmenü (Projektleiste, Handy-Schublade,
// Projekttabelle, Projekteigenschaften) und der Hinweis, wer es wann angehakt hat und was seitdem neu ist (Tooltip).

import { CircleCheckBig, CircleDashed } from "../ui/icons";
import type { Project, State } from "../domain/types";
import { mutate } from "../store/store";
import { toast } from "../store/ui";
import type { MenuEntry } from "../ui/menu";
import { newSinceDone } from "../domain/selectors";
import { findPerson } from "../domain/person-ref";
import { fmtDate } from "../domain/dates";
import { t } from "../i18n";

/** Häkchen setzen bzw. zurücknehmen. Rückgängig ist ein neues Umschalten (der spätere Zeitpunkt gilt im Team). */
// Schreiben erst beim Klick nachgeladen (nicht im Startpfad der Projektleiste, scripts/bundle-budget.mjs)
export function toggleProjectDone(p: Project, on: boolean) {
  void import("../domain/project-done").then(({ setProjectDone }) => {
    mutate(on ? t("projectDone.marked", { name: p.name }) : t("projectDone.unmarked", { name: p.name }), (d) => setProjectDone(d, p.id, on), { undoable: false });
    toast(on ? t("projectDone.marked", { name: p.name }) : t("projectDone.unmarked", { name: p.name }), { label: t("common.undo"), run: () => mutate(t("common.undo"), (d) => setProjectDone(d, p.id, !on), { undoable: false }) });
  });
}

const doneByHand = (p: Project) => (p.manualDone?.on ? p.manualDone : undefined);

/** Menüeintrag „Als erledigt markieren“ / „Nicht mehr erledigt“ (nicht für archivierte Projekte) */
export function doneEntry(p: Project): MenuEntry | null {
  if (p.archived) return null;
  const on = !!doneByHand(p);
  return on
    ? { label: t("projectDone.unmark"), icon: <CircleDashed size={16} />, onSelect: () => toggleProjectDone(p, false) }
    : { label: t("projectDone.mark"), icon: <CircleCheckBig size={16} />, onSelect: () => toggleProjectDone(p, true) };
}

/** Tooltip-Zeilen: wer hat wann angehakt, wie viel ist seitdem neu und offen; leer = nicht von Hand erledigt */
export function doneTip(s: State, p: Project): string[] {
  const done = doneByHand(p);
  if (!done) return [];
  const name = findPerson(s, { id: done.by, aad: done.aad })?.name ?? done.byName ?? "—";
  const n = newSinceDone(s, p);
  return [t("projectDone.byHand", { name, date: fmtDate(done.at, { year: true }) }), ...(n ? [t("projectDone.newSince", { count: n })] : [])];
}
