// Rechtsklick auf Projekt → Als Vorlage speichern. Konkrete Werte werden zu f{}-Platzhaltern.

import { useState } from "react";
import { CheckSquare, Columns3, Contact2, Folder, Link2, Mail, Paperclip, Variable as VariableIcon } from "../../ui/icons";
import type { DialogProps } from "../registry";
import type { ID, TaskColor, Variable } from "../../domain/types";
import { mutate, useAppState } from "../../store/store";
import { navigate } from "../../store/nav";
import { toast } from "../../store/ui";
import { folderTreeOf, saveAsTemplate, VARIABLE_TYPES } from "../../domain/templates";
import { Btn, Checkbox, Dialog, FormRow, ProjectIcon, projectColor } from "../../ui/primitives";
import { SelectMenu } from "../../ui/menu";
import { IconPicker, usePopover } from "../../ui/popover";
import { Emoji, typeEmoji } from "../../ui/emoji";
import { bucketsOf, tasksOf } from "../../domain/selectors";
import { StatusTag } from "../../ui/statusIcons";
import { FolderTree } from "./NewProjectDialog";
import { linksFor, ruleOf } from "../../domain/workspace";
import { linksSummary } from "../onboarding/fields";
import "./projects.css";
import { t as tr } from "../../i18n";

