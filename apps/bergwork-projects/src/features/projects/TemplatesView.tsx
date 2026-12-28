// Unternehmen › Vorlagen: Liste, Detail als Seite (Struktur, Aufgaben, Eigenschaften, Rollen, Entwürfe).

import { Fragment, useState } from "react";
import { ArrowLeft, CheckSquare, Columns3, Contact2, Copy, FileText, Folder, Hash, ListPlus, Square, Link2, Mail, MoreHorizontal, NotebookPen, Plus, Power, Search, Tag as TagIcon, Trash2, Variable as VariableIcon, Zap } from "../../ui/icons";
import type { ViewProps } from "../registry";
import type { ProjectTemplate, State } from "../../domain/types";
import { mutate, uid, useAppState } from "../../store/store";
import { navigate, openItem, selectItem, usePaneNav } from "../../store/nav";
import { confirmAction, openDialog, toast } from "../../store/ui";
import { person } from "../../domain/selectors";
import { hasRight } from "../../domain/onboarding";
import { companySetup } from "../../domain/workspace";
import { LevelAutomations } from "../automations/LevelAutomationsLazy";
import { LinksEditor, NumberSchemeEditor, SetRow, Toggle, linksSummary } from "../onboarding/fields";
import { addTemplateVariable, assigneeRoles, canonicalize, defaultTemplateDraft, displayPath, localize, renameTemplateVariable, roleToken, slugKey, VARIABLE_TYPES } from "../../domain/templates";
import { defaultNumberScheme, numberSchemeOf } from "../../domain/numbering";
import { FolderTreeEditor } from "./FolderTreeEditor";
import { moduleOn, withModules } from "../../domain/modules";
import { fmtDate } from "../../domain/dates";
import { Checkbox, Empty, IconBtn, InlineText, ProjectIcon, Segments, TASK_COLORS, Tag, projectColor, useMobile } from "../../ui/primitives";
import { SelectMenu } from "../../ui/menu";
import { IconPicker, usePopover } from "../../ui/popover";
import { Emoji, typeEmoji } from "../../ui/emoji";
import { ColorSwatch } from "../tasks/pickers";
import { Pane, Panes } from "../../ui/panes";
import { CenterPeek, PeekHead, stepIn } from "../../ui/centerPeek";
import { StatusTag, statusIconEl } from "../../ui/statusIcons";
import { addTemplateStatus, deleteTemplateStatus, moveTemplateStatus, patchStatusList, type StatusResult } from "../../domain/status";
import { DeleteStatusDialog, StatusEditor } from "../tasks/StatusEditor";
import { workflowNotice } from "../tasks/workflowNotice";
import { useMenu, type MenuEntry } from "../../ui/menu";
import "./projects.css";
import { t as tr } from "../../i18n";
import { companyFolderOptions } from "../../domain/doc-templates";
import { onActivate } from "../../ui/keys";
import { DetailBack } from "../../ui/detail";
import "../../i18n/ansichten";

