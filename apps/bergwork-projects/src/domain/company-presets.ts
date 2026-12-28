// Unternehmensvorlagen: ein Paket Voreinstellungen als Daten (JSON, Format `bergwork.company-preset`) – Status-Ablauf,
// Projektvorlagen (Ordner, Aufgaben mit Unterpunkten, Eigenschaften, Rollen), Nummernschema, Benennung, Module,
// Mail-Kategorien (Vorschläge, angelegt wird in Outlook), Landesprofil, Anhangsregel, Termin-Eigenschaft,
// Vorlagenordner, später empfohlene Apps. Anwenden immer mit Vorschau und nur ergänzend: was schon eingestellt ist
// (≠ Standardwert), bleibt; gleichnamige Projektvorlagen werden nicht ersetzt. Das Onboarding nutzt dieselbe Funktion.
// Die Pakete selbst liegen in src/domain/presets/*.json (aus den Beispielmandanten abgeleitet, siehe Test).

import type {
  AttachmentRule,
  BehaviorSettings,
  CompanySetup,
  ID,
  ModuleId,
  OutlookCategory,
  ProjectLinkOptions,
  ProjectTemplate,
  RegionSetup,
  State,
  StatusDef,
  StatusKind,
  TemplateFolder,
} from "./types";
import { companySetup, defaultSetup, mergeFolders } from "./workspace";
import { copyDef, defaultKindLabel, defaultWorkflow } from "./status";
import { behaviorLabel } from "./behavior";
import { regionLabel } from "./regional";
import { defaultCompanyFolders } from "./folder-roles";
import { COMPANY_ROOT } from "./files";
import { uid } from "./id";
import { t as tr } from "../i18n";

export const PRESET_FORMAT = "bergwork.company-preset";

/** Projektvorlage im Paket (ohne Ablage-/Versionsfelder) */
export type PresetTemplate = Omit<ProjectTemplate, "id" | "version" | "createdAt" | "createdBy" | "sourceProjectId" | "active">;

export interface CompanyPreset {
  format: typeof PRESET_FORMAT;
  version: 1;
  id: string;
  name: string;
  description: string;
  /** lucide-Name */
  icon: string;
  /** Sprache der Inhalte (Status-, Ordner-, Vorlagennamen) */
  lang: "de" | "en";
  workflow?: StatusDef[];
  kindLabels?: Partial<Record<StatusKind, string>>;
  numberScheme?: string;
  /** Ordner für Projekte ohne Vorlage */
  folders?: TemplateFolder[];
  modules?: Partial<Record<ModuleId, boolean>>;
  region?: RegionSetup;
  currency?: string;
  attachmentRule?: AttachmentRule;
  /** Muster des Eingangsordners (fehlt = `*Eingang*`) */
  inboxPattern?: string;
  links?: ProjectLinkOptions;
  behavior?: BehaviorSettings;
  absenceCategories?: string[];
  /** Variablenschlüssel, der in der Projekttabelle als Termin gilt */
  deadlineVariable?: string;
  /** Vorlagenordner für Dokumentvorlagen (Pfad in der Unternehmensablage, wird bei Bedarf angelegt) */
  docTemplatesFolder?: string;
  /** Vorschläge für Outlook-Hauptkategorien (angelegt in Outlook) */
  categories?: OutlookCategory[];
  templates?: PresetTemplate[];
  /** Empfohlene Apps (App-Store, später) */
  apps?: string[];
}

// ---------------------------------------------------------------- Ableiten (Beispielmandant → Paket)

