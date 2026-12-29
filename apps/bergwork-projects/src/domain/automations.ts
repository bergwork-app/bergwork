// Automationen (Rückmeldung 20.11.2026: die Schnittstelle ausbauen; eine Automation ist ein Name, Code und Auslöser). Eine Automation ist ein Paket ohne Oberfläche: JavaScript mit einem Manifest
// (`export const manifest = {…}`: id, Name, Version, Herausgeber, Auslöser, Einstellungen, `permissions`) und einer
// Funktion, die über `bw` die Operationen der Schnittstelle aufruft (REST/MCP, `features/api/ops.ts`). Manifest-Felder
// und Rechte-Namen sind dieselben wie bei App-Paketen (`.bwapp`, interne Notiz PLAN-APPS-GEOBUERO §5,
// §10; Rückmeldung 20.11.: Apps vielleicht nur ein Sonderfall der Automationen mit mehr Code und eigener Oberfläche).
// Ausgeführt wird in einer Sandbox (`features/automations/sandbox.ts`).
//
// Hier: das reine Modell – Speicherorte (Unternehmen / persönlich), Freigabe, Zeitpläne (cron), Erkennen der Ereignisse
// zwischen zwei Zuständen, Laufprotokoll. Entwicklerdokument: docs/AUTOMATIONEN.md.

import { filesHere } from "./mail-filer";
import type { AttachmentRule, FileNode, ID, ISO, State } from "./types";
import { ensureSetup, hasRight } from "./onboarding";
import { isCompleted, myMailboxIds } from "./selectors";
import { weekdayShort } from "./dates";
import { t } from "../i18n";
import "../i18n/automations";
import { isPermission } from "./permissions";
import { sha256Hex } from "./sha256";
import { ensurePersonalSetup } from "./personal-setup";
import { findPerson, isMe } from "./person-ref";

// ---------------------------------------------------------------- Modell

export const AUTOMATION_EVENTS = ["project.created", "task.created", "task.completed", "file.created", "mail.received", "mail.assigned"] as const;
export type AutomationEvent = (typeof AUTOMATION_EVENTS)[number];
export const MANUAL_TARGETS = ["none", "project", "mail", "file"] as const;
export type ManualTarget = (typeof MANUAL_TARGETS)[number];

/**
 * Auslöser. Datei-Ereignisse können auf einen Ordner (`folder`, relativ zu Projekt bzw. Ablage, Ordnerrollen wie
 * `{Eingang}`) und Dateimuster (`pattern`, z. B. `*.pdf;*.dwg`) eingeschränkt werden.
 */
export type AutomationTrigger = { event: AutomationEvent; folder?: string; pattern?: string } | { schedule: string } | { manual: ManualTarget; extensions?: string[] };

/** Endungen eines Auslösers „von Hand“ an Dateien (`extensions: [".mwt"]`), klein und mit Punkt; leer = jede Datei */
export function manualExtensions(tr: { manual?: unknown; extensions?: unknown }): string[] {
  if (tr.manual !== "file" || !Array.isArray(tr.extensions)) return [];
  return tr.extensions.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => (x.trim().startsWith(".") ? x.trim() : `.${x.trim()}`).toLowerCase());
}

export const SETTING_TYPES = ["text", "number", "boolean", "path", "folder", "choice", "project", "person", "context"] as const;

export interface AutomationSetting {
  /**
   * `folder`: Ordner mit Auswahl (relativ zu `base`); `choice`: Auswahl aus `options`; `project`/`person`: ID;
   * `context`: Kontextvariable (Rückmeldung 25.11.2026: im Code als Variable festlegen, die durch Zuordnung gefüllt
   * wird und nicht in der Oberfläche steht) – kein Eingabefeld, die Zuordnung füllt sie (`context`)
   */
  type: (typeof SETTING_TYPES)[number];
  label?: string;
  help?: string;
  default?: string | number | boolean;
  /** `choice`: Werte, optional mit Anzeigenamen */
  options?: (string | { value: string; label: string })[];
  /**
   * `folder`/`path`: worauf sich der Pfad bezieht; fehlt = Projekt. `text`: `project` = wirkt nur im Projekt (Namen,
   * Ordner, Text in Projektdateien) – dann ohne eigene Freigabe änderbar wie ein Pfad im Projekt (`reachKeys`, #354)
   */
  base?: "project" | "company" | "personal";
  /**
   * `context`: was die Zuordnung einsetzt – `"project"`: ID des Projekts, in dem sie läuft (Vorlage/Projekt: je Projekt;
   * Ereignis an einem Projekt, seiner Aufgabe, Mail oder Datei: dieses), auf Ebene Unternehmen/persönlich ohne Ereignis
   * `null` = über alle Projekte (der Code geht sie selbst durch)
   */
  context?: "project";
  /** `context`: ohne Projekt läuft sie nicht (wird auf Ebenen ohne Projekt nicht angeboten, dort nie rot) */
  required?: boolean;
}

/**
 * Manifest eines Pakets (Automation; ein App-Paket hat dieselben Felder plus Oberfläche/Andockpunkte). Im Code:
 * `export const manifest = {…}` (`meta` wird als älterer Name auch gelesen).
 */
export interface AutomationManifest {
  /** stabile Paket-ID (z. B. `bergwork.config-file`, `com.firma.itwo`); gleiche ID = dieselbe Automation (Update) */
  id?: string;
  name: string;
  description?: string;
  version?: string;
  publisher?: string;
  /** Vorgabe; die Oberfläche darf ihn ändern (Zeitplan, Datei-Filter) bzw. auf einen aus `triggers` umstellen */
  trigger: AutomationTrigger;
  /** weitere erlaubte Auslöser (der Code kommt mit ihren Ereignisdaten zurecht) */
  triggers?: AutomationTrigger[];
  /** Einstellungen, die die App als Formular zeigt; Werte kommen als drittes Argument */
  settings?: Record<string, AutomationSetting>;
  /** Rechte wie im App-Manifest (domain/permissions.ts), z. B. `files.write:project/outgoing`; fehlt = alle */
  permissions?: string[];
}

/**
 * Ebenen (Rückmeldung 21.11.: Automationen je Projekt, auch in der Vorlage, damit sie in jedem neuen Projekt laufen): Unternehmen (alle Projekte), Vorlage (jedes Projekt dieser Vorlage, auch bestehende – live geerbt),
 * Projekt (nur dieses), persönlich (nur meine Geräte). Vorlage und Projekt können geerbte Automationen abschalten und
 * Werte/Auslöser ändern (`AutomationOverride`).
 */
export type AutomationScope = "company" | "personal" | "template" | "project";

/** Abweichung einer Vorlage bzw. eines Projekts für eine geerbte Automation (fehlt ein Feld: geerbt) */
export interface AutomationOverride {
  enabled?: boolean;
  values?: Record<string, string | number | boolean>;
  trigger?: AutomationTrigger;
}

export type OverrideLevel = { kind: "template" | "project"; id: ID };

/** Gespeicherte Automation (Unternehmen: `einrichtung.json`, persönlich: `einstellungen.json`) */
export interface AutomationDef {
  id: ID;
  code: string;
  /** beim Speichern aus dem Code gelesen (Liste und Zeitplan ohne Sandbox) */
  manifest: AutomationManifest;
  enabled: boolean;
  /** Werte der Einstellungen (fehlt ein Wert: `default` aus dem Code) */
  values?: Record<string, string | number | boolean>;
  /** in der Oberfläche geänderter Auslöser (fehlt = Vorgabe aus dem Code) */
  trigger?: AutomationTrigger;
  createdBy: ID;
  createdAt: ISO;
  updatedAt: ISO;
  /** aus einer mitgelieferten Vorlage */
  builtin?: string;
  /**
   * README (Markdown): was sie tut, wann sie läuft, was die Einstellungen bedeuten, was sie nicht tut, Rückgängig
   * (Rückmeldung 22.11.2026). Eigenes Feld neben dem Code, nicht im Code: sie wird nie ausgeführt und gehört deshalb nicht
   * zum Fingerabdruck (`fingerprint`) – eine geänderte Beschreibung braucht keine neue Freigabe. Fehlt sie bei einer
   * mitgelieferten Automation, gilt deren README in der App-Sprache (`readmeOf`, features/automations/builtins.ts).
   */
  readme?: string;
  /**
   * Verweis auf die Freigabe (geteilte Datei): wer, wann, Fingerabdruck der Fassung (`fingerprint`) und die gewährten
   * Rechte. Nur Anzeige und „wer führt aus“ – gültig ist eine Freigabe erst mit dem Eintrag der Person in ihrer eigenen
   * `einstellungen.json` (`OwnApproval`, B1 vom 22.11.2026): den kann niemand sonst schreiben.
   * `by` ist die Personen-ID des freigebenden Geräts, `aad` (seit 0.1.21) die Entra-ID dazu: eine Person, die ein
   * anderes Gerät unter einer anderen ID führt, wird darüber erkannt (domain/person-ref.ts, Wahrheitsquellen #23).
   */
  approved?: { by: ID; aad?: string; byName?: string; at: ISO; hash: string; grantedPermissions?: string[]; /** freigegebene Werte, nur Anzeige („wartet auf Freigabe“; gültig ist `OwnApproval.values`) */ values?: ValueApproval };
}