export default function TemplatesView({ item }: ViewProps) {
  // Auswahl und Reiter dieser Seite (Hauptansicht bzw. Tab rechts) – auch aus Effekten und beim Ablegen (store/nav.ts)
  const { navigate, selectItem, openItem } = usePaneNav();
  const s = useAppState();
  const mobile = useMobile();
  const [q, setQ] = useState("");
  const selected = s.templates.find((t) => t.id === item);
  const menu = useMenu();
  const list = s.templates.filter((t) => !q || t.name.toLowerCase().includes(q.toLowerCase()));

  const entries = (t: ProjectTemplate): MenuEntry[] => [
    { label: tr("projects.projectFromTemplate"), icon: <Plus size={16} />, opens: true, disabled: !t.active, onSelect: () => openDialog({ type: "new-project", templateId: t.id }) },
    { label: tr("common.duplicate"), icon: <Copy size={16} />, onSelect: () => duplicate(t) },
    { label: t.active ? tr("projects.disable") : tr("projects.enable"), icon: <Power size={16} />, onSelect: () => mutate(t.active ? tr("projects.templateDisabled") : tr("projects.templateEnabled"), (d) => { d.templates.find((x) => x.id === t.id)!.active = !t.active; }) },
    "divider",
    { label: tr("common.delete"), icon: <Trash2 size={16} />, danger: true, onSelect: () => confirmAction(tr("projects.delete", { name: t.name }), tr("common.delete"), () => { mutate(tr("projects.templateDeleted"), (d) => { d.templates = d.templates.filter((x) => x.id !== t.id); }); selectItem(null); }, { danger: true, body: tr("projects.existingProjectsStayUnchanged") }) },
  ];

  const duplicate = (t: ProjectTemplate) => {
    const id = uid("tpl");
    mutate(tr("projects.templateDuplicated"), (d) => {
      d.templates.push({ ...structuredClone(t), id, name: tr("common.copy2", { name: t.name }), version: 1, createdAt: new Date().toISOString(), createdBy: d.me });
    });
    selectItem(id);
  };

  const listPane = (
    <Pane label={tr("common.templates")}>
      <div className="app-toolbar tv-toolbar">
        <label className="app-search">
          <Search size={14} />
          <input value={q} placeholder={tr("common.search")} aria-label={tr("projects.searchTemplates")} onChange={(e) => setQ(e.target.value)} />
        </label>
        <span className="app-spacer" />
        <button type="button" className="app-btn is-primary" data-tip={tr("projects.openAProjectAndRightclick")} onClick={() => navigate({ scope: "company", tab: "projects" })}>
          <Plus size={15} /> {tr("projects.fromProject")}
        </button>
      </div>
      <div className="app-pane-body tv-list">
        {list.map((t) => (
          <div key={t.id} role="button" tabIndex={0} className={`tv-row${t.id === item ? " is-selected" : ""}${t.active ? "" : " is-off"}`} onClick={() => openItem(t.id)} onKeyDown={onActivate(() => openItem(t.id))} onContextMenu={(e) => menu.openAt(e, entries(t), t.name)}>
            <span className="tv-icon">
              <ProjectIcon project={t} size={18} />
            </span>
            <span className="tv-text">
              <span className="tv-name">
                {t.name} <span className="app-tag">v{t.version}</span>
                {!t.active && <span className="app-tag is-quiet">{tr("projects.inactive")}</span>}
              </span>
              <span className="tv-desc app-ellipsis">{t.description || " "}</span>
              <span className="tv-meta">
                <span>
                  <Folder size={12} /> {countFolders(t.folders)}
                </span>
                <span>
                  <CheckSquare size={12} /> {t.tasks.length}
                </span>
                <span>
                  <VariableIcon size={12} /> {t.variables.length}
                </span>
                <span>
                  <Mail size={12} /> {t.mailDrafts.length}
                </span>
                <span className="app-muted">{tr("projects.projectsCount", { count: s.projects.filter((p) => p.templateId === t.id).length })}</span>
              </span>
            </span>
            <IconBtn small label={tr("common.menu")} icon={<MoreHorizontal size={14} />} onClick={(e) => { e.stopPropagation(); menu.openBelow(e.currentTarget, entries(t), t.name); }} />
          </div>
        ))}
        {!list.length && <Empty>{tr("projects.noTemplates")}</Empty>}
      </div>
    </Pane>
  );

  // Vorlage = Objekt, das man bearbeitet und wieder schließt → Center Peek (Popup), ←/→ blättert durch die Liste
  const ids = list.map((t) => t.id);
  return (
    <Panes>
      {listPane}
      {selected && (
        <CenterPeek label={selected.name} onClose={() => selectItem(null)} index={ids.indexOf(selected.id)} count={ids.length} onStep={(dir) => { const next = stepIn(ids, selected.id, dir); if (next) selectItem(next); }}>
          <TemplateDetail key={selected.id} s={s} t={selected} mobile={mobile} onClose={() => selectItem(null)} onMenu={(el) => menu.openBelow(el, entries(selected), selected.name)} />
        </CenterPeek>
      )}
      {menu.element}
    </Panes>
  );
}

function countFolders(f: ProjectTemplate["folders"]): number {
  return f.reduce((n, x) => n + 1 + countFolders(x.children), 0);
}

