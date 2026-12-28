// Bausteine der Einstellungs- und Einrichtungsdialoge (Notion-Einstellungsfenster):
// links Abschnitte mit Status, rechts Zeilen „Bezeichnung … Steuerelement“.

import { moduleOn } from "../../domain/modules";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { revealInStrip, useScrollEdges } from "../../ui/scrollEdges";
import { Check, Cloud, ExternalLink, Folder, HardDrive, Lock } from "../../ui/icons";
import type { AttachmentRule, ProjectLinkOptions, StorageLocation, TemplateFolder } from "../../domain/types";
import { isPerMailPath, rolePattern, ruleExample, ruleLiterals, ruleTokens, ruleProblems, storageLabel } from "../../domain/workspace";
import "./work.css";
import { companyFolders } from "../../domain/folder-roles";
import { nextNumber, numberTokens, schemeProblems } from "../../domain/numbering";
import { useAppState } from "../../store/store";
import type { StepState } from "../../domain/onboarding-setup";
import { Segments, useMobile } from "../../ui/primitives";
import { SelectMenu, useMenu, type MenuEntry } from "../../ui/menu";
import type { M365App } from "../../domain/m365";
import { AppMark } from "../m365/OpenIn";
import "./setup.css";
import { t as tr } from "../../i18n";

/** `tip`: Grund, wenn der Schalter gesperrt ist (ausgegraut ohne Grund ist eine Sackgasse) */
export function Toggle({ on, onChange, label, disabled, tip }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; tip?: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} data-tip={tip} className={`ob-toggle${on ? " is-on" : ""}`} onClick={() => onChange(!on)}>
      <span />
    </button>
  );
}

export function StepIcon({ state }: { state?: StepState }) {
  if (!state) return null;
  if (state === "done")
    return (
      <span className="ob-step is-done" aria-label={tr("common.done2")}>
        <Check size={10} strokeWidth={3} />
      </span>
    );
  if (state === "blocked")
    return (
      <span className="ob-step is-blocked" aria-label={tr("onboarding.locked")}>
        <Lock size={11} />
      </span>
    );
  return <span className="ob-step is-open" aria-label={tr("common.open")} />;
}

export interface NavItem<K extends string> {
  key: K;
  label: string;
  icon: ReactNode;
  state?: StepState;
  /** Kurzwert unter der Bezeichnung (z. B. gewählte Vorlage) */
  value?: string;
  group?: string;
}

/** Zweispaltiges Einstellungsfenster; mobil Abschnitte als waagrechte Leiste */
export function SetupLayout<K extends string>({ nav, active, onSelect, children, files }: { nav: NavItem<K>[]; active: K; onSelect: (k: K) => void; children: ReactNode; /** Rechtsklick: die Dateien dahinter selbst öffnen (für Fortgeschrittene) */ files?: () => MenuEntry[] }) {
  const mobile = useMobile();
  const menu = useMenu();
  const body = useRef<HTMLDivElement>(null);
  // Fokus in den Inhalt (Feld mit data-autofocus), nicht auf den ersten Abschnitt der Leiste
  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
    const t = setTimeout(() => (body.current?.querySelector<HTMLElement>("[data-autofocus]") ?? body.current)?.focus({ preventScroll: true }), 0);
    return () => clearTimeout(t);
  }, [active]);
  // mobil eine waagrechte Leiste: Ränder ausblenden, aktiven Abschnitt in Sicht holen
  const [navEdges] = useScrollEdges<HTMLElement>();
  useEffect(() => {
    if (mobile) revealInStrip(document.querySelector<HTMLElement>(".ob-nav .ob-nav-btn.is-on")?.parentElement, 24);
  }, [active, mobile]);
  let lastGroup: string | undefined;
  return (
    <div className={`ob-layout${mobile ? " is-mobile" : ""}`} onContextMenu={files ? (e) => !(e.target as HTMLElement).closest("input, textarea, select, [contenteditable]") && menu.openAt(e, files()) : undefined}>
      <nav className="ob-nav" aria-label={tr("onboarding.sections")} ref={navEdges}>
        {nav.map((n) => {
          const head = !mobile && n.group && n.group !== lastGroup ? n.group : null;
          lastGroup = n.group;
          return (
            <span key={n.key} className="ob-nav-item">
              {head && <span className="ob-nav-group">{head}</span>}
              <button type="button" className={`ob-nav-btn${n.key === active ? " is-on" : ""}`} aria-current={n.key === active ? "page" : undefined} onClick={() => onSelect(n.key)}>
                <span className="ob-nav-icon">{n.icon}</span>
                <span className="ob-nav-text">
                  <span className="ob-nav-label">{n.label}</span>
                  {n.value && !mobile && <span className="ob-nav-value">{n.value}</span>}
                </span>
                <StepIcon state={n.state} />
              </button>
            </span>
          );
        })}
      </nav>
      <div className="ob-content" ref={body} tabIndex={-1}>
        {children}
      </div>
      {files && menu.element}
    </div>
  );
}

