// „Projekt löschen…“ (#135, Rückmeldung 23.11.2026: Projekte löschen können; was gilt, wenn der Ordner im Explorer
// gelöscht wird). Der Dialog nennt die Teile des Projekts; jeder lässt sich abwählen. Standard
// ist der sichere Weg: Wiederherstellbares in den Papierkorb (Ordner samt berg:work-Daten → Papierkorb der Bibliothek
// bzw. des Systems; Outlook-Ordner → „Gelöschte Elemente“), Endgültiges (Planner-Plan, Ordner ohne Papierkorb) nur
// angekreuzt. Den Teams-Kanal löscht berg:work nur mit der Berechtigung `Channel.Delete.All` (optionale Stufe der
// IT-Freigabe): dann wählbar, nie vorangekreuzt, mit zweiter Rückfrage; sonst Link und „Berechtigung anfragen“. Den
// OneNote-Abschnitt kann Microsoft 365 von außen nicht löschen: nur Link.
//
// Ohne Ordner bleibt das Projekt für alle anderen ein Projekt (jeder Ordner der Hauptablage ist eins); für mich wird
// es wie „Nicht mehr als Projekt führen“ gelöst. Plan nur zusammen mit dem Ordner: seine ID steht in projekt.json
// darin, sonst zeigte das Projekt der Kollegen auf einen gelöschten Plan.
//
// Kollegen sehen, dass und von wem: Eintrag in `.bergwork/geloescht.json` der Hauptablage (neue Datei, `format`/
// `minApp`, je Eintrag zusammengeführt, graph/project-delete.ts). Ihr Gerät archiviert das Projekt wie bei einem im
// Explorer gelöschten Ordner (folder-projects.ts `folderVanished`; kommt der Ordner aus dem Papierkorb zurück, ist es
// wieder da) und nennt im Hinweis, wer gelöscht hat. Automationen und Schnittstelle löschen nie Projekte.

import type { FileRoot, ID, MailFolder, Project, ProjectDeletion, State } from "./types";
import { DELETIONS_FORMAT, folderKeys } from "./release-project";
// Teamdatei lesen, Hinweis, zweites Gerät: release-project.ts (liegt im Startpfad-Chunk des Abgleichs)
export { DELETIONS_FORMAT, deletionHints, deletionOf, dismissDeletions, dropOwnDeleted, parseDeletions, type DeletionHint } from "./release-project";
import { projectRootId } from "./files";

export type DeletePartKey = "folder" | "data" | "plan" | "outlook" | "channel" | "notes";

export interface DeletePart {
  key: DeletePartKey;
  /** Ankreuzbar (sonst nur genannt) */
  can: boolean;
  /** Voreinstellung: nur Wiederherstellbares, nie Daten von Kollegen still */
  on: boolean;
  /** Wiederherstellbar (Papierkorb, „Gelöschte Elemente“) */
  restorable: boolean;
  /** Teil hängt an einem anderen (berg:work-Daten am Ordner, Plan am Ordner) */
  needs?: DeletePartKey;
  /** Zahl der Einträge (Dateien, Aufgaben, Mails, Nachrichten) */
  count?: number;
  /** davon von Kollegen */
  others?: number;
  /** Link zum Löschen in Microsoft 365 selbst (Kanal, Notizbuch) */
  link?: string;
  /** Endgültig bzw. trifft das ganze Team: nur nach zweiter Rückfrage („Endgültig löschen?“) */
  confirm?: boolean;
  /** Kanal: berg:work darf ihn nicht löschen (Berechtigung fehlt) */
  noRight?: boolean;
  /** Outlook-Ordner: IDs */
  ids?: ID[];
}

/** Was über den Ordner bekannt ist (Dialog liest es nach: Rust `files_folder_stats`, Graph `size`) */
export interface FolderInfo {
  /** Ort hat einen Papierkorb (Microsoft 365 immer; Netzlaufwerk und USB-Stick nicht) */
  bin: boolean;
  files?: number;
  bytes?: number;
  /** mehr Dateien als gezählt */
  capped?: boolean;
}

/** Wo liegt der Projektordner? Microsoft 365 (Ordner-ID), Platte (Netzlaufwerk/lokal) oder unbekannt */
export type FolderPlace = { kind: "graph"; driveId: string; folderId: string } | { kind: "disk"; path: string } | { kind: "none" };