function TemplateDetail({ s, t, mobile, onClose, onMenu }: { s: State; t: ProjectTemplate; mobile: boolean; onClose: () => void; onMenu: (el: HTMLElement) => void }) {
  const canEdit = hasRight(s, "editTemplates");
  const edit = (label: string, fn: (x: ProjectTemplate) => void) => {
    if (!canEdit) {
      toast(tr("projects.allowedToEditTemplates", { join: s.people.filter((p) => hasRight(s, "editTemplates", p.id)).map((p) => p.name).join(", ") }));
      return;
    }
    mutate(label, (d) => fn(d.templates.find((x) => x.id === t.id)!));
  };
  // Statusänderungen erst an einer Kopie prüfen (Invarianten), dann übernehmen
  const editStatus = (label: string, fn: (x: ProjectTemplate) => StatusResult | void) => {
    const r = fn(structuredClone(t));
    if (r && !r.ok) return toast(r.reason);
    edit(label, (x) => void fn(x));
  };
  const [deleting, setDeleting] = useState<number | null>(null);
  const author = person(s, t.createdBy);
  const iconPop = usePopover();
  const source = s.projects.find((p) => p.id === t.sourceProjectId);
  return (
    <div className="app-peek" aria-label={t.name}>
      <PeekHead
        className="app-peek-head"
        back={mobile && <DetailBack shortcut="Esc" icon={<ArrowLeft size={16} />} onBack={onClose} />}
        actions={
          <>
            <button type="button" className="app-btn" disabled={!t.active} onClick={() => openDialog({ type: "new-project", templateId: t.id })}>
              <Plus size={14} /> {tr("projects.createProject")}
            </button>
            <IconBtn label={tr("common.menu")} icon={<MoreHorizontal size={16} />} onClick={(e) => onMenu(e.currentTarget)} />
          </>
        }
        close={mobile ? undefined : { shortcut: "Esc", onClick: onClose }}
      />
      <div className="app-peek-body tv-detail">
        <button type="button" className="np-icon-btn tv-page-icon" aria-label={tr("common.iconAndColor")} data-tip={tr("common.iconAndColor")} aria-expanded={iconPop.isOpen} onClick={(e) => iconPop.open(e.currentTarget)}>
          <ProjectIcon project={t} size={30} />
        </button>
        {iconPop.render(
          () => <IconPicker colors={false} renderIcon={(name) => <Emoji name={typeEmoji(name)} size={18} />} icon={t.icon} color={projectColor(t)} onIcon={(i) => edit(tr("projects.templateIconChanged"), (x) => (x.icon = i))} onColor={(c) => edit(tr("projects.templateColorChanged"), (x) => (x.iconColor = c))} />,
          { label: tr("common.iconAndColor") },
        )}
        <InlineText className="app-peek-title" ariaLabel={tr("projects.templateName2")} value={t.name} onChange={(v) => v.trim() && edit(tr("projects.templateRenamed"), (x) => (x.name = v.trim()))} />
        <div className="app-props">
          <span className="app-prop-label">{tr("common.description")}</span>
          <span className="app-prop-value">
            <InlineText ariaLabel={tr("common.description")} value={t.description} placeholder={tr("common.empty")} onChange={(v) => edit(tr("common.descriptionChanged"), (x) => (x.description = v))} />
          </span>
          <span className="app-prop-label">{tr("projects.version")}</span>
          <span className="app-prop-value app-num">v{t.version} · {fmtDate(t.createdAt, { year: true })}</span>
          <span className="app-prop-label">{tr("projects.createdBy")}</span>
          <span className="app-prop-value">{author?.name}</span>
          {source && (
            <>
              <span className="app-prop-label">{tr("projects.fromProject")}</span>
              <span className="app-prop-value">
                <button type="button" className="prop-button" onClick={() => navigate({ projectId: source.id })}>
                  <ProjectIcon project={source} size={14} /> {source.name}
                </button>
              </span>
            </>
          )}
        </div>

        <h3 className="tv-h">
          <Folder size={15} /> {tr("projects.folderStructure")}
        </h3>
        <FolderTreeEditor folders={t.folders} onEdit={canEdit ? (label, fn) => edit(label, (x) => fn(x.folders)) : undefined} />

        <h3 className="tv-h">
          <Columns3 size={15} /> {tr("projects.buckets")}
        </h3>
        {canEdit ? (
          <StatusEditor
            rows={t.buckets.map((b, i) => ({ key: String(i), def: b, count: t.tasks.filter((x) => x.bucket === i).length }))}
            notice={workflowNotice(t.buckets.map((b, i) => ({ key: String(i), def: b })), "new")}
            onPatch={(key, patch, label) => editStatus(label, (x) => patchStatusList(x.buckets, Number(key), patch))}
            onMove={(key, index) => edit(tr("status.moved"), (x) => moveTemplateStatus(x, Number(key), index))}
            onAdd={() => edit(tr("status.created"), (x) => void addTemplateStatus(x, { name: tr("status.newStatus"), kind: "open" }))}
            onDelete={(key) => setDeleting(Number(key))}
          />
        ) : (
          <div className="np-buckets">
            {t.buckets.map((b, i) => (
              <StatusTag key={i} status={b} />
            ))}
          </div>
        )}
        {deleting !== null && t.buckets[deleting] && (
          <DeleteStatusDialog
            name={t.buckets[deleting]!.name}
            count={t.tasks.filter((x) => x.bucket === deleting).length}
            targets={t.buckets.map((b, i) => ({ key: String(i), def: b })).filter((x) => Number(x.key) !== deleting)}
            initial={String(t.buckets.findIndex((b, i) => i !== deleting && b.isDefault))}
            onClose={() => setDeleting(null)}
            onConfirm={(target) => {
              const r = deleteTemplateStatus(structuredClone(t), deleting, target === null ? null : Number(target));
              if (!r.ok) {
                toast(r.reason);
                return false;
              }
              edit(tr("status.deleted"), (x) => void deleteTemplateStatus(x, deleting, target === null ? null : Number(target)));
              return true;
            }}
          />
        )}

        <h3 className="tv-h">
          <CheckSquare size={15} /> {tr("common.tasks")}
        </h3>
        <div className="tv-tasks">
          {t.tasks.map((task, i) => (
            <Fragment key={i}>
            <div className="app-row tv-task">
              <InlineText ariaLabel={tr("common.task")} value={task.title} onChange={(v) => edit(tr("projects.templateTaskChanged"), (x) => (x.tasks[i]!.title = v))} />
              <SelectMenu
                bare
                className="tv-bucket"
                label={tr("projects.bucket")}
                value={task.bucket}
                options={t.buckets.map((b, j) => ({ value: j, label: b.name, icon: statusIconEl(b, 15) }))}
                render={() => {
                  const b = t.buckets[task.bucket];
                  return b ? <StatusTag status={b} /> : <span className="app-muted">{tr("projects.bucket")}</span>;
                }}
                onChange={(v) => edit(tr("projects.bucketChanged"), (x) => (x.tasks[i]!.bucket = v))}
              />
              <SelectMenu
                bare
                className="tv-bucket"
                label={tr("templates.assignTo")}
                value={task.assigneeRole === "projektleitung" ? "lead" : task.assigneeRole ?? ""}
                options={[{ value: "", label: tr("projects.nobody") }, ...assigneeRoles(t).map((r) => ({ value: r.key, label: r.label, icon: r.kind === "contact" ? <Contact2 size={15} /> : undefined }))]}
                render={(o) => (task.assigneeRole ? <span>{o?.label ?? task.assigneeRole}</span> : <span className="app-muted">{tr("templates.assignTo")}</span>)}
                onChange={(v) => edit(tr("templates.assigneeChanged"), (x) => (v ? (x.tasks[i]!.assigneeRole = v) : delete x.tasks[i]!.assigneeRole))}
              />
              <SelectMenu
                bare
                className="tv-bucket"
                label={tr("common.color")}
                value={task.color}
                options={TASK_COLORS.map((c) => ({ value: c.color, label: c.label, icon: <ColorSwatch color={c.color} size={16} /> }))}
                render={(o) => (task.color === "default" ? <span className="app-muted">{tr("common.color")}</span> : <Tag color={task.color}>{o?.label}</Tag>)}
                onChange={(v) => edit(tr("common.colorChanged"), (x) => (x.tasks[i]!.color = v))}
              />
              <span className="app-row-actions">
                {canEdit && <IconBtn small label={tr("templates.addSubitem")} icon={<ListPlus size={13} />} onClick={() => edit(tr("templates.subitemAdded"), (x) => void (x.tasks[i]!.checklist = [...(x.tasks[i]!.checklist ?? []), tr("templates.newSubitem")]))} />}
                <IconBtn small label={tr("common.remove")} icon={<Trash2 size={13} />} onClick={() => edit(tr("projects.templateTaskRemoved"), (x) => x.tasks.splice(i, 1))} />
              </span>
            </div>
            {/* Unterpunkte (Checkliste der Aufgabe im neuen Projekt) */}
            {(task.checklist ?? []).map((c, j) => (
              <div key={j} className="app-row tv-task tv-subitem">
                <Square size={13} className="app-muted" aria-hidden />
                <InlineText ariaLabel={tr("templates.subitem")} value={c} onChange={(v) => edit(tr("templates.subitemChanged"), (x) => (x.tasks[i]!.checklist![j] = v))} />
                <span className="app-row-actions">
                  <IconBtn small label={tr("common.remove")} icon={<Trash2 size={13} />} onClick={() => edit(tr("templates.subitemRemoved"), (x) => { x.tasks[i]!.checklist!.splice(j, 1); if (!x.tasks[i]!.checklist!.length) delete x.tasks[i]!.checklist; })} />
                </span>
              </div>
            ))}
            </Fragment>
          ))}
          <button type="button" className="app-btn is-ghost" onClick={() => edit(tr("projects.templateTaskAdded"), (x) => x.tasks.push({ title: tr("common.newTask"), bucket: Math.max(0, x.buckets.findIndex((b) => b.isDefault)), color: "default", notes: "" }))}>
            <Plus size={14} /> {tr("common.task")}
          </button>
        </div>

        <h3 className="tv-h">
          <VariableIcon size={15} /> {tr("common.properties")}
        </h3>
        <div className="tv-tasks tv-variables">
          {t.variables.map((v, i) => (
            <div key={v.key} className="app-row tv-task" data-tip={`f{${displayPath(`variables.${v.key}`)}}`}>
              <InlineText ariaLabel={tr("common.property")} value={v.label} onChange={(label) => label.trim() && edit(tr("projects.propertyRenamed"), (x) => void renameTemplateVariable(s, x, i, label))} />
              <SelectMenu
                bare
                className="tv-bucket"
                label={tr("common.type2")}
                value={v.type}
                options={VARIABLE_TYPES.map((o) => ({ value: o.type, label: o.label }))}
                onChange={(type) => edit(tr("projects.typeChanged"), (x) => (x.variables[i]!.type = type))}
              />
              <span className="tv-required">
                <Checkbox checked={!!v.required} label={tr("projects.required")} onChange={(on) => edit(tr("projects.propertyChanged"), (x) => (x.variables[i]!.required = on || undefined))} />
                <span className="tv-required-text">{tr("projects.required")}</span>
              </span>
              <span className="app-row-actions">
                <IconBtn small label={tr("common.remove")} icon={<Trash2 size={13} />} onClick={() => edit(tr("projects.propertyRemoved"), (x) => x.variables.splice(i, 1))} />
              </span>
            </div>
          ))}
          {/* auch ohne Recht sichtbar: der Klick nennt, wer Vorlagen ändern darf */}
          <button type="button" className="app-btn is-ghost" onClick={() => edit(tr("projects.propertyAdded"), (x) => void addTemplateVariable(x, tr("projects.newProperty")))}>
            <Plus size={14} /> {tr("common.property")}
          </button>
        </div>

        <h3 className="tv-h">
          <Contact2 size={15} /> {tr("common.roles")}
        </h3>
        <div className="tv-tasks">
          {/* Projektleitung: Standardrolle jedes Projekts (intern, fest) */}
          <div className="app-row tv-task is-fixed" data-tip={localize(roleToken("lead", "name"))}>
            <span className="tv-role-fixed">{tr("common.projectLead")}</span>
            <SelectMenu bare disabled className="tv-bucket" label={tr("templates.roleKind")} value="person" options={[{ value: "person", label: tr("templates.rolePerson") }]} onChange={() => undefined} />
            {/* gleiche Spalten wie die übrigen Rollen (Pflicht, Entfernen) – unsichtbar, damit alles fluchtet */}
            <span className="tv-required is-spacer" aria-hidden>
              <Checkbox checked={false} label="" onChange={() => undefined} />
              <span className="tv-required-text">{tr("projects.required")}</span>
            </span>
            <span className="app-row-actions is-spacer" aria-hidden>
              <IconBtn small label="" icon={<Trash2 size={13} />} />
            </span>
          </div>
          {t.roles.map((r, i) => (
            <div key={r.key} className="app-row tv-task" data-tip={localize(roleToken(r.key, "name"))}>
              <InlineText ariaLabel={tr("common.role")} value={r.label} onChange={(v) => v.trim() && edit(tr("projects.roleRenamed"), (x) => (x.roles[i]!.label = v.trim()))} />
              <SelectMenu
                bare
                className="tv-bucket"
                label={tr("templates.roleKind")}
                value={r.kind ?? "contact"}
                options={[
                  { value: "contact", label: tr("templates.roleContact") },
                  { value: "person", label: tr("templates.rolePerson") },
                ]}
                onChange={(v) => edit(tr("projects.roleChanged"), (x) => (v === "person" ? (x.roles[i]!.kind = "person") : delete x.roles[i]!.kind))}
              />
              <span className="tv-required">
                <Checkbox checked={!!r.required} label={tr("projects.required")} onChange={(v) => edit(tr("projects.roleChanged"), (x) => (x.roles[i]!.required = v || undefined))} />
                <span className="tv-required-text">{tr("projects.required")}</span>
              </span>
              <span className="app-row-actions">
                <IconBtn
                  small
                  label={tr("common.remove")}
                  icon={<Trash2 size={13} />}
                  onClick={() =>
                    edit(tr("common.roleRemoved"), (x) => {
                      x.roles.splice(i, 1);
                      for (const task of x.tasks) if (task.assigneeRole === r.key) delete task.assigneeRole;
                    })
                  }
                />
              </span>
            </div>
          ))}
          {canEdit && (
            <button
              type="button"
              className="app-btn is-ghost"
              onClick={() =>
                edit(tr("templates.roleAdded"), (x) => {
                  const label = tr("projects.newRole");
                  let key = slugKey(label);
                  for (let n = 2; x.roles.some((v) => v.key === key) || key === "lead"; n += 1) key = `${slugKey(label)}_${n}`;
                  x.roles.push({ key, label });
                })
              }
            >
              <Plus size={14} /> {tr("common.role")}
            </button>
          )}
          {!t.roles.length && !canEdit && <span className="app-muted">{tr("common.none")}</span>}
        </div>

        <h3 className="tv-h">
          <Mail size={15} /> {tr("projects.emailDrafts")}
        </h3>
        {t.mailDrafts.map((m, i) => (
          <div key={i} className="tv-draft">
            <div className="tv-draft-head">
              <span className="app-muted">{tr("common.to2")}</span>
              <input className="app-bare" aria-label={tr("common.to2")} value={localize(m.to)} onChange={(e) => edit(tr("projects.draftChanged"), (x) => (x.mailDrafts[i]!.to = canonicalize(e.target.value)))} />
              <IconBtn small label={tr("projects.removeDraft")} icon={<Trash2 size={13} />} onClick={() => edit(tr("projects.draftRemoved"), (x) => x.mailDrafts.splice(i, 1))} />
            </div>
            <input className="app-bare tv-draft-subject" aria-label={tr("common.subject")} value={localize(m.subject)} onChange={(e) => edit(tr("projects.draftChanged"), (x) => (x.mailDrafts[i]!.subject = canonicalize(e.target.value)))} />
            <textarea className="app-bare tv-draft-body" aria-label={tr("projects.text")} rows={6} value={localize(m.body)} onChange={(e) => edit(tr("projects.draftChanged"), (x) => (x.mailDrafts[i]!.body = canonicalize(e.target.value)))} />
          </div>
        ))}
        <button type="button" className="app-btn is-ghost" onClick={() => edit(tr("projects.draftAdded"), (x) => x.mailDrafts.push(defaultTemplateDraft(x)))}>
          <Plus size={14} /> {tr("common.draft")}
        </button>

        <h3 className="tv-h">
          <Link2 size={15} /> {tr("common.links")}
        </h3>
        <div className="tv-setup">
          <SetRow label={tr("projects.useCompanyDefault")} hint={t.links ? undefined : linksSummary(withModules(s, companySetup(s).links))}>
            <Toggle label={tr("projects.companyDefaultForLinks")} on={!t.links} disabled={!canEdit} onChange={(v) => edit(tr("projects.templateLinks"), (x) => (v ? delete x.links : (x.links = { ...companySetup(s).links })))} />
          </SetRow>
          {t.links && <LinksEditor links={t.links} teamName={s.company.teamName} disabled={!canEdit} onChange={(l) => edit(tr("projects.templateLinks"), (x) => (x.links = l))} />}
        </div>

        {moduleOn(s, "notes") && (
          <>
            <h3 className="tv-h">
              <NotebookPen size={15} /> {tr("notesPage.title")}
            </h3>
            <div className="tv-setup">
              <Segments
                label={tr("notesPage.title")}
                value={t.notesPage === null ? "none" : t.notesPage ? "custom" : "standard"}
                onChange={(v) =>
                  edit(tr("notesPage.changed"), (y) => {
                    if (v === "standard") delete y.notesPage;
                    else if (v === "none") y.notesPage = null;
                    else y.notesPage ??= { title: tr("common.projectStart"), text: `# ${tr("projects.keyFacts")}\n${y.variables.map((x) => `- ${x.label}: f{variables.${x.key}}`).join("\n")}\n# ${tr("common.notes")}` };
                  })
                }
                options={[
                  { value: "standard", label: tr("notesPage.standard") },
                  { value: "custom", label: tr("notesPage.custom") },
                  { value: "none", label: tr("notesPage.none") },
                ]}
              />
              {t.notesPage && (
                <div className="tv-draft">
                  <input className="app-bare tv-draft-subject" aria-label={tr("notesPage.pageTitle")} value={localize(t.notesPage.title)} disabled={!canEdit} onChange={(e) => edit(tr("notesPage.changed"), (y) => (y.notesPage!.title = canonicalize(e.target.value)))} />
                  <textarea className="app-bare tv-draft-body" aria-label={tr("notesPage.text")} rows={6} value={localize(t.notesPage.text)} disabled={!canEdit} onChange={(e) => edit(tr("notesPage.changed"), (y) => (y.notesPage!.text = canonicalize(e.target.value)))} />
                </div>
              )}
            </div>
          </>
        )}


        <h3 className="tv-h">
          <Zap size={15} /> {tr("shell.automations")}
        </h3>
        <div className="tv-setup">
          <LevelAutomations s={s} level={{ kind: "template", id: t.id }} />
        </div>

        <h3 className="tv-h">
          <Hash size={15} /> {tr("common.projectNumber")}
        </h3>
        <div className="tv-setup">
          <SetRow label={tr("projects.useCompanyDefault")} hint={t.numberScheme === undefined ? numberSchemeOf(s) || tr("numbering.none") : undefined}>
            <Toggle label={tr("numbering.companyDefault")} on={t.numberScheme === undefined} disabled={!canEdit} onChange={(v) => edit(tr("numbering.changed"), (x) => (v ? delete x.numberScheme : (x.numberScheme = numberSchemeOf(s))))} />
          </SetRow>
          {t.numberScheme !== undefined && <NumberSchemeEditor scheme={t.numberScheme} fallback={defaultNumberScheme()} disabled={!canEdit} onChange={(v) => edit(tr("numbering.changed"), (x) => (x.numberScheme = v))} />}
        </div>

        <h3 className="tv-h">
          <FileText size={15} /> {tr("docTemplates.templates")}
        </h3>
        <div className="tv-setup">
          <SetRow label={tr("docTemplates.folder")} hint={t.docFolder ? undefined : s.setup?.docTemplatesFolder ? tr("templates.docCompanyOnly", { folder: s.setup.docTemplatesFolder.split("/").join(" › ") }) : undefined}>
            <SelectMenu
              className="ob-select"
              label={tr("docTemplates.folder")}
              value={t.docFolder ?? ""}
              disabled={!canEdit}
              options={[{ value: "", label: tr("common.none") }, ...companyFolderOptions(s)]}
              onChange={(v) => edit(tr("docTemplates.folderChosen"), (x) => (v ? (x.docFolder = v) : delete x.docFolder))}
            />
          </SetRow>
        </div>
      </div>
    </div>
  );
}

