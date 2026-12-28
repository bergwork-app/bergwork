// Ordner ↔ Projekte: mehrere „Ordner ohne Projekt“ auf einmal als Projekte anlegen, einen beliebigen Ordner der
// Ablage zum Projekt machen und einem Projekt weitere Ordner verknüpfen (NAS, CAD-Daten …), die im Dateien-Reiter
// des Projekts als zusätzliche Wurzeln erscheinen. Der Ordner bleibt, wo er ist – Bergwork merkt sich nur den Ort.

import type { FileNode, FileRoot, ID, Project, State, StorageLocation, TemplateFolder } from "./types";
import { childStorage, detectFolders, setRootStorage, setStorageOf, storageLabel } from "./workspace";
import { ancestorsOf, descendantsOf, nodeById, projectRootId, rootById } from "./files";
import { instantiate } from "./templates";
import { personalGroup, visibleProjects } from "./selectors";
import { uid } from "./id";
import { t as tr } from "../i18n";

// ---------------------------------------------------------------- Mehrere Ordner ohne Projekt → Projekte

/**
 * Alle gewählten Ordner der Ablage-Durchsicht als Projekte anlegen: Bezeichnung = Ordnername (1:1), keine Nummer
 * (trägt man bei Bedarf nach), Inhalt bleibt im Ordner. Eine Vorlage nur, wenn sie für den Ordner ausdrücklich
 * gewählt ist (`templateIds`, z. B. nach dem angezeigten Vorschlag) – sonst kommt nichts in den Ordner dazu.
 * Liefert die neuen Projekt-IDs.
 */
export function importFolders(s: State, candidateIds: ID[], now = new Date(), templateIds: Record<ID, ID | null> = {}): ID[] {
  const found = detectFolders(s).filter((d) => candidateIds.includes(d.candidate.id));
  return found.map((d) => instantiate(s, { templateId: templateIds[d.candidate.id] ?? null, name: d.name, number: "", ownerId: s.me, fromFolderId: d.candidate.id, now }));
}

// ---------------------------------------------------------------- Jeder Unterordner der Hauptablage → Projekt

/** Ein direkter Unterordner der Hauptablage (Microsoft 365 oder lokal/Netzlaufwerk gelesen) */
export interface MainFolder {
  /** stabile Projekt-ID (aus der Graph-Ordner-ID bzw. dem Pfad) – alle Geräte sehen dasselbe Projekt */
  projectId: ID;
  name: string;
  modifiedAt?: string;
  /** Microsoft 365: Ordner-ID, Bibliothek, gelesener Hauptordner */
  graph?: { folderId: string; driveId: string; parentId: string; webUrl?: string };
}

/** Ort eines vorhandenen Unterordners – Name 1:1 (nicht bereinigt wie bei neu angelegten Ordnern) */
export const existingChild = (base: StorageLocation, name: string): StorageLocation => {
  // feste Item-ID gehört zum Elternordner (workspace.ts `childStorage`)
  const { itemId: _itemId, crumbs, ...rest } = base;
  void _itemId;
  return { ...rest, path: [base.path, name].filter(Boolean).join("/"), ...(crumbs?.length ? { crumbs: [...crumbs, name] } : {}) };
};

/** Kurze, stabile ID aus einem Text (FNV-1a, zweifach) */
export function stableId(prefix: string, text: string): ID {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
  }
  return `${prefix}-${h1.toString(36)}${h2.toString(36)}`;
}

/** Projekt-ID eines lokal/im Netz gelesenen Unterordners (Pfad ohne Groß-/Kleinschreibung) */
export const localFolderProjectId = (base: StorageLocation, name: string) => stableId("pl", `${base.url}|${existingChild(base, name).path}`.toLowerCase());

/**
 * Rückmeldung 20.11.2026: jeden Ordner automatisch übernehmen. Jeder Unterordner der Hauptablage ist ein Projekt –
 * Bezeichnung = Ordnername 1:1, keine Nummer, ohne Ankreuzen. Schlank angelegt (`folderOnly`): keine Vorlage, kein
 * Plan, kein Outlook-Ordner, kein Kanal, keine projekt.json – in Microsoft 365 entsteht erst etwas, wenn jemand im
 * Projekt arbeitet (graph/ops.ts). Ordner, die der Nutzer früher mit „Kein Projekt“ ausgeblendet hat, bleiben draußen.
 * Liefert ein schon vorhandenes oder neu angelegtes Projekt.
 */
