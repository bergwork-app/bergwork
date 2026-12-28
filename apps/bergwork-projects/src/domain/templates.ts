// Vorlagen, Variablen und die f{}-Syntax.
//   f{project.name}  f{project.number}  f{project.title}  f{variables.<key>}  f{roles.<key>.email}
//   f{me.name}  f{today}  f{company.name}      Literal: \f{...}
// Gespeichert werden sprachneutrale Schlüssel; angezeigt und eingegeben in Nutzersprache (deutsch
// f{projekt.name}, f{variablen.…}, f{rollen.….anschrift} …). Beide Schreibweisen werden immer verstanden.

import { bezeichnungProblem, sanitizeName, siblingNames } from "./naming";
import { projectTitle } from "./selectors";
import { companyWorkflow, completeWorkflowShift, copyDef } from "./status";
import type { Address, AttachmentRule, FileNode, ID, MailMessage, Project, ProjectLinkOptions, ProjectTemplate, Role, State, StorageLocation, TemplateFolder, Variable, VariableType } from "./types";
import { uid } from "./id";
import { fmtDate } from "./dates";
import { companySetup, defaultProjectStorage, importCandidateFiles, linksFor, mergeFolders, normalizeRulePath, outlookPeople, setRootStorage } from "./workspace";
import { companyFolders } from "./folder-roles";
import { nameFor } from "./naming";
import { withModules } from "./modules";
import { addStartPage } from "./notes-start";
import { adoptFolder } from "./folder-projects";
import { folderKeys, unmarkReleased } from "./release-project";
import { currentLang, projectSectionName, t as tr } from "../i18n";
import { fmtCurrency } from "../i18n/format";
import { currencyOf } from "./regional";

export interface ResolveProblem {
  token: string;
  message: string;
}

export interface Resolved {
  text: string;
  problems: ResolveProblem[];
}

export interface Filled extends Resolved {
  /** eingesetzter Text je Platzhalter in Reihenfolge (Wert, sonst der sichtbar gebliebene Platzhalter) */
  values: string[];
}

export interface ResolveContext {
  project?: Pick<Project, "name" | "number" | "variables" | "roles"> & Partial<Pick<Project, "ownerId" | "templateId">>;
  state: State;
}


/** f{…}-Platzhalter; `\f{…}` ist ein Literal */
export const TOKEN = /(\\?)f\{([^{}]*)\}/g;

// ---------------------------------------------------------------- Sprachneutrale Platzhalter

// i18n-ignore-start – Platzhalternamen sind gespeicherte Daten (kanonisch = englisch), deutsche Schreibweise als Alias
const FIXED: { key: string; de: string }[] = [
  { key: "project.name", de: "projekt.name" },
  { key: "project.number", de: "projekt.nummer" },
  { key: "project.title", de: "projekt.titel" },
  { key: "me.name", de: "ich.name" },
  { key: "me.email", de: "ich.email" },
  { key: "me.phone", de: "ich.telefon" },
  { key: "company.name", de: "unternehmen.name" },
  { key: "today", de: "heute" },
];
const GROUPS: { key: string; de: string }[] = [
  { key: "variables", de: "variablen" },
  { key: "roles", de: "rollen" },
];
const ROLE_FIELDS: { key: string; de: string }[] = [
  { key: "name", de: "name" },
  { key: "email", de: "email" },
  { key: "organization", de: "organisation" },
  { key: "address", de: "anschrift" },
  { key: "phone", de: "telefon" },
];
// i18n-ignore-end
const findAlias = (list: { key: string; de: string }[], x: string) => list.find((a) => a.key === x.toLowerCase() || a.de === x.toLowerCase());

/** Kanonischer (gespeicherter) Schlüssel eines Platzhalters; unbekannte bleiben unverändert */
export function canonicalPath(raw: string): string {
  const path = raw.trim();
  const fixed = findAlias(FIXED, path);
  if (fixed) return fixed.key;
  const [group, key, field, ...rest] = path.split(".");
  const g = group && findAlias(GROUPS, group);
  if (!g || !key || rest.length) return path;
  if (g.key === "variables") return field === undefined ? `variables.${key}` : path;
  const f = field !== undefined ? findAlias(ROLE_FIELDS, field) : undefined;
  return f ? `roles.${key}.${f.key}` : path;
}

/** Anzeige eines Platzhalters in einer Sprache (deutsch: f{projekt.name}, englisch: f{project.name}) */
export function displayPath(raw: string, lang = currentLang()): string {
  const key = canonicalPath(raw);
  if (lang !== "de") return key;
  const fixed = FIXED.find((a) => a.key === key);
  if (fixed) return fixed.de;
  const [group, k, field] = key.split(".");
  if (group === "variables" && k) return `variablen.${k}`;
  if (group === "roles" && k && field) return `rollen.${k}.${ROLE_FIELDS.find((f) => f.key === field)?.de ?? field}`;
  return key;
}

const mapTokens = (text: string, fn: (path: string) => string) => text.replace(TOKEN, (whole, escape: string, raw: string) => (escape ? whole : `f{${fn(raw)}}`));

/** Text mit kanonischen Platzhaltern (zum Speichern) */
export const canonicalize = (text: string) => mapTokens(text, canonicalPath);
/** Text mit Platzhaltern in Nutzersprache (zum Anzeigen/Bearbeiten) */
export const localize = (text: string, lang = currentLang()) => mapTokens(text, (p) => displayPath(p, lang));

/** Platzhalter für ein Feld einer Rolle, z. B. f{roles.client.email} */
export const roleToken = (key: string, field = "email") => `f{roles.${key}.${field}}`;

