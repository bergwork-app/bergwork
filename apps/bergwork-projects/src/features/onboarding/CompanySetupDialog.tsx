// Einrichtung Unternehmen (einmalig durch Admin/Chef, danach als „Unternehmenseinstellungen“):
// Microsoft-Anmeldung und Admin-Zustimmung, Hauptablage, Team und Firmenpostfach, Rechte, Vorgaben für neue Projekte.

import { useState } from "react";
import { nachladen } from "../../ui/nachladen";
import { Briefcase, Building2, FolderTree, KeyRound, LayoutGrid, Paperclip, ShieldCheck, Users } from "../../ui/icons";
import type { DialogProps } from "../registry";
import type { Person, State } from "../../domain/types";
import { mutate, useAppState } from "../../store/store";
import { navigate } from "../../store/nav";
import { closeDialog, openDialog, toast } from "../../store/ui";
import { me } from "../../domain/selectors";
import { POLICY_LABEL, canManageCompany, hasRight, isTeamOwner, personalSetupOf, type BergworkRight } from "../../domain/onboarding";
import { fmtDate } from "../../domain/dates";
import "../../i18n/einrichtung";
import { accessText } from "./firstrun/shared";
import { ADMIN_LINKS, MS_ROLE_LABEL, RIGHT_LABEL, canConsent, companySteps, completeCompanySetup, setRightPolicy, sharePointAdmin, toggleRightPerson, updateSetup, type CompanyStep } from "../../domain/onboarding-setup";
import { attachmentsAutomation, companySetup, storageUrl, tenantLabel } from "../../domain/workspace";
const AttachmentsMoved = nachladen("anhaenge-umgezogen", () => import("../automations/AttachmentsMoved"));
import { Avatar, Btn, Checkbox, Dialog, InlineText, Segments } from "../../ui/primitives";
import { setCompanyName } from "../../domain/company-name";
import { ExtLink, LinksEditor, NumberSchemeEditor, Section, SetRow, SetupLayout, type NavItem } from "./fields";
import { inboxPatternOf } from "../../domain/files-drop";
import { defaultNumberScheme, numberSchemeOf } from "../../domain/numbering";
import { companyFolders } from "../../domain/folder-roles";
import { CompanyWork } from "./WorkSettings";
import { MailboxVisibility } from "./IntakeSettings";
import { FolderTreeEditor } from "../projects/FolderTreeEditor";
import { AlignButton, CompanyModules } from "./naming";
import { ApprovalRight } from "./ApprovalRight";
import { CompanyPresetSettings } from "./CompanyPresetSettings";
import { SelectMenu } from "../../ui/menu";
import { openDocEntry } from "../m365/open-doc";
import { AppMark } from "../m365/OpenIn";
import { STATUS_KINDS, companyWorkflowAsSaved, defaultKindLabel, deleteWorkflowStatus, editWorkflow, moveInList, patchStatusList } from "../../domain/status";
import { ensureSetup } from "../../domain/onboarding";
import { run } from "../tasks/actions";
import { StatusEditor } from "../tasks/StatusEditor";
import { workflowNotice } from "../tasks/workflowNotice";
import { kindIconEl } from "../../ui/statusIcons";
import { t as tr } from "../../i18n";
import "../../i18n/einrichtung";
import { AblagePicker, Crumbs, crumbs } from "./Ablage";
import { teamOf } from "../../domain/einrichtung";
import { copyText } from "../../ui/clipboard";
import { CompanyMailboxSetup, ConsentStatus, DeviceSetup, ImportFolders, LockedNote, TeamSetup } from "./Einrichtung";
import "../../i18n/einstellungen";
import "../../i18n/ansichten";

const ICONS: Record<CompanyStep, JSX.Element> = {
  account: <ShieldCheck size={16} />,
  storage: <FolderTree size={16} />,
  team: <Users size={16} />,
  modules: <LayoutGrid size={16} />,
  rights: <KeyRound size={16} />,
  attachments: <Paperclip size={16} />,
  work: <Briefcase size={16} />,
};
const LABELS: Partial<Record<CompanyStep, string>> = { get attachments() { return tr("onboarding.newProjects"); } };

