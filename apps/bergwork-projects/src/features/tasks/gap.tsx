// Lücke in Aufgaben › Alle (domain/tasks-access.ts): ein Chip in der Leiste wie die Filter, Erklärung im Tooltip,
// Klick öffnet den üblichen Weg (Teams beitreten, Firmenteam, erneut abgleichen). Statt still weniger Aufgaben.

import type { ID, State } from "../../domain/types";
import { tasksGap, type TaskBlock, type TasksGap } from "../../domain/tasks-access";
import { appLog, kurz } from "../../platform/applog";
import { projectTitle } from "../../domain/selectors";
import { openDialog } from "../../store/ui";
import { meldeLaut } from "../../platform/hinweis-melden";
import { useMenu, type MenuEntry } from "../../ui/menu";
import { RefreshCw, TriangleAlert, UserPlus, Users } from "../../ui/icons";
import { openAppLink, openInEntry } from "../m365/OpenIn";
import { t as tr } from "../../i18n";
import "../../i18n/aufgaben-team";
import "../../i18n/voraussetzungen";
import { companyTeam, myRequest } from "../../domain/voraussetzungen";
import { runPrereq } from "../voraussetzungen/actions";

const TEAMS_WEB = "https://teams.microsoft.com";
const syncNow = () => void import("../../graph/boot").then((m) => m.graphSync()?.syncNow());

/** Lücke, die diese Ansicht betrifft (Projekt: nur, wenn sein Plan fehlt oder Planner ganz) */
export function gapFor(s: State, projectId: ID | null): TasksGap | null {
  const gap = tasksGap(s);
  if (!gap || !projectId) return gap;
  return gap.kind !== "plans" || gap.projects.includes(projectId) ? gap : null;
}

function label(gap: TasksGap): string {
  return gap.kind === "plans" ? tr("team.gap.plans", { count: gap.projects.length }) : tr(`team.gap.${gap.kind}`);
}

function tip(s: State, gap: TasksGap): string {
  if (gap.kind === "notMember") return tr("team.gap.notMemberTip", { team: gap.team || s.company.name });
  if (gap.kind === "plans") {
    const names = gap.projects.map((id) => s.projects.find((p) => p.id === id)).filter((p) => !!p).map((p) => projectTitle(p!, s));
    return tr("team.gap.plansTip", { names: names.join(", ") });
  }
  return tr(`team.gap.${gap.kind}Tip`);
}

/** Nicht im Firmenteam: Aufnahme beim Teambesitzer anfragen (einmal; danach „Erneut prüfen“), features/voraussetzungen */
const requestEntry = (s: State): MenuEntry => {
  const requested = !!myRequest(s);
  return { label: tr(requested ? "vor.recheck" : "vor.request"), icon: <UserPlus size={16} />, onSelect: () => void requestOrRecheck(s) };
};

function requestOrRecheck(s: State) {
  const team = companyTeam(s);
  return runPrereq({ id: `notInTeam:${team.id}`, kind: "notInTeam", activity: true, team: team.name, teamId: team.id, requested: myRequest(s) });
}

export function GapChip({ s, gap }: { s: State; gap: TasksGap }) {
  const menu = useMenu();
  const entries = (): MenuEntry[] => [
    ...(gap.kind === "notMember" ? [requestEntry(s)] : []),
    openInEntry("teams", TEAMS_WEB, tr("team.gap.openTeams")),
    { label: tr("team.gap.showTeam"), icon: <Users size={16} />, opens: true, onSelect: () => openDialog({ type: "company-setup", section: "team" }) },
    { label: tr("team.gap.syncNow"), icon: <RefreshCw size={16} />, onSelect: syncNow },
  ];
  return (
    <span className="tk-filter is-on tk-gap" data-gap={gap.kind}>
      <button type="button" className="tk-filter-btn" aria-haspopup="menu" data-tip={tip(s, gap)} onClick={(e) => menu.openBelow(e.currentTarget, entries(), label(gap))}>
        <TriangleAlert size={14} />
        <span className="tk-filter-label">{label(gap)}</span>
      </button>
      {menu.element}
    </span>
  );
}

/**
 * Aufgabe ließ sich nicht anlegen: Grund und nächster Schritt als gemeinsamer Hinweis (platform/hinweise.ts) – kurz als
 * Toast und gesammelt in der Aktivitätsanzeige, nie still nichts. `block` null: Mail fehlt (noch nicht geladen) oder
 * unerwartet abgelehnt.
 */
export function blockedToast(s: State, projectId: ID, block: TaskBlock | null) {
  const project = s.projects.find((p) => p.id === projectId);
  const name = project ? projectTitle(project, s) : "";
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "aufgaben", `Aufgabe nicht erstellt (${block?.kind ?? "mail"}${block?.kind === "gap" ? `: ${block.gap.kind}` : ""})`);
  const base = { key: "aufgabe:nicht-erstellt", bereich: "aufgaben" as const };
  if (!block) return void meldeLaut({ ...base, was: tr("team.task.notCreated"), wer: "du", erneut: syncNow });
  if (block.kind === "module") return void meldeLaut({ ...base, was: tr("team.task.moduleOff"), wer: "verwalter", aktionen: [{ label: tr("common.companySettings"), run: () => openDialog({ type: "company-setup", section: "modules" }) }] });
  if (block.kind === "unread") return void meldeLaut({ ...base, was: tr("team.task.unread", { project: name }), protokoll: tr("team.task.unread", { project: kurz(projectId) }), wer: "du", erneut: syncNow });
  const gap = block.gap;
  const reason = gap.kind === "notMember" ? tr("team.task.notMember", { team: gap.team || s.company.name }) : label(gap);
  // ein Hinweis-Typ (fehlermeldungen-0121); nicht im Firmenteam: Aufnahme anfragen bzw. erneut prüfen (voraussetzungen)
  meldeLaut({
    ...base,
    was: tr("team.task.blocked", { project: name, reason }),
    protokoll: tr("team.task.blocked", { project: kurz(projectId), reason }),
    wer: gap.kind === "temporary" ? "microsoft" : "teambesitzer",
    ...(gap.kind === "temporary"
      ? { erneut: syncNow }
      : gap.kind === "notMember"
        ? { aktionen: [{ label: tr(myRequest(s) ? "vor.recheck" : "vor.request"), run: () => void requestOrRecheck(s) }] }
        : { aktionen: [{ id: "teams" as const }, { id: "firmenteam" as const }] }),
  });
}