export function adoptMainFolder(s: State, base: StorageLocation, f: MainFolder, now = new Date(), index?: FolderIndex): Project {
  const storage = existingChild(base, f.name);
  const existing = index
    ? (index.project(f.projectId) ?? (f.graph ? index.byFolder(f.graph.folderId) : undefined))
    : s.projects.find((p) => p.id === f.projectId || (f.graph && p.graph?.extra?.folderId === f.graph.folderId));
  if (existing) return existing;
  const at = f.modifiedAt || now.toISOString();
  const project: Project = {
    id: f.projectId,
    number: "",
    name: f.name,
    icon: "folder-kanban",
    createdAt: at,
    ownerId: "",
    memberIds: [],
    archived: false,
    variables: [],
    roles: [],
    outlookFolderIds: [],
    teamsChannelId: "",
    notebookId: "",
    lastActivity: at,
    links: { outlook: "none", sharedMailbox: false, channel: false, notes: "none" },
    folderOnly: true,
    ...(f.graph ? { graph: { id: "", webUrl: f.graph.webUrl, extra: { folderId: f.graph.folderId, driveId: f.graph.driveId, parentId: f.graph.parentId } } } : {}),
  };
  s.projects.push(project);
  const rootId = projectRootId(project.id);
  if (index) {
    index.addProject(project);
    let root = index.root(rootId);
    if (!root) {
      root = { id: rootId, kind: "project", projectId: project.id, label: project.name };
      s.fileRoots.push(root);
      index.addRoot(root);
    }
    setStorageOf(root, storage);
    if (f.graph) root.graph = { id: f.graph.folderId, webUrl: f.graph.webUrl, extra: { driveId: f.graph.driveId } };
    return project;
  }
  if (!s.fileRoots.some((r) => r.id === rootId)) s.fileRoots.push({ id: rootId, kind: "project", projectId: project.id, label: project.name });
  setRootStorage(s, rootId, storage);
  if (f.graph) s.fileRoots.find((r) => r.id === rootId)!.graph = { id: f.graph.folderId, webUrl: f.graph.webUrl, extra: { driveId: f.graph.driveId } };
  return project;
}

/**
 * Projekte (nach ID und Ordner-ID) und Wurzeln eines Entwurfs, einmal erfasst: für Schleifen über viele Ordner (Abgleich
 * der Hauptablage). Sonst sucht jeder Ordner alle Projekte und Wurzeln ab, im Immer-Entwurf bei 2000 Projekten
 * Sekunden je Abgleich. Liefert Entwurfseinträge (bearbeitbar) und antwortet wie `find` (erster Treffer in der Liste);
 * wer dabei Projekte oder Wurzeln anlegt, einer Ordner-ID zuordnet oder entfernt, trägt es mit `addProject`/`addRoot`/
 * `drop` nach. Einzige Abweichung: Wird ein Projekt einer Ordner-ID zugeordnet, die schon ein erfasstes trägt, bleibt
 * es beim erfassten (der Abgleich schlägt jede Ordner-ID nur einmal nach, vor solchen Zuordnungen).
 */
export interface FolderIndex {
  project(id: ID): Project | undefined;
  byFolder(folderId: string): Project | undefined;
  root(id: ID): FileRoot | undefined;
  addProject(p: Project): void;
  addRoot(r: FileRoot): void;
  drop(projectIds: ID[]): void;
}

export function folderIndex(s: State): FolderIndex {
  const ids = new Map<ID, Project>();
  const folders = new Map<string, Project>();
  const roots = new Map<ID, FileRoot>();
  const addProject = (p: Project) => {
    if (!ids.has(p.id)) ids.set(p.id, p);
    const folderId = p.graph?.extra?.folderId;
    if (folderId && !folders.has(folderId)) folders.set(folderId, p);
  };
  for (const p of s.projects) addProject(p);
  for (const r of s.fileRoots) if (!roots.has(r.id)) roots.set(r.id, r);
  return {
    project: (id) => ids.get(id),
    byFolder(folderId) {
      const hit = folders.get(folderId);
      if (!hit || hit.graph?.extra?.folderId === folderId) return hit;
      // Projekt seither einem anderen Ordner zugeordnet: wie bisher suchen
      const found = s.projects.find((p) => p.graph?.extra?.folderId === folderId);
      if (found) folders.set(folderId, found);
      else folders.delete(folderId);
      return found;
    },
    root: (id) => roots.get(id),
    addProject,
    addRoot(r) {
      if (!roots.has(r.id)) roots.set(r.id, r);
    },
    drop(projectIds) {
      const gone = new Set(projectIds);
      for (const id of gone) ids.delete(id);
      for (const [k, p] of folders) if (gone.has(p.id)) folders.delete(k);
      for (const [k, r] of roots) if (r.projectId && gone.has(r.projectId)) roots.delete(k);
    },
  };
}