/** Einstellungen, die ein Paket übernimmt, wenn sie gesetzt und kein Standardwert sind */
const SETUP_KEYS = ["numberScheme", "folders", "region", "currency", "attachmentRule", "inboxPattern", "links", "absenceCategories", "deadlineVariable", "docTemplatesFolder"] as const;
type SetupKey = (typeof SETUP_KEYS)[number];
/** Einstellungen, deren Fehlen „nicht genutzt“ heißt (statt eines Standards in Gebrauch) */
const ADDITIVE = new Set<SetupKey>(["docTemplatesFolder", "deadlineVariable", "absenceCategories"]);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const clean = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** Wert einer Einstellung ohne Einrichtung (Standard) */
function defaultOf(s: State, key: SetupKey): unknown {
  const d = defaultSetup(s) as Partial<CompanySetup>;
  if (key === "numberScheme") return "";
  if (key === "folders") return defaultCompanyFolders();
  if (key === "region") return { country: "DE" };
  if (key === "currency") return "EUR";
  return d[key];
}

function stripTemplate(t: ProjectTemplate): PresetTemplate {
  const { id: _id, version: _v, createdAt: _c, createdBy: _b, sourceProjectId: _p, active: _a, ...rest } = t;
  return clean({ ...rest, buckets: rest.buckets.map(copyDef), variables: rest.variables.map((v) => ({ ...v, value: "" })) });
}

/** Paket aus dem Stand eines Unternehmens (Beispielmandanten → presets/*.json) */
export function presetFromState(s: State, meta: Pick<CompanyPreset, "id" | "name" | "description" | "icon"> & { lang?: CompanyPreset["lang"] }): CompanyPreset {
  const setup = companySetup(s);
  const out: CompanyPreset = { format: PRESET_FORMAT, version: 1, ...meta, lang: meta.lang ?? "de" };
  if (setup.workflow?.length) out.workflow = setup.workflow.map(copyDef);
  if (setup.kindLabels && Object.keys(setup.kindLabels).length) out.kindLabels = { ...setup.kindLabels };
  if (setup.modules && Object.keys(setup.modules).length) out.modules = { ...setup.modules };
  if (setup.behavior && Object.keys(setup.behavior).length) out.behavior = clean(setup.behavior);
  for (const key of SETUP_KEYS) {
    const v = setup[key];
    if (v !== undefined && !(key !== "numberScheme" && key !== "folders" && same(v, defaultOf(s, key)))) (out as unknown as Record<string, unknown>)[key] = clean(v);
  }
  const own = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me);
  if (own?.categories?.length) out.categories = own.categories.map((c) => ({ ...c }));
  out.templates = s.templates.filter((t) => t.active).map(stripTemplate);
  return out;
}

/** Schlankes Paket „Allgemein“ in Nutzersprache: Standardablauf, Eingang/Ausgang, eine Vorlage mit Termin */
export function generalPreset(): CompanyPreset {
  const workflow = defaultWorkflow();
  return {
    format: PRESET_FORMAT,
    version: 1,
    id: "allgemein",
    // i18n-ignore – Paket wird in der Oberfläche gewählt (Name und Beschreibung sichtbar); Ordner/Ablauf über Datennamen
    name: tr("presets.generalName"),
    description: tr("presets.generalDescription"),
    icon: "briefcase",
    lang: tr("presets.lang") === "en" ? "en" : "de",
    folders: defaultCompanyFolders(),
    deadlineVariable: "deadline",
    templates: [
      {
        // i18n-ignore – wie oben
        name: tr("presets.generalTemplate"),
        description: "",
        icon: "folder-kanban",
        folders: defaultCompanyFolders(),
        buckets: workflow,
        tasks: [],
        variables: [{ key: "deadline", label: tr("presets.deadline"), type: "date", value: "" }],
        roles: [{ key: "client", label: tr("presets.client") }],
        mailDrafts: [],
      },
    ],
  };
}

