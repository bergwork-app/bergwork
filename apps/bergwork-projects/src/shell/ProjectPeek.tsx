// Projekteigenschaften als Notion-Side-Peek (nur auf Abruf: Reiterleiste rechts oder „…“ in der Projektleiste).
// Symbol + Farbe, Name, Nummer, Leitung, Team, Variablen, Rollen und die verknüpften Microsoft-Orte.

import { tabVisible } from "../domain/modules";
import { projectInputConflict, projectInputCurrent, renameProjectInline } from "../features/onboarding/naming";
import { useState } from "react";
import {
  Archive, CalendarDays, ChevronsRight, CircleUser, Contact2, Copy, FileText, FolderOpen, Hash, LayoutTemplate, Mail, MessageSquare, MoreHorizontal, NotebookPen, Plus, Settings2, Users,
} from "../ui/icons";
import type { Project, State, TabId, Variable } from "../domain/types";
import { getState, mutate, useAppState } from "../store/store";
import { DateField } from "../features/tasks/datefields";
import { navigate } from "../store/nav";
import { openDialog, setPropsPeek, toast } from "../store/ui";
import { person } from "../domain/selectors";
import { formatValue, localize, roleToken, slugKey } from "../domain/templates";
import { Avatar, AvatarStack, Checkbox, IconBtn, PopupHead, InlineText, ProjectIcon } from "../ui/primitives";
import { usePopover } from "../ui/popover";
import { ProjectEmojiPicker } from "./ProjectEmojiPicker";
import { useMenu } from "../ui/menu";
import { t } from "../i18n";
import { currencyOf, currencySymbol } from "../domain/regional";
import { useRememberedScroll } from "../ui/remember";
import { objectLink } from "../ui/clipboard";
import { onActivate } from "../ui/keys";
import "../i18n/ansichten";
import { doneEntry } from "./projectDone";
import { LocLinks, hasLink } from "../features/locate/LocLinks";

/** `onClose`: Tab rechts (shell/tabs) schließt sein eigenes Panel statt das der Hauptansicht */
export function ProjectPeek({ projectId, onClose }: { projectId: string; onClose?: () => void }) {
  const s = useAppState();
  const p = s.projects.find((x) => x.id === projectId);
  const more = useMenu();
  const bodyScroll = useRememberedScroll(`project-peek:${projectId}`);
  if (!p) return null;
  const copyLink = () => {
    void navigator.clipboard?.writeText(objectLink(getState(), "project", p.id));
    toast(t("common.linkCopied"));
  };
  return (
    <aside className="app-peek project-peek" aria-label={t("shell.projectProperties")}>
      <PopupHead
        className="app-peek-head"
        actions={
          <>
            <IconBtn label={t("shell.projectSettings")} icon={<Settings2 size={17} />} onClick={() => openDialog({ type: "project-settings", projectId: p.id, section: "general" })} />
            <IconBtn
              label={t("shell.more")}
              icon={<MoreHorizontal size={18} />}
              expanded={more.isOpen}
              onClick={(e) =>
                more.openBelow(
                  e.currentTarget,
                  [
                    { label: t("common.saveAsTemplate"), icon: <LayoutTemplate size={16} />, opens: true, onSelect: () => openDialog({ type: "save-template", projectId: p.id }) },
                    { label: t("common.copyLink"), icon: <Copy size={16} />, onSelect: copyLink },
                    "divider",
                    doneEntry(p),
                    { label: t("common.archive2"), icon: <Archive size={16} />, onSelect: () => { mutate(t("common.projectArchived"), (d) => { d.projects.find((x) => x.id === p.id)!.archived = true; }); toast(t("common.archived2", { name: p.name })); } },
                  ],
                  t("common.project"),
                )
              }
            />
            {more.element}
          </>
        }
        close={{ icon: <ChevronsRight size={18} />, onClick: () => (onClose ? onClose() : setPropsPeek(false)) }}
      />
      <div className="app-peek-body" ref={bodyScroll}>
        <ProjectIconButton p={p} size={36} />
        <InlineText
          className="app-peek-title"
          ariaLabel={t("bez.label")}
          value={p.name}
          multiline
          onConflict={projectInputConflict}
          onChange={(v) => renameProjectInline(p, v)}
        />
        <ProjectProperties s={s} p={p} />
        <div className="app-peek-section">{t("shell.linked")}</div>
        <ProjectLinks s={s} p={p} />
      </div>
    </aside>
  );
}

