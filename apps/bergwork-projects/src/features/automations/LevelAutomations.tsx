// „Automationen dieser Vorlage / dieses Projekts“ (Etappe 7, Rückmeldung 21.11.: Automationen je Projekt, auch in der
// Vorlage, damit sie in jedem neuen Projekt laufen). Geerbte (Unternehmen, Vorlage) mit Schalter und Werten je
// Ebene, eigene mit „Neu“. Auch im Neues-Projekt-Dialog: dort als Entwurf, gespeichert mit dem Projekt.

import { useState } from "react";
import { ChevronDown, ChevronRight, Plus, Zap } from "../../ui/icons";
import { Btn, Tag } from "../../ui/primitives";
import { Toggle } from "../onboarding/fields";
import { mutate } from "../../store/store";
import { openDialog } from "../../store/ui";
import {
  allAutomations,
  approvalOf,
  approveValues,
  describeTrigger,
  effectiveEntry,
  isActive,
  mayEditAutomations,
  overrideOf,
  projectsOf,
  setAutomationEnabled,
  setAutomationValues,
  setOverride,
  settingValues,
  triggerOf,
  type AutomationEntry,
  type AutomationOverride,
  type OverrideLevel,
} from "../../domain/automations";
import type { ID, State } from "../../domain/types";
import { SettingInput, ValueWaiting, contextText } from "./fields";
import { mayApproveValues, valuesWaiting } from "./values";
import { readmeOf } from "./builtins";
import { ReadmeButton } from "./Readme";
import { t } from "../../i18n";
import "./automations.css";

type Value = string | number | boolean;

/**
 * Zeilen einer Ebene: geerbt (Unternehmen; im Projekt auch die Vorlage und meine persönlichen, die in jedem Projekt
 * wirken – Rückmeldung 23.11.2026: sehen, welche Automationen in einem Projekt laufen) und eigene
 */
export function levelEntries(s: State, level: OverrideLevel | { kind: "new"; templateId?: ID }): { entry: AutomationEntry; inherited: boolean }[] {
  const templateId = level.kind === "new" ? level.templateId : level.kind === "template" ? level.id : s.projects.find((p) => p.id === level.id)?.templateId;
  const ownId = level.kind === "new" ? undefined : level.id;
  const order = { project: 0, template: 1, company: 2, personal: 3 };
  return allAutomations(s)
    .filter((e) => e.scope === "company" || (e.scope === "personal" && level.kind !== "template") || (e.scope === "template" && e.ownerId === templateId) || (level.kind === "project" && e.scope === "project" && e.ownerId === level.id))
    .sort((a, b) => order[a.scope] - order[b.scope])
    .filter((e) => !!e.def.approved || e.scope !== "company")
    .map((entry) => ({ entry, inherited: !(ownId && entry.scope === level.kind && entry.ownerId === ownId) }));
}

/** Was für einen Entwurf (neues Projekt) gilt: Vorlage, dann die Entwurfs-Abweichung */
function draftEffective(s: State, entry: AutomationEntry, templateId: ID | undefined, draft: AutomationOverride | undefined): AutomationEntry {
  const base = templateId && entry.scope === "company" ? effectiveEntry(s, entry, { kind: "template", id: templateId }) : entry;
  if (!draft) return base;
  return { ...base, def: { ...base.def, ...(draft.enabled !== undefined ? { enabled: draft.enabled } : {}), ...(draft.values ? { values: { ...base.def.values, ...draft.values } } : {}) } };
}

interface Props {
  s: State;
  level: OverrideLevel | { kind: "new"; templateId?: ID };
  /** nur im Neues-Projekt-Dialog: Abweichungen bis zum Anlegen */
  draft?: Record<ID, AutomationOverride>;
  onDraft?: (next: Record<ID, AutomationOverride>) => void;
}

export function LevelAutomations({ s, level, draft, onDraft }: Props) {
  const rows = levelEntries(s, level);
  const canEdit = level.kind === "new" ? true : mayEditAutomations(s, level.kind, level.id);
  const reach = level.kind === "template" ? s.projects.filter((p) => !p.archived && p.templateId === level.id).length : null;
  const templateId = level.kind === "new" ? level.templateId : undefined;
  return (
    <div className="auto-level">
      {reach !== null && <p className="app-muted">{t("automations.levelReach", { count: reach })}</p>}
      {rows.length === 0 && <p className="app-muted">{t("automations.levelEmpty")}</p>}
      {rows.map(({ entry, inherited }) => (
        <LevelRow key={entry.def.id} s={s} level={level} entry={entry} inherited={inherited} canEdit={canEdit} effective={level.kind === "new" ? draftEffective(s, entry, templateId, draft?.[entry.def.id]) : effectiveEntry(s, entry, level)} override={level.kind === "new" ? draft?.[entry.def.id] : overrideOf(s, level, entry.def.id)} onDraft={onDraft && ((o) => onDraft({ ...draft, [entry.def.id]: { ...draft?.[entry.def.id], ...o } }))} />
      ))}
      {level.kind !== "new" && canEdit && (
        <Btn variant="ghost" icon={<Plus size={14} />} onClick={() => openDialog({ type: "automations", create: { scope: level.kind, ownerId: level.id } })}>
          {level.kind === "template" ? t("automations.newForTemplate") : t("automations.newForProject")}
        </Btn>
      )}
    </div>
  );
}