/**
 * Eigene Freigabe einer geteilten Automation (Unternehmen, Vorlage, Projekt) in `personalSetup[me].automationApprovals`
 * – liegt im eigenen OneDrive-App-Ordner (`einstellungen.json`), andere können dort nicht schreiben. Wie bei Power
 * Automate: ein geteilter Ablauf läuft nur mit der Verbindung dessen, der ihn freigegeben hat.
 */
export interface OwnApproval {
  /** Fingerabdruck der freigegebenen Fassung (Code + Manifest samt Rechten) */
  fp: string;
  at: ISO;
  grantedPermissions?: string[];
  /**
   * Freigegebene Werte der Einstellungen, die über das Projekt hinaus wirken (`reachKeys`, #354), je Ebene (`""` = die
   * Automation selbst, `t:<Vorlage>`, `p:<Projekt>`). Fehlt = Freigabe aus der Zeit davor: es gelten die heutigen Werte,
   * bis das eigene Gerät sie einmal festhält (`recordValueApprovals`).
   */
  values?: ValueApproval;
}

export type SettingValue = string | number | boolean;
export type ValueApproval = Record<string, Record<string, SettingValue>>;

export interface AutomationCall {
  op: string;
  ok: boolean;
  /** Rückgängig-Text der Änderung bzw. Fehler */
  label?: string;
  error?: string;
}

export type RunStatus = "ok" | "error" | "preview";

/** Ein Lauf (nur auf diesem Gerät gespeichert, die letzten 200) */
export interface AutomationRun {
  id: ID;
  automationId: ID;
  name: string;
  scope: AutomationScope;
  /** Ereignis, „schedule“, „manual“ oder „preview“ */
  trigger: string;
  /** worum es ging (Projekt, Mail, Datei …) */
  subject?: string;
  /** Projekt des Laufs (Zeitpläne von Vorlagen/Projekten laufen je Projekt) */
  projectId?: ID;
  /** Ziel des Laufs (für „Erneut ausführen“; ab 0.1.19) */
  target?: { kind: "project" | "mail" | "file" | "task"; id: ID };
  /** fehlgeschlagen und einmal neu versucht: Kennung des neuen Laufs */
  retriedBy?: ID;
  /** durch einen Absturz unterbrochen und nicht prüfbar wiederholbar: „Erneut ausführen“ wiederholt prüfend (ab 0.1.20) */
  interrupted?: boolean;
  at: ISO;
  ms: number;
  status: RunStatus;
  calls: AutomationCall[];
  logs: string[];
  error?: string;
  /** Meldung der Automation an den Nutzer (`bw.notify`, nur Text; Ordner zum Öffnen, wenn vorhanden; ab 0.1.20) */
  notice?: { text: string; error?: boolean; folder?: { rootId: ID; folderId: ID | null } };
  /** Gegenänderungen je Änderung des Laufs (Patches aus store/patches.ts, für „Lauf rückgängig“) */
  undo?: unknown[][];
  /**
   * Vom Lauf angelegte Dateien und Ordner, wie sie angelegt wurden (#407): „Lauf rückgängig“ entfernt nichts, was
   * seitdem bearbeitet wurde (domain/ablage-schutz.ts) – ohne Inhalt, nur was der Schutz vergleicht
   */
  angelegt?: Pick<FileNode, "id" | "rootId" | "parentId" | "name" | "kind" | "createdAt" | "modifiedAt" | "modifiedBy">[];
  undoneAt?: ISO;
}

export interface AutomationEntry {
  def: AutomationDef;
  scope: AutomationScope;
  /** Vorlage bzw. Projekt, dem die Automation gehört */
  ownerId?: ID;
}

const MAX_RUNS = 200;

// ---------------------------------------------------------------- Speichern

export const companyAutomations = (s: State): AutomationDef[] => s.setup?.automations ?? [];

/** Person, die freigegeben hat – auch unter der ID eines anderen Geräts oder nur über die Entra-ID (Wahrheitsquellen #23) */
export const approverOf = (s: Pick<State, "people">, approved: AutomationDef["approved"]) => (approved ? findPerson(s, { id: approved.by, aad: approved.aad }) : undefined);

/** Nennt der Verweis auf die Freigabe mich (gleich unter welcher ID ein Gerät mich geführt hat)? */
export const approvedBySelf = (s: Pick<State, "people" | "me">, def: Pick<AutomationDef, "approved">): boolean => !!def.approved && isMe(s, { id: def.approved.by, aad: def.approved.aad });

/**
 * Wer eine Automation freigegeben hat (Anzeige „freigegeben von …“). Rückmeldung 21.11.: Freigaben bleiben gültig, auch
 * wenn die Person (z. B. ein früherer Verwalter) das Recht dazu nicht mehr hat – `former` sagt genau das: sie dürfte
 * diese Automation heute nicht mehr freigeben (gleiche Regel wie `mayEditAutomations` für ihre Ebene).
 */
export function approvalOf(s: State, def: AutomationDef, entry?: Pick<AutomationEntry, "scope" | "ownerId">): { name: string; at: ISO; former: boolean } | null {
  if (!def.approved) return null;
  const p = approverOf(s, def.approved);
  const scope = entry?.scope ?? "company";
  // Name auch, wenn die Person nicht mehr im Team ist (beim Freigeben gemerkt)
  return { name: p?.name ?? def.approved.byName ?? "—", at: def.approved.at, former: scope !== "personal" && (!p || !mayEditAutomations({ ...s, me: p.id }, scope, entry?.ownerId)) };
}
export const personalAutomations = (s: State, userId: ID = s.me): AutomationDef[] => s.personalSetup?.[userId]?.automations ?? [];

/** Alle Automationen, die für mich gelten (persönliche zuerst, dann Unternehmen, Vorlagen, Projekte) */
export function allAutomations(s: State): AutomationEntry[] {
  return [
    ...personalAutomations(s).map((def) => ({ def, scope: "personal" as const })),
    ...companyAutomations(s).map((def) => ({ def, scope: "company" as const })),
    ...s.templates.flatMap((t) => (t.automations ?? []).map((def) => ({ def, scope: "template" as const, ownerId: t.id }))),
    ...s.projects.filter((p) => !p.archived).flatMap((p) => (p.automations ?? []).map((def) => ({ def, scope: "project" as const, ownerId: p.id }))),
  ];
}

export function findAutomation(s: State, id: ID): AutomationEntry | undefined {
  return allAutomations(s).find((e) => e.def.id === id);
}

function listOf(s: State, scope: AutomationScope, ownerId?: ID): AutomationDef[] {
  if (scope === "company") {
    const setup = ensureSetup(s);
    return (setup.automations ??= []);
  }
  if (scope === "template") {
    const t = s.templates.find((x) => x.id === ownerId);
    if (!t) throw new Error(`template ${ownerId}`);
    return (t.automations ??= []);
  }
  if (scope === "project") {
    const p = s.projects.find((x) => x.id === ownerId);
    if (!p) throw new Error(`project ${ownerId}`);
    return (p.automations ??= []);
  }
  return (ensurePersonalSetup(s).automations ??= []);
}

const defOf = (s: State, e: AutomationEntry) => listOf(s, e.scope, e.ownerId).find((d) => d.id === e.def.id)!;

/** Neu anlegen oder ersetzen (gleiche ID; zieht sie aus einer anderen Ebene um) */
export function saveAutomation(s: State, scope: AutomationScope, def: AutomationDef, ownerId?: ID) {
  for (const e of allAutomations(s)) {
    if (e.def.id !== def.id || (e.scope === scope && e.ownerId === ownerId)) continue;
    const list = listOf(s, e.scope, e.ownerId);
    list.splice(list.findIndex((d) => d.id === def.id), 1);
  }
  const list = listOf(s, scope, ownerId);
  const i = list.findIndex((d) => d.id === def.id);
  if (i >= 0) list[i] = def;
  else list.push(def);
  // persönlich: Abweichungen in Projekten (projekt.json, das Team schreibt dort) gelten nur, wie ich sie gesetzt habe
  if (scope === "personal") ensureValueRecord(s, { def, scope });
}

export function setAutomationEnabled(s: State, id: ID, enabled: boolean) {
  const e = findAutomation(s, id);
  if (e) defOf(s, e).enabled = enabled;
}

export function setAutomationValues(s: State, id: ID, values: Record<string, string | number | boolean>) {
  const e = findAutomation(s, id);
  if (!e) return;
  // Kontextvariablen füllt die Zuordnung, nie ein gespeicherter Wert
  const context = new Set(contextSettings(e.def.manifest).map(([k]) => k));
  const def = defOf(s, e);
  const before = def.values;
  def.values = Object.fromEntries(Object.entries(values).filter(([k]) => !context.has(k)));
  approveOwnChange(s, e, null, before, def.values);
}

/** Längste README (Zeichen); mehr ist keine „kleine README“ mehr und bläht die geteilte einrichtung.json */
export const README_MAX = 20_000;

/** README setzen; leer/null = keine eigene (mitgelieferte: wieder die aus der App). Berührt keine Freigabe. */
export function setAutomationReadme(s: State, id: ID, readme: string | null) {
  const e = findAutomation(s, id);
  if (!e) return;
  const def = defOf(s, e);
  const text = readme?.trim() ?? "";
  if (text) def.readme = text.slice(0, README_MAX);
  else delete def.readme;
}