/** Emoji eines Projekts, per Klick die Emoji-Auswahl wie in Notion (Studie 8) */
export function ProjectIconButton({ p, size = 20, className = "app-peek-icon" }: { p: Project; size?: number; className?: string }) {
  const pop = usePopover();
  return (
    <>
      <button type="button" className={className} aria-label={t("emoji.change")} data-tip={t("emoji.change")} aria-expanded={pop.isOpen} onClick={(e) => pop.open(e.currentTarget)}>
        <ProjectIcon project={p} size={size} />
      </button>
      {pop.render((close) => <ProjectEmojiPicker project={p} onDone={close} />, { label: t("emoji.change") })}
    </>
  );
}

/** Nummer, Leitung, Team, Variablen und Rollen als Notion-Eigenschaften, direkt bearbeitbar. f{}-Schlüssel per Klick kopierbar. */
export function ProjectProperties({ s, p }: { s: State; p: Project }) {
  const owner = person(s, p.ownerId);
  const members = p.memberIds.map((id) => person(s, id)!).filter(Boolean);
  const setVar = (key: string, value: string) =>
    mutate(t("shell.variableChanged"), (d) => {
      const v = d.projects.find((x) => x.id === p.id)!.variables.find((x) => x.key === key)!;
      v.value = value;
    });
  const menu = useMenu();
  const copy = (token: string) => {
    void navigator.clipboard?.writeText(token);
    toast(t("shell.copied", { token }));
  };
  return (
    <div className="project-props">
      <div className="app-props">
        <span className="app-prop-label">
          <Hash size={16} /> {t("shell.number")}
        </span>
        <span className="app-prop-value">
          <InlineText ariaLabel={t("common.projectNumber")} value={p.number} placeholder={t("common.empty")} className="prop-input app-num" onConflict={projectInputConflict} onChange={(v) => v.trim() !== p.number && projectInputCurrent(p, "number", v) && mutate(t("common.projectNumberChanged"), (d) => { d.projects.find((x) => x.id === p.id)!.number = v.trim(); })} />
        </span>

        <span className="app-prop-label">
          <CircleUser size={16} /> {t("common.projectLead")}
        </span>
        <button
          type="button"
          className="app-prop-value prop-button"
          onClick={(e) =>
            menu.openBelow(
              e.currentTarget,
              [
                ...s.people.map((x) => ({ label: x.name, hint: x.title, icon: <Avatar person={x} size={18} title={false} />, checked: x.id === p.ownerId, onSelect: () => mutate(t("common.projectLeadChanged"), (d) => { d.projects.find((y) => y.id === p.id)!.ownerId = x.id; }) })),
                "divider" as const,
                { label: t("common.noProjectLead"), checked: !owner, onSelect: () => mutate(t("shell.projectLeadRemoved"), (d) => { d.projects.find((y) => y.id === p.id)!.ownerId = ""; }) },
              ],
              t("common.projectLead"),
            )
          }
        >
          {owner ? (
            <>
              <Avatar person={owner} size={20} title={false} /> {owner.name}
            </>
          ) : (
            <span className="app-muted">{t("common.empty")}</span>
          )}
        </button>

        <span className="app-prop-label">
          <Users size={16} /> {t("common.team")}
        </span>
        <button
          type="button"
          className="app-prop-value prop-button"
          onClick={(e) =>
            menu.openBelow(
              e.currentTarget,
              () => {
                const st = getState();
                const cur = st.projects.find((y) => y.id === p.id);
                return st.people.map((x) => ({
                label: x.name,
                hint: x.title,
                icon: <Avatar person={x} size={18} title={false} />,
                checked: !!cur?.memberIds.includes(x.id),
                keepOpen: true,
                onSelect: () =>
                  mutate(t("shell.teamChanged"), (d) => {
                    const proj = d.projects.find((y) => y.id === p.id)!;
                    proj.memberIds = proj.memberIds.includes(x.id) ? proj.memberIds.filter((id) => id !== x.id) : [...proj.memberIds, x.id];
                  }),
                }));
              },
              "Team",
            )
          }
        >
          {members.length ? (
            <>
              <AvatarStack people={members} size={20} max={5} />
              <span className="app-ellipsis app-secondary">{members.map((m) => m.name.split(" ")[0]).join(", ")}</span>
            </>
          ) : (
            <span className="app-muted">{t("common.empty")}</span>
          )}
        </button>

        {p.variables.map((v) => (
          <PropVar key={v.key} v={v} currency={currencyOf(s)} onChange={(value) => setVar(v.key, value)} onCopy={() => copy(localize(`f{variables.${v.key}}`))} />
        ))}
        {p.roles.map((r) => {
          const token = localize(roleToken(r.key, "name"));
          if (r.kind === "person") {
            // interne Rolle: Mitarbeiter
            const who = s.people.find((x) => x.id === r.personIds?.[0]);
            const setPerson = (id: string | null) =>
              mutate(id ? t("common.roleAssigned") : t("shell.roleCleared"), (d) => {
                const proj = d.projects.find((y) => y.id === p.id)!;
                proj.roles.find((y) => y.key === r.key)!.personIds = id ? [id] : [];
                if (id && !proj.memberIds.includes(id)) proj.memberIds.push(id);
              });
            return (
              <PropRow key={r.key} label={r.label} icon={<Users size={16} />} token={token} onCopy={() => copy(token)}>
                <button
                  type="button"
                  className="prop-button"
                  onClick={(e) =>
                    menu.openBelow(
                      e.currentTarget,
                      [
                        ...s.people.map((x) => ({ label: x.name, hint: x.title, checked: r.personIds?.includes(x.id), onSelect: () => setPerson(x.id) })),
                        "divider",
                        { label: t("shell.clearRole"), disabled: !r.personIds?.length, onSelect: () => setPerson(null) },
                      ],
                      r.label,
                    )
                  }
                >
                  {who ? (
                    <>
                      <Avatar person={who} size={20} title={false} /> <span className="app-ellipsis">{who.name}</span>
                    </>
                  ) : (
                    <span className="app-muted">{t("common.empty")}</span>
                  )}
                </button>
              </PropRow>
            );
          }
          const c = s.contacts.find((x) => x.id === r.contactIds[0]);
          return (
            <PropRow key={r.key} label={r.label} icon={<Contact2 size={16} />} token={token} onCopy={() => copy(token)}>
              <button
                type="button"
                className="prop-button"
                onClick={(e) =>
                  menu.openBelow(
                    e.currentTarget,
                    [
                      ...s.contacts
                        .filter((x) => x.status === "confirmed" || x.projectIds.includes(p.id))
                        .map((x) => ({
                          label: x.name,
                          hint: x.organization,
                          checked: r.contactIds.includes(x.id),
                          onSelect: () =>
                            mutate(t("common.roleAssigned"), (d) => {
                              const role = d.projects.find((y) => y.id === p.id)!.roles.find((y) => y.key === r.key)!;
                              role.contactIds = [x.id];
                              const contact = d.contacts.find((y) => y.id === x.id)!;
                              if (!contact.projectIds.includes(p.id)) contact.projectIds.push(p.id);
                            }),
                        })),
                      "divider",
                      { label: t("shell.clearRole"), disabled: !r.contactIds.length, onSelect: () => mutate(t("shell.roleCleared"), (d) => { d.projects.find((y) => y.id === p.id)!.roles.find((y) => y.key === r.key)!.contactIds = []; }) },
                    ],
                    r.label,
                  )
                }
              >
                {c ? (
                  <>
                    <Avatar person={c} size={20} title={false} /> <span className="app-ellipsis">{c.name}</span>
                    {c.organization && <span className="app-muted app-ellipsis">· {c.organization}</span>}
                  </>
                ) : (
                  <span className="app-muted">{t("common.empty")}</span>
                )}
              </button>
            </PropRow>
          );
        })}
      </div>
      <div className="project-props-add">
        <button
          type="button"
          className="app-btn is-ghost"
          onClick={() => {
            const label = t("shell.newVariable");
            mutate(t("shell.variableAdded"), (d) => {
              const proj = d.projects.find((x) => x.id === p.id)!;
              let key = slugKey(label);
              for (let n = 2; proj.variables.some((v) => v.key === key); n += 1) key = `${slugKey(label)}_${n}`;
              proj.variables.push({ key, label, type: "text", value: "" });
            });
            openDialog({ type: "project-settings", projectId: p.id, section: "variables" });
          }}
        >
          <Plus size={16} /> {t("common.property")}
        </button>
        <button type="button" className="app-btn is-ghost" onClick={() => openDialog({ type: "project-settings", projectId: p.id, section: "roles" })}>
          <Contact2 size={16} /> {t("common.roles")}
        </button>
      </div>
      {menu.element}
    </div>
  );
}

