// Formular einer Automation (docs/AUTOMATIONEN.md §1g): Einstellungen je Typ und der in der Oberfläche änderbare
// Auslöser. Rückmeldung 21.11.: Variablen einer Automation in der Oberfläche umstellen können – Vorgaben stehen im Code, gewechselt wird hier ohne Codeänderung.

import { useState } from "react";
import { FolderOpen } from "../../ui/icons";
import { Btn, IconBtn } from "../../ui/primitives";
import { SelectMenu, useMenu, type MenuEntries } from "../../ui/menu";
import { COMPANY_ROOT, personalRootId } from "../../domain/files";
import { companyFolders } from "../../domain/folder-roles";
import { roleTokenNames, ruleLiterals } from "../../domain/workspace";
import { projectTitle } from "../../domain/selectors";
import { cronProblem, describeSchedule, describeTrigger, triggerBringsProject, triggerChangeProblem, triggerChoices, type AutomationManifest, type AutomationScope, type AutomationSetting, type AutomationTrigger } from "../../domain/automations";
import type { FileNode, ID, State, TemplateFolder } from "../../domain/types";
import { t } from "../../i18n";

type Value = string | number | boolean;

// ---------------------------------------------------------------- Ordner wählen

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Ordnervorschläge: im Projekt die Ordnerrollen und der Ordnerbaum des Unternehmens, sonst die Ordner der Ablage */
export function folderSuggestions(s: State, base: AutomationSetting["base"] = "project", patterns = false): string[] {
  if (base === "project") {
    // Einstellungen zusätzlich mit Muster (Rückmeldung 23.11.2026): `*` vor dem Namen trifft den Eingangsordner mit
    // jeder Nummer. Der Ordnerfilter des Auslösers kennt nur die Rollen.
    const out = [`{${capital(roleTokenNames("incoming")[0]!)}}`, `{${capital(roleTokenNames("outgoing")[0]!)}}`, ...(patterns ? [`*${t("setup.incomingFolder")}*`] : [])];
    const walk = (list: TemplateFolder[], prefix: string, depth: number) => {
      for (const f of list) {
        const path = prefix ? `${prefix}/${f.name}` : f.name;
        out.push(path);
        if (depth < 3) walk(f.children, path, depth + 1);
      }
    };
    walk(companyFolders(s), "", 1);
    return [...new Set(out)];
  }
  const rootId = base === "company" ? COMPANY_ROOT : personalRootId(s.me);
  const folders = s.files.filter((f) => f.rootId === rootId && f.kind === "folder" && !f.trashedAt);
  const byId = new Map(folders.map((f) => [f.id, f] as const));
  const path = (f: FileNode, n = 0): string | null => {
    if (n > 3) return null;
    const parent = f.parentId ? byId.get(f.parentId) : undefined;
    if (f.parentId && !parent) return null;
    const head = parent ? path(parent, n + 1) : "";
    return head === null ? null : head ? `${head}/${f.name}` : f.name;
  };
  return folders
    .map((f) => path(f))
    .filter((p): p is string => !!p)
    .sort((a, b) => a.localeCompare(b))
    .slice(0, 200);
}

function FolderInput({ s, value, base, disabled, label, setting, onCommit }: { s: State; value: string; base?: AutomationSetting["base"]; disabled?: boolean; label: string; setting?: boolean; onCommit: (v: string) => void }) {
  const menu = useMenu();
  const [text, setText] = useState(value);
  const pick = (anchor: HTMLElement) => {
    const list = folderSuggestions(s, base, setting);
    const entries: MenuEntries = list.length ? list.map((p) => ({ label: p, onSelect: () => (setText(p), onCommit(p)) })) : [{ label: t("automations.noFolders"), disabled: true, onSelect: () => undefined }];
    menu.openBelow(anchor, entries, label);
  };
  // `{…}` ohne Bedeutung: kein Fehler, wird als Ordnername verwendet – sofort markiert (Rückmeldung 23.11.2026)
  const literal = setting && (base ?? "project") === "project" ? ruleLiterals(text)[0] : undefined;
  return (
    <span className="auto-folder">
      {menu.element}
      <input
        className={`app-input${literal ? " is-literal" : ""}`}
        aria-label={label}
        data-tip={literal ? t("setup.pathLiteral", { name: literal }) : undefined}
        disabled={disabled}
        value={text}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text !== value && onCommit(text.trim())}
      />
      <IconBtn label={t("automations.pickFolder")} icon={<FolderOpen size={14} />} small disabled={disabled} onClick={(e) => pick(e.currentTarget)} />
    </span>
  );
}