/** Ist (noch) nichts im Projekt passiert? Dann bleibt es in Microsoft 365 unsichtbar (nur der Ordner existiert). */
export const folderOnlyAsleep = (s: State, p: Project) => !!p.folderOnly && !s.buckets.some((b) => b.projectId === p.id) && !s.tasks.some((t) => t.projectId === p.id);

/**
 * Ordner im Explorer gelöscht/verschoben (fehlt im gelesenen Hauptordner): ein unberührtes Ordner-Projekt verschwindet
 * mit ihm (kommt der Ordner zurück, ist es wieder da – gleiche ID aus Ordner-ID bzw. Pfad); ein Projekt mit eigenen
 * Daten (Aufgaben, projekt.json …) wird archiviert, nie gelöscht. Liefert die Zahl der Änderungen.
 *
 * `aktivLassen` (#357, Projektordner in Microsoft 365 gelöscht): solche Projekte nicht still archivieren – archiviert
 * ist ein Projekt nur, wenn projekt.json es sagt (bzw. ein Kollege es mit „Projekt löschen…“ gelöscht hat). Es bleibt
 * aktiv, `vanishedAt` merkt den gelöschten Ordner (Lage „in Microsoft 365 gelöscht“, `ordnerGeloescht`); wartende
 * Aufträge bleiben in der Schlange, bis jemand wiederherstellt, neu anlegt oder archiviert.
 */
export function folderVanished(s: State, projectIds: ID[], now = new Date(), aktivLassen?: (p: Project) => boolean): number {
  const drop = new Set<ID>();
  let n = 0;
  for (const id of projectIds) {
    const p = s.projects.find((x) => x.id === id);
    if (!p) continue;
    if (folderOnlyAsleep(s, p) && !p.graph?.id) drop.add(id);
    else if (!p.archived && aktivLassen?.(p)) {
      if (p.vanishedAt) continue;
      p.vanishedAt = now.toISOString();
      delete p.vanishSeen;
      n += 1;
    } else if (!p.archived) {
      // nur archivieren (Plan, Kanal, Notizbuch, Mails bleiben), gemerkt für Hinweis und Rückkehr des Ordners
      p.archived = true;
      p.vanishedAt = now.toISOString();
      delete p.vanishSeen;
      n += 1;
    }
  }
  if (drop.size) {
    const roots = new Set(s.fileRoots.filter((r) => r.projectId && drop.has(r.projectId)).map((r) => r.id));
    s.projects = s.projects.filter((p) => !drop.has(p.id));
    s.fileRoots = s.fileRoots.filter((r) => !roots.has(r.id));
    s.files = s.files.filter((f) => !roots.has(f.rootId));
  }
  return n + drop.size;
}

/** Ordner wieder da (aus dem Papierkorb geholt, zurückverschoben): ein deshalb archiviertes Projekt ist wieder aktiv */
export function folderBack(s: State, p: Project): boolean {
  if (!p.vanishedAt) return false;
  if (p.archived) p.archived = false;
  delete p.vanishedAt;
  delete p.vanishSeen;
  delete p.ordnerGeloeschtAt;
  return true;
}

/**
 * Fehlen auf einmal viele Projektordner (mindestens 3 und mehr als die Hälfte), ist eher die Ablage nicht erreichbar
 * (OneDrive synchronisiert nicht, Netzlaufwerk halb eingehängt, Rechte) als alles gelöscht: dann nichts archivieren.
 */
export const looksUnreachable = (known: number, missing: number) => missing >= 3 && missing * 2 > known;

/** Neu angelegt und Ordner vielleicht noch unterwegs (Abgleich/Platte): nicht als verschwunden werten */
export const justCreated = (p: Project, now = new Date()) => !!p.createdAt && now.getTime() - Date.parse(p.createdAt) < 10 * 60_000;

/** Projekte, deren Ordner verschwunden ist und deren Hinweis noch offen ist */
export const vanishedProjects = (s: State) => s.projects.filter((p) => p.archived && p.vanishedAt && !p.vanishSeen);

// ---------------------------------------------------------------- Welche Projekte betreffen mich?