/** Wo das Projekt in Microsoft 365 liegt – jeder Eintrag öffnet den passenden Reiter. */
function ProjectLinks({ s, p }: { s: State; p: Project }) {
  const root = s.fileRoots.find((r) => r.kind === "project" && r.projectId === p.id && !r.linked);
  const folders = s.mailFolders.filter((f) => p.outlookFolderIds.includes(f.id));
  const channel = s.channels.find((c) => c.id === p.teamsChannelId);
  const nb = s.notebooks.find((n) => n.id === p.notebookId);
  const rows = [
    { key: "files", icon: <FolderOpen size={16} className="app-fg-yellow" />, label: t("common.folder"), value: root?.location || root?.label || t("common.notSetUp"), go: () => navigate({ projectId: p.id, tab: "files" }) },
    { key: "mail", icon: <Mail size={16} className="app-fg-blue" />, label: "Outlook", value: folders.length ? folders.map((f) => f.name).join(", ") : t("shell.noFolder"), go: () => navigate({ projectId: p.id, tab: "mail" }) },
    { key: "chat", icon: <MessageSquare size={16} className="app-fg-purple" />, label: "Teams", value: channel ? `${s.company.teamName} › ${channel.name}` : t("common.noChannel"), go: () => navigate({ projectId: p.id, tab: "chat" }) },
    { key: "notes", icon: <NotebookPen size={16} className="app-fg-pink" />, label: "OneNote", value: nb?.name ?? t("common.noNotebook"), go: () => navigate({ projectId: p.id, tab: "notes" }) },
  ].filter((r) => tabVisible(s, r.key as TabId));
  return (
    <div className="app-props">
      {rows.map((r) => (
        <PropLink key={r.key} icon={r.icon} label={r.label} value={r.value} go={r.go} />
      ))}
    </div>
  );
}