export default function CompanySetupDialog({ request, onClose }: DialogProps<{ type: "company-setup"; section?: CompanyStep }>) {
  const s = useAppState();
  const setup = companySetup(s);
  const steps = companySteps(s);
  const [active, setActive] = useState<CompanyStep>(request.section ?? (setup.completedAt ? "account" : steps.find((x) => x.state === "open")?.key ?? "account"));
  const user = me(s);
  const readOnly = !canManageCompany(user, s);
  const finished = !!setup.completedAt;
  const index = steps.findIndex((x) => x.key === active);
  const nav: NavItem<CompanyStep>[] = steps.map((x) => ({ key: x.key, label: LABELS[x.key] ?? x.label, icon: ICONS[x.key], state: finished ? undefined : x.state }));
  const blocked = steps[index]?.state === "blocked";

  const finish = () => {
    let error: string | null = null;
    mutate(tr("onboarding.setupComplete"), (d) => {
      error = completeCompanySetup(d);
    });
    if (error) toast(error);
    else {
      onClose();
      toast(tr("onboarding.companySetUp"));
    }
  };

  return (
    <Dialog
      title={tr("common.companySettings")}
      icon={<Building2 size={18} />}
      onClose={onClose}
      width={940}
      className="ob-dialog"
      footer={
        finished ? (
          <Btn variant="primary" onClick={onClose}>
            {tr("common.done")}
          </Btn>
        ) : (
          <>
            <span className="app-muted" style={{ flex: 1 }}>
              {index + 1} {tr("onboarding.of")} {steps.length}
            </span>
            {index > 0 && (
              <Btn variant="ghost" onClick={() => setActive(steps[index - 1]!.key)}>
                {tr("common.back")}
              </Btn>
            )}
            {index < steps.length - 1 ? (
              <Btn variant="primary" onClick={() => setActive(steps[index + 1]!.key)}>
                {tr("common.next")}
              </Btn>
            ) : (
              <Btn variant="primary" disabled={readOnly} onClick={finish}>
                {tr("onboarding.finishSetup")}
              </Btn>
            )}
          </>
        )
      }
    >
      {/* i18n-ignore (Dateiname) */}
      <SetupLayout nav={nav} active={active} onSelect={setActive} files={() => [openDocEntry(s, { kind: "app", key: "setup", file: "einrichtung.json" }, false)]}>
        {/* gesperrt: wer festgelegt hat und ändern darf, „fragen“, mit Chef-Rolle „übernehmen“ (domain/einrichtung.ts) */}
        {active !== "account" && <LockedNote s={s} />}
        {blocked ? (
          <div className="app-callout" style={{ marginBottom: 16 }}>
            <ShieldCheck size={16} />
            <span>{tr("onboarding.grantAdminConsentFirst")}</span>
          </div>
        ) : null}
        {active === "account" && <Account s={s} user={user} />}
        {active === "storage" && !blocked && <Storage s={s} readOnly={readOnly} />}
        {active === "team" && !blocked && <Team s={s} readOnly={readOnly} />}
        {active === "modules" && !blocked && <CompanyModules s={s} readOnly={readOnly} />}
        {active === "rights" && !blocked && <Rights s={s} readOnly={readOnly} />}
        {active === "attachments" && !blocked && <Defaults s={s} readOnly={readOnly} />}
        {active === "work" && !blocked && <CompanyWork s={s} readOnly={readOnly} />}
      </SetupLayout>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Microsoft 365

function Account({ s, user }: { s: State; user: Person }) {
  const setup = companySetup(s);
  const adminRoles = (user.msRoles ?? []).filter((r) => r !== "team-member");
  return (
    <>
      <Section title="Microsoft 365">
        {/* Name aus Microsoft 365, bis der Verwalter ihn ändert (domain/company-name.ts); leer = zurück zu Microsoft 365 */}
        <SetRow
          icon={<Building2 size={16} />}
          label={canManageCompany(user, s) ? <InlineText value={s.company.name} ariaLabel={tr("einr.company.name")} placeholder={s.company.orgName} onChange={(v) => mutate(tr("einr.company.renamed"), (d) => setCompanyName(d, v))} /> : s.company.name}
          hint={[s.company.nameSource === "microsoft" ? tr("einr.company.fromMicrosoft") : null, tenantLabel(s)].filter(Boolean).join(" · ")}
        >
          <ExtLink href={ADMIN_LINKS.adminCenter} quiet>
            {tr("onboarding.adminCenter")}
          </ExtLink>
        </SetRow>
        <SetRow icon={<Avatar person={user} size={22} title={false} />} label={user.name} hint={user.email}>
          {adminRoles.map((r) => (
            <span key={r} className={`app-tag ${r === "global-admin" ? "is-purple" : r === "team-owner" ? "is-blue" : "is-grey"}`}>
              {MS_ROLE_LABEL[r]}
            </span>
          ))}
        </SetRow>
      </Section>
      {/* echte Anzeige aus den Berechtigungen der Anmeldung (Grundsatz 6), nicht mehr simuliert */}
      <Section title={tr("einr.consent.title")} actions={<ExtLink href={ADMIN_LINKS.entraApps} quiet>{tr("onboarding.manageInEntra")}</ExtLink>}>
        <ConsentStatus s={s} />
      </Section>
    </>
  );
}

// ---------------------------------------------------------------- Hauptablage

/**
 * Welche Einrichtung ist das, wer verwaltet sie, seit wann bin ich dabei, woher kommt die Mitarbeiterliste (Rückmeldung
 * 23.11.: zwei Geräte zeigen verschiedene Mitarbeiter an – zwei Kollegen liefen auf verschiedenen
 * Einrichtungen, ohne dass es jemand sah). Eine zweite gefundene Einrichtung steht hier mit „Vergleichen“.
 */
function SetupIdentity({ s }: { s: State }) {
  const setup = s.setup;
  const origin = setup?.origin;
  const user = me(s);
  const rival = s.graph?.rivalSetup && s.graph.rivalSetup.at !== origin?.at ? s.graph.rivalSetup : null;
  const compare = rival && (
    <Btn variant="ghost" onClick={() => openDialog({ type: "setup-join", anchor: rival.anchor, company: rival.company })}>
      {tr("stand.rival.compare")}
    </Btn>
  );
  const rivalText = rival && (rival.by ? tr("stand.rival", { company: rival.company ?? "", name: rival.by, date: rival.at ? fmtDate(rival.at, { year: true }) : "" }) : tr("stand.rivalUnknown", { company: rival.company ?? "" }));
  if (!origin && !s.graph?.docs?.setup)
    return (
      <ul className="ab-hint" data-testid="setup-identity">
        <li>{tr("einr.ident.none")}</li>
        {rival && (
          <li>
            {rivalText} {compare}
          </li>
        )}
      </ul>
    );
  const mine = !!origin && (origin.id === user.id || (!!origin.email && origin.email.toLowerCase() === user.email.toLowerCase()));
  const steward = setup?.steward?.name || setup?.steward?.email;
  const remembered = s.personalSetup?.[s.me]?.joinedSetup;
  const joined = remembered && (!remembered.originAt || remembered.originAt === origin?.at) ? remembered.at : undefined;
  const team = teamOf(s);
  const roster = s.graph?.roster;
  const staff = roster?.members.length && roster.teamId === setup?.teamId ? tr("einr.ident.staffTeam", { count: roster.members.length, team: team.name || "–", date: fmtDate(roster.at, { year: true }) }) : s.graph?.teamRolesAt ? tr("einr.ident.staffOwn", { team: team.name || "–" }) : tr("einr.ident.staffMail");
  const lines = [
    origin ? (mine ? tr("einr.ident.byMe", { date: fmtDate(origin.at, { year: true }) }) : tr("einr.ident.by", { name: origin.name || origin.email, date: fmtDate(origin.at, { year: true }) })) : tr("einr.ident.byUnknown"),
    tr("einr.ident.where", { place: crumbs(companySetup(s).projectsStorage) || "–" }),
    steward ? tr("einr.ident.steward", { name: steward }) : "",
    joined && !mine ? tr("einr.ident.joined", { date: fmtDate(joined, { year: true }) }) : "",
    staff,
  ].filter(Boolean);
  return (
    <ul className="ab-hint" data-testid="setup-identity">
      {lines.map((l) => (
        <li key={l}>{l}</li>
      ))}
      {rival && (
        <li>
          {rivalText} {compare}
        </li>
      )}
    </ul>
  );
}

function Storage({ s, readOnly }: { s: State; readOnly: boolean }) {
  const setup = companySetup(s);
  const main = setup.projectsStorage;
  const chosen = !!s.setup?.origin || !!s.graph?.docs?.setup || !!setup.completedAt;
  return (
    <>
      <Section title={tr("einr.ident.title")}>
        <SetupIdentity s={s} />
      </Section>
      <Section
        title={tr("einr.pick.title")}
        actions={
          chosen &&
          main.kind !== "network" && (
            <>
              {/* Rückfallweg, wenn ein Kollege die Einrichtung nicht von selbst findet (Rückmeldung 23.11.) */}
              {main.kind === "sharepoint" && (
                <Btn variant="ghost" onClick={() => copyText(tr("einr.invite.text", { company: s.company.name, url: storageUrl(main) }), tr("einr.invite.copied"))}>
                  {tr("einr.invite.copy")}
                </Btn>
              )}
              <ExtLink app={main.kind === "onedrive" ? "onedrive" : "sharepoint"} href={storageUrl(main)} quiet>
                {main.kind === "onedrive" ? tr("common.openInOnedrive") : tr("common.openInSharepoint")}
              </ExtLink>
            </>
          )
        }
      >
        {chosen && (
          <div className="ab-current" style={{ marginBottom: 12 }}>
            <span className="app-tag is-blue">{tr("einr.pick.current")}</span>
            <Crumbs loc={main} />
          </div>
        )}
        {/* derselbe Baustein wie in der Ersteinrichtung: Liste | Explorer | Link → Bestätigung → feste ID */}
        <AblagePicker s={s} readOnly={readOnly} />
      </Section>
      <Section title={tr("einr.import.title")}>
        <ImportFolders s={s} readOnly={readOnly} />
      </Section>
      {/* eigene Einrichtungen, gesichert vor dem Beitreten zu einer anderen (JoinDialog.tsx): wiederherstellbar */}
      {!!personalSetupOf(s).setupBackups?.length && (
        <Section title={tr("stand.backups.title")}>
          {[...personalSetupOf(s).setupBackups!].reverse().map((b) => (
            <SetRow key={b.path} label={tr("stand.backups.item", { company: b.company, date: fmtDate(b.at, { year: true }) })}>
              <Btn onClick={() => import("./JoinDialog").then((m) => m.restoreSetup(b.path))}>{tr("stand.join.restore")}</Btn>
            </SetRow>
          ))}
        </Section>
      )}
      {!!numberSchemeOf(s) && (
        <Section title={tr("common.projectNumber")}>
          <NumberSchemeEditor scheme={numberSchemeOf(s)} fallback={defaultNumberScheme()} disabled={readOnly} onChange={(numberScheme) => mutate(tr("numbering.changed"), (d) => updateSetup(d, { numberScheme }))} />
        </Section>
      )}
      <Section title={tr("einr.device.title")}>
        <DeviceSetup s={s} />
      </Section>
      <div className="ob-links">
        <ExtLink app="sharepoint" href={sharePointAdmin(s)} quiet>
          {tr("onboarding.sharepointAdminCenter")}
        </ExtLink>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Team und Postfach

function Team({ s, readOnly }: { s: State; readOnly: boolean }) {
  const setup = companySetup(s);
  const notebooks = s.notebooks.filter((n) => n.scope === "company");
  return (
    <>
      <Section title={tr("einr.team.title")} actions={<ExtLink app="teams" href={ADMIN_LINKS.teamsAdmin} quiet>{tr("onboarding.teamsAdminCenter")}</ExtLink>}>
        <TeamSetup s={s} readOnly={readOnly} />
        <SetRow label={tr("onboarding.teamNotebook")} tip={tr("onboarding.forOnenoteSectionsPerProject")}>
          <SelectMenu
            className="ob-select"
            label={tr("onboarding.teamNotebook")}
            value={setup.teamNotebookId ?? ""}
            disabled={readOnly}
            options={[{ value: "", label: tr("onboarding.none") }, ...notebooks.map((n) => ({ value: n.id, label: n.name, icon: <AppMark app="onenote" /> }))]}
            onChange={(v) => mutate(tr("onboarding.teamNotebookChosen"), (d) => updateSetup(d, { teamNotebookId: v || undefined }))}
          />
        </SetRow>
      </Section>
      <Section title={tr("einr.mailbox.title")} actions={<ExtLink app="outlook" href={ADMIN_LINKS.exchangeMailboxes} quiet>{tr("onboarding.exchangeAdminCenter")}</ExtLink>}>
        <p className="app-muted" style={{ marginTop: 0 }}>{tr("einr.mailbox.lead")}</p>
        <CompanyMailboxSetup s={s} readOnly={readOnly} />
        {!!s.company.sharedMailboxId && <MailboxVisibility s={s} mailboxId={s.company.sharedMailboxId} readOnly={readOnly} />}
      </Section>
    </>
  );
}

// ---------------------------------------------------------------- Rechte

function Rights({ s, readOnly }: { s: State; readOnly: boolean }) {
  const consent = s.people.filter((p) => canConsent(p));
  const manage = s.people.filter((p) => canManageCompany(p, s));
  const box = s.mailboxes.find((m) => m.id === s.company.sharedMailboxId);
  return (
    <>
      {(["createProjects", "editTemplates"] as BergworkRight[]).map((right) => (
        <RightBlock key={right} s={s} right={right} readOnly={readOnly} />
      ))}
      <ApprovalRight s={s} readOnly={readOnly} />
      <Section title={tr("onboarding.takenFromMicrosoft")} actions={<ExtLink href={ADMIN_LINKS.entraRoles} quiet>{tr("onboarding.rolesInEntra")}</ExtLink>}>
        <SetRow label={tr("onboarding.adminConsent")} hint={tr("onboarding.globalAdministrator")}>
          <Names people={consent} />
        </SetRow>
        <SetRow label={tr("common.companySettings")} hint={tr("onboarding.teamOwner")}>
          <Names people={manage} />
        </SetRow>
        <SetRow label={tr("onboarding.editProjectFolders")} hint={tr("onboarding.theTeamSSharepointSite")}>
          <span className="app-secondary">{tr("common.everyoneOnTheTeam")}</span>
        </SetRow>
        {box && (
          <SetRow label={tr("common.companyMailbox")} hint={tr("onboarding.fullAccessInExchange")}>
            {/* echter Betrieb: nur, was der eigene Abgleich belegt (Audit Personen P2-9, domain/onboarding-setup.ts) */}
            <span className="app-secondary">{accessText(s, box)}</span>
          </SetRow>
        )}
      </Section>
    </>
  );
}

function Names({ people }: { people: Person[] }) {
  return (
    <span className="ob-names">
      {people.map((p) => (
        <Avatar key={p.id} person={p} size={22} />
      ))}
    </span>
  );
}

function RightBlock({ s, right, readOnly }: { s: State; right: BergworkRight; readOnly: boolean }) {
  const setup = companySetup(s);
  const policy = right === "createProjects" ? setup.createProjects : setup.editTemplates;
  return (
    <Section title={RIGHT_LABEL[right]}>
      <SetRow label={tr("common.who")}>
        <Segments label={RIGHT_LABEL[right]} value={policy} onChange={(v) => !readOnly && mutate(tr("onboarding.permissionChanged"), (d) => setRightPolicy(d, right, v))} options={(["members", "owners", "selected"] as const).map((v) => ({ value: v, label: POLICY_LABEL[v] }))} />
      </SetRow>
      <div className="ob-list">
        {s.people.map((p) => {
          const fixed = p.msRoles?.includes("global-admin") || isTeamOwner(p) || policy !== "selected";
          const on = hasRight(s, right, p.id);
          return (
            <div key={p.id} className="ob-item">
              <Avatar person={p} size={24} title={false} />
              <span className="ob-item-main">
                <span>{p.name}</span>
              </span>
              {p.msRoles?.includes("global-admin") && <span className="app-tag is-purple">{tr("onboarding.globalAdmin")}</span>}
              {isTeamOwner(p) && <span className="app-tag is-blue">{tr("onboarding.owner")}</span>}
              {fixed || readOnly ? (
                <span className={`ob-right${on ? " is-on" : ""}`} aria-label={on ? tr("common.allowed") : tr("onboarding.notAllowed")}>
                  {on ? tr("common.allowed") : "—"}
                </span>
              ) : (
                <Checkbox checked={on} label={`${p.name}: ${RIGHT_LABEL[right]}`} onChange={(v) => mutate(tr("onboarding.permissionChanged"), (d) => toggleRightPerson(d, right, p.id, v))} />
              )}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------- Vorgaben für neue Projekte

function Defaults({ s, readOnly }: { s: State; readOnly: boolean }) {
  const setup = companySetup(s);
  const own = s.templates.filter((t) => t.attachmentRule || t.links);
  return (
    <>
      <CompanyPresetSettings s={s} readOnly={readOnly} />
      <Section title={tr("folderRoles.foldersWithoutTemplate")}>
        <FolderTreeEditor
          folders={companyFolders(s)}
          onEdit={readOnly ? undefined : (label, fn) => mutate(label, (d) => {
            const folders = structuredClone(companyFolders(d));
            fn(folders);
            updateSetup(d, { folders });
          })}
        />
      </Section>
      <Section title={tr("setup.filing")}>
        <SetRow label={tr("setup.inboxPattern")} tip={tr("setup.inboxPatternTip")}>
          <input
            className="app-input"
            aria-label={tr("setup.inboxPattern")}
            placeholder={inboxPatternOf({ ...s, setup: { ...setup, inboxPattern: undefined } })}
            value={setup.inboxPattern ?? ""}
            disabled={readOnly}
            onChange={(e) => mutate(tr("onboarding.defaultChanged"), (d) => updateSetup(d, { inboxPattern: e.target.value.trim() ? e.target.value : undefined }))}
          />
        </SetRow>
        {attachmentsAutomation(s) && (
          <AttachmentsMoved />
        )}
      </Section>
      <Section title={tr("common.links")}>
        <LinksEditor links={setup.links} teamName={s.company.teamName} disabled={readOnly} onChange={(links) => mutate(tr("onboarding.defaultChanged"), (d) => updateSetup(d, { links }))} />
      </Section>
      <Section title={tr("naming.title2")} actions={<AlignButton s={s} />}>
        <SetRow label={tr("bez.label")} hint={tr("bez.namesFollow")} />
      </Section>
      <Workflow s={s} readOnly={readOnly} />
      {own.length > 0 && (
        <SetRow label={tr("onboarding.templatesWithTheirOwnDefault")}>
          {own.map((t) => (
            <button
              key={t.id}
              type="button"
              className="app-tag is-outline"
              onClick={() => {
                closeDialog();
                navigate({ scope: "company", tab: "templates", item: t.id });
              }}
            >
              {t.name}
            </button>
          ))}
        </SetRow>
      )}
    </>
  );
}

/** Standardablauf für Projekte ohne Vorlage und Namen der Grundarten (Spalten projektübergreifender Boards) */
function Workflow({ s, readOnly }: { s: State; readOnly: boolean }) {
  const list = companyWorkflowAsSaved(s);
  const labels = companySetup(s).kindLabels ?? {};
  const change = (label: string, fn: Parameters<typeof editWorkflow>[1]) =>
    run(label, (d) => {
      ensureSetup(d);
      return editWorkflow(d, fn);
    });
  return (
    <>
      <Section title={tr("status.workflow")}>
        <StatusEditor
          rows={list.map((b, i) => ({ key: String(i), def: b }))}
          notice={workflowNotice(list.map((b, i) => ({ key: String(i), def: b })), "new")}
          readOnly={readOnly}
          onPatch={(key, patch, label) => change(label, (l) => patchStatusList(l, Number(key), patch))}
          onMove={(key, index) => change(tr("status.moved"), (l) => void moveInList(l, Number(key), index))}
          onAdd={() => change(tr("status.created"), (l) => void l.splice(Math.max(0, l.findIndex((b) => b.kind === "done" || b.kind === "canceled")), 0, { name: tr("status.newStatus"), kind: "open" }))}
          onDelete={(key) => change(tr("status.deleted"), (l) => deleteWorkflowStatus(l, Number(key)))}
        />
      </Section>
      <Section title={tr("status.kindNames")}>
        {STATUS_KINDS.map((k) => (
          <SetRow key={k} icon={kindIconEl(k, 16)} label={defaultKindLabel(k)}>
            <input
              className="app-input"
              aria-label={defaultKindLabel(k)}
              placeholder={defaultKindLabel(k)}
              value={labels[k] ?? ""}
              disabled={readOnly}
              onChange={(e) =>
                mutate(tr("status.kindNamesChanged"), (d) => {
                  const setup = ensureSetup(d);
                  const next = { ...(setup.kindLabels ?? {}), [k]: e.target.value };
                  if (!e.target.value.trim()) delete next[k];
                  setup.kindLabels = next;
                })
              }
            />
          </SetRow>
        ))}
      </Section>
    </>
  );
}