function source(s: State, entry: AutomationEntry): string {
  if (entry.scope === "company") return t("common.company");
  if (entry.scope === "personal") return t("automations.personal");
  if (entry.scope === "template") return t("automations.fromTemplate", { name: s.templates.find((x) => x.id === entry.ownerId)?.name ?? "" });
  return t("automations.thisProject");
}

function LevelRow({ s, level, entry, inherited, canEdit, effective, override, onDraft }: { s: State; level: Props["level"]; entry: AutomationEntry; inherited: boolean; canEdit: boolean; effective: AutomationEntry; override?: AutomationOverride; onDraft?: (o: AutomationOverride) => void }) {
  const [open, setOpen] = useState(false);
  const def = effective.def;
  const values = settingValues(def);
  const settings = Object.entries(def.manifest.settings ?? {});
  const name = def.manifest.name;
  const setLevel = (patch: AutomationOverride | null) => {
    if (onDraft) return onDraft(patch ?? { enabled: undefined, values: undefined });
    if (level.kind === "new") return;
    mutate(t("automations.levelChanged", { name }), (d) => {
      if (inherited) setOverride(d, level, entry.def.id, patch);
      else if (patch?.enabled !== undefined) setAutomationEnabled(d, entry.def.id, patch.enabled);
      else if (patch?.values) setAutomationValues(d, entry.def.id, { ...entry.def.values, ...patch.values });
    });
  };
  const approver = approvalOf(s, entry.def, entry)?.name ?? null;
  const readme = readmeOf(entry.def);
  // Werte, die über das Projekt hinaus wirken: ein neuer Wert gilt erst nach Freigabe (#354)
  const waiting = level.kind === "new" ? null : valuesWaiting(s, entry, level);
  const approveHere = mayApproveValues(s, entry) ? () => mutate(t("automations.valuesApproved", { name }), (d) => approveValues(d, entry.def.id)) : undefined;
  return (
    <div className="auto-level-row">
      <div className="auto-level-head">
        <button type="button" className="auto-level-name" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <Zap size={14} />
          <span className="app-ellipsis">{name}</span>
        </button>
        {readme && <ReadmeButton text={readme} name={name} />}
        <Tag color={inherited ? "default" : "blue"}>{source(s, entry)}</Tag>
        {override && Object.keys(override).some((k) => override[k as keyof AutomationOverride] !== undefined) && <span className="app-muted">{t("automations.levelOwn")}</span>}
        <Toggle
          label={t("automations.enabled")}
          on={def.enabled}
          disabled={!canEdit || !isActive({ ...effective, def: { ...def, enabled: true } })}
          tip={!canEdit ? (level.kind === "project" ? t("automations.toggleProjectRightTip") : t("automations.toggleRightTip")) : !isActive({ ...effective, def: { ...def, enabled: true } }) ? t("automations.notApproved") : undefined}
          onChange={(v) => setLevel({ enabled: v })}
        />
      </div>
      {open && (
        <div className="auto-level-body">
          <p className="app-muted">
            {describeTrigger(triggerOf(def))}
            {approver ? ` · ${t("automations.approvedByShort", { name: approver })}` : ""}
            {entry.scope === "template" && level.kind === "template" ? ` · ${t("automations.levelReach", { count: projectsOf(s, entry).length })}` : ""}
          </p>
          {settings.map(([key, setting]) => (
            <label key={key} className="auto-setting">
              <span className="auto-setting-label">{setting.label ?? key}</span>
              {setting.type === "boolean" ? (
                <Toggle label={setting.label ?? key} on={!!values[key]} disabled={!canEdit} onChange={(v) => setLevel({ values: { ...override?.values, [key]: v } })} />
              ) : (
                <SettingInput s={s} name={key} setting={setting} value={values[key]} disabled={!canEdit} context={contextText(s, setting, { scope: level.kind, projectId: level.kind === "project" ? level.id : null, trigger: triggerOf(def) })} onChange={(v: Value) => v !== values[key] && setLevel({ values: { ...override?.values, [key]: v } })} />
              )}
              {waiting?.keys.includes(key) && <ValueWaiting s={s} setting={setting} approved={waiting.approved[key]} onApprove={approveHere} />}
              {setting.help && <span className="auto-setting-help">{setting.help}</span>}
            </label>
          ))}
          <div className="auto-trigger-actions">
            {inherited && override && canEdit && (
              <Btn variant="ghost" onClick={() => setLevel(null)}>
                {t("automations.levelReset")}
              </Btn>
            )}
            <span className="auto-foot-space" />
            {level.kind !== "new" && (
              <Btn variant="ghost" onClick={() => openDialog({ type: "automations", select: entry.def.id })}>
                {t("automations.levelOpen")}
              </Btn>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