/** Rollen eines Projekts samt Projektleitung (Standardrolle jedes Projekts, f{roles.lead.name} …) */
function rolesOf(p: ResolveContext["project"]): Role[] {
  const lead: Role = { key: "lead", label: tr("common.projectLead"), kind: "person", contactIds: [], personIds: p?.ownerId ? [p.ownerId] : [] };
  return [lead, ...(p?.roles ?? [])];
}

/** Alle Mailadressen einer Rolle (Kontaktrolle: je Kontakt die erste, interne Rolle: je Mitarbeiter) */
function roleEmails(s: State, r: Role): string[] {
  const emails = r.kind === "person" ? (r.personIds ?? []).map((id) => s.people.find((x) => x.id === id)?.email) : r.contactIds.map((id) => s.contacts.find((x) => x.id === id)?.emails[0]);
  return emails.filter((e): e is string => !!e);
}

/** Werte einer Rolle: Kontaktrolle aus dem Kontakt, interne Rolle aus dem Mitarbeiter */
function roleValues(s: State, r: Role): Record<string, string> {
  if (r.kind === "person") {
    const p = s.people.find((x) => x.id === r.personIds?.[0]);
    return { name: p?.name ?? "", email: p?.email ?? "", organization: p ? s.company.name : "", address: "", phone: p?.phone ?? "" };
  }
  const c = s.contacts.find((x) => x.id === r.contactIds[0]);
  return { name: c?.name ?? "", email: c?.emails[0] ?? "", organization: c?.organization ?? "", address: c?.address ?? "", phone: c?.phones[0] ?? "" };
}

/** Alle bekannten Pfade für Autovervollständigung (mit Beispielwert); `path` in Nutzersprache, `key` kanonisch */
export function knownPaths(ctx: ResolveContext): { path: string; key: string; label: string; value: string }[] {
  const p = ctx.project;
  const fixed: { key: string; label: string; value: string }[] = [
    { key: "project.name", label: tr("projects.projectName"), value: p?.name ?? "" },
    { key: "project.number", label: tr("common.projectNumber"), value: p?.number ?? "" },
    { key: "project.title", label: tr("projects.projectTitle"), value: p ? projectTitle(p, ctx.state) : "" },
    { key: "me.name", label: tr("projects.myName"), value: me(ctx.state)?.name ?? "" },
    { key: "me.email", label: tr("projects.myEmail"), value: me(ctx.state)?.email ?? "" },
    { key: "me.phone", label: tr("projects.myPhoneNumber"), value: me(ctx.state)?.phone ?? "" },
    { key: "company.name", label: tr("common.company"), value: ctx.state.company.name },
    { key: "today", label: tr("projects.todaySDate"), value: fmtDate(new Date(), { year: true }) },
  ];
  for (const v of p?.variables ?? []) fixed.push({ key: `variables.${v.key}`, label: v.label, value: formatValue(v, currencyOf(ctx.state)) });
  for (const r of rolesOf(p)) {
    const values = roleValues(ctx.state, r);
    fixed.push({ key: roleToken(r.key, "name").slice(2, -1), label: tr("projects.name", { label: r.label }), value: values.name! });
    fixed.push({ key: roleToken(r.key, "email").slice(2, -1), label: `${r.label} · Mail`, value: values.email! });
    fixed.push({ key: roleToken(r.key, "organization").slice(2, -1), label: tr("projects.organization", { label: r.label }), value: values.organization! });
    if (r.kind !== "person") fixed.push({ key: roleToken(r.key, "address").slice(2, -1), label: tr("projects.address", { label: r.label }), value: values.address! });
    fixed.push({ key: roleToken(r.key, "phone").slice(2, -1), label: tr("projects.phone", { label: r.label }), value: values.phone! });
  }
  return fixed.map((x) => ({ ...x, path: displayPath(x.key) }));
}

function me(s: State) {
  return s.people.find((p) => p.id === s.me);
}

export function formatValue(v: Variable, currency?: string): string {
  if (!v.value) return "";
  switch (v.type) {
    case "money": {
      const n = Number(v.value.replace(",", "."));
      return Number.isFinite(n) ? fmtCurrency(n, currency) : v.value;
    }
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(v.value) ? fmtDate(v.value, { year: true }) : v.value;
    case "boolean":
      return v.value === "true" ? tr("insights.yes") : tr("insights.no");
    default:
      return v.value;
  }
}

/** Löst f{}-Platzhalter auf. Unbekannte oder leere Werte bleiben sichtbar und werden gemeldet. */
export function resolve(source: string, ctx: ResolveContext): Resolved {
  const { text, problems } = fill(source, ctx);
  return { text, problems };
}

/**
 * Ordnername aus einem Vorlagenordner mit eingesetzten Werten (#296): ein Wert wie „12/4“ oder
 * „Bau: Müller GmbH.“ ergibt genau eine Ebene mit einem Namen, den Windows, OneDrive und SharePoint annehmen – verbotene
 * Zeichen werden zu Leerzeichen (wie bei der Bezeichnung, naming.ts), Punkte und Leerzeichen am Ende entfallen (Windows
 * schneidet sie sonst still ab). Bleibt nichts übrig, gilt der Name aus der Vorlage.
 */
export function templateFolderName(source: string, resolved: string): string {
  const clean = (v: string) => sanitizeName("folder", v).replace(/[. ]+$/, "");
  return clean(resolved) || clean(source) || source;
}