function PropLink({ icon, label, value, go }: { icon: JSX.Element; label: string; value: string; go: () => void }) {
  return (
    <>
      <span className="app-prop-label">
        {icon} {label}
      </span>
      <button type="button" className="app-prop-value prop-button" onClick={go} data-tip={t("common.open3", { label })}>
        <span className="app-ellipsis">{value}</span>
      </button>
    </>
  );
}

function PropRow({ label, icon, children, token, onCopy }: { label: string; icon: JSX.Element; children: React.ReactNode; token: string; onCopy: () => void }) {
  return (
    <>
      <span className="app-prop-label prop-label-copy" data-tip={t("shell.copy2", { token })} onClick={onCopy} role="button" tabIndex={0} onKeyDown={onActivate(onCopy)}>
        {icon} <span className="app-ellipsis">{label}</span>
      </span>
      <span className="app-prop-value">{children}</span>
    </>
  );
}

function PropVar({ v, currency, onChange, onCopy }: { v: Variable; currency: string; onChange: (value: string) => void; onCopy: () => void }) {
  const icon = v.type === "date" ? <CalendarDays size={16} /> : v.type === "money" ? <span className="prop-glyph">{currencySymbol(currency)}</span> : v.type === "number" ? <Hash size={16} /> : <FileText size={16} />;
  const [editing, setEditing] = useState(false);
  return (
    <PropRow label={v.label} icon={icon} token={localize(`f{variables.${v.key}}`)} onCopy={onCopy}>
      {v.type === "date" ? (
        <DateField bare clearable label={v.label} placeholder={t("common.empty")} value={v.value || undefined} onChange={(k) => onChange(k ?? "")} />
      ) : v.type === "boolean" ? (
        <Checkbox label={v.label} checked={v.value === "true"} onChange={(on) => onChange(String(on))} />
      ) : editing ? (
        <InlineText autoFocus ariaLabel={v.label} value={v.value} className="prop-input" onChange={onChange} onDone={() => setEditing(false)} />
      ) : hasLink(v.value) ? (
        // Adresse im Wert (Portal, Planablage …): klickbar wie in Aufgaben-Notizen; Klick daneben bearbeitet (#297)
        <InlineText ariaLabel={v.label} value={v.value} className="prop-input" renderText={(x) => <LocLinks text={x} />} onChange={onChange} />
      ) : (
        <button type="button" className="prop-button" onClick={() => setEditing(true)}>
          {v.value ? <span className="app-ellipsis">{formatValue(v, currency)}</span> : <span className="app-muted">{t("common.empty")}</span>}
        </button>
      )}
    </PropRow>
  );
}