export default function SaveTemplateDialog({ request, onClose }: DialogProps<{ type: "save-template"; projectId: ID }>) {
  const s = useAppState();
  const p = s.projects.find((x) => x.id === request.projectId)!;
  const source = s.templates.find((t) => t.id === p.templateId);
  const [name, setName] = useState(source ? source.name : p.name);
  const [description, setDescription] = useState(source?.description ?? "");
  const [icon, setIcon] = useState(source?.icon ?? p.icon);
  const [iconColor, setIconColor] = useState<TaskColor>(source?.iconColor ?? projectColor(p));
  const iconPop = usePopover();
  const [include, setInclude] = useState({ folders: true, buckets: true, tasks: true, variables: true, roles: true, rules: true });
  const [variables, setVariables] = useState<Variable[]>(() => p.variables.map((v) => ({ ...v })));
  const mails = s.mails.filter((m) => s.conversations[m.conversationId] === p.id && (m.isDraft || m.direction === "out"));
  const [drafts, setDrafts] = useState<ID[]>(() => mails.filter((m) => m.isDraft).map((m) => m.id));
  const folders = folderTreeOf(s, `root:${p.id}`);
  const buckets = bucketsOf(s, p.id);
  const tasks = tasksOf(s, p.id);
  const existing = s.templates.find((t) => t.name.trim().toLowerCase() === name.trim().toLowerCase());

  const save = () => {
    if (!name.trim()) return;
    mutate(tr("projects.templateSaved"), (d) => {
      saveAsTemplate(d, { projectId: p.id, name, description, include, draftMailIds: drafts, variables });
      const t = d.templates.find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase());
      if (t) Object.assign(t, { icon, iconColor });
    });
    onClose();
    toast(existing ? tr("projects.newVersion", { name, value: existing.version + 1 }) : tr("projects.templateSaved2", { name }), { label: tr("common.show"), run: () => navigate({ scope: "company", tab: "templates" }) });
  };

  const toggle = (k: keyof typeof include) => setInclude((x) => ({ ...x, [k]: !x[k] }));

  return (
    <Dialog confirmDiscard
      title={tr("common.saveAsTemplate")}
      icon={<ProjectIcon project={p} size={18} />}
      onClose={onClose}
      onSubmit={save}
      width={720}
      footer={
        <>
          <span style={{ flex: 1 }} className="app-muted">
            {existing ? tr("projects.newVersion2", { value: existing.version + 1 }) : null}
          </span>
          <Btn variant="ghost" onClick={onClose}>
            {tr("common.cancel")}
          </Btn>
          <Btn variant="primary" disabled={!name.trim()} onClick={save}>
            {tr("projects.saveTemplate")}
          </Btn>
        </>
      }
    >
      <div className="np-title st-title-row">
        <button type="button" className="np-icon-btn" aria-label={tr("common.iconAndColor")} data-tip={tr("common.iconAndColor")} aria-expanded={iconPop.isOpen} onClick={(e) => iconPop.open(e.currentTarget)}>
          <ProjectIcon project={{ id: p.id, icon, iconColor }} size={26} />
        </button>
        {iconPop.render(() => <IconPicker colors={false} renderIcon={(name) => <Emoji name={typeEmoji(name)} size={18} />} icon={icon} color={iconColor} onIcon={setIcon} onColor={setIconColor} />, { label: tr("common.iconAndColor") })}
        <input className="app-bare np-name" autoFocus placeholder={tr("projects.templateName")} aria-label={tr("common.name")} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <FormRow label={tr("common.description")}>
        <input className="app-input" value={description} onChange={(e) => setDescription(e.target.value)} />
      </FormRow>

      <div className="st-parts">
        <Part on={include.folders} onToggle={() => toggle("folders")} icon={<Folder size={15} />} title={tr("projects.folderStructure")} count={countFolders(folders)}>
          <FolderTree folders={folders} />
        </Part>
        <Part on={include.buckets} onToggle={() => toggle("buckets")} icon={<Columns3 size={15} />} title={tr("projects.buckets")} count={buckets.length}>
          <div className="np-buckets">
            {buckets.map((b) => (
              <StatusTag key={b.id} status={b} />
            ))}
          </div>
        </Part>
        <Part on={include.tasks} onToggle={() => toggle("tasks")} icon={<CheckSquare size={15} />} title={tr("common.tasks")} count={tasks.length} hint={tr("projects.startOpen")}>
          <ul className="np-list">
            {tasks.map((t) => (
              <li key={t.id}>{t.title}</li>
            ))}
          </ul>
        </Part>
        <Part on={include.variables} onToggle={() => toggle("variables")} icon={<VariableIcon size={15} />} title={tr("common.properties")} count={variables.length} hint={tr("projects.valuesAreCleared")}>
          <div className="st-vars">
            {variables.map((v, i) => (
              <div key={v.key} className="st-var">
                <input className="app-input" aria-label={tr("common.name")} value={v.label} onChange={(e) => setVariables((vs) => vs.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
                <SelectMenu label={tr("common.type2")} value={v.type} options={VARIABLE_TYPES.map((t) => ({ value: t.type, label: t.label }))} onChange={(type) => setVariables((vs) => vs.map((x, j) => (j === i ? { ...x, type } : x)))} />
                <label className="st-req">
                  <Checkbox checked={!!v.required} label={tr("projects.required")} onChange={(r) => setVariables((vs) => vs.map((x, j) => (j === i ? { ...x, required: r } : x)))} /> {tr("projects.required")}
                </label>
                <code className="st-token">f{"{"}variablen.{v.key}{"}"}</code>
              </div>
            ))}
          </div>
        </Part>
        <Part on={include.roles} onToggle={() => toggle("roles")} icon={<Contact2 size={15} />} title={tr("common.roles")} count={p.roles.length} hint={tr("projects.withoutPeople")}>
          <div className="np-buckets">
            {p.roles.map((r) => (
              <span key={r.key} className="app-tag">
                {r.label}
              </span>
            ))}
          </div>
        </Part>
        <Part on={include.rules} onToggle={() => toggle("rules")} icon={<Paperclip size={15} />} title={tr("projects.emailAttachmentsAndLinks")} hint={p.attachmentRule ? undefined : tr("projects.companyDefault")}>
          <div className="st-rules">
            <span>
              <Paperclip size={13} /> {ruleOf(s, p.id).enabled ? ruleOf(s, p.id).path : tr("projects.notAutomatic2")}
            </span>
            <span>
              <Link2 size={13} /> {linksSummary(p.links ?? linksFor(s, p.templateId))}
            </span>
          </div>
        </Part>
        <Part on={drafts.length > 0} onToggle={() => setDrafts(drafts.length ? [] : mails.filter((m) => m.isDraft).map((m) => m.id))} icon={<Mail size={15} />} title={tr("projects.emailDrafts")} count={drafts.length}>
          <ul className="np-list st-mails">
            {mails.map((m) => (
              <li key={m.id}>
                <Checkbox checked={drafts.includes(m.id)} label={tr("projects.apply")} onChange={(on) => setDrafts((x) => (on ? [...x, m.id] : x.filter((y) => y !== m.id)))} />
                <span className="app-ellipsis">{m.subject}</span>
                <span className="app-muted">{m.isDraft ? tr("common.draft") : tr("common.sent")}</span>
              </li>
            ))}
            {!mails.length && <li className="app-muted">{tr("projects.noOutgoingEmailsInThe")}</li>}
          </ul>
        </Part>
      </div>
    </Dialog>
  );
}

function countFolders(f: { children: unknown[] }[]): number {
  return f.reduce((n, x) => n + 1 + countFolders(x.children as { children: unknown[] }[]), 0);
}

function Part(props: { on: boolean; onToggle: () => void; icon: JSX.Element; title: string; count?: number; hint?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section className={`st-part${props.on ? "" : " is-off"}`}>
      <div className="st-head">
        <Checkbox checked={props.on} label={props.title} onChange={props.onToggle} />
        <button type="button" className="st-title" aria-expanded={open} onClick={() => setOpen(!open)}>
          {props.icon}
          <span>{props.title}</span>
          {props.count !== undefined && <span className="app-count">{props.count}</span>}
          {props.hint && <span className="app-muted st-hint">{props.hint}</span>}
        </button>
      </div>
      {open && <div className="st-body">{props.children}</div>}
    </section>
  );
}
