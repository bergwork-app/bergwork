// Projekteinstellungen: Allgemein, Status (Ablauf des Projekts), Eigenschaften (f{variables.*}), Rollen (f{roles.*}), Verknüpfungen (Ordner,
// lokaler Sync-Ordner, Outlook-Ordner je Postfach, Kanal, OneNote, Planner), Automationen.

import { AlignButton, projectInputConflict, projectInputCurrent } from "../onboarding/naming";
import { bezeichnungProblem, nameFor, renameProject, siblingNames } from "../../domain/naming";
import { moduleOn } from "../../domain/modules";
import { fmtDateTime } from "../../domain/dates";
import { bucketsOf, projectTitle } from "../../domain/selectors";
import { addBucket, deleteBucket, reorderBucket, setBucketStatus } from "../../domain/tasks";
import { run } from "../tasks/actions";
import { DeleteStatusDialog, StatusEditor } from "../tasks/StatusEditor";
import { workflowNotice } from "../tasks/workflowNotice";
import { platform } from "../../platform";
import { pickFolder } from "../../platform/filesync";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Columns3, Copy, FolderOpen, Mail, MessageSquare, NotebookPen, Plus, RefreshCw, Trash2 } from "../../ui/icons";
import type { DialogProps } from "../registry";
import type { ID, Project, ProjectLinkOptions, State } from "../../domain/types";
import { mutate, useAppState } from "../../store/store";
import { toast } from "../../store/ui";
import { LevelAutomations } from "../automations/LevelAutomationsLazy";
import { canonicalize, localize, roleToken, slugKey, VARIABLE_TYPES } from "../../domain/templates";
import { Avatar, Btn, Checkbox, Dialog, FormRow, IconBtn, ProjectIcon, Segments, useMobile } from "../../ui/primitives";
import { SelectMenu, useMenu, type MenuEntry } from "../../ui/menu";
import { openDocEntry } from "../m365/open-doc";
import { AppMark } from "../m365/OpenIn";
import { usePopover } from "../../ui/popover";
import { ProjectEmojiPicker } from "../../shell/ProjectEmojiPicker";
import { emojiLabel, projectEmoji } from "../../ui/emoji";
import { DateField } from "../tasks/datefields";
import { projectChannel, projectChannelSource, setProjectChannel, teamChannels } from "../../domain/chat";
import { oneNoteLink, plannerPlan, teamsConversation } from "../../domain/m365";
import {
  chooseLocalPath, linkProjectFolder, createProjectChannel, createProjectNotes, currentDevice, isMobileDevice, linksFor, localPathOf, setOutlookFolder, storageUrl, syncLibrary,
} from "../../domain/workspace";
import { ExtLink, LinksEditor, Section, SetRow, StorageText, Toggle, linksSummary } from "../onboarding/fields";
import "./projects.css";
import { contactSuggestionsOf } from "../../domain/mail";
import { t as tr } from "../../i18n";
import { assignNumberAction } from "./numberAction";
import { canAssignNumber, suggestNumber } from "../../domain/numbering";
import "../../i18n/ansichten";

type Area = "general" | "statuses" | "variables" | "roles" | "links" | "automations";

