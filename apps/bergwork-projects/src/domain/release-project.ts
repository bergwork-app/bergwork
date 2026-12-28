// „Nicht mehr als Projekt führen“ (Rückmeldung 23.11.2026: anfangs falsch als Projekte zugeordnete Ordner bleiben
// stehen, obwohl inzwischen der richtige Hauptordner gewählt ist). Nach einem Wechsel der Hauptablage entfernt der Abgleich nur unberührte Ordner-Projekte der alten
// Ablage (folder-projects.ts `dropAsleepElsewhere`); per „Als Projekt“ angelegte (mit projekt.json, Plan …) oder
// bearbeitete bleiben, weil die neue Ablage sie nie liest. Hier: erkennen, welche Projekte außerhalb der Hauptablage
// liegen, und den Projekt-Status lösen.
//
// Lösen ist persönlich und nur lokal: Ordner, Dateien, projekt.json, Plan, Mails und Kanal in Microsoft 365 bleiben
// unangetastet (Aufrufer wendet `detachProjects` über `applyExternal` an, ohne Abgleich – sonst entstünden Lösch-
// aufträge für Aufgaben und Dateien). Damit der Abgleich den Ordner nicht wieder aufnimmt, merkt sich die Person den
// Ordner in `releasedFolders` (einstellungen.json, folgt dem Konto, je Eintrag zusammengeführt). Kollegen sind nie
// betroffen: Für sie bleibt ein gültiges Projekt ihrer Ablage ein Projekt.

import type { FileNode, FileRoot, ID, Project, ProjectDeletion, State, StorageLocation, Bucket, Task } from "./types";
import { companySetup, sameUrl } from "./workspace";
import { personalSetupOf, updatePersonalSetup } from "./onboarding";

const norm = (path: string) => path.toLowerCase().split("/").filter(Boolean).join("/");

/** Merkschlüssel eines Ordners: Ort (Art, Adresse, Pfad; klein) */
export const placeKey = (loc: StorageLocation) => `at:${loc.kind}|${decodeURIComponent(loc.url).replace(/[\\/]+$/, "").toLowerCase()}|${norm(loc.path)}`;
/** Merkschlüssel eines Microsoft-365-Ordners (übersteht Umbenennen und Verschieben) */
export const itemKey = (driveId: string, folderId: string) => `id:${driveId}/${folderId}`;

const rootOf = (s: State, p: Project) => s.fileRoots.find((r) => r.id === `root:${p.id}`);

/** Merkschlüssel des Projektordners */
export function folderKeys(s: State, p: Project): string[] {
  const out: string[] = [];
  const x = p.graph?.extra;
  if (x?.folderId && x.driveId) out.push(itemKey(x.driveId, x.folderId));
  const root = rootOf(s, p);
  if (root?.graph?.id && root.graph.extra?.driveId) out.push(itemKey(root.graph.extra.driveId, root.graph.id));
  if (root?.storage) out.push(placeKey(root.storage));
  return [...new Set(out)];
}

/** Hat die Person diesen Ordner gelöst? */
export function isReleased(s: State, keys: (string | undefined)[]): boolean {
  const list = personalSetupOf(s).releasedFolders;
  return !!list?.length && keys.some((k) => !!k && list.includes(k));
}

const within = (inner: StorageLocation, outer: StorageLocation) => {
  if (inner.kind !== outer.kind || !sameUrl(inner.url, outer.url)) return false;
  const a = norm(inner.path);
  const b = norm(outer.path);
  return !b || a === b || a.startsWith(`${b}/`);
};

/**
 * Projekte der Firmen-Hauptablage (ohne persönlichen Überordner), deren Ordner nicht (mehr) in der Hauptablage liegt –
 * typisch nach einem Wechsel der Hauptablage. Ohne gewählte Hauptablage keine.
 */
export function outsideMain(s: State): Project[] {
  const main = s.setup?.projectsStorage;
  if (!main || (!main.url && !main.path)) return [];
  const base = companySetup(s).projectsStorage;
  // 300 Projekte, 600 Wurzeln: einmal nachschlagen statt je Projekt suchen
  const roots = new Map(s.fileRoots.map((r) => [r.id, r]));
  return s.projects.filter((p) => {
    if (p.archived || p.baseId) return false;
    const loc = roots.get(`root:${p.id}`)?.storage;
    return !!loc && !within(loc, base);
  });
}

/** Was in Microsoft 365 am Projekt hängt (wird im Dialog genannt, nie still gelöst) */
export interface ProjectContent {
  tasks: number;
  mails: number;
  events: number;
  messages: number;
}