/** Wie resolve(), zusätzlich mit dem eingesetzten Text je Platzhalter (Grundlage fürs Neu-Einsetzen) */
export function fill(source: string, ctx: ResolveContext): Filled {
  // ohne Platzhalter nichts nachschlagen (Ordnernamen, Aufgabentitel beim Anlegen)
  if (!source.includes("f{")) return { text: source, problems: [], values: [] };
  const problems: ResolveProblem[] = [];
  const inserted: string[] = [];
  const values = new Map(knownPaths(ctx).map((p) => [p.key, p.value]));
  const text = source.replace(TOKEN, (whole, escape: string, raw: string) => {
    if (escape) return whole.slice(1);
    const path = raw.trim();
    const key = canonicalPath(path);
    if (!values.has(key)) {
      problems.push({ token: whole, message: tr("projects.unknown", { path }) });
      inserted.push(whole);
      return whole;
    }
    const value = values.get(key)!;
    if (!value) {
      problems.push({ token: whole, message: tr("projects.noValue", { path }) });
      inserted.push(whole);
      return whole;
    }
    inserted.push(value);
    return value;
  });
  return { text, problems, values: inserted };
}

// ---------------------------------------------------------------- Herkunft eines Platzhalters

/** Wo ein Wert herkommt (Klick auf einen eingesetzten Wert / eine Lücke führt dorthin) */
export type TokenOrigin =
  | { kind: "project"; field: "name" | "number" | "title" }
  | { kind: "variable"; key: string }
  | { kind: "role"; key: string; field: string }
  | { kind: "me"; field: string }
  | { kind: "company" }
  | { kind: "today" }
  | { kind: "unknown" };

export interface TokenInfo {
  /** kanonischer Schlüssel (`project.number`) */
  key: string;
  /** Anzeige in Nutzersprache (`f{projekt.nummer}`) */
  display: string;
  /** Feldname („Projektnummer“, „<Rolle> · Name“) */
  label: string;
  value: string;
  /** ok = Wert eingesetzt; empty = Feld leer; unknown = gibt es nicht */
  status: "ok" | "empty" | "unknown";
  origin: TokenOrigin;
}

/** Herkunft und Wert eines Platzhalters (Rohtext ohne f{}) */
export function describeToken(raw: string, ctx: ResolveContext): TokenInfo {
  const key = canonicalPath(raw);
  const known = knownPaths(ctx).find((p) => p.key === key);
  const display = `f{${displayPath(key)}}`;
  const [group, k, field] = key.split(".");
  const origin: TokenOrigin =
    group === "project" && (k === "name" || k === "number" || k === "title")
      ? { kind: "project", field: k }
      : group === "variables" && k
        ? { kind: "variable", key: k }
        : group === "roles" && k && field
          ? { kind: "role", key: k, field }
          : group === "me" && k
            ? { kind: "me", field: k }
            : group === "company"
              ? { kind: "company" }
              : key === "today"
                ? { kind: "today" }
                : { kind: "unknown" };
  if (!known) return { key, display, label: raw.trim(), value: "", status: "unknown", origin: { kind: "unknown" } };
  return { key, display, label: known.label, value: known.value, status: known.value ? "ok" : "empty", origin };
}

/** Platzhalter, die in einem Text noch als Lücke stehen (ohne Wert bzw. unbekannt), mit Position */
export function tokenGaps(text: string, ctx: ResolveContext): { start: number; end: number; info: TokenInfo }[] {
  if (!text.includes("f{")) return [];
  const out: { start: number; end: number; info: TokenInfo }[] = [];
  for (const m of text.matchAll(TOKEN)) {
    if (m[1]) continue;
    out.push({ start: m.index!, end: m.index! + m[0].length, info: describeToken(m[2]!, ctx) });
  }
  return out;
}

/** Wert eines Projektfelds bzw. einer Variable gleich hier nachtragen (Lücke füllen) */
export function setTokenValue(s: State, projectId: ID, origin: TokenOrigin, value: string): boolean {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return false;
  const v = value.trim();
  if (origin.kind === "project" && origin.field === "number") p.number = v;
  else if (origin.kind === "project" && origin.field === "name" && v) p.name = v;
  else if (origin.kind === "variable") {
    const variable = p.variables.find((x) => x.key === origin.key);
    if (!variable) return false;
    variable.value = v;
  } else return false;
  return true;
}

// ---------------------------------------------------------------- Empfänger und Neu-Einsetzen

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const low = (email: string) => email.trim().toLowerCase();