export default function ProjectSettingsDialog({ request, onClose }: DialogProps<{ type: "project-settings"; projectId: ID; section?: Area }>) {
  const s = useAppState();
  const p = s.projects.find((x) => x.id === request.projectId);
  const [section, setSection] = useState<Area>(request.section ?? "general");
  const menu = useMenu();
  const mobile = useMobile();
  if (!p) return null;
  // Für Fortgeschrittene (Rechtsklick, Rückmeldung 24.11.2026): die Dateien des Projekts selbst öffnen; Eingabefelder
  // behalten ihr eigenes Kontextmenü
  const files = (): MenuEntry[] => [
    openDocEntry(s, { kind: "project", projectId: p.id, file: "projekt.json" }, mobile),
    p.contactCards || p.stamps || p.conflicts ? openDocEntry(s, { kind: "project", projectId: p.id, file: "projekt-team.json" }, mobile) : null,
    Object.keys(s.mailLinks?.[p.id]?.entries ?? {}).length ? openDocEntry(s, { kind: "project", projectId: p.id, file: "mails.json" }, mobile) : null,
  ];
  const edit = (label: string, fn: (proj: Project, d: State) => void) => mutate(label, (d) => fn(d.projects.find((x) => x.id === p.id)!, d));
  return (
    <Dialog title={p.name} icon={<ProjectIcon project={p} size={18} />} onClose={onClose} width={760} className="ps-dialog" footer={<Btn variant="primary" onClick={onClose}>{tr("common.done")}</Btn>}>
      <Segments
        label={tr("common.scope")}
        value={section}
        onChange={setSection}
        options={[
          { value: "general", label: tr("projects.general") },
          { value: "statuses", label: tr("status.statuses") },
          { value: "variables", label: tr("common.properties") },
          { value: "roles", label: tr("common.roles") },
          { value: "links", label: tr("common.links") },
          { value: "automations", label: tr("shell.automations") },
        ]}
      />
      <div className="ps-body" onContextMenu={(e) => !(e.target as HTMLElement).closest("input, textarea, select, [contenteditable]") && menu.openAt(e, files(), p.name)}>
        {section === "general" && <General s={s} p={p} edit={edit} />}
        {section === "statuses" && <Statuses s={s} p={p} />}
        {section === "variables" && <Variables p={p} edit={edit} />}
        {section === "roles" && <Roles s={s} p={p} edit={edit} />}
        {section === "links" && <Links s={s} p={p} />}
        {section === "automations" && <Automations s={s} p={p} />}
      </div>
      {menu.element}
    </Dialog>
  );
}

type Edit = (label: string, fn: (proj: Project, d: State) => void) => void;

/**
 * Eingabe, die erst beim Verlassen oder Enter übernimmt (nicht je Tastendruck): Name/Nummer gehen an Microsoft
 * (Plan-Titel, Ordner) – ein Zwischenstand oder leerer Name darf dort nie ankommen. Leer → alter Wert zurück.
 */
