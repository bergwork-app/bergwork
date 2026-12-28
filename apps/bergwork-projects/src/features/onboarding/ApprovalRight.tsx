// Unternehmenseinstellungen › Rechte › „Prüfung abschließen“: wer Aufgaben aus einem Prüfstatus auf erledigt setzen
// darf. Standard: alle. Prüfstatus = Status mit der Eigenschaft „Prüfung“ (Status-Editor), frei wählbar.

import type { State, StatusDef } from "../../domain/types";
import { mutate } from "../../store/store";
import { approvalPolicy, isReviewStatus, setApprovalWho, toggleApprover } from "../../domain/approval";
import { isTeamOwner } from "../../domain/onboarding";
import { Avatar, Checkbox, Segments } from "../../ui/primitives";
import { StatusTag } from "../../ui/statusIcons";
import { Section, SetRow } from "./fields";
import { t as tr } from "../../i18n";
import "../../i18n/einstellungen";
import "../../i18n/ansichten";

const WHO = ["members", "lead", "owners", "selected"] as const;

/** Prüfstatus aus Unternehmensablauf, Vorlagen und Projekten (gleicher Name nur einmal) */
function reviewStatuses(s: State): StatusDef[] {
  const out = new Map<string, StatusDef>();
  for (const st of [...(s.setup?.workflow ?? []), ...s.templates.flatMap((t) => t.buckets), ...s.buckets]) if (isReviewStatus(st) && !out.has(st.name.toLowerCase())) out.set(st.name.toLowerCase(), st);
  return [...out.values()];
}

export function ApprovalRight({ s, readOnly }: { s: State; readOnly: boolean }) {
  const policy = approvalPolicy(s);
  const statuses = reviewStatuses(s);
  const label = (w: (typeof WHO)[number]) => (w === "members" ? tr("common.everyoneOnTheTeam") : w === "lead" ? tr("common.projectLead") : w === "owners" ? tr("setup.teamOwner") : tr("setup.selected"));
  return (
    <Section title={tr("approval.title")}>
      <SetRow label={tr("common.who")}>
        <Segments label={tr("approval.title")} value={policy.who} onChange={(v) => !readOnly && mutate(tr("onboarding.permissionChanged"), (d) => setApprovalWho(d, v))} options={WHO.map((w) => ({ value: w, label: label(w) }))} />
      </SetRow>
      <SetRow label={tr("approval.statuses")} hint={statuses.length ? undefined : tr("approval.noStatus")}>
        <span className="ob-names">
          {statuses.map((st) => (
            <StatusTag key={st.name} status={st} />
          ))}
        </span>
      </SetRow>
      {policy.who !== "members" && (
        <div className="ob-list">
          {s.people.map((p) => {
            const fixed = !!p.msRoles?.includes("global-admin") || (policy.who === "owners" && isTeamOwner(p));
            const on = fixed || policy.ids.includes(p.id);
            return (
              <div key={p.id} className="ob-item">
                <Avatar person={p} size={24} title={false} />
                <span className="ob-item-main">
                  <span>{p.name}</span>
                  {policy.who === "lead" && !on && <span className="ob-item-sub">{tr("approval.ownProjects")}</span>}
                </span>
                {isTeamOwner(p) && <span className="app-tag is-blue">{tr("onboarding.owner")}</span>}
                {p.msRoles?.includes("global-admin") && <span className="app-tag is-purple">{tr("onboarding.globalAdmin")}</span>}
                {fixed || readOnly ? (
                  <span className={`ob-right${on ? " is-on" : ""}`}>{on ? tr("common.allowed") : "—"}</span>
                ) : (
                  <Checkbox checked={on} label={`${p.name}: ${tr("approval.title")}`} onChange={(v) => mutate(tr("onboarding.permissionChanged"), (d) => toggleApprover(d, p.id, v))} />
                )}
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}