// ---------------------------------------------------------------- Erben: Unternehmen → Vorlage → Projekt

function overridesAt(s: State, level: OverrideLevel): Record<ID, AutomationOverride> | undefined {
  return level.kind === "template" ? s.templates.find((t) => t.id === level.id)?.automationOverrides : s.projects.find((p) => p.id === level.id)?.automationOverrides;
}

export const overrideOf = (s: State, level: OverrideLevel, automationId: ID): AutomationOverride | undefined => overridesAt(s, level)?.[automationId];

/** Abweichung setzen (Felder zusammengeführt; `undefined` in einem Feld = wieder erben); null = alles erben */
export function setOverride(s: State, level: OverrideLevel, automationId: ID, patch: AutomationOverride | null) {
  const owner = level.kind === "template" ? s.templates.find((t) => t.id === level.id) : s.projects.find((p) => p.id === level.id);
  if (!owner) return;
  const all = (owner.automationOverrides ??= {});
  const before = all[automationId]?.values;
  const next: AutomationOverride = patch ? { ...all[automationId], ...patch } : {};
  for (const k of Object.keys(next) as (keyof AutomationOverride)[]) if (next[k] === undefined) delete next[k];
  if (next.trigger) {
    const e = findAutomation(s, automationId);
    if (e && triggerChangeProblem(e.def.manifest, next.trigger)) delete next.trigger;
    else next.trigger = cleanTrigger(next.trigger);
  }
  if (Object.keys(next).length) all[automationId] = next;
  else delete all[automationId];
  if (!Object.keys(all).length) delete owner.automationOverrides;
  const e = findAutomation(s, automationId);
  if (e) approveOwnChange(s, e, level, before, next.values);
}

/** Projekte, in denen sie wirkt (Unternehmen: alle; Vorlage: alle Projekte dieser Vorlage; Projekt: dieses) */
export function projectsOf(s: State, entry: AutomationEntry) {
  const live = s.projects.filter((p) => !p.archived);
  if (entry.scope === "template") return live.filter((p) => p.templateId === entry.ownerId);
  if (entry.scope === "project") return live.filter((p) => p.id === entry.ownerId);
  return live;
}

/** Gilt sie für dieses Projekt (bzw. ohne Projekt: nur Unternehmen und persönliche)? */
export function appliesTo(s: State, entry: AutomationEntry, projectId: ID | null | undefined): boolean {
  if (entry.scope === "personal" || entry.scope === "company") return true;
  if (!projectId) return false;
  if (entry.scope === "project") return entry.ownerId === projectId;
  return s.projects.find((p) => p.id === projectId)?.templateId === entry.ownerId;
}

/**
 * Abweichungen, die für ein Projekt (bzw. eine Vorlage) gelten – von oben nach unten. Persönliche: nur die des
 * Projekts (Reiter „Automationen“ der Projekteinstellungen, Rückmeldung 23.11.2026), keine aus der Vorlage.
 */
function layersFor(s: State, entry: AutomationEntry, at: OverrideLevel): AutomationOverride[] {
  return levelsFor(s, entry, at).flatMap((l) => overrideOf(s, l, entry.def.id) ?? []);
}

/** Ebenen, deren Abweichungen hier gelten (von oben nach unten), auch ohne gesetzte Abweichung */
function levelsFor(s: State, entry: AutomationEntry, at: OverrideLevel): OverrideLevel[] {
  if (entry.scope === "project" || (entry.scope === "personal" && at.kind !== "project")) return [];
  const out: OverrideLevel[] = [];
  const templateId = at.kind === "template" ? at.id : s.projects.find((p) => p.id === at.id)?.templateId;
  if (entry.scope === "company" && templateId) out.push({ kind: "template", id: templateId });
  if (at.kind === "project") out.push(at);
  return out;
}

/** Was in diesem Projekt (bzw. dieser Vorlage) gilt: An/Aus, Werte und Auslöser nach Unternehmen → Vorlage → Projekt */
export function effectiveEntry(s: State, entry: AutomationEntry, at: OverrideLevel | null): AutomationEntry {
  const layers = at ? layersFor(s, entry, at) : [];
  if (!layers.length) return entry;
  const def: AutomationDef = { ...entry.def };
  for (const o of layers) {
    // An/Aus: die unterste Ebene gewinnt (Projekt schaltet ab, eine Vorlage kann auch einschalten)
    if (o.enabled !== undefined) def.enabled = o.enabled;
    if (o.values) def.values = { ...def.values, ...o.values };
    if (o.trigger) def.trigger = o.trigger;
  }
  return { ...entry, def };
}

/** Freigegeben und irgendwo eingeschaltet (selbst oder per Abweichung in einer Vorlage/einem Projekt)? */
export function activeSomewhere(s: State, entry: AutomationEntry): boolean {
  if (isActive(entry)) return true;
  if (entry.scope === "personal" || !isActive({ ...entry, def: { ...entry.def, enabled: true } })) return false;
  return [...s.templates, ...s.projects].some((o) => o.automationOverrides?.[entry.def.id]?.enabled === true);
}

/**
 * Übernahme der Anhang-Regel (Etappe 7, Rückmeldung 20.11.: als Einstellung zu speziell): die Unternehmensregel
 * wird zu Werten der mitgelieferten Automation, eigene Regeln von Vorlagen und Projekten zu deren Abweichungen.
 * Nichts geht verloren; danach gilt die Automation (domain/workspace.ts `ruleOf`, domain/mail.ts `archiveIncoming`).
 */
export function adoptAttachmentRule(s: State, def: AutomationDef, now = new Date()) {
  const setup = ensureSetup(s);
  const base = setup.attachmentRule as AttachmentRule | undefined;
  const values = (r: AttachmentRule): Record<string, string | boolean> => ({ path: r.path, skipInlineImages: r.skipInlineImages, emptyFolders: r.emptyFolders ?? true });
  const defaults = Object.fromEntries(Object.entries(def.manifest.settings ?? {}).map(([k, v]) => [k, v.default])) as Record<string, string | boolean>;
  const top = base ? values(base) : defaults;
  const enabled = base ? base.enabled : def.enabled;
  saveAutomation(s, "company", { ...def, enabled, values: top, createdAt: now.toISOString(), updatedAt: now.toISOString() });
  approveAutomation(s, def.id, now);
  const own = (r: AttachmentRule): AutomationOverride => {
    const v = values(r);
    const changed = Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== top[k]));
    return { ...(r.enabled !== enabled ? { enabled: r.enabled } : {}), ...(Object.keys(changed).length ? { values: changed } : {}) };
  };
  // Bisher wurde die Regel einer Vorlage beim Anlegen ins Projekt kopiert: Projekte ohne eigene Regel folgten dem
  // Unternehmen. Jetzt erbt ein Projekt live von seiner Vorlage – damit sich für bestehende Projekte nichts still
  // ändert, bekommen sie den bisherigen Stand (Unternehmensregel) als eigene Abweichung.
  const templateRule = new Map(s.templates.filter((t) => t.attachmentRule).map((t) => [t.id, t.attachmentRule!] as const));
  for (const p of s.projects) {
    const own_ = p.attachmentRule ?? (p.templateId && templateRule.has(p.templateId) ? (base ?? { enabled, path: String(top.path), skipInlineImages: top.skipInlineImages !== false, emptyFolders: top.emptyFolders !== false }) : undefined);
    if (!own_) continue;
    const inherited = p.templateId ? templateRule.get(p.templateId) : undefined;
    const vs = own(own_);
    // gegen die Vorlage statt gegen das Unternehmen vergleichen, wo die Vorlage eine Regel hat
    const target = inherited ? own(inherited) : {};
    const diff: AutomationOverride = {};
    const enabledNow = vs.enabled ?? enabled;
    const enabledTpl = target.enabled ?? enabled;
    if (enabledNow !== enabledTpl) diff.enabled = enabledNow;
    const valsNow = { ...top, ...vs.values };
    const valsTpl = { ...top, ...target.values };
    const changed = Object.fromEntries(Object.entries(valsNow).filter(([k, x]) => x !== valsTpl[k]));
    if (Object.keys(changed).length) diff.values = changed;
    setOverride(s, { kind: "project", id: p.id }, def.id, diff);
    delete p.attachmentRule;
  }
  for (const t of s.templates) {
    if (!t.attachmentRule) continue;
    setOverride(s, { kind: "template", id: t.id }, def.id, own(t.attachmentRule));
    delete t.attachmentRule;
  }
}

/** Wer darf ändern: persönlich jeder für sich, Unternehmen/Vorlage mit dem Vorlagen-Recht, Projekt das Team und Verwaltung */
export function mayEditAutomations(s: State, scope: AutomationScope, ownerId?: ID): boolean {
  if (scope === "personal") return true;
  if (scope === "company" || scope === "template") return hasRight(s, "editTemplates");
  const p = s.projects.find((x) => x.id === ownerId);
  return !!p && (hasRight(s, "editTemplates") || p.ownerId === s.me || p.memberIds.includes(s.me));
}

/** Auslöser ändern; null = zurück zur Vorgabe aus dem Code. Prüft gegen die erlaubten Auslöser. */
export function setAutomationTrigger(s: State, id: ID, trigger: AutomationTrigger | null): string | null {
  const e = findAutomation(s, id);
  if (!e) return null;
  const def = defOf(s, e);
  if (!trigger) {
    delete def.trigger;
    return null;
  }
  const problem = triggerChangeProblem(def.manifest, trigger);
  if (problem) return problem;
  def.trigger = cleanTrigger(trigger);
  return null;
}