// ---------------------------------------------------------------- Kontextvariable (#190)

/**
 * Was die Zuordnung in eine Kontextvariable einsetzt (nur Anzeige): ein Projekt, „je Projekt“ (Vorlage, Ereignis mit
 * Projekt), „alle Projekte“ (Unternehmen/persönlich ohne Projekt) bzw. „fehlt“, wenn sie eins braucht.
 */
export function contextText(s: State, setting: AutomationSetting, where: { scope: AutomationScope | "new"; projectId?: ID | null; trigger: AutomationTrigger }): string {
  const p = where.projectId ? s.projects.find((x) => x.id === where.projectId) : undefined;
  if (p) return projectTitle(p, s);
  if (where.scope === "template" || where.scope === "project" || where.scope === "new" || triggerBringsProject(where.trigger)) return t("automations.contextEach");
  return setting.required ? t("automations.contextMissing") : t("automations.contextAll");
}

// ---------------------------------------------------------------- Wert wartet auf Freigabe (#354)

/** Wert zum Anzeigen (Projekt/Person mit Namen) */
export function valueText(s: State, setting: AutomationSetting | undefined, value: Value | undefined): string {
  if (value === undefined || value === "") return "—";
  if (setting?.type === "project") {
    const p = s.projects.find((x) => x.id === value);
    return p ? projectTitle(p, s) : String(value);
  }
  if (setting?.type === "person") return s.people.find((x) => x.id === value)?.name ?? String(value);
  return String(value);
}

/** Knapp am Feld: der neue Wert wartet auf Freigabe, es gilt der freigegebene; wer freigegeben hat, gibt ihn frei */
export function ValueWaiting({ s, setting, approved, onApprove }: { s: State; setting: AutomationSetting; approved: Value | undefined; onApprove?: () => void }) {
  return (
    <span className="auto-setting-waiting" data-tip={t("automations.valueApprovedTip", { value: valueText(s, setting, approved) })}>
      <span className="auto-warn-text">{t("automations.valuePending")}</span>
      {onApprove && (
        <Btn variant="ghost" onClick={(e) => (e.preventDefault(), onApprove())}>
          {t("automations.approve")}
        </Btn>
      )}
    </span>
  );
}

// ---------------------------------------------------------------- Einstellung je Typ

/** Eingabe für eine Einstellung (Ja/Nein schaltet der Aufrufer selbst) */
export function SettingInput({ s, name, setting, value, disabled, context, onChange }: { s: State; name: string; setting: AutomationSetting; value: Value | undefined; disabled?: boolean; /** Kontextvariable: angezeigter Wert (`contextText`) */ context?: string; onChange: (v: Value) => void }) {
  const label = setting.label ?? name;
  switch (setting.type) {
    case "context":
      // nicht editierbar: die Zuordnung füllt sie
      return <input className="app-input" aria-label={label} readOnly value={context ?? "—"} data-tip={t("automations.contextTip")} />;
    case "choice":
      return <SelectMenu label={label} value={value === undefined ? undefined : String(value)} disabled={disabled} onChange={(v) => onChange(v)} options={(setting.options ?? []).map((o) => (typeof o === "string" ? { value: o, label: o } : o))} placeholder={label} />;
    case "project":
      return <SelectMenu label={label} value={value === undefined ? undefined : String(value)} disabled={disabled} onChange={(v) => onChange(v)} options={s.projects.filter((p) => !p.archived).map((p) => ({ value: p.id, label: projectTitle(p, s) }))} placeholder={label} />;
    case "person":
      return <SelectMenu label={label} value={value === undefined ? undefined : String(value)} disabled={disabled} onChange={(v) => onChange(v)} options={s.people.map((p) => ({ value: p.id, label: p.name }))} placeholder={label} />;
    case "folder":
    case "path":
      return <FolderInput s={s} value={String(value ?? "")} base={setting.base} disabled={disabled} label={label} setting onCommit={onChange} />;
    default:
      return (
        <input
          className="app-input"
          aria-label={label}
          disabled={disabled}
          inputMode={setting.type === "number" ? "decimal" : undefined}
          defaultValue={String(value ?? "")}
          onBlur={(e) => {
            const raw = e.currentTarget.value;
            const v = setting.type === "number" ? Number(raw.replace(",", ".")) : raw;
            if (v !== value && !(typeof v === "number" && Number.isNaN(v))) onChange(v);
          }}
        />
      );
  }
}