export function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="ob-section">
      <header className="ob-section-head">
        <h3>{title}</h3>
        {actions}
      </header>
      {children}
    </section>
  );
}

/** Eine Einstellungszeile: Bezeichnung links, Steuerelement rechts (mobil untereinander bei `stacked`) */
/**
 * Eine Einstellungszeile. `hint` steht sichtbar unter der Beschriftung – nur für Werte und Herkunft („Aus der
 * Outlook-Arbeitszeit …“). Erklärungen, was eine Einstellung bewirkt, gehören in `tip` (Tooltip auf der Beschriftung),
 * nicht in die Fläche (Rückmeldung 21.11.2026, Prüfliste docs/AI-SLOP.md).
 */
export function SetRow({ label, hint, tip, children, stacked, icon }: { label: ReactNode; hint?: ReactNode; tip?: string; children?: ReactNode; stacked?: boolean; icon?: ReactNode }) {
  return (
    <div className={`ob-row${stacked ? " is-stacked" : ""}`}>
      <div className="ob-row-label" data-tip={tip}>
        {icon && <span className="ob-row-icon">{icon}</span>}
        <span className="ob-row-text">
          <span>{label}</span>
          {hint && <span className="ob-row-hint">{hint}</span>}
        </span>
      </div>
      {children !== undefined && <div className="ob-row-control">{children}</div>}
    </div>
  );
}

/** Link in ein Microsoft-Programm (neuer Tab), gleich wie die „In … öffnen“-Knöpfe der Reiter */
export function ExtLink({ href, children, quiet, app }: { href: string; children: ReactNode; quiet?: boolean; app?: M365App }) {
  return (
    <a className={`app-btn${quiet ? " is-ghost" : ""} m365-open ob-ext`} href={href} target="_blank" rel="noreferrer">
      {app && <AppMark app={app} />}
      <span className="app-ellipsis">{children}</span>
      <ExternalLink size={13} className="m365-out" aria-hidden />
    </a>
  );
}

export function StorageText({ loc, className, bare }: { loc: StorageLocation; className?: string; bare?: boolean }) {
  return (
    <span className={`ob-storage${className ? ` ${className}` : ""}`}>
      {bare ? null : loc.kind === "network" ? <HardDrive size={14} /> : <Cloud size={14} />}
      <span className="app-ellipsis">{storageLabel(loc)}</span>
    </span>
  );
}

// ---------------------------------------------------------------- Regel für Mailanhänge