const triggerKind = (tr: AutomationTrigger) => ("schedule" in tr ? "schedule" : "manual" in tr ? `manual:${tr.manual}` : `event:${tr.event}`);

/**
 * Gilt: geänderter Auslöser, sonst die Vorgabe aus dem Code. Ein geänderter Auslöser einer Art, die der Code nicht
 * erlaubt (z. B. von Hand in einer geteilten Datei eingetragen), zählt nicht.
 */
export function triggerOf(def: Pick<AutomationDef, "manifest" | "trigger">): AutomationTrigger {
  const own = def.trigger;
  if (!own || typeof own !== "object") return def.manifest.trigger;
  const kind = triggerKind(own);
  return triggerChoices(def.manifest).some((c) => triggerKind(c) === kind) ? own : def.manifest.trigger;
}

/** Erlaubte Auslöser (Vorgabe zuerst, je Art einmal) */
export function triggerChoices(manifest: Pick<AutomationManifest, "trigger" | "triggers">): AutomationTrigger[] {
  const seen = new Set<string>();
  return [manifest.trigger, ...(manifest.triggers ?? [])].filter((tr) => !seen.has(triggerKind(tr)) && !!seen.add(triggerKind(tr)));
}

const isFileEvent = (tr: AutomationTrigger) => "event" in tr && tr.event.startsWith("file.");

function cleanTrigger(tr: AutomationTrigger): AutomationTrigger {
  if (!("event" in tr)) {
    if ("schedule" in tr) return { schedule: tr.schedule.trim() };
    const extensions = manualExtensions(tr);
    return { manual: tr.manual, ...(extensions.length ? { extensions } : {}) };
  }
  const folder = isFileEvent(tr) ? tr.folder?.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "") : undefined;
  const pattern = isFileEvent(tr) ? tr.pattern?.trim() : undefined;
  return { event: tr.event, ...(folder ? { folder } : {}), ...(pattern ? { pattern } : {}) };
}

/** Darf die Oberfläche auf diesen Auslöser umstellen? Gleiche Art wie ein erlaubter; Zeitplan frei, Filter nur bei Dateien */
export function triggerChangeProblem(manifest: Pick<AutomationManifest, "trigger" | "triggers">, tr: AutomationTrigger): string | null {
  const own = triggerProblem(tr);
  if (own) return own;
  if (!triggerChoices(manifest).some((c) => triggerKind(c) === triggerKind(tr))) return t("automations.triggerNotAllowed", { trigger: describeTrigger(tr) });
  if ("event" in tr && !isFileEvent(tr) && (tr.folder || tr.pattern)) return t("automations.triggerFilterFiles");
  return null;
}

/** Passt eine Datei (Pfad relativ zu Projekt bzw. Ablage, Ordnerrollen schon aufgelöst) zu den Filtern? */
export function fileFilterMatches(tr: AutomationTrigger, relPath: string, roleFolders: Partial<Record<string, string>> = {}): boolean {
  if (!("event" in tr)) return true;
  const path = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (tr.folder) {
    const folder = tr.folder.replace(/\{([^{}]+)\}/g, (all, name: string) => roleFolders[name.toLowerCase()] ?? all).replace(/^\/+|\/+$/g, "").toLowerCase();
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")).toLowerCase() : "";
    if (folder && dir !== folder && !dir.startsWith(`${folder}/`)) return false;
  }
  if (tr.pattern) {
    const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
    const globs = tr.pattern.split(/[;,]/).map((g) => g.trim().toLowerCase()).filter(Boolean);
    const re = (g: string) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
    if (globs.length && !globs.some((g) => re(g).test(name))) return false;
  }
  return true;
}

export function deleteAutomation(s: State, id: ID) {
  const e = findAutomation(s, id);
  if (!e) return;
  const list = listOf(s, e.scope, e.ownerId);
  list.splice(list.findIndex((d) => d.id === id), 1);
  revokeMyApproval(s, id);
  clearHalt(s, id);
  // Abweichungen in Vorlagen und Projekten gleich mit
  for (const t of s.templates) if (t.automationOverrides?.[id]) setOverride(s, { kind: "template", id: t.id }, id, null);
  for (const p of s.projects) if (p.automationOverrides?.[id]) setOverride(s, { kind: "project", id: p.id }, id, null);
}

/**
 * Diese Fassung freigeben (Speichern = Freigabe): Verweis in der geteilten Datei und eigener Eintrag in der eigenen
 * `einstellungen.json`. Ab dann laufen Ereignisse und Zeitpläne auf den Geräten dieser Person, mit ihrem Konto.
 */
export function approveAutomation(s: State, id: ID, now = new Date(), values: ValueAccept = "keep") {
  const e = findAutomation(s, id);
  if (!e) return;
  const def = defOf(s, e);
  const me = s.people.find((p) => p.id === s.me);
  const fp = fingerprint(def);
  def.approved = { by: s.me, ...(me?.graph?.id ? { aad: me.graph.id } : {}), ...(me?.name ? { byName: me.name } : {}), at: now.toISOString(), hash: fp, ...(def.manifest.permissions ? { grantedPermissions: [...def.manifest.permissions] } : {}) };
  if (e.scope !== "personal") approveForMe(s, id, now, values);
}

/**
 * Welche Werte eine Freigabe mitnimmt (#354): `keep` = die bisher freigegebenen (erste Freigabe: die heutigen),
 * `own` = dazu die Werte der Automation selbst (wer im Formular speichert, sieht sie), `all` = alle heutigen Werte samt
 * Abweichungen der Vorlagen und Projekte („Freigeben“ an einem wartenden Wert).
 */
export type ValueAccept = "keep" | "own" | "all";

/** Nur für mich freigeben (Läufe von Hand und Mails meiner Postfächer mit meinem Konto); der geteilte Verweis bleibt */
export function approveForMe(s: State, id: ID, now = new Date(), values: ValueAccept = "keep") {
  const e = findAutomation(s, id);
  if (!e || e.scope === "personal") return;
  const mine = ensurePersonalSetup(s);
  const all = (mine.automationApprovals ??= {});
  const live = liveValueLevels(s, e);
  const prev = all[id]?.values;
  const accepted = values === "all" || !prev ? live : values === "own" ? withLevel(prev, "", live[""]) : prev;
  all[id] = { fp: fingerprint(e.def), at: now.toISOString(), ...(e.def.manifest.permissions ? { grantedPermissions: [...e.def.manifest.permissions] } : {}), values: accepted };
  showApprovedValues(s, e);
}

/** Eigene Freigabe zurücknehmen (z. B. Automation gelöscht) */
export function revokeMyApproval(s: State, id: ID) {
  const all = s.personalSetup?.[s.me]?.automationApprovals;
  if (all?.[id]) delete all[id];
}

