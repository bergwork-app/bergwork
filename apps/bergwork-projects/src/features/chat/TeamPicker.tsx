// Firmenteam sichtbar und wählbar (ABLAUF.md Grundsatz 7) und leere Teams-/Chat-Bereiche mit Ursache + Knopf
// (Grundsatz 5). Rückmeldung 20.11.2026: Teams-Kanäle werden nicht erkannt – die Liste stand leer ohne Grund.

import type { State } from "../../domain/types";
import type { TeamGroup } from "../../domain/chat";
import { teamOf } from "../../domain/einrichtung";
import { canManageCompany } from "../../domain/onboarding";
import { me } from "../../domain/selectors";
import { openDialog } from "../../store/ui";
import { Lesestand, Btn } from "../../ui/primitives";
import "../../i18n/einrichtung";
import { MessageSquarePlus, RefreshCw, ShieldCheck, Users } from "../../ui/icons";
import { AppMark } from "../m365/OpenIn";
import { t } from "../../i18n";

const TEAMS_WEB = "https://teams.microsoft.com";

/** Echte Anbindung (im Demo-Modus gibt es kein Konto und nichts zu wählen) */
const real = (s: State) => !!s.graph;

const openAccess = () => void import("../onboarding/firstrun/shared").then((m) => m.openFullAccess());
const recheck = () => void import("../onboarding/firstrun/shared").then((m) => m.recheckAccess());
const syncNow = () => void import("../../graph/boot").then((m) => m.graphSync()?.syncNow());

/**
 * Zeile unter „Teams und Kanäle“: Firmenteam wie in der Einrichtung (teamOf: Name, Herkunft, „Ohne Team“), ändern nur
 * über den Team-Baustein der Firmen-Einrichtung – eine Stelle mit Rechteprüfung (Verwalter/Chef-Rolle), keine zweite Wahl.
 */
export function CompanyTeamLine({ s, groups }: { s: State; groups: TeamGroup[] }) {
  if (!real(s) || !(s.graph?.joinedTeams?.length ?? 0)) return null;
  const team = teamOf(s);
  const canEdit = canManageCompany(me(s), s);
  const open = () => openDialog({ type: "company-setup", section: "team" });
  if (team.source === "unknown" || (!team.id && team.source !== "none"))
    return (
      <div className="cht-team-line is-open" role="note">
        <span className="cht-team-line-text">
          <Users size={14} aria-hidden />
          {t("teams.noCompanyTeam")}
        </span>
        <span className="cht-team-line-hint">{t("teams.companyTeamHint")}</span>
        <Btn icon={<Users size={14} />} onClick={open}>
          {canEdit ? t("teams.chooseCompanyTeam") : t("teams.showCompanyTeam")}
        </Btn>
      </div>
    );
  const name = team.source === "none" ? t("einr.team.noTeam") : team.name || groups.find((g) => g.company)?.name;
  const source = team.source === "none" ? t("einr.team.noTeamHint") : SOURCE[team.source]?.();
  return (
    <div className="cht-team-line" data-tip={t("teams.companyTeamHint")}>
      <span className="cht-team-line-text">
        {t("teams.companyTeam")}: <strong>{name}</strong>
      </span>
      <span className="cht-team-line-hint">
        {source ? `${source} · ` : ""}
        <button type="button" className="cht-team-change" onClick={open}>
          {canEdit ? t("teams.change") : t("teams.showCompanyTeam")}
        </button>
      </span>
    </div>
  );
}

/** Herkunft wie im Team-Baustein der Einrichtung (Einrichtung.tsx TeamSetup) */
const SOURCE: Partial<Record<ReturnType<typeof teamOf>["source"], () => string>> = {
  storage: () => t("einr.team.fromStorage"),
  chosen: () => t("einr.team.chosen"),
  setup: () => t("teams.source.setup"),
  name: () => t("teams.source.name"),
};

/** Leerer Bereich: Ursache + Knopf */
export function TeamsAccessNotice({ s, part, onNewChat }: { s: State; part: "chats" | "teams" | "messages"; onNewChat?: () => void }) {
  const access = s.graph?.chatAccess;
  let text: string;
  let action: JSX.Element | null = null;
  if (part === "messages") {
    text = t("teams.noChannelMessages");
    action = <Btn variant="ghost" icon={<ShieldCheck size={14} />} onClick={openAccess}>{t("teams.checkAccess")}</Btn>;
  } else if (part === "chats") {
    if (access?.chats === false) {
      text = t("teams.noChatsAccess");
      action = <Btn variant="ghost" icon={<ShieldCheck size={14} />} onClick={openAccess}>{t("teams.checkAccess")}</Btn>;
    } else {
      text = t("teams.noChats");
      action = onNewChat ? <Btn variant="ghost" icon={<MessageSquarePlus size={14} />} onClick={onNewChat}>{t("chat.newChat")}</Btn> : null;
    }
  } else if (!real(s)) {
    return null;
  } else if (access?.teams === false) {
    text = t("teams.noTeamsAccess");
    action = (
      <>
        <Btn variant="ghost" icon={<ShieldCheck size={14} />} onClick={openAccess}>{t("teams.checkAccess")}</Btn>
        <Btn variant="ghost" icon={<RefreshCw size={14} />} onClick={recheck}>{t("teams.recheck")}</Btn>
      </>
    );
  } else if (s.graph?.joinedTeams && !s.graph.joinedTeams.length) {
    text = t("teams.noTeams");
    action = (
      <a className="app-btn is-ghost m365-open" href={TEAMS_WEB} target="_blank" rel="noreferrer">
        <AppMark app="teams" />
        <span>{t("teams.openTeams")}</span>
      </a>
    );
  } else {
    text = t("teams.notReadYet");
    action = <Btn variant="ghost" icon={<RefreshCw size={14} />} onClick={syncNow}>{t("teams.syncNow")}</Btn>;
  }
  return (
    <Lesestand bereich={part === "chats" ? "chats" : "channels"}>
      <div className="cht-list-notice" role="note">
        <span>{text}</span>
        {action && <span className="cht-list-notice-actions">{action}</span>}
      </div>
    </Lesestand>
  );
}