const rootOf = (s: State, p: Project): FileRoot | undefined => s.fileRoots.find((r) => r.id === projectRootId(p.id));

/** Lokaler Pfad eines Netzlaufwerk-/lokalen Ablageorts (wie storage-pick.ts `localPathOfStorage`) */
const diskPath = (url: string, path: string) => [url.replace(/[\\/]+$/, ""), ...path.split("/").filter(Boolean)].join(url.includes("\\") ? "\\" : "/");

export function folderPlace(s: State, p: Project): FolderPlace {
  const x = p.graph?.extra;
  const root = rootOf(s, p);
  if (x?.folderId && x.driveId) return { kind: "graph", driveId: x.driveId, folderId: x.folderId };
  if (root?.graph?.id && root.graph.extra?.driveId) return { kind: "graph", driveId: root.graph.extra.driveId, folderId: root.graph.id };
  if (root?.storage?.kind === "network" && root.storage.url) return { kind: "disk", path: diskPath(root.storage.url, root.storage.path) };
  return { kind: "none" };
}

/** Berechtigung, mit der berg:work Teams-Kanäle löschen darf (optionale Stufe der IT-Freigabe) */
export const CHANNEL_DELETE_SCOPE = "Channel.Delete.All";

/** Erteilte Berechtigungen → darf Kanäle löschen? */
export const mayDeleteChannels = (scopes: readonly string[] | undefined) => !!scopes?.some((x) => x.toLowerCase() === CHANNEL_DELETE_SCOPE.toLowerCase());

/** Teams-Kanal des Projekts (in Microsoft 365 angelegt) */
export function projectChannel(s: State, p: Project) {
  return s.channels.find((c) => c.kind === "channel" && (c.projectId === p.id || c.id === p.teamsChannelId) && !!c.graph);
}

/** Outlook-Projektordner dieses Projekts, die berg:work löschen kann (in Microsoft 365 angelegt) */
export function projectMailFolders(s: State, p: Project): MailFolder[] {
  return s.mailFolders.filter((f) => !!f.graph && (f.projectId === p.id || p.outlookFolderIds.includes(f.id)));
}

/**
 * Teile des Projekts für den Dialog, mit sicherer Voreinstellung. `folder`: was über den Ordner bekannt ist (null =
 * noch nicht gelesen → wie ohne Papierkorb, also nicht angekreuzt). `channelDelete`: Berechtigung zum Löschen von
 * Kanälen erteilt (`mayDeleteChannels`); ohne sie ändert sich nichts gegenüber vorher.
 */
export function deleteParts(s: State, p: Project, folder: FolderInfo | null, opts: { channelDelete?: boolean } = {}): DeletePart[] {
  const place = folderPlace(s, p);
  const bin = !!folder?.bin;
  // Beispieldaten (ohne Microsoft 365): Ordner nur simuliert, aber wählbar wie im echten Betrieb
  const known = place.kind !== "none" || !s.graph;
  const out: DeletePart[] = [];
  out.push({ key: "folder", can: known, on: known && bin, restorable: bin, count: folder?.files });
  out.push({ key: "data", can: false, on: known && bin, restorable: bin, needs: "folder" });
  const planId = p.graph?.extra?.planId;
  if (planId && place.kind === "graph") {
    const tasks = s.tasks.filter((t) => t.projectId === p.id && !t.deleted);
    const others = tasks.filter((t) => (t.createdBy && t.createdBy !== s.me) || t.assigneeIds.some((a) => a !== s.me)).length;
    // Planner hat keinen Papierkorb: nie vorangekreuzt
    out.push({ key: "plan", can: true, on: false, restorable: false, needs: "folder", count: tasks.length, others, confirm: true });
  }
  const folders = projectMailFolders(s, p);
  if (folders.length) {
    const ids = new Set(folders.map((f) => f.id));
    const shared = folders.some((f) => s.mailboxes.find((m) => m.id === f.mailboxId)?.kind === "shared");
    // eigenes Postfach: in „Gelöschte Elemente“ (wiederherstellbar); ein Ordner im geteilten Postfach gehört allen
    out.push({ key: "outlook", can: true, on: !shared, restorable: true, count: s.mails.filter((m) => ids.has(m.folderId)).length, ids: [...ids], ...(shared ? { others: 1 } : {}) });
  }
  const channel = projectChannel(s, p);
  if (channel) {
    const msgs = s.chat.filter((m) => m.channelId === channel.id && !m.deleted);
    // Kanal gehört dem ganzen Team (Nachrichten der Kollegen): nie vorangekreuzt, zweite Rückfrage; nur mit dem Ordner
    // (seine ID steht in projekt.json). Ohne Berechtigung: Link und „Berechtigung anfragen“
    const can = !!opts.channelDelete && place.kind === "graph";
    out.push({ key: "channel", can, on: false, restorable: true, count: msgs.length, others: msgs.filter((m) => m.authorId !== s.me).length, link: channel.graph?.webUrl, ...(can ? { needs: "folder" as const, confirm: true } : { noRight: !opts.channelDelete }) });
  }
  const notebook = p.noteSectionId ? s.sections.find((x) => x.id === p.noteSectionId) : s.notebooks.find((n) => n.projectId === p.id || n.id === p.notebookId);
  if (notebook?.graph) out.push({ key: "notes", can: false, on: false, restorable: true, link: notebook.graph.webUrl });
  return out;
}