/** Prüfsumme des Codes (cyrb53; erkennt Änderungen, keine Signatur – nur für Sperr-Dateinamen) */
export function codeHash(code: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < code.length; i++) {
    const ch = code.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** JSON mit sortierten Schlüsseln (gleiche Daten = gleicher Text, egal in welcher Reihenfolge gespeichert) */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

const fpCache = new Map<string, string>();

/**
 * Fingerabdruck einer Fassung: SHA-256 über Code und Manifest (Auslöser, Rechte, `net:`-Hosts). Ändert jemand Code
 * oder Rechte – auch nur im gespeicherten Manifest –, passt keine frühere Freigabe mehr. Nicht dabei: die README
 * (`AutomationDef.readme`) – sie wird nicht ausgeführt, ändert also nicht, was mit dem Konto der freigebenden Person
 * passiert. Dafür liest, wer freigibt, den Code und die Rechte, nicht die Beschreibung.
 */
export function fingerprint(def: Pick<AutomationDef, "code" | "manifest">): string {
  const src = `bw-automation-v2\n${def.code}\n\u0000${stableJson(def.manifest)}`;
  let fp = fpCache.get(src);
  if (!fp) {
    fp = `s256:${sha256Hex(src)}`;
    if (fpCache.size > 500) fpCache.clear();
    fpCache.set(src, fp);
  }
  return fp;
}

export const myApprovalOf = (s: State, id: ID): OwnApproval | undefined => s.personalSetup?.[s.me]?.automationApprovals?.[id];

/** Habe ich genau diese Fassung selbst freigegeben (Eintrag in meiner eigenen einstellungen.json)? */
export const approvedByMe = (s: State, def: Pick<AutomationDef, "id" | "code" | "manifest">): boolean => myApprovalOf(s, def.id)?.fp === fingerprint(def);

/**
 * Freigegeben und an? Persönlich: wenn an. Unternehmen, Vorlage, Projekt: wenn an und der Verweis auf genau diese
 * Fassung zeigt – auch wenn die Person das Recht inzwischen nicht mehr hat („freigegeben von …“). Ob sie auf diesem
 * Gerät läuft, sagt `runsHere`.
 */
export function isActive(entry: AutomationEntry): boolean {
  if (!entry.def.enabled) return false;
  return entry.scope === "personal" || entry.def.approved?.hash === fingerprint(entry.def);
}

/**
 * Läuft sie auf diesem Gerät mit meinem Konto? (B1, 22.11.2026)
 * - persönlich: ja;
 * - `background`: Zeitpläne und Ereignisse an Projekten, Aufgaben, Dateien – nur auf Geräten der Person, die die Fassung
 *   freigegeben hat, und nur mit ihrem eigenen Eintrag (niemand sonst kann ihn schreiben);
 * - `mine`: Mails meiner Postfächer und Läufe von Hand – mit meiner eigenen Freigabe genau dieser Fassung.
 * `trusted`: mitgelieferter Code dieser App-Fassung (kein fremder Code) zählt wie eine eigene Freigabe.
 */
export function runsHere(s: State, entry: AutomationEntry, how: "background" | "mine", trusted = false): boolean {
  if (entry.scope === "personal") return true;
  if (!isActive({ ...entry, def: { ...entry.def, enabled: true } })) return false;
  if (!trusted && !approvedByMe(s, entry.def)) return false;
  return how === "mine" || approvedBySelf(s, entry.def);
}

/**
 * Warum eine geteilte Automation nirgends bzw. nicht bei mir läuft (⚡-Menü, Liste); null = läuft (hier oder bei der
 * freigebenden Person).
 * - `approval`: keine gültige Freigabe dieser Fassung (neu, geändert);
 * - `changed`: der Verweis nennt mich, aber meine eigene Freigabe passt nicht (Code/Rechte von jemand anderem geändert);
 * - `gone`: das Konto der freigebenden Person gibt es nicht mehr – pausiert, bis jemand neu freigibt.
 */
export function waitingReason(s: State, entry: AutomationEntry, trusted = false): "approval" | "changed" | "gone" | null {
  if (entry.scope === "personal") return null;
  if (!entry.def.approved || entry.def.approved.hash !== fingerprint(entry.def)) return "approval";
  if (approvedBySelf(s, entry.def)) return trusted || approvedByMe(s, entry.def) ? null : "changed";
  return approverOf(s, entry.def.approved) ? null : "gone";
}

/**
 * Hintergrundbetrieb auf diesem Gerät (docs/AUTOMATIONEN.md §1e): Weiterlaufen nötig, sobald eine laufende Automation
 * auf ein Ereignis oder einen Zeitplan wartet. Autostart (#249) gilt unabhängig davon – wie Outlook und Teams, damit
 * Abgleich und Benachrichtigungen laufen; ohne Eingriff an. Beides schaltet die Person je Gerät aus.
 */
export function backgroundWanted(s: State): { needed: boolean; keep: boolean; autostart: boolean } {
  const needed = allAutomations(s).some((e) => activeSomewhere(s, e) && !("manual" in triggerOf(e.def)));
  const pref = s.automationBackground ?? {};
  const keep = needed && pref.keep !== false;
  return { needed, keep, autostart: pref.autostart !== false };
}

export function setBackgroundPref(s: State, patch: { keep?: boolean; autostart?: boolean }) {
  s.automationBackground = { ...s.automationBackground, ...patch };
}

export const needsApproval = (entry: AutomationEntry) => entry.scope !== "personal" && entry.def.approved?.hash !== fingerprint(entry.def);

/** Werte der Einstellungen mit den Vorgaben aus dem Code (Kontextvariablen füllt der Lauf: `contextValues`) */
export function settingValues(def: AutomationDef): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, setting] of Object.entries(def.manifest.settings ?? {})) {
    if (setting?.type === "context") continue;
    const v = def.values?.[key] ?? setting.default;
    if (v !== undefined) out[key] = v;
  }
  return out;
}

// ---------------------------------------------------------------- Werte, die über das Projekt hinaus wirken (#354)

/**
 * Einstellungen, deren Wert bestimmen kann, wo außerhalb des Projekts gelesen oder geschrieben wird bzw. an wen etwas
 * geht: Pfad/Ordner im Unternehmen oder persönlich, Projekt, Person, freier Text (außer `base: "project"`), unbekannte
 * Arten. Sie gelten nur so, wie die Person freigegeben hat, mit deren Konto die Automation läuft – setzt jemand anderes
 * einen neuen Wert, läuft sie mit dem freigegebenen weiter (`runValues`). Ohne Freigabe änderbar bleiben Ja/Nein, Zahl,
 * Auswahl aus dem Code und Pfade im Projekt (beim Lauf auf das Projekt begrenzt: `cleanProjectPath`).
 */
export function reachKeys(manifest: Pick<AutomationManifest, "settings">): string[] {
  return Object.entries(manifest.settings ?? {}).filter(([, v]) => !!v && settingReaches(v)).map(([k]) => k);
}

function settingReaches(v: AutomationSetting): boolean {
  switch (v.type) {
    case "boolean":
    case "number":
    case "choice":
    case "context":
      return false;
    case "folder":
    case "path":
      return v.base === "company" || v.base === "personal";
    case "text":
      return v.base !== "project";
    default:
      return true;
  }
}

/** Schlüssel einer Ebene in `ValueApproval`: "" = die Automation selbst, `t:<Vorlage>`, `p:<Projekt>` */
export const levelKey = (l: OverrideLevel | null): string => (l ? `${l.kind === "template" ? "t" : "p"}:${l.id}` : "");

const withLevel = (v: ValueApproval, key: string, values: Record<string, SettingValue> | undefined): ValueApproval => {
  const out = { ...v };
  if (values && Object.keys(values).length) out[key] = values;
  else delete out[key];
  return out;
};

/** Heute gesetzte Werte je Ebene (ohne Kontextvariablen) */
export function liveValueLevels(s: State, entry: AutomationEntry): ValueApproval {
  const context = new Set(contextSettings(entry.def.manifest).map(([k]) => k));
  const pick = (v?: Record<string, SettingValue>) => Object.fromEntries(Object.entries(v ?? {}).filter(([k, x]) => !context.has(k) && x !== undefined));
  let out: ValueApproval = withLevel({}, "", pick(entry.def.values));
  if (entry.scope === "project") return out;
  const levels: OverrideLevel[] = [...(entry.scope === "company" ? s.templates.map((t) => ({ kind: "template" as const, id: t.id })) : []), ...s.projects.map((p) => ({ kind: "project" as const, id: p.id }))];
  for (const l of levels) out = withLevel(out, levelKey(l), pick(overrideOf(s, l, entry.def.id)?.values));
  return out;
}

/**
 * Persönliche Automation: eigener Eintrag für die Werte (die Abweichungen in Projekten stehen in projekt.json, die das
 * Team schreibt). Fehlt er (angelegt vor #354), gelten einmal die heutigen Werte.
 */
function ensureValueRecord(s: State, entry: AutomationEntry) {
  const all = (ensurePersonalSetup(s).automationApprovals ??= {});
  const rec = all[entry.def.id];
  if (rec?.values) return;
  all[entry.def.id] = { ...(rec ?? { fp: fingerprint(entry.def), at: new Date().toISOString() }), values: liveValueLevels(s, entry) };
}

/**
 * Eigene Änderung eines Werts: wer die Automation für sich freigegeben hat (bzw. bei persönlichen: ich), gibt den
 * eigenen neuen Wert gleich mit frei – nur die geänderten Schlüssel, ein wartender Wert eines anderen bleibt wartend.
 */
function approveOwnChange(s: State, entry: AutomationEntry, level: OverrideLevel | null, before: Record<string, SettingValue> | undefined, after: Record<string, SettingValue> | undefined) {
  if (entry.scope === "personal") ensureValueRecord(s, entry);
  const rec = s.personalSetup?.[s.me]?.automationApprovals?.[entry.def.id];
  // keine eigene Freigabe: wartet auf die Person, die freigegeben hat; Freigabe von vor #354: es gelten ohnehin die heutigen Werte
  if (!rec?.values) return;
  const key = levelKey(level);
  const mine = { ...rec.values[key] };
  let changed = false;
  for (const k of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
    if (before?.[k] === after?.[k]) continue;
    changed = true;
    if (after?.[k] === undefined) delete mine[k];
    else mine[k] = after[k]!;
  }
  if (!changed) return;
  rec.values = withLevel(rec.values, key, mine);
  showApprovedValues(s, entry);
}

/** Verweis in der geteilten Datei: welche Werte die freigebende Person freigegeben hat (Anzeige „wartet auf Freigabe“) */
function showApprovedValues(s: State, entry: AutomationEntry) {
  if (entry.scope === "personal") return;
  const def = defOf(s, entry);
  const rec = s.personalSetup?.[s.me]?.automationApprovals?.[entry.def.id];
  if (def.approved && approvedBySelf(s, def) && rec?.values) def.approved.values = rec.values;
}

/**
 * Pfad im Projekt aus einer Einstellung: Trenner vereinheitlicht, `.` entfernt; mit `..` oder Laufwerk (`C:`) ungültig
 * (null) – ein Wert im Projekt kann so nie aus dem Projektordner heraus zeigen.
 */
export function cleanProjectPath(value: string): string | null {
  const parts = value.replace(/\\/g, "/").split("/").map((p) => p.trim()).filter((p) => p && p !== ".");
  if (parts.some((p) => p === ".." || p.includes(":"))) return null;
  return parts.join("/");
}

