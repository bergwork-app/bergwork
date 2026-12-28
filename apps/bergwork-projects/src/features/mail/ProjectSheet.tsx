// Projekt zuordnen am Handy (Handy-Etappe 2): Zielwähler als Blatt statt des schmalen Desktop-Menüs. Vorschlag nur
// aus festen Daten mit sichtbarem „Warum“ (domain/mail-suggest.ts), nie automatisch. Suchform, „Zuletzt verwendet“
// und „Warum“ teilt er mit der gemeinsamen Projektwahl (ui/projectPick.tsx, store/recent.ts). Nachgeladen
// (React.lazy in MailView) – nicht im Startpfad.

import { useMemo } from "react";
import { TargetPicker } from "@bergwork/schliff/touch/TargetPicker";
import type { ID } from "../../domain/types";
import { getState, useAppState } from "../../store/store";
import { ProjectIcon } from "../../ui/primitives";
import { recentMailProjects } from "../../domain/mail-suggest";
import { noteProjectUse, recentProjectIds } from "../../store/recent";
import { mailSuggestion, targetMatch } from "../../ui/projectPick";
import { assignConversations } from "./bulk";
import { newProjectFromMail } from "./actions";
import { t } from "../../i18n";
import "../../i18n/mobil";

/** Zuletzt verwendete Projekte; ohne eigene Liste die Projekte mit den neuesten zugeordneten Mails */
function recentProjects(): ID[] {
  const own = recentProjectIds();
  return own.length ? own : recentMailProjects(getState());
}

export default function ProjectSheet(props: { ids: ID[]; onClose: () => void; onAssigned?: () => void }) {
  const s = useAppState();
  const single = props.ids.length === 1 ? props.ids[0]! : null;
  const current = single ? (s.conversations[single] ?? null) : null;
  const latest = single ? [...s.mails].filter((m) => m.conversationId === single).sort((a, b) => b.date.localeCompare(a.date))[0] : undefined;
  const suggestion = useMemo(() => (single ? mailSuggestion(getState(), single) : null), [single]);
  const targets = useMemo(
    () =>
      s.projects
        .filter((p) => !p.archived)
        .sort((a, b) => a.name.localeCompare(b.name, "de"))
        .map((p) => ({ id: p.id, label: p.name, code: p.number || undefined, icon: <ProjectIcon project={p} size={20} /> })),
    [s.projects],
  );
  const pick = (id: ID) => {
    noteProjectUse(id);
    assignConversations(props.ids, id);
    props.onAssigned?.();
  };
  return (
    <TargetPicker
      title={t("common.assignProject")}
      subtitle={latest ? `${latest.subject} · ${latest.direction === "in" ? latest.from.name || latest.from.email : (latest.to[0]?.name ?? "")}` : t("mobil.selected", { count: props.ids.length })}
      targets={targets}
      current={current}
      recent={recentProjects()}
      suggestion={suggestion}
      match={targetMatch}
      onPick={pick}
      onClose={props.onClose}
      clear={current ? { label: t("mobil.pickUnassign"), run: () => (assignConversations(props.ids, null), props.onAssigned?.()) } : undefined}
      create={single && !current ? { label: t("mobil.pickNewFromMail"), run: () => newProjectFromMail(single) } : undefined}
      labels={{ search: t("mobil.pickSearch"), suggestion: t("mobil.pickSuggestion"), assign: t("mobil.pickAssign"), recent: t("mobil.pickRecent"), all: t("mobil.pickAll"), none: t("mobil.pickNone") }}
    />
  );
}