/** Gewählte Teile nach Abhängigkeiten bereinigt (ohne Ordner kein Plan, berg:work-Daten folgen dem Ordner) */
export function effectiveChoice(parts: DeletePart[], chosen: ReadonlySet<DeletePartKey>): Set<DeletePartKey> {
  const out = new Set<DeletePartKey>();
  for (const part of parts) {
    if (part.key === "data") continue;
    if (!part.can || !chosen.has(part.key)) continue;
    if (part.needs && !chosen.has(part.needs)) continue;
    out.add(part.key);
  }
  if (out.has("folder")) out.add("data");
  return out;
}

// ---------------------------------------------------------------- Teamdatei `.bergwork/geloescht.json`

/** älteste Fassung, die die Datei schreiben darf (kennt sie) */
export const DELETIONS_MIN_APP = "0.1.22";
/** Einträge so lange halten (Papierkorb der Bibliothek: 93 Tage) */
const KEEP_DAYS = 120;

/** Eintrag für eine Löschung */
export function deletionEntry(s: State, p: Project, parts: ReadonlySet<DeletePartKey>, folder: ProjectDeletion["folder"], now = new Date()): ProjectDeletion {
  const me = s.people.find((x) => x.id === s.me);
  return {
    id: p.id,
    name: p.name,
    ...(p.number ? { number: p.number } : {}),
    by: { id: s.me, name: me?.name ?? "", ...(me?.email ? { email: me.email.toLowerCase() } : {}) },
    at: now.toISOString(),
    keys: folderKeys(s, p),
    folder,
    parts: [...parts].filter((k) => k !== "notes").sort(),
  };
}

/**
 * Eintrag in die gelesene Datei einfügen: unbekannte oberste Schlüssel und Felder bleiben, je Projekt gilt die neuere
 * Löschung, Alte (> 120 Tage) fallen weg. Liefert den neuen Inhalt.
 */
export function mergeDeletion(doc: Record<string, unknown> | null, entry: ProjectDeletion, now = new Date()): Record<string, unknown> {
  const base = doc ?? {};
  const projects = { ...((base.projects as Record<string, unknown> | undefined) ?? {}) };
  const old = projects[entry.id] as Partial<ProjectDeletion> | undefined;
  if (!old || typeof old.at !== "string" || old.at <= entry.at) projects[entry.id] = { ...(old ?? {}), ...entry };
  const limit = now.getTime() - KEEP_DAYS * 86_400_000;
  for (const [k, v] of Object.entries(projects)) {
    const at = Date.parse((v as { at?: string } | null)?.at ?? "");
    if (Number.isFinite(at) && at < limit) delete projects[k];
  }
  return { ...base, format: Math.max(DELETIONS_FORMAT, typeof base.format === "number" ? base.format : 0), minApp: typeof base.minApp === "string" && base.minApp ? base.minApp : DELETIONS_MIN_APP, projects };
}