export interface RunValues {
  values: Record<string, SettingValue>;
  /** weit wirkende Werte, deren heutiger Wert noch auf Freigabe wartet (es gilt der freigegebene) */
  pending: string[];
  /** ungültige Pfade im Projekt (es gilt die Vorgabe aus dem Code) */
  invalid: string[];
}

/**
 * Werte eines Laufs (bzw. was gilt, für die Anzeige): Abweichungen wie in `effectiveEntry`; weit wirkende Einstellungen
 * (`keys`, Vorgabe `reachKeys`) aber nur so, wie sie in `approved` je Ebene freigegeben sind. Ohne `approved` (Freigabe
 * von vor #354): die heutigen Werte. Persönlich: die eigenen Werte gelten immer, nur Abweichungen in Projekten nicht.
 */
export function runValues(s: State, entry: AutomationEntry, at: OverrideLevel | null, approved: ValueApproval | undefined, keys = reachKeys(entry.def.manifest)): RunValues {
  const live = settingValues(effectiveEntry(s, entry, at).def);
  const out = { ...live };
  const pending: string[] = [];
  const invalid: string[] = [];
  const settings = entry.def.manifest.settings ?? {};
  const levels = at ? levelsFor(s, entry, at) : [];
  for (const k of approved ? keys : []) {
    let v: SettingValue | undefined = settings[k]?.default;
    const own = entry.scope === "personal" ? entry.def.values?.[k] : approved![""]?.[k];
    if (own !== undefined) v = own;
    for (const l of levels) {
      const x = approved![levelKey(l)]?.[k];
      if (x !== undefined) v = x;
    }
    if (v === undefined) delete out[k];
    else out[k] = v;
    if (out[k] !== live[k]) pending.push(k);
  }
  for (const [k, setting] of Object.entries(settings)) {
    if (keys.includes(k) || out[k] === undefined) continue;
    const v = out[k];
    const fallback = setting.default;
    if ((setting.type === "folder" || setting.type === "path") && typeof v === "string") {
      const clean = cleanProjectPath(v);
      if (clean === null) {
        invalid.push(k);
        const d = typeof fallback === "string" ? cleanProjectPath(fallback) : null;
        if (d === null) delete out[k];
        else out[k] = d;
      } else out[k] = clean;
    } else if (setting.type === "choice" && setting.options?.length && !setting.options.some((o) => (typeof o === "string" ? o : o.value) === String(v))) {
      invalid.push(k);
      if (fallback === undefined) delete out[k];
      else out[k] = fallback;
    }
  }
  return { values: out, pending, invalid };
}

/**
 * Wartende Werte zur Anzeige: gegen die eigene Freigabe, wenn ich freigegeben habe, sonst gegen den Verweis der
 * freigebenden Person in der geteilten Datei (Anzeige, nicht maßgeblich)
 */
export function pendingValues(s: State, entry: AutomationEntry, at: OverrideLevel | null, keys = reachKeys(entry.def.manifest)): { keys: string[]; approved: Record<string, SettingValue | undefined> } {
  if (!keys.length) return { keys: [], approved: {} };
  const own = s.personalSetup?.[s.me]?.automationApprovals?.[entry.def.id]?.values;
  const source = entry.scope === "personal" || approvedBySelf(s, entry.def) ? own : entry.def.approved?.values;
  if (!source) return { keys: [], approved: {} };
  const r = runValues(s, entry, at, source, keys);
  return { keys: r.pending, approved: Object.fromEntries(r.pending.map((k) => [k, r.values[k]])) };
}

/** Alle heutigen Werte für mich freigeben („Freigeben“ an einem wartenden Wert) */
export function approveValues(s: State, id: ID, now = new Date()) {
  const e = findAutomation(s, id);
  if (!e) return;
  if (e.scope === "personal") {
    const all = (ensurePersonalSetup(s).automationApprovals ??= {});
    all[id] = { fp: fingerprint(e.def), at: now.toISOString(), values: liveValueLevels(s, e) };
    return;
  }
  const rec = s.personalSetup?.[s.me]?.automationApprovals?.[id];
  if (!rec) return;
  rec.values = liveValueLevels(s, e);
  showApprovedValues(s, e);
}

/**
 * Freigaben von vor #354 ohne festgehaltene Werte: einmal die heutigen festhalten (wie bisher galten sie ohnehin);
 * danach gilt ein neuer Wert eines anderen erst nach Freigabe. Gibt die Zahl der festgehaltenen zurück.
 */
export function recordValueApprovals(s: State): number {
  let n = 0;
  for (const e of allAutomations(s)) {
    const rec = s.personalSetup?.[s.me]?.automationApprovals?.[e.def.id];
    if (e.scope === "personal" ? rec?.values : !rec || rec.values) continue;
    if (e.scope === "personal") ensureValueRecord(s, e);
    else rec!.values = liveValueLevels(s, e);
    n += 1;
  }
  return n;
}

// ---------------------------------------------------------------- Kontext aus der Zuordnung (#190)

/** Kontextvariablen eines Manifests (Schlüssel → Erklärung) */
export const contextSettings = (m: Pick<AutomationManifest, "settings">): [string, AutomationSetting][] => Object.entries(m.settings ?? {}).filter(([, v]) => v?.type === "context");

/** Erklärt der Code, dass er ein Projekt braucht (`{ type: "context", context: "project", required: true }`)? */
export const needsProject = (m: Pick<AutomationManifest, "settings">) => contextSettings(m).some(([, v]) => v.context === "project" && v.required === true);

/** Bringt der Auslöser selbst ein Projekt mit? Zeitplan und „von Hand ohne Ziel“ nicht – dort nur die Ebene */
export const triggerBringsProject = (tr: AutomationTrigger) => !("schedule" in tr) && !("manual" in tr && tr.manual === "none");

/**
 * Braucht ein Projekt, steht aber auf einer Ebene ohne Projekt (Unternehmen, persönlich) mit einem Auslöser ohne
 * Projekt: läuft dort nie – angezeigt als „braucht ein Projekt“, statt alle fünf Minuten zu scheitern (Rückmeldung
 * 25.11.2026: der Fehler kommt auch, wenn auf Unternehmen gestellt ist).
 */
export function projectMissing(entry: { scope: AutomationScope; def: Pick<AutomationDef, "manifest" | "trigger"> }): boolean {
  return needsProject(entry.def.manifest) && (entry.scope === "company" || entry.scope === "personal") && !triggerBringsProject(triggerOf(entry.def));
}

/** Werte der Kontextvariablen für einen Lauf: Projekt der Zuordnung bzw. `null` (über alle Projekte) */
export function contextValues(m: Pick<AutomationManifest, "settings">, projectId: ID | null): Record<string, ID | null> {
  return Object.fromEntries(contextSettings(m).map(([k, v]) => [k, v.context === "project" ? projectId : null]));
}

// ---------------------------------------------------------------- Anhalten bei bleibendem Fehler (#190)

/**
 * Angehalten auf diesem Gerät, bis sich etwas ändert (Rückmeldung 25.11.2026: der Fehler kam alle 5 Minuten rot): dreimal
 * hintereinander derselbe Fehler oder fünf Fehler in Folge. `key` = Stand von Code, Werten, Auslöser, An/Aus und
 * Abweichungen der Vorlagen/Projekte – ändert sich davon etwas, läuft sie wieder (`haltOf`).
 */
export interface AutomationHalt {
  key: string;
  error: string;
  count: number;
  at: ISO;
}

/** Gleicher Fehler so oft hintereinander: anhalten */
export const SAME_ERROR_HALT = 3;
/** Irgendwelche Fehler so oft hintereinander: anhalten */
export const ANY_ERROR_HALT = 5;

/** Stand, an dem ein Anhalten hängt (ändert sich davon etwas, gilt es nicht mehr) */
export function haltKey(s: State, def: AutomationDef): string {
  const overrides = [...s.templates, ...s.projects].map((o) => o.automationOverrides?.[def.id]).filter(Boolean);
  return codeHash(`${fingerprint(def)}|${stableJson(def.values ?? {})}|${stableJson(def.trigger ?? null)}|${def.enabled}|${stableJson(overrides)}`);
}

/**
 * Wofür ein Anhalten gilt: Zeitpläne von Vorlagen/Projekten je Projekt (scheitert es nur in einem, laufen die anderen
 * weiter), sonst die ganze Automation.
 */
export const haltSlot = (id: ID, projectId?: ID | null) => (projectId ? `${id}|${projectId}` : id);
const slotOfRun = (r: Pick<AutomationRun, "automationId" | "trigger" | "projectId">) => haltSlot(r.automationId, r.trigger === "schedule" ? r.projectId : null);

/** Gilt ein Anhalten (für das Projekt eines Zeitplans bzw. die ganze Automation) – seitdem nichts geändert? `def`: wie gespeichert */
export function haltOf(s: State, def: AutomationDef, projectId?: ID | null): AutomationHalt | null {
  const h = s.automationHalts?.[haltSlot(def.id, projectId)];
  return h && h.key === haltKey(s, def) ? h : null;
}

/** Alle geltenden Anhalten einer Automation (Anzeige) */
export function haltsOf(s: State, def: AutomationDef): AutomationHalt[] {
  const key = haltKey(s, def);
  return Object.entries(s.automationHalts ?? {}).filter(([slot, h]) => (slot === def.id || slot.startsWith(`${def.id}|`)) && h.key === key).map(([, h]) => h);
}