/** Einträge eines An-Felds (getrennt durch Komma oder Semikolon) */
export function recipientEntries(source: string | undefined): string[] {
  return (source ?? "")
    .split(/[,;]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/**
 * Empfänger aus dem An-Feld einer Vorlage. Jeder Eintrag ist eine Adresse oder ein Platzhalter; der Platzhalter
 * einer Rollen-Mailadresse ergibt alle Kontakte (bzw. Mitarbeiter) der Rolle. Ungelöste Einträge werden gemeldet.
 */
export function resolveRecipients(source: string | undefined, ctx: ResolveContext): { to: Address[]; problems: ResolveProblem[] } {
  const emails: string[] = [];
  const problems: ResolveProblem[] = [];
  const roles = rolesOf(ctx.project);
  for (const entry of recipientEntries(source)) {
    const role = /^f\{([^{}]*)\}$/.exec(entry);
    const [group, key, field] = role ? canonicalPath(role[1]!).split(".") : [];
    const r = group === "roles" && field === "email" ? roles.find((x) => x.key === key) : undefined;
    const many = r ? roleEmails(ctx.state, r) : [];
    if (many.length) {
      emails.push(...many);
      continue;
    }
    const resolved = fill(entry, ctx);
    problems.push(...resolved.problems);
    for (const e of recipientEntries(resolved.text)) if (EMAIL.test(e)) emails.push(e);
  }
  const to: Address[] = [];
  for (const email of emails) {
    if (to.some((a) => low(a.email) === low(email))) continue;
    const name = ctx.state.contacts.find((c) => c.emails.some((e) => low(e) === low(email)))?.name ?? ctx.state.people.find((p) => low(p.email) === low(email))?.name;
    to.push({ name: name ?? email, email });
  }
  return { to, problems };
}

// ---------------------------------------------------------------- Projektanlage aus Vorlage

export interface InstantiateInput {
  /** feste ID (Beispieldaten) */
  id?: ID;
  templateId: ID | null;
  name: string;
  number: string;
  icon?: string;
  ownerId: ID;
  memberIds?: ID[];
  variables?: Record<string, string>;
  /** Eigene Eigenschaften des neuen Projekts zusätzlich zu denen der Vorlage */
  extraVariables?: ExtraVariable[];
  roleContacts?: Record<string, ID[]>;
  /** Interne Rollen der Vorlage: Mitarbeiter je Rollenschlüssel */
  rolePeople?: Record<string, ID[]>;
  now?: Date;
  /** Projektordner; fehlt = Hauptablage › Ordner mit der Bezeichnung als Namen */
  storage?: StorageLocation;
  /** Vorhandenen Ordner der Projektablage übernehmen (FolderCandidate-ID) */
  fromFolderId?: ID;
  /** Beim Übernehmen fehlende Vorlagenordner ergänzen (Standard: ja) */
  addTemplateFolders?: boolean;
  /** Outlook-Ordner, Kanal, OneNote; fehlt = Vorlage bzw. Unternehmensstandard */
  links?: ProjectLinkOptions;
  /** Regel für Mailanhänge; fehlt = Vorlage, sonst Unternehmensstandard (nicht am Projekt gespeichert) */
  attachmentRule?: AttachmentRule;
  /** Abweichungen dieses Projekts für geerbte Automationen (Neues-Projekt-Dialog, Etappe 7) */
  automationOverrides?: Project["automationOverrides"];
  /** Noch kein Ordner (wird später im Dateien-Reiter angelegt oder verknüpft) */
  noFolder?: boolean;
  /** Beliebigen Ordner der Ablage zum Projektordner machen (FileNode-ID, „Als Projekt …“ im Dateien-Reiter) */
  fromNodeId?: ID;
}

/**
 * Was ein neues Projekt wirklich verhindert: nur Widersprüche (Nummer doppelt, Ordner gehört schon einem Projekt).
 * Name, Nummer, Projektleitung, Team, Variablen und Rollen dürfen fehlen (Name → „Neues Projekt“).
 */
export function validateNewProject(s: State, input: InstantiateInput): string[] {
  const errors: string[] = [];
  // Bezeichnung = Ordnername: muss als Ordnername taugen (vorhandener Ordner: sein Name, schon geprüft); leer =
  // „Neues Projekt“ (alles optional), das darf es dann aber nur einmal geben
  const problem = input.fromFolderId || input.fromNodeId ? null : bezeichnungProblem(input.name.trim() || tr("common.newProject"), siblingNames(s));
  if (problem) errors.push(problem);
  const number = input.number.trim().toLowerCase();
  if (number && s.projects.some((p) => p.number.trim().toLowerCase() === number)) errors.push(tr("projects.projectNumberIsAlreadyTaken"));
  if (input.storage && s.fileRoots.some((r) => r.storage && r.storage.url === input.storage!.url && r.storage.path === input.storage!.path))
    errors.push(tr("projects.folderAlreadyBelongsToA"));
  return errors;
}

/** Was die Vorlage gern hätte, aber nicht erzwingt (Hinweis „fehlt noch“, später im Projekt nachtragbar) */
export function newProjectHints(s: State, input: InstantiateInput): string[] {
  const t = s.templates.find((x) => x.id === input.templateId);
  return [
    ...(t?.variables ?? []).filter((v) => v.required && !(input.variables?.[v.key] ?? v.value)).map((v) => tr("projects.isStillMissing", { label: v.label })),
    ...(t?.roles ?? []).filter((r) => r.required && !(r.kind === "person" ? input.rolePeople : input.roleContacts)?.[r.key]?.length).map((r) => tr("projects.isStillMissing", { label: r.label })),
  ];
}

/** Legt ein Projekt vollständig an: Ordner, Buckets, Aufgaben, Outlook-Ordner, Teams-Kanal, Notizbuch, Entwürfe */
export function instantiate(s: State, input: InstantiateInput): ID {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const t = s.templates.find((x) => x.id === input.templateId);
  const projectId = input.id ?? uid("p");
  // nicht genutzte Programme (Module) bekommen nie ein Objekt, auch wenn der Aufrufer es verlangt
  const links = withModules(s, { ...(input.links ?? linksFor(s, t?.id)) });
  const candidate = s.folderCandidates?.find((c) => c.id === input.fromFolderId);
  const channelId = links.channel ? uid("ch") : "";
  const team = links.notes === "section" ? s.notebooks.find((n) => n.id === companySetup(s).teamNotebookId) : undefined;
  if (links.notes === "section" && !team) links.notes = "notebook";
  const notebookId = links.notes === "none" ? "" : team?.id ?? uid("nb");
  const rule = input.attachmentRule ?? t?.attachmentRule;
  const rolePeople = Object.values(input.rolePeople ?? {}).flat().filter((id) => s.people.some((p) => p.id === id));

  const project: Project = {
    id: projectId,
    number: input.number.trim(),
    name: input.name.trim() || tr("common.newProject"),
    icon: input.icon ?? t?.icon ?? "folder-kanban",
    createdAt: nowIso,
    ownerId: input.ownerId,
    // ohne Projektleitung (ownerId "") und ohne Team erlaubt; wer eine interne Rolle hat, gehört zum Team
    memberIds: Array.from(new Set([input.ownerId, ...(input.memberIds ?? []), ...rolePeople])).filter(Boolean),
    templateId: t?.id,
    templateVersion: t?.version,
    archived: false,
    variables: withExtraVariables((t?.variables ?? []).map((v) => ({ ...v, value: input.variables?.[v.key] ?? v.value })), input.extraVariables),
    roles: (t?.roles ?? []).map((r) => (r.kind === "person" ? { ...r, contactIds: [], personIds: input.rolePeople?.[r.key] ?? [] } : { ...r, contactIds: input.roleContacts?.[r.key] ?? [] })),
    outlookFolderIds: [],
    teamsChannelId: channelId,
    notebookId,
    lastActivity: nowIso,
    links,
  };
  // nach der Übernahme (Etappe 7) gibt es hier keine Regel mehr: Dialog und Vorlage tragen sie nicht
  if (rule) project.attachmentRule = { ...rule, path: normalizeRulePath(rule.path) };
  if (input.automationOverrides) project.automationOverrides = JSON.parse(JSON.stringify(input.automationOverrides));
  s.projects.push(project);
  for (const ids of Object.values(input.roleContacts ?? {}))
    for (const id of ids) {
      const c = s.contacts.find((x) => x.id === id);
      if (c && !c.projectIds.includes(projectId)) c.projectIds.push(projectId);
    }

  // Buckets und Aufgaben
  // Ablauf der Vorlage (sonst Unternehmensstandard) wird ins Projekt kopiert – Name, Symbol, Bedeutung
  // Lücken der Vorlage (kein erledigter oder kein Startstatus) füllt erst das Projekt, sichtbar in seinen Status;
  // leere Vorlage ohne Aufgaben: Projekt schläft ohne Buckets (`ensureBuckets`), mit Aufgaben: Unternehmensablauf
  const flow = t?.buckets.length ? completeWorkflowShift(t.buckets) : { list: t && !t.tasks.length ? [] : companyWorkflow(s), shift: 0 };
  const bucketIds = flow.list.map((b, order) => {
    const id = uid("b");
    s.buckets.push({ ...b, id, projectId, order });
    return id;
  });
  (t?.tasks ?? []).forEach((task, order) => {
    const bucketId = bucketIds[task.bucket + flow.shift] ?? bucketIds[0]!;
    const resolvedTitle = resolve(task.title, { project, state: s }).text;
    const who = roleAssignees(project, task.assigneeRole);
    s.tasks.push({
      id: uid("t"),
      projectId,
      bucketId,
      title: resolvedTitle,
      notes: resolve(task.notes, { project, state: s }).text,
      assigneeIds: who.people,
      ...(who.contacts.length ? { externalIds: who.contacts } : {}),
      color: task.color,
      order,
      checklist: (task.checklist ?? []).map((text) => ({ id: uid("cl"), text: resolve(text, { project, state: s }).text, done: false })),
      createdAt: nowIso,
    });
  });

  // Dateien: das Projekt ist primär dieser Ordner
  const rootId = `root:${projectId}`;
  const byId = input.ownerId || s.me;
  const adopted = input.fromNodeId ? adoptFolder(s, projectId, input.fromNodeId) : null;
  if (adopted) {
    const templateFolders = t?.folders ?? companyFolders(s);
    const resolveName = (n: string) => templateFolderName(n, resolve(n, { project, state: s }).text);
    if (input.addTemplateFolders !== false) mergeFolders(s, adopted, templateFolders, byId, nowIso, resolveName);
  } else if (!input.noFolder || candidate) {
    s.fileRoots.push({ id: rootId, kind: "project", projectId, label: project.name });
    const storage = input.storage ?? candidate?.storage ?? defaultProjectStorage(s, project.name);
    setRootStorage(s, rootId, storage);
    const templateFolders = t?.folders ?? companyFolders(s);
    const resolveName = (n: string) => templateFolderName(n, resolve(n, { project, state: s }).text);
    const before = new Set(s.files.map((f) => f.id));
    if (candidate) {
      importCandidateFiles(s, candidate, rootId, byId);
      // vorhandener Ordner: Ordner kommen nur mit ausdrücklich gewählter Vorlage dazu, nie still die Unternehmensordner
      if (input.addTemplateFolders ?? !!t) mergeFolders(s, rootId, templateFolders, byId, nowIso, resolveName);
      s.folderCandidates = s.folderCandidates!.filter((c) => c.id !== candidate.id);
    } else mergeFolders(s, rootId, templateFolders, byId, nowIso, resolveName);
    // Ablage in Microsoft 365: Gerät mit Sync legt Projekt- und Vorlagenordner auf der Platte an (OneDrive lädt hoch),
    // ohne Sync legt sie der Abgleich in Microsoft 365 an – nie beide (Rückmeldung 26.11.2026: Ordner nur in berg:work, weder
    // in SharePoint noch lokal; `viaCloud`, graph/exec.ts). Netzlaufwerk: wie bisher nur auf der Platte.
    if (storage.kind !== "network") for (const f of s.files) if (f.rootId === rootId && f.kind === "folder" && !f.graph && !before.has(f.id)) f.viaCloud = true;
  }

  // derselbe Ordner wieder bewusst als Projekt: früheres „Nicht mehr als Projekt führen“ gilt nicht mehr
  if (adopted || candidate) unmarkReleased(s, folderKeys(s, project));

  // Outlook-Projektordner in den gewählten persönlichen Postfächern und im Firmenpostfach
  const outlookFor = outlookPeople(links, project.ownerId, project.memberIds);
  for (const box of s.mailboxes.filter((m) => (m.kind === "personal" && outlookFor.includes(m.ownerId ?? "")) || (m.kind === "shared" && links.sharedMailbox))) {
    const parent = s.mailFolders.find((f) => f.mailboxId === box.id && f.kind === "projects");
    const id = `${box.id}:p:${projectId}`;
    s.mailFolders.push({ id, mailboxId: box.id, parentId: parent?.id ?? null, name: nameFor(s, "outlook", project), kind: "project", projectId });
    project.outlookFolderIds.push(id);
  }

  // Teams-Kanal im gemeinsamen Team, OneNote (eigenes Notizbuch oder Abschnitt im Team-Notizbuch)
  if (links.channel) s.channels.push({ id: channelId, kind: "channel", projectId, name: nameFor(s, "channel", project), memberIds: project.memberIds });
  const sectionId = uid("sec");
  if (team) {
    const order = Math.max(-1, ...s.sections.filter((x) => x.notebookId === team.id).map((x) => x.order)) + 1;
    s.sections.push({ id: sectionId, notebookId: team.id, name: nameFor(s, "section", project), order });
    project.noteSectionId = sectionId;
  } else if (notebookId) {
    s.notebooks.push({ id: notebookId, name: nameFor(s, "notebook", project), scope: "project", projectId });
    s.sections.push({ id: sectionId, notebookId, name: projectSectionName(), order: 0 });
  }
  // Startseite aus der Vorlage (Standard: Eckdaten aus den Variablen, oder keine)
  if (notebookId) addStartPage(s, project, sectionId, byId, nowIso);

  // Vorbereitete Mailentwürfe (nicht versendet), an das Projekt gebunden
  // Entwürfe liegen bei der Projektleitung, ohne Leitung (oder ohne Postfach) beim Anlegenden
  const draftsFor = s.mailboxes.some((m) => m.kind === "personal" && m.ownerId === input.ownerId) ? input.ownerId : s.me;
  const ownerBox = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === draftsFor);
  const owner = s.people.find((p) => p.id === draftsFor);
  if (ownerBox && owner)
    for (const d of t?.mailDrafts ?? []) {
      const conversationId = uid("conv");
      const subject = fill(d.subject, { project, state: s });
      const body = fill(d.body, { project, state: s });
      const to = resolveRecipients(d.to, { project, state: s }).to;
      s.mails.push({
        id: uid("m"),
        mailboxId: ownerBox.id,
        folderId: `${ownerBox.id}:drafts`,
        conversationId,
        direction: "out",
        from: { name: owner.name, email: owner.email },
        to,
        cc: [],
        subject: subject.text,
        body: body.text,
        date: nowIso,
        read: true,
        done: true,
        flagged: false,
        attachments: [],
        isDraft: true,
        templateSource: { subject: d.subject, body: d.body, to: d.to, filled: { subject: subject.values, body: body.values, to: to.map((a) => a.email) } },
      });
      s.conversations[conversationId] = projectId;
    }

  const made = [candidate || adopted ? tr("projects.folderLinked") : input.noFolder ? "" : tr("projects.folderCreated"), project.outlookFolderIds.length ? tr("common.outlookFolder") : "", links.channel ? tr("common.teamsChannel") : "", team ? "OneNote-Abschnitt" : notebookId ? tr("common.notebook") : ""].filter(Boolean);
  s.sync.push({ id: uid("sync"), at: nowIso, direction: "provision", text: `${projectTitle(project, s)}: ${made.join(", ")}` });
  return projectId;
}

/** Wer eine Vorlagenaufgabe bekommt: Projektleitung, Mitarbeiter einer internen Rolle oder Kontakte einer Kontaktrolle */
export function roleAssignees(project: Pick<Project, "ownerId" | "roles">, role: string | undefined): { people: ID[]; contacts: ID[] } {
  if (!role) return { people: [], contacts: [] };
  if (role === "lead" || role === "projektleitung") return { people: project.ownerId ? [project.ownerId] : [], contacts: [] }; // overfit-ok: älterer gespeicherter Rollenschlüssel
  const r = project.roles.find((x) => x.key === role);
  if (!r) return { people: [], contacts: [] };
  return r.kind === "person" ? { people: [...(r.personIds ?? [])], contacts: [] } : { people: [], contacts: [...r.contactIds] };
}

/** Rollen, an die eine Vorlagenaufgabe gehen kann (Projektleitung zuerst) */
export function assigneeRoles(t: Pick<ProjectTemplate, "roles">): { key: string; label: string; kind: "lead" | "person" | "contact" }[] {
  return [{ key: "lead", label: tr("common.projectLead"), kind: "lead" }, ...t.roles.map((r) => ({ key: r.key, label: r.label, kind: r.kind ?? ("contact" as const) }))];
}

/**
 * Neuer Mailentwurf einer Vorlage: an die erste Kontaktrolle der Vorlage (sonst ohne Empfänger), Betreff = Projekt,
 * Anrede mit deren Namen. Keine fest angenommene Kundenrolle, sprachneutrale Platzhalter.
 */
export function defaultTemplateDraft(t: Pick<ProjectTemplate, "roles">) {
  const role = t.roles.find((r) => (r.kind ?? "contact") === "contact");
  return {
    to: role ? roleToken(role.key) : "",
    subject: "f{project.title}",
    body: tr("projects.defaultDraftBody", { name: role ? ` ${roleToken(role.key, "name")}` : "" }),
  };
}

// ---------------------------------------------------------------- Vorlage aus Projekt

export interface SaveTemplateInput {
  projectId: ID;
  name: string;
  description: string;
  /** `rules`: Mailanhang-Regel und Verknüpfungen übernehmen (Standard: ja) */
  include: { folders: boolean; buckets: boolean; tasks: boolean; variables: boolean; roles: boolean; rules?: boolean };
  draftMailIds: ID[];
  /** Variablen-/Rollenschema aus dem Dialog (überschreibt das des Projekts) */
  variables?: Variable[];
}

/** Ordnerbaum einer Ablage als Vorlagenstruktur – ohne Mail-Ablageordner (`sourceMailId`) */
export function folderTreeOf(s: State, rootId: ID): TemplateFolder[] {
  const build = (parentId: ID | null): TemplateFolder[] =>
    s.files
      .filter((f: FileNode) => f.rootId === rootId && f.parentId === parentId && f.kind === "folder" && !f.trashedAt && !f.sourceMailId)
      .sort((a, b) => a.name.localeCompare(b.name, "de"))
      .map((f) => ({ name: f.name, children: build(f.id) }));
  return build(null);
}

/** Ersetzt konkrete Projektwerte in Texten wieder durch Platzhalter */
function generalize(text: string, project: Project): string {
  let out = text;
  if (project.name) out = out.split(project.name).join("f{project.name}");
  if (project.number) out = out.split(project.number).join("f{project.number}");
  for (const v of project.variables) if (v.value && v.value.length > 3) out = out.split(v.value).join(`f{variables.${v.key}}`);
  return canonicalize(out);
}

export function saveAsTemplate(s: State, input: SaveTemplateInput): ID {
  const project = s.projects.find((p) => p.id === input.projectId)!;
  const buckets = s.buckets.filter((b) => b.projectId === project.id).sort((a, b) => a.order - b.order);
  const tasks = s.tasks.filter((t) => t.projectId === project.id && !t.deleted).sort((a, b) => a.order - b.order);
  const existing = s.templates.find((t) => t.name.trim().toLowerCase() === input.name.trim().toLowerCase());
  // Projekt ohne Buckets (schläft, nur Ordner): der Ablauf, den es bekäme – sonst entstünde eine Vorlage ohne Status
  const own = project.templateId ? s.templates.find((x) => x.id === project.templateId)?.buckets : undefined;
  const workflow = input.include.buckets && buckets.length ? buckets.map(copyDef) : own?.length && input.include.buckets ? own.map(copyDef) : companyWorkflow(s);
  const start = Math.max(0, workflow.findIndex((b) => b.isDefault));
  const template: ProjectTemplate = {
    id: existing?.id ?? uid("tpl"),
    name: input.name.trim(),
    description: input.description,
    icon: project.icon,
    version: (existing?.version ?? 0) + 1,
    createdAt: new Date().toISOString(),
    createdBy: s.me,
    sourceProjectId: project.id,
    active: true,
    folders: input.include.folders ? folderTreeOf(s, `root:${project.id}`) : [],
    buckets: workflow,
    tasks: input.include.tasks
      ? tasks.map((t) => {
          const idx = buckets.findIndex((b) => b.id === t.bucketId);
          // Nur noch nicht begonnene Status übernehmen: Begonnenes, Wartendes, Erledigtes startet im Startstatus
          const bucket = input.include.buckets && buckets[idx]?.kind === "open" ? idx : start;
          return { title: generalize(t.title, project), bucket, color: t.color, notes: generalize(t.notes, project), assigneeRole: assigneeRoleOf(project, t), ...(t.checklist.length ? { checklist: t.checklist.map((c) => generalize(c.text, project)) } : {}) };
        })
      : [],
    variables: input.include.variables ? (input.variables ?? project.variables).map((v) => ({ ...v, value: "" })) : [],
    roles: input.include.roles ? project.roles.map((r) => ({ key: r.key, label: r.label, required: r.required, ...(r.kind === "person" ? { kind: r.kind } : {}) })) : [],
    mailDrafts: s.mails
      .filter((m) => input.draftMailIds.includes(m.id))
      .map((m) => ({
        to: canonicalize(templateRecipients(m, project, s)),
        subject: m.templateSource ? canonicalize(m.templateSource.subject) : generalize(m.subject, project),
        body: m.templateSource ? canonicalize(m.templateSource.body) : generalize(m.body, project),
      })),
    attachmentRule: input.include.rules === false ? existing?.attachmentRule : project.attachmentRule ? { ...project.attachmentRule } : undefined,
    links: input.include.rules === false ? existing?.links : project.links ? { ...project.links } : undefined,
  };
  if (existing) Object.assign(existing, template);
  else s.templates.push(template);
  return template.id;
}

/**
 * An-Feld der Vorlage aus einem Entwurf: alle Empfänger, Rollenadressen als Platzhalter. Entwurf aus einer Vorlage:
 * deren An-Feld plus die von Hand hinzugefügten Empfänger (bekannt nur, wenn aufgezeichnet ist, was eingesetzt wurde).
 */
function templateRecipients(m: MailMessage, project: Project, s: State): string {
  const src = m.templateSource;
  const auto = new Set((src?.filled?.to ?? []).map(low));
  const manual = !src ? m.to : src.filled ? m.to.filter((a) => !auto.has(low(a.email))) : [];
  return Array.from(new Set([...recipientEntries(src?.to).map(canonicalize), ...manual.map((a) => generalizeRecipient(a.email, project, s))])).join(", ");
}

function generalizeRecipient(email: string, project: Project, s: State): string {
  for (const r of project.roles) if (roleEmails(s, r).some((e) => low(e) === low(email))) return roleToken(r.key);
  return email;
}

/** Rolle einer Projektaufgabe für die Vorlage: Projektleitung, sonst die interne Rolle ihrer Mitarbeiter */
function assigneeRoleOf(project: Project, t: { assigneeIds: ID[]; externalIds?: ID[] }): string | undefined {
  if (project.ownerId && t.assigneeIds.includes(project.ownerId)) return "lead";
  const r = project.roles.find((x) => (x.kind === "person" ? (x.personIds ?? []).some((id) => t.assigneeIds.includes(id)) : x.contactIds.some((id) => t.externalIds?.includes(id))));
  return r?.key;
}

export const VARIABLE_TYPES: { type: Variable["type"]; label: string }[] = [
  { type: "text", get label() { return tr("projects.text"); } },
  { type: "number", get label() { return tr("projects.number"); } },
  { type: "date", get label() { return tr("common.date"); } },
  { type: "money", get label() { return tr("common.amount"); } },
  { type: "address", get label() { return tr("common.address"); } },
  { type: "boolean", get label() { return tr("projects.yesNo"); } },
];

/** Schlüssel aus Anzeigename: "Größe Nr." → groesse_nr */
export function slugKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

// ---------------------------------------------------------------- Eigenschaften in Vorlage und neuem Projekt (#284)
// Direkt in der Vorlage hinzufügen, umbenennen, entfernen; die Vorlage vererbt ihr Schema an neue Projekte
// (instantiate). Was nur ein neues Projekt bekommen soll, hängt `withExtraVariables` an die geerbten an.

/** Freier Schlüssel aus dem Anzeigenamen (wie Rollen: name, name_2 …) */
export function freeVariableKey(label: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = slugKey(label) || "eigenschaft";
  let key = base;
  for (let n = 2; used.has(key); n += 1) key = `${base}_${n}`;
  return key;
}

/** Neue Eigenschaft am Ende der Vorlage; gibt ihren Schlüssel zurück */
export function addTemplateVariable(t: Pick<ProjectTemplate, "variables">, label: string, type: VariableType = "text"): string {
  const key = freeVariableKey(label, t.variables.map((v) => v.key));
  t.variables.push({ key, label, type, value: "" });
  return key;
}

/**
 * Anzeigename ändern. Der Schlüssel folgt dem Namen, solange ihn noch nichts außerhalb der Vorlage nutzt (kein
 * Projekt aus dieser Vorlage, nicht die Termin-Eigenschaft des Unternehmens); Platzhalter in Entwürfen und der
 * Notizseite der Vorlage ziehen mit.
 */
export function renameTemplateVariable(s: Pick<State, "projects" | "setup">, t: ProjectTemplate, index: number, label: string): boolean {
  const v = t.variables[index];
  const name = label.trim();
  if (!v || !name) return false;
  v.label = name;
  const old = v.key;
  const inUse = s.projects.some((p) => p.templateId === t.id && p.variables.some((x) => x.key === old)) || s.setup?.deadlineVariable === old;
  if (inUse) return true;
  const fresh = freeVariableKey(name, t.variables.filter((_, j) => j !== index).map((x) => x.key));
  if (fresh === old) return true;
  v.key = fresh;
  const token = `f{variables.${old}}`;
  const swap = (text: string) => canonicalize(text).split(token).join(`f{variables.${fresh}}`);
  for (const m of t.mailDrafts) {
    m.to = swap(m.to);
    m.subject = swap(m.subject);
    m.body = swap(m.body);
  }
  if (t.notesPage) {
    t.notesPage.title = swap(t.notesPage.title);
    t.notesPage.text = swap(t.notesPage.text);
  }
  // überall sonst in der Vorlage, wo `instantiate` Platzhalter auflöst (Aufgaben samt Checkliste, Ordnernamen, …):
  // nur Texte, die den alten Schlüssel wirklich enthalten, sonst bliebe er roh im nächsten Projekt (Wache 13:38)
  const walk = (o: unknown, skip: boolean): void => {
    if (Array.isArray(o)) {
      for (let i = 0; i < o.length; i++) {
        if (typeof o[i] === "string") {
          const c = canonicalize(o[i] as string);
          if (c.includes(token)) o[i] = c.split(token).join(`f{variables.${fresh}}`);
        } else walk(o[i], false);
      }
      return;
    }
    if (!o || typeof o !== "object") return;
    for (const [k, val] of Object.entries(o as Record<string, unknown>)) {
      if (skip && (k === "variables" || k === "mailDrafts" || k === "notesPage" || k === "id")) continue;
      if (typeof val === "string") {
        const c = canonicalize(val);
        if (c.includes(token)) (o as Record<string, unknown>)[k] = c.split(token).join(`f{variables.${fresh}}`);
      } else walk(val, false);
    }
  };
  walk(t, true);
  return true;
}

/** Eigenschaft eines neuen Projekts, die nicht aus der Vorlage kommt (Neues-Projekt-Dialog) */
export interface ExtraVariable {
  label: string;
  type: VariableType;
  value: string;
}

/** Geerbte Eigenschaften plus eigene des neuen Projekts (ohne Namen weggelassen), Schlüssel eindeutig */
export function withExtraVariables(inherited: Variable[], extra: ExtraVariable[] | undefined): Variable[] {
  const out = [...inherited];
  for (const x of extra ?? []) {
    const label = x.label.trim();
    if (!label) continue;
    out.push({ key: freeVariableKey(label, out.map((v) => v.key)), label, type: x.type, value: x.value });
  }
  return out;
}