// ---------------------------------------------------------------- Auslöser ändern

const kindKey = (tr: AutomationTrigger) => ("schedule" in tr ? "schedule" : "manual" in tr ? `manual:${tr.manual}` : `event:${tr.event}`);

/** Auslöser in der Oberfläche ändern: Art (nur erlaubte), Zeitplan, Ordner/Dateimuster bei Datei-Ereignissen */
export function TriggerEditor({ s, manifest, current, overridden, onSave, onReset, onCancel }: { s: State; manifest: AutomationManifest; current: AutomationTrigger; overridden: boolean; onSave: (tr: AutomationTrigger) => void; onReset: () => void; onCancel: () => void }) {
  const choices = triggerChoices(manifest);
  const [draft, setDraft] = useState<AutomationTrigger>(current);
  const problem = triggerChangeProblem(manifest, draft);
  const fileEvent = "event" in draft && draft.event.startsWith("file.");
  return (
    <div className="auto-trigger-edit">
      {choices.length > 1 && (
        <SelectMenu
          label={t("automations.trigger")}
          value={kindKey(draft)}
          onChange={(k) => setDraft(choices.find((c) => kindKey(c) === k) ?? draft)}
          options={choices.map((c) => ({ value: kindKey(c), label: describeTrigger("schedule" in c ? { schedule: c.schedule } : c) }))}
        />
      )}
      {"schedule" in draft && (
        <label className="auto-setting">
          <span className="auto-setting-label">{t("automations.schedule")}</span>
          <input className={`app-input${cronProblem(draft.schedule) ? " is-invalid" : ""}`} aria-label={t("automations.schedule")} value={draft.schedule} spellCheck={false} onChange={(e) => setDraft({ schedule: e.target.value })} />
          <span className="auto-setting-help">{cronProblem(draft.schedule) ?? describeSchedule(draft.schedule)}</span>
        </label>
      )}
      {fileEvent && "event" in draft && (
        <>
          <label className="auto-setting">
            <span className="auto-setting-label">{t("automations.triggerFolder")}</span>
            <FolderInput s={s} value={draft.folder ?? ""} label={t("automations.triggerFolder")} onCommit={(folder) => setDraft({ ...draft, folder })} />
            <span className="auto-setting-help">{t("automations.triggerFolderHelp", { incoming: `{${capital(roleTokenNames("incoming")[0]!)}}`, outgoing: `{${capital(roleTokenNames("outgoing")[0]!)}}` })}</span>
          </label>
          <label className="auto-setting">
            <span className="auto-setting-label">{t("automations.triggerPattern")}</span>
            <input className="app-input" aria-label={t("automations.triggerPattern")} value={draft.pattern ?? ""} placeholder="*.pdf;*.dwg" /* i18n-ignore */ spellCheck={false} onChange={(e) => setDraft({ ...draft, pattern: e.target.value })} />
          </label>
        </>
      )}
      {problem && <p className="auto-warn-text">{problem}</p>}
      <div className="auto-trigger-actions">
        {overridden && (
          <Btn variant="ghost" onClick={onReset}>
            {t("automations.triggerReset")}
          </Btn>
        )}
        <span className="auto-foot-space" />
        <Btn variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Btn>
        <Btn variant="primary" disabled={!!problem} onClick={() => onSave(draft)}>
          {t("automations.triggerApply")}
        </Btn>
      </div>
    </div>
  );
}