/** Läufe derselben Stelle (Zeitplan je Projekt bzw. die übrigen), neueste zuerst, ohne Probeläufe */
const runsOfSlot = (s: State, run: Pick<AutomationRun, "automationId" | "trigger" | "projectId">) => {
  const slot = slotOfRun(run);
  return runsOf(s, run.automationId).filter((r) => r.status !== "preview" && slotOfRun(r) === slot);
};

/**
 * Nach einem gescheiterten Lauf: anhalten? Liefert das neue Anhalten (für den einen Hinweis) oder null. `def` wie
 * gespeichert; `run` ist schon eingetragen.
 */
export function haltAfterFailure(s: State, def: AutomationDef, run: Pick<AutomationRun, "automationId" | "trigger" | "projectId">, now = new Date()): AutomationHalt | null {
  const projectId = run.trigger === "schedule" ? run.projectId : null;
  if (haltOf(s, def, projectId)) return null;
  const last = runsOfSlot(s, run);
  const head = last[0];
  if (head?.status !== "error") return null;
  let same = 0;
  while (same < last.length && last[same]!.status === "error" && last[same]!.error === head.error) same += 1;
  const errors = last.slice(0, ANY_ERROR_HALT).filter((r) => r.status === "error").length;
  if (same < SAME_ERROR_HALT && errors < ANY_ERROR_HALT) return null;
  const halt: AutomationHalt = { key: haltKey(s, def), error: head.error ?? "", count: same >= SAME_ERROR_HALT ? same : errors, at: now.toISOString() };
  s.automationHalts = { ...s.automationHalts, [haltSlot(def.id, projectId)]: halt };
  return halt;
}

/** Gleicher Fehler wie im Lauf davor an derselben Stelle? (dann kein neuer roter Hinweis – einmal melden) */
export function repeatsLastError(s: State, run: Pick<AutomationRun, "automationId" | "id" | "status" | "error" | "trigger" | "projectId">): boolean {
  if (run.status !== "error") return false;
  const prev = runsOfSlot(s, run).find((r) => r.id !== run.id);
  return prev?.status === "error" && prev.error === run.error && !prev.undoneAt;
}

/** Von Hand fortsetzen (⚡-Fenster) bzw. nach dem Löschen: alle Anhalten dieser Automation */
export function clearHalt(s: State, id: ID) {
  const rest = Object.fromEntries(Object.entries(s.automationHalts ?? {}).filter(([slot]) => slot !== id && !slot.startsWith(`${id}|`)));
  if (Object.keys(rest).length) s.automationHalts = rest;
  else delete s.automationHalts;
}

// ---------------------------------------------------------------- Manifest prüfen

/** Fehler im Manifest (leer = in Ordnung) */
export function manifestProblems(manifest: unknown): string[] {
  const out: string[] = [];
  if (!manifest || typeof manifest !== "object") return [t("automations.metaMissing")];
  const m = manifest as Partial<AutomationManifest>;
  if (!m.name || typeof m.name !== "string") out.push(t("automations.metaNoName"));
  const problem = triggerProblem(m.trigger);
  if (problem) out.push(problem);
  if (m.triggers !== undefined) {
    if (!Array.isArray(m.triggers)) out.push(t("automations.metaBadTriggers"));
    else for (const tr of m.triggers) {
      const p = triggerProblem(tr);
      if (p) out.push(p);
    }
  }
  for (const [key, setting] of Object.entries((m.settings ?? {}) as Record<string, Partial<AutomationSetting>>)) {
    if (!(SETTING_TYPES as readonly string[]).includes(String(setting?.type))) out.push(t("automations.metaBadSettingType", { key, types: SETTING_TYPES.join(", ") }));
    else if (setting.type === "choice" && (!Array.isArray(setting.options) || !setting.options.length)) out.push(t("automations.metaChoiceOptions", { key }));
    else if (setting.type === "context" && setting.context !== "project") out.push(t("automations.metaBadContext", { key }));
  }
  if (m.permissions !== undefined && (!Array.isArray(m.permissions) || !m.permissions.every(isPermission))) out.push(t("automations.metaBadAllow"));
  if (m.id !== undefined && (typeof m.id !== "string" || !/^[a-z0-9][a-z0-9._-]{1,80}$/i.test(m.id))) out.push(t("automations.metaBadId"));
  return out;
}

/** Fehler eines einzelnen Auslösers (null = in Ordnung) */
export function triggerProblem(trigger: unknown): string | null {
  const tr = trigger as Record<string, unknown> | undefined;
  if (!tr || typeof tr !== "object") return t("automations.metaNoTrigger");
  if ("event" in tr) return (AUTOMATION_EVENTS as readonly string[]).includes(String(tr.event)) ? null : t("automations.metaBadEvent", { event: String(tr.event), events: AUTOMATION_EVENTS.join(", ") });
  if ("schedule" in tr) return cronProblem(String(tr.schedule));
  if ("manual" in tr) {
    if (!(MANUAL_TARGETS as readonly string[]).includes(String(tr.manual))) return t("automations.metaBadManual", { targets: MANUAL_TARGETS.join(", ") });
    if (tr.extensions === undefined) return null;
    const ok = tr.manual === "file" && Array.isArray(tr.extensions) && tr.extensions.length > 0 && tr.extensions.every((x) => typeof x === "string" && /^\.?[\w-]{1,16}$/.test(x.trim()));
    return ok ? null : t("automations.metaBadExtensions");
  }
  return t("automations.metaNoTrigger");
}

// ---------------------------------------------------------------- Zeitpläne (cron, Ortszeit)

const DOW_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MON_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

interface Cron {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
}