/**
 * Betrifft mich ein Projekt? (Rückmeldung 20.11.2026: ein Ordner ohne Aufgabe für mich stört links nicht) – für die Projektleiste: eigene oder offene Aufgaben/Mails (`personalGroup`), Projektleitung oder Team,
 * eigene Termine ab heute, sowie was die Oberfläche selbst festhält (`keep`: angeheftet, zuletzt geöffnet, gerade
 * offen). Alles andere bleibt über „Alle Projekte“/Suche erreichbar. Archivierte nie.
 */
export function concernsMe(s: State, p: Project, keep: ReadonlySet<ID> = new Set(), now = new Date()): boolean {
  if (p.archived) return false;
  if (keep.has(p.id)) return true;
  if (p.ownerId === s.me || p.memberIds.includes(s.me)) return true;
  if (personalGroup(s, p.id) !== "none") return true;
  const today = now.toISOString().slice(0, 10);
  return s.events.some((e) => e.projectId === p.id && e.end.slice(0, 10) >= today && (e.ownerId === s.me || e.attendeeIds.includes(s.me)));
}

/** Projekte der Projektleiste (nicht archiviert, betreffen mich), in der üblichen Reihenfolge */
export function myProjects(s: State, keep: ReadonlySet<ID> = new Set(), now = new Date()): Project[] {
  return visibleProjects(s).filter((p) => concernsMe(s, p, keep, now));
}

/**
 * Hauptablage gewechselt (z. B. erst versehentlich die OneDrive-Wurzel gewählt): automatisch übernommene Projekte
 * der alten Ablage, in denen nie etwas passiert ist, wieder entfernen – sie haben nichts in Microsoft 365, der Ordner
 * selbst bleibt unberührt. `here`: liegt das Projekt in der gerade gelesenen Ablage?
 */
export function dropAsleepElsewhere(s: State, here: (p: Project) => boolean): number {
  const drop = new Set(s.projects.filter((p) => folderOnlyAsleep(s, p) && !here(p)).map((p) => p.id));
  if (!drop.size) return 0;
  const roots = new Set(s.fileRoots.filter((r) => r.projectId && drop.has(r.projectId)).map((r) => r.id));
  s.projects = s.projects.filter((p) => !drop.has(p.id));
  s.fileRoots = s.fileRoots.filter((r) => !roots.has(r.id));
  s.files = s.files.filter((f) => !roots.has(f.rootId));
  return drop.size;
}

// ---------------------------------------------------------------- Beliebiger Ordner → Projekt

/** Kann dieser Ordner zum Projekt werden? (Ordner der Unternehmens- oder eigenen Ablage mit bekanntem Ort) */
export function folderProjectProblem(s: State, nodeId: ID): string | null {
  const node = nodeById(s, nodeId);
  if (!node || node.kind !== "folder" || node.trashedAt) return tr("tasks.notFound");
  const root = rootById(s, node.rootId);
  if (!root || root.kind === "project") return tr("folderProjects.alreadyInProject");
  if (!root.storage) return tr("folderProjects.noLocation");
  return null;
}

/** Ort eines Ordners in Microsoft 365 (Wurzel + Pfad) */
export function storageOfNode(s: State, node: FileNode): StorageLocation | null {
  const root = rootById(s, node.rootId);
  if (!root?.storage) return null;
  return [...ancestorsOf(s, node), node].reduce((loc, n) => childStorage(loc, n.name), root.storage);
}

/** Ordnerstruktur unterhalb eines Ordners (für den Vorlagenvorschlag) */
export function subfoldersOf(s: State, nodeId: ID): TemplateFolder[] {
  const build = (parentId: ID): TemplateFolder[] =>
    s.files.filter((f) => f.parentId === parentId && f.kind === "folder" && !f.trashedAt).map((f) => ({ name: f.name, children: build(f.id) }));
  return build(nodeId);
}

/**
 * Projektwurzel aus einem vorhandenen Ordner: die Wurzel zeigt auf den Ort des Ordners, sein Inhalt wandert in die
 * Projektablage (gleiche Dateien, nur anders eingehängt). Der Ordner selbst ist jetzt die Wurzel – im Microsoft-365-
 * Abgleich trägt die Wurzel seine Graph-ID, damit er nicht als „gelöscht“ gilt.
 */