export function projectContent(s: State, projectId: ID): ProjectContent {
  const convs = new Set(Object.entries(s.conversations ?? {}).filter(([, pid]) => pid === projectId).map(([c]) => c));
  const channels = new Set(s.channels.filter((c) => c.projectId === projectId).map((c) => c.id));
  return {
    tasks: s.tasks.filter((t) => t.projectId === projectId && !t.deleted).length,
    mails: convs.size ? s.mails.filter((m) => convs.has(m.conversationId)).length : 0,
    events: s.events.filter((e) => e.projectId === projectId).length,
    messages: channels.size ? s.chat.filter((m) => channels.has(m.channelId) && !m.deleted).length : 0,
  };
}

export const hasContent = (c: ProjectContent) => c.tasks + c.mails + c.events + c.messages > 0;

/** Ordner merken (persönlich, folgt dem Konto): der Abgleich nimmt ihn nicht wieder auf */
export function markReleased(s: State, keys: string[]) {
  const cur = personalSetupOf(s).releasedFolders ?? [];
  const next = [...cur, ...keys.filter((k) => !cur.includes(k))];
  if (next.length !== cur.length) updatePersonalSetup(s, { releasedFolders: next });
}

/** Merker wieder entfernen (Rückgängig, „Als Projekt“ für denselben Ordner) */
export function unmarkReleased(s: State, keys: string[]) {
  const cur = personalSetupOf(s).releasedFolders;
  if (!cur?.some((k) => keys.includes(k))) return;
  const next = cur.filter((k) => !keys.includes(k));
  updatePersonalSetup(s, { releasedFolders: next.length ? next : undefined });
}

/** Was `detachProjects` aus der App genommen hat (für Rückgängig) */
export interface Detached {
  projects: Project[];
  fileRoots: FileRoot[];
  files: FileNode[];
  buckets: Bucket[];
  tasks: Task[];
}

/**
 * Projekte aus der App lösen – NUR lokal anwenden (`applyExternal`): Projekt, seine Ablage-Wurzeln mit dem gelesenen
 * Dateibaum, Spalten und Aufgaben verschwinden hier, in Microsoft 365 und auf der Platte bleibt alles, wie es ist.
 */
export function detachProjects(s: State, ids: ID[]): Detached {
  const set = new Set(ids);
  const roots = new Set(s.fileRoots.filter((r) => r.projectId && set.has(r.projectId)).map((r) => r.id));
  // Kopie (JSON): `s` ist meist ein Entwurf, der nach der Änderung nicht mehr lesbar ist – Rückgängig braucht die Werte
  const out: Detached = JSON.parse(
    JSON.stringify({
      projects: s.projects.filter((p) => set.has(p.id)),
      fileRoots: s.fileRoots.filter((r) => roots.has(r.id)),
      files: s.files.filter((f) => roots.has(f.rootId)),
      buckets: s.buckets.filter((b) => set.has(b.projectId)),
      tasks: s.tasks.filter((t) => !!t.projectId && set.has(t.projectId)),
    }),
  ) as Detached;
  if (!out.projects.length) return out;
  s.projects = s.projects.filter((p) => !set.has(p.id));
  s.fileRoots = s.fileRoots.filter((r) => !roots.has(r.id));
  s.files = s.files.filter((f) => !roots.has(f.rootId));
  s.buckets = s.buckets.filter((b) => !set.has(b.projectId));
  s.tasks = s.tasks.filter((t) => !t.projectId || !set.has(t.projectId));
  return out;
}

/** Projekte, deren Ordner ich gelöst habe (Merker kam z. B. eben von einem anderen eigenen Gerät): lokal lösen */
export function detachReleased(s: State): number {
  if (!personalSetupOf(s).releasedFolders?.length) return 0;
  const ids = s.projects.filter((p) => isReleased(s, folderKeys(s, p))).map((p) => p.id);
  return ids.length ? detachProjects(s, ids).projects.length : 0;
}

/** Rückgängig: Gelöstes wieder einsetzen (lokal, `applyExternal`); schon wieder Vorhandenes bleibt, wie es ist */
export function reattachProjects(s: State, d: Detached) {
  const add = <T extends { id: ID }>(list: T[], items: T[]) => {
    const have = new Set(list.map((x) => x.id));
    return [...list, ...items.filter((x) => !have.has(x.id))];
  };
  s.projects = add(s.projects, d.projects);
  s.fileRoots = add(s.fileRoots, d.fileRoots);
  s.files = add(s.files, d.files);
  s.buckets = add(s.buckets, d.buckets);
  s.tasks = add(s.tasks, d.tasks);
}

// ---------------------------------------------------------------- Von Kollegen gelöscht („Projekt löschen…“, #135)
// Lesen der Teamdatei `.bergwork/geloescht.json` und was der Abgleich daraus macht. Hier statt in project-delete.ts,
// weil der Abgleich (Startpfad) es braucht; Dialog, Teile und Schreiben liegen in domain/project-delete.ts.