/** Pakete lesen (JSON); unbekanntes Format → null */
export function parsePreset(json: string): CompanyPreset | null {
  try {
    const x = JSON.parse(json) as CompanyPreset;
    return x?.format === PRESET_FORMAT && x.version === 1 && x.id && x.name ? x : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- Vorschau und Anwenden

export type PresetArea = "workflow" | "kindLabels" | "setup" | "modules" | "behavior" | "template" | "category";

export interface PresetChange {
  /** stabil je Änderung (Auswahl im Dialog) */
  key: string;
  area: PresetArea;
  label: string;
  /** neuer Wert in Kurzform */
  detail: string;
  /** new = wird übernommen, kept = schon eingestellt (bleibt), external = in Outlook anlegen */
  status: "new" | "kept" | "external";
}

const fmtList = (xs: string[]) => xs.filter(Boolean).join(", ");
const folderNames = (f: TemplateFolder[]) => fmtList(f.map((x) => x.name));

function setupLabel(key: SetupKey): string {
  switch (key) {
    case "numberScheme":
      return tr("common.projectNumber");
    case "folders":
      return tr("folderRoles.foldersWithoutTemplate");
    case "region":
      return tr("presets.region");
    case "currency":
      return tr("presets.currency");
    case "attachmentRule":
      return tr("common.emailAttachments");
    case "inboxPattern":
      return tr("setup.inboxPattern");
    case "links":
      return tr("common.links");
    case "absenceCategories":
      return tr("presets.absence");
    case "deadlineVariable":
      return tr("presets.deadlineColumn");
    case "docTemplatesFolder":
      return tr("docTemplates.folder");
  }
}

function setupDetail(key: SetupKey, v: unknown): string {
  if (key === "folders") return folderNames(v as TemplateFolder[]);
  if (key === "region") return regionLabel((v as RegionSetup).country);
  if (key === "attachmentRule") return (v as AttachmentRule).enabled ? (v as AttachmentRule).path : tr("presets.off");
  if (key === "links") {
    const l = v as ProjectLinkOptions;
    return fmtList([l.outlook !== "none" ? tr("common.outlookFolder") : "", l.sharedMailbox ? tr("common.companyMailbox") : "", l.channel ? tr("common.channel") : "", l.notes !== "none" ? "OneNote" : ""]);
  }
  if (Array.isArray(v)) return fmtList(v as string[]);
  return String(v);
}

function moduleName(m: ModuleId): string {
  return m === "tasks" ? tr("common.tasks") : m === "chat" ? "Chat" : m === "notes" ? tr("common.notes") : m === "time" ? tr("common.timeClock") : tr("common.analytics");
}

/** Was das Paket ändern würde – Grundlage der Vorschau und des Anwendens */
export function planPreset(s: State, preset: CompanyPreset): PresetChange[] {
  const setup = companySetup(s);
  // Standardwerte gelten nur als „nicht eingestellt“, solange es noch keine Projekte gibt (Einrichtung); danach
  // sind sie in Gebrauch und bleiben – nachträglich kommen nur Projektvorlagen und bisher Fehlendes dazu
  const pristine = s.projects.length === 0;
  const open = (unset: boolean) => (unset && pristine ? "new" : "kept");
  const out: PresetChange[] = [];
  const add = (c: PresetChange) => out.push(c);
  if (preset.workflow?.length)
    add({ key: "workflow", area: "workflow", label: tr("status.workflow"), detail: fmtList(preset.workflow.map((x) => x.name)), status: open(!setup.workflow?.length) });
  for (const [k, v] of Object.entries(preset.kindLabels ?? {}) as [StatusKind, string][])
    add({ key: `kind:${k}`, area: "kindLabels", label: tr("presets.kindName", { kind: defaultKindLabel(k) }), detail: v, status: open(!setup.kindLabels?.[k]?.trim()) });
  for (const key of SETUP_KEYS) {
    const v = preset[key];
    if (v === undefined) continue;
    const current = setup[key];
    // ohne Wert = Funktion nicht genutzt (Vorlagenordner, Termin-Eigenschaft, Abwesenheits-Kategorien): ergänzbar
    const unset = (current === undefined && (pristine || ADDITIVE.has(key))) || (pristine && same(current, defaultOf(s, key)));
    add({ key: `setup:${key}`, area: "setup", label: setupLabel(key), detail: setupDetail(key, v), status: unset && !same(current, v) ? "new" : "kept" });
  }
  for (const [k, v] of Object.entries(preset.modules ?? {}) as [ModuleId, boolean][])
    add({ key: `module:${k}`, area: "modules", label: moduleName(k), detail: v ? tr("presets.on") : tr("presets.off"), status: open(setup.modules?.[k] === undefined) });
  for (const [k, v] of Object.entries(preset.behavior ?? {}))
    add({ key: `behavior:${k}`, area: "behavior", label: behaviorLabel(k), detail: v?.enabled ? tr("presets.on") : tr("presets.off"), status: open(setup.behavior?.[k] === undefined) });
  for (const t of preset.templates ?? []) {
    const exists = s.templates.some((x) => x.name.trim().toLowerCase() === t.name.trim().toLowerCase());
    const detail = fmtList([tr("presets.statuses", { count: t.buckets.length }), tr("presets.tasks", { count: t.tasks.length }), t.variables.length ? fmtList(t.variables.map((v) => v.label)) : ""]);
    add({ key: `template:${t.name}`, area: "template", label: t.name, detail, status: exists ? "kept" : "new" });
  }
  const own = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me);
  for (const c of preset.categories ?? []) {
    const exists = own?.categories?.some((x) => x.displayName.toLowerCase() === c.displayName.toLowerCase());
    add({ key: `category:${c.displayName}`, area: "category", label: c.displayName, detail: c.color, status: exists ? "kept" : "external" });
  }
  return out;
}

/** Ausgewählte neue Änderungen übernehmen (nie Bestehendes überschreiben); liefert die Zahl der Änderungen */
export function applyPreset(s: State, preset: CompanyPreset, keys: string[], now = new Date()): number {
  const wanted = new Set(keys);
  const plan = planPreset(s, preset).filter((c) => c.status === "new" && wanted.has(c.key));
  if (!plan.length) return 0;
  if (!s.setup) s.setup = companySetup(s);
  const setup = s.setup;
  const nowIso = now.toISOString();
  for (const c of plan) {
    const [kind, name] = [c.key.slice(0, c.key.indexOf(":") < 0 ? c.key.length : c.key.indexOf(":")), c.key.slice(c.key.indexOf(":") + 1)];
    if (c.key === "workflow") setup.workflow = preset.workflow!.map(copyDef);
    else if (kind === "kind") setup.kindLabels = { ...(setup.kindLabels ?? {}), [name]: preset.kindLabels![name as StatusKind]! };
    else if (kind === "setup") {
      const key = name as SetupKey;
      (setup as unknown as Record<string, unknown>)[key] = clean(preset[key]);
      if (key === "docTemplatesFolder") mergeFolders(s, COMPANY_ROOT, [nestFolders(preset.docTemplatesFolder!)], s.me, nowIso);
    }
    else if (kind === "module") setup.modules = { ...(setup.modules ?? {}), [name]: preset.modules![name as ModuleId] };
    else if (kind === "behavior") setup.behavior = { ...(setup.behavior ?? {}), [name]: { ...preset.behavior![name]! } };
    else if (kind === "template") {
      const t = preset.templates!.find((x) => x.name === name);
      if (t) s.templates.push({ ...clean(t), id: uid("tpl"), version: 1, createdAt: nowIso, createdBy: s.me, active: true });
    }
  }
  setup.presets = [...(setup.presets ?? []), { id: preset.id, name: preset.name, at: nowIso, by: s.me }];
  return plan.length;
}

/** „A/B“ → verschachtelter Ordner */
function nestFolders(path: string): TemplateFolder {
  const names = path.split("/").filter(Boolean);
  let node: TemplateFolder = { name: names.pop()!, children: [] };
  while (names.length) node = { name: names.pop()!, children: [node] };
  return node;
}

/** Pakete, die angewendet wurden (Nachweis in den Einstellungen) */
export const appliedPresets = (s: State): { id: string; name: string; at: string; by: ID }[] => s.setup?.presets ?? [];