/** Speichert beim Verlassen bzw. Enter (ein Rückgängig-Schritt je Eingabe, nicht je Taste); leer = alter Wert, außer `allowEmpty` */
function CommitInput({ value, placeholder, onCommit, onConflict, ariaLabel, type, allowEmpty }: { value: string; placeholder?: string; onCommit: (v: string) => void; onConflict?: (v: string) => void; ariaLabel?: string; type?: "text" | "number"; allowEmpty?: boolean }) {
  const [v, setV] = useState(value);
  const base = useRef<string | null>(null);
  useEffect(() => {
    if (base.current !== null && v !== base.current && v !== value) return;
    base.current = null;
    setV(value);
  }, [value]);
  const change = (next: string) => {
    if (onConflict) base.current ??= value;
    setV(next);
  };
  const commit = () => {
    const before = base.current;
    base.current = null;
    if (onConflict && before !== null && before !== value) {
      if (v !== before && v.trim() !== value) onConflict(v);
      setV(value);
      return;
    }
    onCommit(v);
    if (!v.trim() && !allowEmpty) setV(value);
  };
  return <input className="app-input" aria-label={ariaLabel} type={type} value={v} placeholder={placeholder} onChange={(e) => change(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />;
}

function General({ s, p, edit }: { s: State; p: Project; edit: Edit }) {
  const dup = !!p.number.trim() && s.projects.some((x) => x.id !== p.id && x.number === p.number);
  const iconPop = usePopover();
  const [nameProblem, setNameProblem] = useState<string | null>(null);
  return (
    <>
      <FormRow label={tr("bez.label")} hint={nameProblem ? <span style={{ color: "var(--app-danger)" }}>{nameProblem}</span> : tr("bez.hint")}>
        <CommitInput
          value={p.name}
          onConflict={projectInputConflict}
          onCommit={(v) => {
            if (!projectInputCurrent(p, "name", v)) return;
            // Bezeichnung = Ordnername: erst prüfen, dann umbenennen (Ordner beim Abgleich, Outlook-Ordner ziehen mit)
            const problem = v.trim() && v.trim() !== p.name ? bezeichnungProblem(v, siblingNames(s, p.id)) : null;
            setNameProblem(problem);
            if (!problem && v.trim() && v.trim() !== p.name) edit(tr("common.projectRenamed"), (_x, d) => void renameProject(d, p.id, v));
          }}
        />
      </FormRow>
      <FormRow label={tr("common.projectNumber")} hint={dup ? <span style={{ color: "var(--app-danger)" }}>{tr("projects.numberIsAlreadyTaken")}</span> : undefined}>
        <span className="ps-number">
          <CommitInput value={p.number} onConflict={projectInputConflict} placeholder={canAssignNumber(s, p.id) ? suggestNumber(s, p.templateId) : undefined} onCommit={(v) => v.trim() !== p.number && projectInputCurrent(p, "number", v) && edit(tr("common.projectNumberChanged"), (x) => (x.number = v.trim()))} />
          {canAssignNumber(s, p.id) && <Btn onClick={() => assignNumberAction(p.id)}>{tr("projectNumber.assign")}</Btn>}
        </span>
      </FormRow>
      <div className="app-form-row">
        <span className="app-form-label">{tr("common.icon")}</span>
        <span className="app-form-value">
          <button type="button" className="app-select app-input ps-icon-pick" aria-label={tr("common.changeEmoji")} aria-haspopup="dialog" aria-expanded={iconPop.isOpen} onClick={(e) => iconPop.open(e.currentTarget)}>
            <ProjectIcon project={p} size={18} />
            <span className="app-ellipsis">{emojiLabel(projectEmoji(p))}</span>
            <ChevronDown size={14} className="app-select-chevron" aria-hidden />
          </button>
          {iconPop.render((close) => <ProjectEmojiPicker project={p} onDone={close} />, { label: tr("common.changeEmoji") })}
        </span>
      </div>
      <FormRow label={tr("common.team")}>
        <span className="np-people">
          {s.people.map((u) => {
            const on = p.memberIds.includes(u.id);
            return (
              <button key={u.id} type="button" className={`np-person${on ? " is-on" : ""}`} aria-pressed={on} data-tip={u.name} onClick={() => edit(on ? tr("projects.removedFromTeam") : tr("projects.addedToTeam"), (x) => (x.memberIds = on ? x.memberIds.filter((m) => m !== u.id) : [...x.memberIds, u.id]))}>
                <Avatar person={u} size={24} title={false} />
              </button>
            );
          })}
        </span>
      </FormRow>
      <FormRow label={tr("common.archived")}>
        <Checkbox checked={p.archived} label={tr("common.archived")} onChange={(v) => edit(v ? tr("common.projectArchived") : tr("common.projectRestored"), (x) => (x.archived = v))} />
      </FormRow>
    </>
  );
}

/** Ablauf des Projekts (Buckets in Planner): Name, Symbol, Farbe, Grundart, Eigenschaften, Reihenfolge */
function Statuses({ s, p }: { s: State; p: Project }) {
  const buckets = bucketsOf(s, p.id);
  const [deleting, setDeleting] = useState<ID | null>(null);
  const count = (id: ID) => s.tasks.filter((t) => t.bucketId === id && !t.deleted).length;
  const del = buckets.find((b) => b.id === deleting);
  return (
    <>
      <StatusEditor
        rows={buckets.map((b) => ({ key: b.id, def: b, count: count(b.id) }))}
        notice={workflowNotice(buckets.map((b) => ({ key: b.id, def: b })), "project")}
        onPatch={(id, patch, label) => run(label, (d) => setBucketStatus(d, id, patch))}
        onMove={(id, index) => mutate(tr("status.moved"), (d) => reorderBucket(d, id, index))}
        onAdd={() =>
          mutate(tr("status.created"), (d) => {
            // vor den erledigten/verworfenen Status einfügen
            const open = bucketsOf(d, p.id).filter((b) => b.kind !== "done" && b.kind !== "canceled");
            addBucket(d, p.id, { name: tr("status.newStatus"), kind: "open" }, open.at(-1)?.id);
          })
        }
        onDelete={setDeleting}
      />
      {del && (
        <DeleteStatusDialog
          name={del.name}
          count={count(del.id)}
          targets={buckets.filter((b) => b.id !== del.id).map((b) => ({ key: b.id, def: b }))}
          initial={buckets.find((b) => b.id !== del.id && b.kind === del.kind)?.id ?? buckets.find((b) => b.isDefault && b.id !== del.id)?.id}
          onClose={() => setDeleting(null)}
          onConfirm={(target) => !!run(tr("status.deleted"), (d) => deleteBucket(d, del.id, target))?.ok}
        />
      )}
    </>
  );
}

function Variables({ p, edit }: { p: Project; edit: Edit }) {
  const copy = (t: string) => {
    void navigator.clipboard?.writeText(t);
    toast(tr("projects.copied", { t }));
  };
  return (
    <div className="ps-table">
      <div className="ps-row ps-headrow">
        <span>{tr("common.name")}</span>
        <span>{tr("common.type2")}</span>
        <span>{tr("projects.value")}</span>
        <span>{tr("common.placeholder")}</span>
        <span />
      </div>
      {p.variables.map((v, i) => (
        <div key={i} className="ps-row">
          <CommitInput
            ariaLabel={tr("common.name")}
            value={v.label}
            onCommit={(label) =>
              label.trim() &&
              label !== v.label &&
              edit(tr("projects.propertyRenamed"), (x, d) => {
                x.variables[i]!.label = label.trim();
                const old = x.variables[i]!.key;
                const fresh = slugKey(x.variables[i]!.label) || old;
                if (fresh === old || x.variables.some((y, j) => j !== i && y.key === fresh)) return;
                x.variables[i]!.key = fresh;
                // Referenzen in Projekt-Entwürfen mitziehen (beide Schreibweisen, gespeichert wird sprachneutral)
                const swap = (text: string) => canonicalize(text).split(`f{variables.${old}}`).join(`f{variables.${fresh}}`);
                for (const m of d.mails) if (m.templateSource && d.conversations[m.conversationId] === x.id) {
                  m.templateSource.body = swap(m.templateSource.body);
                  m.templateSource.subject = swap(m.templateSource.subject);
                  if (m.templateSource.to) m.templateSource.to = swap(m.templateSource.to);
                }
              })
            }
          />
          <SelectMenu label={tr("common.type2")} value={v.type} options={VARIABLE_TYPES.map((t) => ({ value: t.type, label: t.label }))} onChange={(type) => edit(tr("projects.typeChanged"), (x) => (x.variables[i]!.type = type))} />
          {v.type === "boolean" ? (
            <Checkbox checked={v.value === "true"} label={tr("projects.value")} onChange={(on) => edit(tr("projects.valueChanged"), (x) => (x.variables[i]!.value = String(on)))} />
          ) : v.type === "date" ? (
            <DateField clearable label={tr("projects.value")} placeholder={tr("common.empty")} value={v.value || undefined} onChange={(k) => edit(tr("projects.valueChanged"), (x) => (x.variables[i]!.value = k ?? ""))} />
          ) : (
            <CommitInput allowEmpty ariaLabel={tr("projects.value")} type={v.type === "number" || v.type === "money" ? "number" : "text"} value={v.value} onCommit={(val) => val !== v.value && edit(tr("projects.valueChanged"), (x) => (x.variables[i]!.value = val))} />
          )}
          <button type="button" className="ps-token" data-tip={tr("common.copy")} onClick={() => copy(localize(`f{variables.${v.key}}`))}>
            {localize(`f{variables.${v.key}}`)} <Copy size={12} />
          </button>
          <IconBtn label={tr("common.remove")} icon={<Trash2 size={14} />} onClick={() => edit(tr("projects.propertyRemoved"), (x) => x.variables.splice(i, 1))} />
        </div>
      ))}
      <button
        type="button"
        className="app-btn is-ghost ps-add"
        onClick={() =>
          edit(tr("projects.propertyAdded"), (x) => {
            let key = "eigenschaft";
            for (let n = 2; x.variables.some((v) => v.key === key); n += 1) key = `eigenschaft_${n}`;
            x.variables.push({ key, label: tr("projects.newProperty"), type: "text", value: "" });
          })
        }
      >
        <Plus size={14} /> {tr("common.property")}
      </button>
    </div>
  );
}

function Roles({ s, p, edit }: { s: State; p: Project; edit: Edit }) {
  return (
    <div className="ps-table">
      <div className="ps-row ps-headrow is-roles">
        <span>{tr("common.role")}</span>
        <span>{tr("templates.filledBy")}</span>
        <span>{tr("projects.required")}</span>
        <span>{tr("common.placeholder")}</span>
        <span />
      </div>
      {/* Projektleitung: Standardrolle jedes Projekts (intern, nicht entfernbar) */}
      <div className="ps-row is-roles is-lead">
        <span className="ps-role-fixed">{tr("common.projectLead")}</span>
        <SelectMenu
          label={tr("common.projectLead")}
          value={p.ownerId}
          placeholder={tr("projects.nobody")}
          options={[{ value: "", label: tr("projects.nobody") }, ...s.people.map((u) => ({ value: u.id, label: u.name, icon: <Avatar person={u} size={18} title={false} />, hint: tr("templates.rolePerson") }))]}
          onChange={(v) => edit(tr("common.projectLeadChanged"), (x) => { x.ownerId = v; if (v && !x.memberIds.includes(v)) x.memberIds.push(v); })}
        />
        <span />
        <code className="ps-token">{localize(roleToken("lead", "name"))}</code>
        <span />
      </div>
      {/* Widerspruch bei der Projektleitung (gleichzeitig gesetzt oder von älterem App-Stand überschrieben): sichtbar,
          bis jemand wählt – Übernehmen setzt den anderen Wert, Behalten bestätigt den geltenden */}
      {/* Andere Felder gleichzeitig geändert (Variablen, Rollen …): die frühere Fassung gilt, die andere bleibt sichtbar */}
      {Object.entries(p.conflicts ?? {})
        .filter(([k]) => k !== "ownerId")
        .flatMap(([k, list]) => Object.entries(list).map(([who, c]) => ({ k, c, who })))
        .map(({ k, c, who }) => (
          <div key={`conflict-${k}-${who}`} className="ps-lead-conflict">
            <span>{tr("projects.fieldConflict", { field: k === "variables" ? tr("common.variablesRoles") : k === "roles" ? tr("common.roles") : k, by: c.byName ?? s.people.find((u) => u.id === c.by)?.name ?? c.by })}</span>
            <Btn variant="ghost" onClick={() => edit(tr("projects.conflictResolved"), (x) => { const rest = { ...(x.conflicts ?? {}) }; const left = { ...(rest[k] ?? {}) }; delete left[who]; if (Object.keys(left).length) rest[k] = left; else delete rest[k]; x.conflicts = Object.keys(rest).length ? rest : undefined; })}>{tr("projects.leadKeep")}</Btn>
          </div>
        ))}
      {Object.entries(p.conflicts?.ownerId ?? {}).map(([who, c]) => {
        const name = (id: unknown) => s.people.find((u) => u.id === id)?.name ?? (id ? String(id) : tr("projects.nobody"));
        const by = c.byName ?? name(c.by);
        return (
          <div key={`lead-conflict-${who}`} className="ps-lead-conflict">
            <span>{c.overwritten ? tr("projects.leadWasOverwritten", { name: name(c.value), by }) : tr("projects.leadAlsoSet", { name: name(c.value), by })}</span>
            <Btn onClick={() => edit(tr("common.projectLeadChanged"), (x) => { x.ownerId = String(c.value ?? ""); if (x.ownerId && !x.memberIds.includes(x.ownerId)) x.memberIds.push(x.ownerId); delete x.conflicts; })}>{tr("projects.leadTakeOver")}</Btn>
            <Btn variant="ghost" onClick={() => edit(tr("common.projectLeadChanged"), (x, d) => { const rest = { ...(x.conflicts ?? {}) }; delete rest.ownerId; x.conflicts = Object.keys(rest).length ? rest : undefined; x.stamps = { ...(x.stamps ?? {}), ownerId: { value: x.ownerId, by: d.me, byName: d.people.find((u) => u.id === d.me)?.name, at: new Date().toISOString() } }; })}>{tr("projects.leadKeep")}</Btn>
          </div>
        );
      })}
      {p.roles.map((r, i) => (
        <div key={i} className="ps-row is-roles">
          <input className="app-input" aria-label={tr("common.role")} value={r.label} onChange={(e) => edit(tr("projects.roleRenamed"), (x) => (x.roles[i]!.label = e.target.value))} />
          {/* Kontaktrolle (extern) oder interne Rolle (Mitarbeiter) – die Wahl bestimmt die Art */}
          <SelectMenu
            label={tr("templates.filledBy")}
            value={(r.kind === "person" ? r.personIds?.[0] : r.contactIds[0]) ?? ""}
            placeholder={tr("templates.chooseContactOrPerson")}
            options={[
              { value: "", label: tr("projects.nobody") },
              ...s.people.map((x) => ({ value: x.id, label: x.name, icon: <Avatar person={x} size={18} title={false} />, hint: tr("templates.rolePerson") })),
              ...s.contacts
                .slice()
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((c) => ({ value: c.id, label: c.name, icon: <Avatar person={c} size={18} title={false} />, hint: c.organization })),
            ]}
            render={(o) => (o?.value ? <>{o.icon}<span className="app-ellipsis">{o.label}</span></> : <span className="app-ellipsis app-muted">{tr("templates.chooseContactOrPerson")}</span>)}
            onChange={(v) =>
              edit(tr("common.roleAssigned"), (x, d) => {
                const role = x.roles[i]!;
                if (d.people.some((y) => y.id === v)) {
                  role.kind = "person";
                  role.personIds = [v];
                  role.contactIds = [];
                  if (!x.memberIds.includes(v)) x.memberIds.push(v);
                  return;
                }
                if (!v && role.kind === "person") {
                  role.personIds = [];
                  return;
                }
                delete role.kind;
                delete role.personIds;
                role.contactIds = v ? [v] : [];
                const c = d.contacts.find((y) => y.id === v);
                if (c && !c.projectIds.includes(x.id)) c.projectIds.push(x.id);
              })
            }
          />
          <Checkbox checked={!!r.required} label={tr("projects.required")} onChange={(v) => edit(tr("projects.roleChanged"), (x) => (x.roles[i]!.required = v))} />
          <code className="ps-token">{localize(roleToken(r.key, "name"))}</code>
          <IconBtn label={tr("common.remove")} icon={<Trash2 size={14} />} onClick={() => edit(tr("common.roleRemoved"), (x) => x.roles.splice(i, 1))} />
        </div>
      ))}
      <button
        type="button"
        className="app-btn is-ghost ps-add"
        onClick={() =>
          edit(tr("projects.roleAdded"), (x) => {
            let key = "rolle";
            for (let n = 2; x.roles.some((v) => v.key === key); n += 1) key = `rolle_${n}`;
            x.roles.push({ key, label: tr("projects.newRole"), contactIds: [] });
          })
        }
      >
        <Plus size={14} /> {tr("common.role")}
      </button>
    </div>
  );
}

function Links({ s, p }: { s: State; p: Project }) {
  const mobile = useMobile();
  const root = s.fileRoots.find((r) => r.id === `root:${p.id}`);
  const device = currentDevice(s, mobile);
  const local = root && device ? localPathOf(s, root.id, device.id) : null;
  const [editLocal, setEditLocal] = useState<string | null>(null);
  const boxes = s.mailboxes.filter((m) => m.kind === "shared" || (m.ownerId && p.memberIds.includes(m.ownerId)));
  const channel = projectChannel(s, p.id);
  const nb = s.notebooks.find((n) => n.id === p.notebookId);
  const section = s.sections.find((x) => x.id === p.noteSectionId);
  const log = s.sync.filter((e) => e.text.includes(p.number) || e.text.includes(p.name)).slice(-6).reverse();
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text);
    toast(tr("common.pathCopied"));
  };
  return (
    <>
      <Section title={tr("common.folder")} actions={root?.storage ? <ExtLink app="sharepoint" href={storageUrl(root.storage)} quiet>{tr("common.openInSharepoint")}</ExtLink> : undefined}>
        {root?.storage ? (
          <SetRow icon={<FolderOpen size={16} className="app-fg-blue" />} label={<StorageText loc={root.storage} bare />} hint={storageUrl(root.storage)}>
            <IconBtn small label={tr("projects.copyAddress")} icon={<Copy size={13} />} onClick={() => copy(storageUrl(root.storage!))} />
          </SetRow>
        ) : (
          <SetRow icon={<FolderOpen size={16} />} label={root?.location ?? tr("common.noProjectFolder")}>
            {!root && (
              <Btn icon={<Plus size={14} />} onClick={() => mutate(tr("common.projectFolderCreated"), (d) => void linkProjectFolder(d, p.id))}>
                {tr("common.createFolder")}
              </Btn>
            )}
          </SetRow>
        )}
        {device && root && (
          <SetRow
            label={tr("projects.on", { name: device.name })}
            hint={
              editLocal !== null ? undefined : local ? (
                <span className="ob-path">{local.path}</span>
              ) : isMobileDevice(device) ? (
                tr("projects.onlineOnly")
              ) : (
                tr("common.notSynced")
              )
            }
          >
            {editLocal !== null ? (
              <form
                className="ob-inline-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  mutate(tr("projects.localFolderChosen"), (d) => chooseLocalPath(d, root.id, device.id, editLocal));
                  setEditLocal(null);
                }}
              >
                <input className="app-input ob-path-input" autoFocus aria-label={tr("common.localFolder")} value={editLocal} onChange={(e) => setEditLocal(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setEditLocal(null))} />
                <Btn type="submit" variant="primary">
                  {tr("common.save")}
                </Btn>
              </form>
            ) : isMobileDevice(device) ? (
              <span className="app-tag is-blue">{tr("common.online")}</span>
            ) : (
              <>
                {local?.source === "chosen" && (
                  <Btn variant="ghost" onClick={() => mutate(tr("projects.localFolderAutomatic"), (d) => chooseLocalPath(d, root.id, device.id, null))}>
                    {tr("common.automatic")}
                  </Btn>
                )}
                {!local && root.storage && (
                  <Btn icon={<RefreshCw size={14} />} onClick={() => mutate(tr("common.synced"), (d) => syncLibrary(d, device.id, root.storage!))}>
                    {tr("common.sync")}
                  </Btn>
                )}
                <Btn
                  variant="ghost"
                  onClick={() =>
                    // App: Ordner im Systemdialog wählen; Web-Vorschau: Pfad eintippen
                    platform.files
                      ? void pickFolder(tr("projects.folderFor", { project: projectTitle(p, s) }), local?.path).then((path) => path && mutate(tr("projects.localFolderChosen"), (d) => chooseLocalPath(d, root.id, device.id, path)))
                      : setEditLocal(local?.path ?? "")
                  }
                >
                  {tr("common.otherFolder")}
                </Btn>
              </>
            )}
          </SetRow>
        )}
      </Section>
      <Section title={tr("common.outlookFolder")} actions={<AlignButton s={s} projectIds={[p.id]} />}>
        {boxes.map((m) => {
          const on = p.outlookFolderIds.includes(`${m.id}:p:${p.id}`);
          const folder = s.mailFolders.find((f) => f.id === `${m.id}:p:${p.id}`);
          return (
            <SetRow key={m.id} icon={<Mail size={16} />} label={m.name} hint={on ? tr("projects.projects", { address: m.address, project: folder?.name ?? nameFor(s, "outlook", p) }) : m.address}>
              <Toggle label={tr("projects.outlookFolder", { address: m.address })} on={on} onChange={(v) => mutate(v ? tr("common.outlookFolderCreated") : tr("projects.outlookFolderRemoved"), (d) => setOutlookFolder(d, p.id, m.id, v))} />
            </SetRow>
          );
        })}
      </Section>
      {moduleOn(s, "chat") && <Section title="Teams">
        {/* Kanal ↔ Projekt sichtbar und selbst wählbar (Grundsatz 7): früher still über den gleichen Namen */}
        <SetRow icon={<MessageSquare size={16} />} label={tr("teams.projectChannel")} hint={channel ? `${s.company.teamName} › ${channel.name} · ${projectChannelSource(s, p.id) === "name" ? tr("teams.link.name") : tr("teams.link.stored")}` : s.company.teamName}>
          <SelectMenu
            label={tr("teams.projectChannel")}
            value={channel?.id ?? ""}
            options={[{ value: "", label: tr("teams.noChannelChoice") }, ...teamChannels(s).filter((c) => !c.projectId || c.projectId === p.id).map((c) => ({ value: c.id, label: c.name, icon: <AppMark app="teams" /> }))]}
            onChange={(id) => mutate(id ? tr("teams.channelLinked") : tr("teams.channelUnlinked"), (d) => setProjectChannel(d, p.id, id || null))}
          />
          {channel ? (
            <ExtLink app="teams" href={teamsConversation(s, channel)} quiet>
              {tr("common.openInTeams")}
            </ExtLink>
          ) : (
            <Btn onClick={() => mutate(tr("projects.channelCreated"), (d) => void createProjectChannel(d, p.id))}>{tr("common.createChannel")}</Btn>
          )}
        </SetRow>
      </Section>}
      {moduleOn(s, "notes") && <Section title="OneNote">
        <SetRow icon={<NotebookPen size={16} />} label={nb ? (section ? section.name : nb.name) : tr("common.noNotebook")} hint={nb ? (section ? tr("projects.sectionIn", { name: nb.name }) : tr("common.notebook")) : undefined}>
          {nb && !oneNoteLink(s, nb, section) ? (
            <span className="app-muted">{tr("notes.beingCreated")}</span>
          ) : nb ? (
            <ExtLink app="onenote" href={oneNoteLink(s, nb, section)!} quiet>
              {tr("common.openInOnenote")}
            </ExtLink>
          ) : (
            <>
              <Btn variant="ghost" onClick={() => mutate(tr("projects.sectionCreated"), (d) => void createProjectNotes(d, p.id, "section"))}>
                {tr("common.sectionInTheTeamNotebook")}
              </Btn>
              <Btn onClick={() => mutate(tr("projects.notebookCreated"), (d) => void createProjectNotes(d, p.id, "notebook"))}>{tr("common.createNotebook")}</Btn>
            </>
          )}
        </SetRow>
      </Section>}
      {moduleOn(s, "tasks") && <Section title="Planner">
        <SetRow icon={<Columns3 size={16} />} label={tr("projects.bucketsTasks", { count: s.buckets.filter((b) => b.projectId === p.id).length, count2: s.tasks.filter((t) => t.projectId === p.id && !t.deleted).length })}>
          <ExtLink app="planner" href={plannerPlan(s, p)} quiet>
            {tr("common.openInPlanner")}
          </ExtLink>
        </SetRow>
      </Section>}
      <LinkOptions s={s} p={p} />
      {log.length > 0 && (
        <div className="ps-log">
          {log.map((e) => (
            <div key={e.id}>
              <span className="app-muted app-num">{fmtDateTime(e.at)}</span> {e.text}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * Was für dieses Projekt in Microsoft 365 angelegt wird (`projekt.json` `links`): bisher nur beim Anlegen wählbar
 * (Rückmeldung 24.11.2026: jede Angabe der Dateien hat einen Ort in der UI). Zusammenfassung, aufklappbar; „Vorgabe“ =
 * Vorlage bzw. Unternehmen.
 */
function LinkOptions({ s, p }: { s: State; p: Project }) {
  const [open, setOpen] = useState(false);
  const links = p.links ?? linksFor(s, p.templateId);
  const set = (next: ProjectLinkOptions | null) =>
    mutate(tr("projects.linkOptionsChanged"), (d) => {
      const x = d.projects.find((y) => y.id === p.id);
      if (!x) return;
      if (next) x.links = next;
      else delete x.links;
    });
  return (
    <Section
      title={tr("projects.linkOptions")}
      actions={open ? (p.links ? <Btn variant="ghost" onClick={() => set(null)}>{tr("projects.default")}</Btn> : <span className="app-muted">{p.templateId && s.templates.find((t) => t.id === p.templateId)?.links ? tr("common.fromTemplate") : tr("projects.companyDefault")}</span>) : <Btn variant="ghost" onClick={() => setOpen(true)}>{tr("common.edit")}</Btn>}
    >
      {open ? <LinksEditor links={links} teamName={s.company.teamName} onChange={set} /> : <SetRow label={linksSummary(links) || tr("onboarding.none")} />}
    </Section>
  );
}

// Reiter „Automationen“ (Rückmeldung 23.11.2026): alle, die auf dem Projekt wirken (Unternehmen, Vorlage, persönlich,
// Projekt), mit Schalter und „Wieder erben“; Ordnerrollen und Anhang-Regel stehen hier nicht mehr (Eingangsordner:
// Muster der Unternehmenseinstellung, domain/files-drop.ts)
function Automations({ s, p }: { s: State; p: Project }) {
  return (
    <>
      <LevelAutomations s={s} level={{ kind: "project", id: p.id }} />
      <Section title={tr("common.contacts")}>
        <SetRow label={tr("work.contactSuggestions")} tip={tr("work.contactSuggestionsHint")}>
          <SelectMenu
            className="ob-select"
            label={tr("work.contactSuggestions")}
            value={p.contactSuggestions === undefined ? "company" : p.contactSuggestions ? "on" : "off"}
            options={[
              { value: "company", label: tr("behavior.likeCompany", { value: contactSuggestionsOf(s).enabled ? tr("behavior.on") : tr("behavior.off") }) },
              { value: "on", label: tr("behavior.on") },
              { value: "off", label: tr("behavior.off") },
            ]}
            onChange={(v) =>
              mutate(tr("work.projectContactSuggestionsChanged"), (d) => {
                const x = d.projects.find((y) => y.id === p.id);
                if (!x) return;
                if (v === "company") delete x.contactSuggestions;
                else x.contactSuggestions = v === "on";
              })
            }
          />
        </SetRow>
      </Section>
    </>
  );
}