function field(src: string, min: number, max: number, names?: string[], offset = 0): Set<number> {
  const out = new Set<number>();
  for (const part of src.toLowerCase().split(",")) {
    const [range, stepText] = part.split("/");
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new Error(part);
    const value = (v: string) => {
      const i = names?.indexOf(v) ?? -1;
      const n = i >= 0 ? i + offset : Number(v);
      if (!Number.isInteger(n)) throw new Error(v);
      return n;
    };
    let lo: number;
    let hi: number;
    if (range === "*") [lo, hi] = [min, max];
    else if (range!.includes("-")) [lo, hi] = range!.split("-").map(value) as [number, number];
    else {
      lo = value(range!);
      hi = stepText === undefined ? lo : max;
    }
    if (lo < min || hi > max || lo > hi) throw new Error(part);
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

const SHORTCUTS: Record<string, string> = { "@hourly": "0 * * * *", "@daily": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *" };

export function parseCron(expr: string): Cron {
  const src = SHORTCUTS[expr.trim().toLowerCase()] ?? expr.trim();
  const parts = src.split(/\s+/);
  if (parts.length !== 5) throw new Error(expr);
  const [mi, h, dom, mon, dow] = parts as [string, string, string, string, string];
  const dowSet = field(dow, 0, 7, DOW_NAMES);
  if (dowSet.has(7)) {
    dowSet.delete(7);
    dowSet.add(0);
  }
  return { minute: field(mi, 0, 59), hour: field(h, 0, 23), dom: field(dom, 1, 31), month: field(mon, 1, 12, MON_NAMES, 1), dow: dowSet, domAny: dom === "*", dowAny: dow === "*" };
}

export function cronProblem(expr: string): string | null {
  try {
    parseCron(expr);
    return null;
  } catch {
    return t("automations.badSchedule", { expr });
  }
}

function dayMatches(c: Cron, d: Date): boolean {
  if (!c.month.has(d.getMonth() + 1)) return false;
  const dom = c.dom.has(d.getDate());
  const dow = c.dow.has(d.getDay());
  // wie cron: sind beide eingeschränkt, reicht eins
  if (!c.domAny && !c.dowAny) return dom || dow;
  return dom && dow;
}

/** Nächster Zeitpunkt nach `after` (Ortszeit) oder null (in einem Jahr keiner) */
export function nextRun(expr: string, after: Date): Date | null {
  const c = parseCron(expr);
  const d = new Date(after.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const limit = after.getTime() + 366 * 86_400_000;
  while (d.getTime() <= limit) {
    if (!dayMatches(c, d)) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!c.hour.has(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!c.minute.has(d.getMinutes())) {
      d.setMinutes(d.getMinutes() + 1, 0, 0);
      continue;
    }
    return d;
  }
  return null;
}

/** Alle Zeitpunkte in [from, to) */
export function runsBetween(expr: string, from: Date, to: Date, max = 200): Date[] {
  const out: Date[] = [];
  let at = new Date(from.getTime() - 60_000);
  for (;;) {
    const n = nextRun(expr, at);
    if (!n || n >= to || out.length >= max) return out;
    out.push(n);
    at = n;
  }
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Zeitplan in Worten, z. B. „Mo–Fr um 07:00“; sonst der Ausdruck selbst */
export function describeSchedule(expr: string): string {
  let c: Cron;
  try {
    c = parseCron(expr);
  } catch {
    return expr;
  }
  const one = (set: Set<number>) => (set.size === 1 ? [...set][0]! : null);
  const minute = one(c.minute);
  const hour = one(c.hour);
  if (minute === null || !c.domAny || c.month.size !== 12) {
    const step = [...c.minute];
    if (hour === null && c.hour.size === 24 && c.domAny && c.dowAny && c.month.size === 12 && step.length > 1 && step.every((v, i) => v === i * step[1]!)) return t("automations.everyMinutes", { n: step[1]! });
    return expr;
  }
  if (hour === null) return c.hour.size === 24 && c.dowAny ? t("automations.hourlyAt", { minute: pad(minute) }) : expr;
  const time = `${pad(hour)}:${pad(minute)}`;
  if (c.dowAny) return t("automations.dailyAt", { time });
  const days = [...c.dow].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const labels = weekdayNames();
  if (days.join() === "1,2,3,4,5") return t("automations.weekdaysAt", { time });
  return t("automations.daysAt", { days: days.map((d) => labels[d]).join(", "), time });
}

/** Kurznamen So … Sa in der App-Sprache (15.11.2026 war ein Sonntag) */
function weekdayNames(): string[] {
  return Array.from({ length: 7 }, (_, i) => weekdayShort(new Date(2026, 10, 15 + i)));
}

/** Auslöser in Worten (Liste, Popup) */
export function describeTrigger(trigger: AutomationTrigger): string {
  if ("schedule" in trigger) return describeSchedule(trigger.schedule);
  if ("manual" in trigger) {
    const extensions = manualExtensions(trigger);
    return extensions.length ? `${t(`automations.manual.${trigger.manual}`)} (${extensions.join(", ")})` : t(`automations.manual.${trigger.manual}`);
  }
  const base = t(`automations.event.${trigger.event}`);
  const filters = [trigger.folder ? t("automations.inFolder", { folder: trigger.folder }) : "", trigger.pattern ? trigger.pattern : ""].filter(Boolean);
  return filters.length ? `${base} (${filters.join(", ")})` : base;
}

// ---------------------------------------------------------------- Ereignisse erkennen

export interface DetectedEvent {
  type: AutomationEvent;
  /** ID des betroffenen Objekts (Projekt, Aufgabe, Datei, Mail) */
  id: ID;
}

/**
 * Was ist zwischen zwei Zuständen neu? Nur die Ereignisarten in `wanted` (kostet nichts, solange keine Automation
 * darauf wartet). `mail.received` erst nach dem ersten Abgleich (sonst wäre der ganze Posteingang „neu“).
 */
export function detectEvents(prev: State, next: State, wanted: ReadonlySet<AutomationEvent>): DetectedEvent[] {
  const out: DetectedEvent[] = [];
  if (wanted.has("project.created") && prev.projects !== next.projects) {
    const before = new Set(prev.projects.map((p) => p.id));
    for (const p of next.projects) if (!before.has(p.id)) out.push({ type: "project.created", id: p.id });
  }
  if ((wanted.has("task.created") || wanted.has("task.completed")) && prev.tasks !== next.tasks) {
    const before = new Map(prev.tasks.map((x) => [x.id, x]));
    for (const task of next.tasks) {
      if (task.deleted) continue;
      const old = before.get(task.id);
      if (!old) {
        if (wanted.has("task.created")) out.push({ type: "task.created", id: task.id });
        if (wanted.has("task.completed") && isCompleted(next, task)) out.push({ type: "task.completed", id: task.id });
      } else if (wanted.has("task.completed") && old !== task && !isCompleted(prev, old) && isCompleted(next, task)) out.push({ type: "task.completed", id: task.id });
    }
  }
  if (wanted.has("file.created") && prev.files !== next.files) {
    const before = new Set(prev.files.map((f) => f.id));
    for (const f of next.files) if (f.kind === "file" && !f.trashedAt && !before.has(f.id)) out.push({ type: "file.created", id: f.id });
  }
  // Mail einem Projekt zugeordnet: von Hand (Konversation zugeordnet) oder neu eingegangen in einer zugeordneten
  // Konversation; aus dem Abgleich kommt sie über den Nachhol-Cursor (engine.ts), dieser Weg ist für eigene Änderungen
  if (wanted.has("mail.assigned") && (prev.mails !== next.mails || prev.conversations !== next.conversations) && (!next.graph || prev.graph?.lastSync)) {
    // Läuft bei jeder Mail-Änderung (gelesen, erledigt …), solange „Mailanhänge ablegen“ an ist: nur prüfen, was sich
    // geändert hat – gleiche Mail an gleicher Stelle in einer Konversation mit gleicher Zuordnung ist keine Zuordnung
    const convChanged = changedConversations(prev, next);
    const boxes = new Set(myMailboxIds(next));
    const oldOf = previousMail(prev);
    for (let i = 0; i < next.mails.length; i++) {
      const m = next.mails[i]!;
      if (prev.mails[i] === m && !convChanged.has(m.conversationId)) continue;
      // gesendete Mails hier nur, wenn ihre Konversation gerade zugeordnet wurde (gesendete Mail ins Projekt gezogen,
      // Rückmeldung 24.11.2026). Jede Antwort in einer schon zugeordneten Konversation – aus berg:work wie aus Outlook – kommt
      // über den Nachhol-Cursor „Gesendete Elemente“ (#195, catchup.ts): ein Weg mit Marke in Microsoft 365, kein Doppel
      if ((m.direction !== "in" && !(m.direction === "out" && convChanged.has(m.conversationId))) || m.isDraft || m.shared || !boxes.has(m.mailboxId)) continue;
      // dieselbe Mail im Team: nur einer legt ab, dessen Automation läuft (domain/mail-filer.ts)
      if (next.mailLinks && !filesHere(next, m)) continue;
      const now = next.conversations[m.conversationId];
      if (!now) continue;
      const old = oldOf(m.id, i);
      if ((old ? prev.conversations[old.conversationId] : undefined) !== now) out.push({ type: "mail.assigned", id: m.id });
    }
  }
  if (wanted.has("mail.received") && prev.mails !== next.mails && (!next.graph || prev.graph?.lastSync)) {
    const boxes = new Set(myMailboxIds(next));
    const oldOf = previousMail(prev);
    for (let i = 0; i < next.mails.length; i++) {
      const m = next.mails[i]!;
      if (prev.mails[i] === m) continue;
      if (m.direction === "in" && !m.isDraft && !m.shared && boxes.has(m.mailboxId) && !oldOf(m.id, i)) out.push({ type: "mail.received", id: m.id });
    }
  }
  return out;
}

/** Konversationen, deren Projekt-Zuordnung sich geändert hat (leer, wenn dieselbe Tabelle) */
function changedConversations(prev: State, next: State): Set<ID> {
  const out = new Set<ID>();
  if (prev.conversations === next.conversations) return out;
  for (const id in next.conversations) if (prev.conversations[id] !== next.conversations[id]) out.add(id);
  return out;
}

/**
 * Vorherige Fassung einer Mail: zuerst an derselben Stelle (Änderungen ersetzen Einträge an Ort und Stelle, neue hängen
 * hinten an), erst sonst über alle Mails nachschlagen – die Tabelle entsteht höchstens einmal je Vergleich.
 */
function previousMail(prev: State): (id: ID, index: number) => State["mails"][number] | undefined {
  let byId: Map<ID, State["mails"][number]> | null = null;
  return (id, index) => {
    const same = prev.mails[index];
    if (same?.id === id) return same;
    byId ??= new Map(prev.mails.map((m) => [m.id, m] as const));
    return byId.get(id);
  };
}

// ---------------------------------------------------------------- Protokoll

export function addRun(s: State, run: AutomationRun) {
  const runs = (s.automationRuns ??= []);
  runs.unshift(run);
  if (runs.length > MAX_RUNS) runs.length = MAX_RUNS;
}

export function markRunUndone(s: State, runId: ID, at: Date) {
  const run = s.automationRuns?.find((r) => r.id === runId);
  if (run) run.undoneAt = at.toISOString();
}

export const runsOf = (s: State, automationId: ID): AutomationRun[] => (s.automationRuns ?? []).filter((r) => r.automationId === automationId);

/** Läufe, die heute fehlgeschlagen sind (Punkt am Symbol) */
export function failedRecently(s: State, now = new Date(), hours = 24): AutomationRun[] {
  const from = now.getTime() - hours * 3_600_000;
  return (s.automationRuns ?? []).filter((r) => r.status === "error" && Date.parse(r.at) >= from);
}

/** Legt sie Anhänge bzw. die Mail selbst im Projektordner ab? („Mailanhänge ablegen“ und eigene Fassungen davon) */
export const legtMailsAb = (def: Pick<AutomationDef, "code">): boolean => /\bmail_(attachments_file|file_eml)\b/.test(def.code);

/** Von „nur für mich“ auf „mit dem Team teilen“ gestellt: diese Mails legt die Automation jetzt ab wie eben zugeordnet */
export function jetztGeteilt(prev: State, next: State): DetectedEvent[] {
  const alt = prev.personalSetup?.[prev.me]?.privateMail;
  const neu = next.personalSetup?.[next.me]?.privateMail;
  if (!alt?.length || alt === neu) return [];
  const frei = new Set(alt.filter((c) => !neu?.includes(c) && next.conversations[c] && next.conversations[c] === prev.conversations[c]));
  if (!frei.size) return [];
  const boxes = new Set(myMailboxIds(next));
  return next.mails.filter((m) => frei.has(m.conversationId) && !m.isDraft && !m.shared && boxes.has(m.mailboxId) && (!next.mailLinks || filesHere(next, m))).map((m) => ({ type: "mail.assigned", id: m.id }));
}