export function RuleEditor({ rule, onChange, disabled, folders }: { rule: AttachmentRule; onChange: (r: AttachmentRule) => void; disabled?: boolean; folders?: TemplateFolder[] }) {
  const s = useAppState();
  const structure = folders ?? companyFolders(s);
  const [path, setPath] = useState(rule.path);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setPath(rule.path), [rule.path]);
  const problems = ruleProblems(path);
  const commit = (next = path) => {
    if (next !== rule.path && !ruleProblems(next).length) onChange({ ...rule, path: next });
  };
  const insert = (token: string) => {
    const el = input.current;
    const at = el?.selectionStart ?? path.length;
    const end = el?.selectionEnd ?? at;
    const next = `${path.slice(0, at)}${token}${path.slice(end)}`;
    setPath(next);
    commit(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  };
  return (
    <>
      <SetRow label={tr("onboarding.saveAttachmentsAutomatically")}>
        <Toggle label={tr("onboarding.saveAttachmentsAutomatically")} on={rule.enabled} disabled={disabled} onChange={(enabled) => onChange({ ...rule, enabled })} />
      </SetRow>
      <div className={`ob-rule${rule.enabled ? "" : " is-off"}`}>
        <label className="ob-rule-field">
          <span className="ob-rule-prefix">
            <Folder size={14} /> {tr("onboarding.projectFolder")}
          </span>
          <input
            ref={input}
            className={`app-input ob-rule-input${problems.length ? " is-invalid" : ""}`}
            aria-label={tr("onboarding.folderForAttachments")}
            value={path}
            disabled={disabled || !rule.enabled}
            spellCheck={false}
            onChange={(e) => setPath(e.target.value)}
            onBlur={() => commit()}
            onKeyDown={(e) => e.key === "Enter" && commit()}
          />
        </label>
        <div className="ob-tokens">
          {ruleTokens().map((t) => (
            <button key={t.token} type="button" className="app-tag is-outline ob-token" data-tip={t.label} disabled={disabled || !rule.enabled} onClick={() => insert(t.token)}>
              {t.token}
            </button>
          ))}
        </div>
        <div className={`ob-rule-example${problems.length ? " is-error" : ""}`}>
          {problems.length ? problems[0] : <>→ {ruleExample(path, structure, rolePattern(s, "incoming"))}{ruleLiterals(path).map((name) => <span key={name} className="ob-rule-literal" data-tip={tr("setup.pathLiteral", { name })}> · {name}</span>)}</>}
        </div>
      </div>
      <SetRow label={tr("onboarding.ignoreSignatureImages")} hint={tr("onboarding.imagesUnder30Kb")}>
        <Toggle label={tr("onboarding.ignoreSignatureImages")} on={rule.skipInlineImages} disabled={disabled || !rule.enabled} onChange={(skipInlineImages) => onChange({ ...rule, skipInlineImages })} />
      </SetRow>
      {isPerMailPath(rule.path) && (
        <SetRow label={tr("work.emptyFolders")} tip={tr("work.emptyFoldersHint")}>
          <Toggle label={tr("work.emptyFolders")} on={rule.emptyFolders !== false} disabled={disabled || !rule.enabled} onChange={(on) => onChange({ ...rule, emptyFolders: on ? undefined : false })} />
        </SetRow>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Projektnummer

/**
 * Nummernschema: Schalter „Projektnummer“ (aus = keine Nummer), Muster mit Platzhaltern zum Einfügen, Beispiel.
 * `scheme` "" = keine Nummer.
 */
export function NumberSchemeEditor({ scheme, onChange, disabled, fallback }: { scheme: string; onChange: (v: string) => void; disabled?: boolean; fallback: string }) {
  const s = useAppState();
  const [text, setText] = useState(scheme || fallback);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setText(scheme || fallback), [scheme, fallback]);
  const on = scheme.trim() !== "";
  const problems = schemeProblems(text);
  const commit = (next = text) => {
    if (next.trim() && next !== scheme && !schemeProblems(next).length) onChange(next.trim());
  };
  const insert = (token: string) => {
    const el = input.current;
    const at = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? at;
    const next = `${text.slice(0, at)}${token}${text.slice(end)}`;
    setText(next);
    commit(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  };
  return (
    <>
      <SetRow label={tr("numbering.projectNumbers")}>
        <Toggle label={tr("numbering.projectNumbers")} on={on} disabled={disabled} onChange={(v) => onChange(v ? text.trim() || fallback : "")} />
      </SetRow>
      {on && (
        <div className="ob-rule">
          <label className="ob-rule-field">
            <span className="ob-rule-prefix">{tr("numbering.pattern")}</span>
            <input
              ref={input}
              className={`app-input ob-rule-input${problems.length ? " is-invalid" : ""}`}
              aria-label={tr("numbering.pattern")}
              value={text}
              disabled={disabled}
              spellCheck={false}
              onChange={(e) => setText(e.target.value)}
              onBlur={() => commit()}
              onKeyDown={(e) => e.key === "Enter" && commit()}
            />
          </label>
          <div className="ob-tokens">
            {numberTokens().map((t) => (
              <button key={t.token} type="button" className="app-tag is-outline ob-token" data-tip={t.label} disabled={disabled} onClick={() => insert(t.token)}>
                {t.token}
              </button>
            ))}
          </div>
          <div className={`ob-rule-example${problems.length ? " is-error" : ""}`}>{problems.length ? problems[0] : <>→ {tr("projects.nextAvailable", { nextProjectNumber: nextNumber(s, text) })}</>}</div>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Verknüpfungen

export const NOTES_LABEL: Record<ProjectLinkOptions["notes"], string> = { get notebook() { return tr("onboarding.ownNotebook"); }, get section() { return tr("common.sectionInTheTeamNotebook"); }, get none() { return tr("onboarding.none"); } };
export const OUTLOOK_LABEL: Record<ProjectLinkOptions["outlook"], string> = { get owner() { return tr("common.projectLead"); }, get team() { return tr("common.projectTeam"); }, get none() { return tr("projects.nobody"); } };

export function LinksEditor({ links, onChange, disabled, teamName }: { links: ProjectLinkOptions; onChange: (l: ProjectLinkOptions) => void; disabled?: boolean; teamName: string }) {
  // Programme, die das Unternehmen nicht nutzt, haben keine Zeile (Module)
  const s = useAppState();
  return (
    <>
      <SetRow label={tr("onboarding.outlookProjectFolder")} hint={tr("onboarding.inThePersonalMailboxOf")}>
        <Segments label={tr("onboarding.outlookProjectFolder")} value={links.outlook} onChange={(outlook) => !disabled && onChange({ ...links, outlook })} options={(["owner", "team", "none"] as const).map((v) => ({ value: v, label: OUTLOOK_LABEL[v] }))} />
      </SetRow>
      <SetRow label={tr("onboarding.folderInTheCompanyMailbox")}>
        <Toggle label={tr("onboarding.folderInTheCompanyMailbox")} on={links.sharedMailbox} disabled={disabled} onChange={(sharedMailbox) => onChange({ ...links, sharedMailbox })} />
      </SetRow>
      {moduleOn(s, "chat") && (
        <SetRow label={tr("common.teamsChannel")} hint={teamName}>
          <Toggle label={tr("common.teamsChannel")} on={links.channel} disabled={disabled} onChange={(channel) => onChange({ ...links, channel })} />
        </SetRow>
      )}
      {moduleOn(s, "notes") && <SetRow label="OneNote">
        <SelectMenu
          className="ob-select"
          label="OneNote"
          value={links.notes}
          disabled={disabled}
          options={(["notebook", "section", "none"] as const).map((v) => ({ value: v, label: NOTES_LABEL[v] }))}
          onChange={(notes) => onChange({ ...links, notes })}
        />
      </SetRow>}
    </>
  );
}

export function linksSummary(l: ProjectLinkOptions): string {
  return [l.outlook === "none" ? "" : `Outlook: ${OUTLOOK_LABEL[l.outlook]}`, l.sharedMailbox ? tr("common.companyMailbox") : "", l.channel ? tr("common.channel") : "", l.notes === "none" ? "" : NOTES_LABEL[l.notes]].filter(Boolean).join(" · ");
}
