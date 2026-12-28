// Benennung (Rückmeldung 20.11.2026: der Projektname als festes Feld „Bezeichnung“): Ein Projekt hat genau einen Namen,
// die Bezeichnung. Sie IST der Name des Projektordners (1:1, in beide Richtungen: im Explorer umbenannt → App,
// in der App umbenannt → Ordner). Outlook-Ordner, Teams-Kanal, OneNote, Planner-Plan und To-Do-Liste heißen
// genauso (nur um Zeichen gekürzt, die das Programm nicht annimmt). Nummer und weitere Eigenschaften sind optionale
// Felder und gehen in keinen Namen ein – es wird nichts zusammengesetzt und nichts aus Namen zerlegt.

import type { ID, NamingTarget, Project, State } from "./types";
import { currentLang, t as tr } from "../i18n";

/** Ziele, die nach der Bezeichnung heißen (Reihenfolge der Oberfläche) */
export const NAMING_TARGETS: NamingTarget[] = ["title", "outlook", "channel", "notebook", "section"];

// Zeichen und Längen, die das jeweilige Programm erlaubt
const CHANNEL_BAD = /[~#%&*{}+/\\:<>?|'"]/g;
const ONENOTE_BAD = /[?*\\/:<>|&#'%~"]/g;
/** In Ordner- und Dateinamen von SharePoint/OneDrive/Windows verboten */
export const FOLDER_BAD = /[\\/:*?"<>|]/;
const clean = (v: string, bad: RegExp, max: number) => v.replace(bad, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();

/** Name, den das Programm annimmt */
export function sanitizeName(target: NamingTarget, value: string): string {
  switch (target) {
    case "channel":
      return clean(value, CHANNEL_BAD, 50).replace(/^[_.]+|\.+$/g, "");
    case "notebook":
      return clean(value, ONENOTE_BAD, 128);
    case "section":
      return clean(value, ONENOTE_BAD, 50);
    case "folder":
      return clean(value, /[\\/:*?"<>|]+/g, 255);
    default:
      return value.trim();
  }
}

/** Name eines Projektobjekts bzw. der Projekttitel: die Bezeichnung (s bleibt für die Aufrufer, wird nicht gebraucht) */
export function nameFor(_s: unknown, target: NamingTarget, p: { name: string; number?: string }): string {
  return sanitizeName(target, p.name) || tr("common.newProject");
}

// i18n-ignore-start – reservierte Gerätenamen von Windows, keine Anzeige
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
// i18n-ignore-end

/**
 * Warum taugt diese Bezeichnung nicht als Ordnername? null = in Ordnung. `siblings`: Bezeichnungen der anderen
 * Projekte in derselben Hauptablage (Groß-/Kleinschreibung zählt dort nicht).
 */
export function bezeichnungProblem(name: string, siblings: string[] = []): string | null {
  const v = name.trim();
  if (!v) return tr("bez.missing");
  const bad = v.match(new RegExp(FOLDER_BAD.source, "g"));
  if (bad) return tr("bez.badChars", { chars: [...new Set(bad)].join(" ") });
  if (v.endsWith(".")) return tr("bez.trailingDot");
  if (RESERVED.test(v) || v.startsWith("~$") || v.startsWith(".")) return tr("bez.reserved");
  if (v.length > 200) return tr("bez.tooLong");
  if (siblings.some((x) => x.trim().toLowerCase() === v.toLowerCase())) return tr("bez.exists");
  return null;
}

/** Bezeichnungen der übrigen Projekte (auch archivierte – ihr Ordner liegt weiter in der Ablage) */
export function siblingNames(s: Pick<State, "projects">, exceptId?: ID): string[] {
  return s.projects.filter((p) => p.id !== exceptId).map((p) => p.name);
}

/**
 * Bezeichnung ändern (aus der App). Der Projektordner wird beim Abgleich umbenannt (`project.rename`), der Pfad der
 * Projektablage zieht sofort mit; Outlook-Ordner, die bisher wie das Projekt hießen, folgen (`followRename`).
 * Liefert den Grund, falls die Bezeichnung nicht taugt (dann ändert sich nichts).
 */
export function renameProject(s: State, projectId: ID, next: string): string | null {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return tr("tasks.notFound");
  const name = next.trim().replace(/\s+/g, " ");
  if (name === p.name) return null;
  const problem = bezeichnungProblem(name, siblingNames(s, projectId));
  if (problem) return problem;
  // Ordner auf dem Netzlaufwerk/lokal: berg:work kann ihn nicht umbenennen – im Explorer umbenennen (wird übernommen)
  if (s.fileRoots.some((r) => r.projectId === projectId && r.kind === "project" && !r.linked && r.storage?.kind === "network")) return tr("bez.renameInExplorer");
  const from = p.name;
  p.name = name;
  for (const r of s.fileRoots) {
    if (r.projectId !== projectId || r.linked || r.kind !== "project") continue;
    r.label = name;
    if (!r.storage) continue;
    const parts = r.storage.path.split("/").filter(Boolean);
    parts[parts.length - 1] = sanitizeName("folder", name);
    r.storage = { ...r.storage, path: parts.join("/") };
    r.location = undefined;
  }
  followRename(s, projectId, from);
  return null;
}

/**
 * Bezeichnung hat sich geändert (App oder Explorer): Outlook-Ordner des Projekts, die noch wie vorher hießen, heißen
 * jetzt wie die neue Bezeichnung. Von Hand anders benannte Ordner bleiben, wie sie sind. Kanal und OneNote kann
 * berg:work nicht umbenennen – sie erscheinen in „Bestehende angleichen“ mit Link zum Programm.
 */
export function followRename(s: State, projectId: ID, from: string): number {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return 0;
  const old = sanitizeName("outlook", from);
  let n = 0;
  for (const f of s.mailFolders) {
    if (f.kind !== "project" || f.projectId !== projectId || f.name !== old) continue;
    f.name = nameFor(s, "outlook", p);
    n += 1;
  }
  return n;
}

// ---------------------------------------------------------------- Bestehende angleichen

export type RenameApp = "outlook" | "teams" | "onenote" | "sharepoint";

export interface RenameItem {
  /** stabil je Objekt: `<Ziel>:<lokale ID>` */
  key: string;
  target: Exclude<NamingTarget, "title" | "folder">;
  app: RenameApp;
  projectId: ID;
  /** lokale ID (Outlook-Ordner, Kanal, Notizbuch, Abschnitt) */
  ref: ID;
  /** Postfach (nur Outlook) */
  mailboxId?: ID;
  from: string;
  to: string;
  /**
   * Bergwork kann umbenennen (Outlook-Ordner). Teams-Kanäle (Berechtigung nur mit Admin-Zustimmung) und
   * OneNote (keine Schnittstelle zum Umbenennen) benennt man im Programm selbst um.
   */
  renamable: boolean;
}

/**
 * Was anders heißt als die Bezeichnung (nur Objekte, die zum Projekt gehören). Der Projektordner fehlt: er IST die
 * Bezeichnung (Umbenennen im Explorer ändert die Bezeichnung, nicht umgekehrt).
 */
export function renamePlan(s: State, projectIds?: ID[]): RenameItem[] {
  const out: RenameItem[] = [];
  const wanted = projectIds ? new Set(projectIds) : null;
  for (const p of s.projects) {
    if (wanted && !wanted.has(p.id)) continue;
    if (!wanted && p.archived) continue;
    const add = (item: Omit<RenameItem, "key" | "projectId">) => item.from !== item.to && out.push({ ...item, key: `${item.target}:${item.ref}`, projectId: p.id });
    const outlook = nameFor(s, "outlook", p);
    for (const f of s.mailFolders.filter((x) => x.kind === "project" && x.projectId === p.id))
      add({ target: "outlook", app: "outlook", ref: f.id, mailboxId: f.mailboxId, from: f.name, to: outlook, renamable: true });
    const ch = s.channels.find((c) => c.kind === "channel" && (c.id === p.teamsChannelId || c.projectId === p.id));
    if (ch) add({ target: "channel", app: "teams", ref: ch.id, from: ch.name, to: nameFor(s, "channel", p), renamable: false });
    const sec = p.noteSectionId ? s.sections.find((x) => x.id === p.noteSectionId) : undefined;
    if (sec) add({ target: "section", app: "onenote", ref: sec.id, from: sec.name, to: nameFor(s, "section", p), renamable: false });
    const nb = !p.noteSectionId ? s.notebooks.find((n) => n.id === p.notebookId && n.scope === "project") : undefined;
    if (nb) add({ target: "notebook", app: "onenote", ref: nb.id, from: nb.name, to: nameFor(s, "notebook", p), renamable: false });
  }
  return out;
}

/** Ausgewählte Objekte umbenennen (nur solche, die Bergwork umbenennen kann); liefert die Anzahl */
export function applyRenames(s: State, keys: string[]): number {
  const plan = new Map(renamePlan(s).concat(renamePlan(s, s.projects.filter((p) => p.archived).map((p) => p.id))).map((x) => [x.key, x]));
  let n = 0;
  for (const key of keys) {
    const item = plan.get(key);
    if (!item?.renamable) continue;
    const folder = s.mailFolders.find((f) => f.id === item.ref);
    if (!folder) continue;
    folder.name = item.to;
    n += 1;
  }
  return n;
}

/** Projekte nach Bezeichnung (natürliche Reihenfolge: „9“ vor „10“), bei Gleichstand nach Nummer */
export function compareTitles(_s?: unknown): (a: Pick<Project, "number" | "name">, b: Pick<Project, "number" | "name">) => number {
  const collator = new Intl.Collator(currentLang(), { numeric: true, sensitivity: "base" });
  return (a, b) => collator.compare(a.name, b.name) || collator.compare(a.number, b.number);
}