export function adoptFolder(s: State, projectId: ID, nodeId: ID): ID | null {
  const node = nodeById(s, nodeId);
  const storage = node && storageOfNode(s, node);
  if (!node || !storage) return null;
  const p = s.projects.find((x) => x.id === projectId);
  const rootId = projectRootId(projectId);
  if (!s.fileRoots.some((r) => r.id === rootId)) s.fileRoots.push({ id: rootId, kind: "project", projectId, label: p?.name ?? node.name });
  setRootStorage(s, rootId, storage);
  const root = s.fileRoots.find((r) => r.id === rootId)!;
  if (node.graph) root.graph = { ...node.graph };
  const ids = new Set(descendantsOf(s, node.id).map((n) => n.id));
  for (const f of s.files) {
    if (!ids.has(f.id)) continue;
    f.rootId = rootId;
    if (f.parentId === node.id) f.parentId = null;
  }
  s.files = s.files.filter((f) => f.id !== node.id);
  return rootId;
}

// ---------------------------------------------------------------- Weitere Ordner eines Projekts

export function linkedRoots(s: State, projectId: ID): FileRoot[] {
  return s.fileRoots.filter((r) => r.linked && r.projectId === projectId).sort((a, b) => a.linked!.order - b.linked!.order);
}

export interface LinkFolderInput {
  label: string;
  /** Ordner in SharePoint/OneDrive (mobil und Web direkt erreichbar) */
  storage?: StorageLocation;
  /** Netzlaufwerk oder lokaler Ordner (Anzeige, z. B. \\nas\cad\projekt) */
  location?: string;
  /** Desktop: gewählter Ordner auf diesem Gerät (Index, Überwachung) */
  device?: { id: ID; path: string };
}

/** Weiteren Ordner verknüpfen; gleicher Ort zweimal → vorhandene Wurzel */
export function linkFolder(s: State, projectId: ID, input: LinkFolderInput): ID {
  const same = linkedRoots(s, projectId).find(
    (r) => (input.storage && r.storage && r.storage.url === input.storage.url && r.storage.path === input.storage.path) || (!input.storage && (input.device?.path ?? input.location ?? "").toLowerCase() === (r.location ?? "").toLowerCase()),
  );
  if (same) return same.id;
  const id = uid(`root:${projectId}:link`);
  const order = Math.max(-1, ...linkedRoots(s, projectId).map((r) => r.linked!.order)) + 1;
  s.fileRoots.push({
    id,
    kind: "project",
    projectId,
    label: input.label.trim() || tr("common.folder"),
    location: input.location ?? input.device?.path,
    ...(input.device ? { localPaths: { [input.device.id]: input.device.path } } : {}),
    linked: { order },
  });
  if (input.storage) setRootStorage(s, id, input.storage);
  return id;
}

/** Verknüpfung lösen (der Ordner selbst bleibt unangetastet) */
export function unlinkFolder(s: State, rootId: ID) {
  const r = s.fileRoots.find((x) => x.id === rootId);
  if (!r?.linked) return;
  s.fileRoots = s.fileRoots.filter((x) => x.id !== rootId);
  s.files = s.files.filter((f) => f.rootId !== rootId);
}

export function renameLinked(s: State, rootId: ID, label: string) {
  const r = s.fileRoots.find((x) => x.id === rootId);
  if (r?.linked && label.trim()) r.label = label.trim();
}

/** Reihenfolge (−1 nach oben, +1 nach unten) */
export function moveLinked(s: State, rootId: ID, dir: -1 | 1) {
  const r = s.fileRoots.find((x) => x.id === rootId);
  if (!r?.linked || !r.projectId) return;
  const list = linkedRoots(s, r.projectId);
  const i = list.findIndex((x) => x.id === rootId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i]!.linked!.order, list[j]!.linked!.order] = [list[j]!.linked!.order, list[i]!.linked!.order];
}

/** Anzeige des Orts einer verknüpften Wurzel */
export const linkedLocation = (r: FileRoot) => (r.storage ? storageLabel(r.storage) : r.location ?? "");

/**
 * Beispieldaten wie im echten Betrieb (seit 0.1.11): vorhandene Ordner der Hauptablage sind von selbst (schlafende)
 * Ordner-Projekte, es gibt keinen Kasten „N Ordner ohne Projekt“. Nur bewusst als „Kein Projekt“ markierte bleiben
 * Vorschläge. Aufruf beim Laden der Beispieldaten in der App (store/variant.ts) – seed() bleibt Testgrundlage.
 */
export function adoptCandidatesAsInRealUse(s: State): State {
  const base = s.setup?.projectsStorage;
  if (!base || !s.folderCandidates?.length) return s;
  for (const c of s.folderCandidates) if (!c.ignored) adoptMainFolder(s, base, { projectId: `p-${c.id}`, name: c.name, modifiedAt: c.modifiedAt });
  s.folderCandidates = s.folderCandidates.filter((c) => c.ignored);
  return s;
}