export const DELETIONS_FORMAT = 1;
/** Hinweis an der Projektliste so lange */
const HINT_DAYS = 30;

const isEntry = (x: unknown): x is ProjectDeletion => {
  const e = x as Partial<ProjectDeletion> | null;
  return !!e && typeof e.id === "string" && typeof e.at === "string" && typeof e.name === "string" && !!e.by && typeof e.by.name === "string" && Array.isArray(e.keys);
};

/** Gelesene Datei → Einträge (kaputte Einträge fallen weg); `null` = Datei unbrauchbar bzw. neuere Bauart */
export function parseDeletions(json: unknown): Record<ID, ProjectDeletion> | null {
  const doc = json as { format?: unknown; projects?: unknown } | null;
  if (!doc || typeof doc !== "object" || typeof doc.format !== "number" || doc.format > DELETIONS_FORMAT || !doc.projects || typeof doc.projects !== "object") return null;
  const out: Record<ID, ProjectDeletion> = {};
  for (const [k, v] of Object.entries(doc.projects as Record<string, unknown>)) if (isEntry(v)) out[k] = v;
  return out;
}

/** Löschung, die dieses Projekt betrifft (gleiche ID oder gleicher Ordner) */
export function deletionOf(s: State, p: Project): ProjectDeletion | undefined {
  const entries = s.graph?.deletions?.entries;
  if (!entries) return undefined;
  const direct = entries[p.id];
  if (direct) return direct;
  const keys = new Set(folderKeys(s, p));
  if (!keys.size) return undefined;
  return Object.values(entries).find((e) => e.keys.some((k) => keys.has(k)));
}

const seenKey = (e: ProjectDeletion) => `${e.id}@${e.at}`;
const byMe = (s: State, e: ProjectDeletion) => {
  const me = s.people.find((x) => x.id === s.me);
  return e.by.id === s.me || (!!e.by.email && !!me?.email && e.by.email.toLowerCase() === me.email.toLowerCase());
};

export interface DeletionHint {
  project: Project;
  entry: ProjectDeletion;
}

/**
 * Hinweis an der Projektliste: Projekte, die ein Kollege gelöscht hat (letzte 30 Tage, noch nicht ausgeblendet). Das
 * Projekt selbst ist archiviert (Ordner weg) bzw. – Ordner geblieben – weiter da.
 */
export function deletionHints(s: State, now = new Date()): DeletionHint[] {
  const entries = s.graph?.deletions?.entries;
  if (!entries) return [];
  const seen = new Set(s.deletionsSeen ?? []);
  const limit = now.getTime() - HINT_DAYS * 86_400_000;
  const out: DeletionHint[] = [];
  for (const p of s.projects) {
    const e = deletionOf(s, p);
    if (!e || byMe(s, e) || seen.has(seenKey(e)) || Date.parse(e.at) < limit) continue;
    // Ordner aus dem Papierkorb zurück: das Projekt ist wieder da, kein Hinweis mehr
    if (e.folder !== "kept" && !p.vanishedAt) continue;
    out.push({ project: p, entry: e });
  }
  return out;
}

/** Hinweis ausblenden (nur dieses Gerät); die archivierten Projekte bleiben im Archiv */
export function dismissDeletions(s: State, hints: DeletionHint[]) {
  const seen = new Set(s.deletionsSeen ?? []);
  for (const h of hints) {
    seen.add(seenKey(h.entry));
    const p = s.projects.find((x) => x.id === h.project.id);
    if (p?.vanishedAt) p.vanishSeen = true;
  }
  s.deletionsSeen = [...seen].slice(-200);
}

/** Ordner fehlt, weil ein Kollege das Projekt gelöscht hat: dann im Löschhinweis statt in „Projektordner fehlt“ */
export const deletedByColleague = (s: State, p: Project) => ((e) => !!e && !byMe(s, e))(deletionOf(s, p));

/**
 * Selbst auf einem anderen Gerät gelöscht und der Ordner ist weg: hier nicht archivieren, sondern wie dort lösen (nur
 * lokal; nie etwas in Microsoft 365). Liefert die Zahl der gelösten Projekte.
 */
export function dropOwnDeleted(s: State, detach: (s: State, ids: ID[]) => unknown): number {
  if (!s.graph?.deletions) return 0;
  const ids = s.projects.filter((p) => p.vanishedAt && ((e) => !!e && byMe(s, e) && e.folder !== "kept")(deletionOf(s, p))).map((p) => p.id);
  if (ids.length) detach(s, ids);
  return ids.length;
}
