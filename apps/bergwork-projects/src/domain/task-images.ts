// Bilder an Aufgaben (#300, Rückmeldung 03.12.2026: Notizen an Aufgaben sollen Bilder aufnehmen). Die Notiz einer
// Aufgabe ist in Planner und To Do reiner Text, ein Bild darin käme nie in Planner oder Teams an. Deshalb wie Planner
// und Teams selbst: Das Bild wird eine Datei im Projektordner (Eingangsordner, derselbe wie beim Ablegen auf eine
// Aufgabe) und hängt als Anhang an der Aufgabe (Planner `references`, To Do `attachments`, graph/task-attachments.ts).
// Ohne Projektablage nimmt eine To-Do-Aufgabe das Bild direkt als To-Do-Anhang. Unter der Notiz stehen alle Bilder
// unter den Anhängen als Vorschaubilder, auch die aus Planner, Teams oder vom Handy.

import type { FileContent, ID, State, Task, TaskAttachment } from "./types";
import { childrenOf, resolveTarget, createFile, type Target } from "./files";
import { ensureDropTarget, projectDropTarget } from "./files-drop";
import { uid } from "./id";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif|heic|heif|tiff?)$/i;

/** Dateiname eines Bilds (nach der Endung, wie Planner-Verweise und To-Do-Anhänge ihn tragen) */
export const isImageName = (name: string) => IMAGE_EXT.test(name.trim());

/** Anhang, der unter der Notiz als Vorschaubild steht: Datei (Ablage, Planner-Verweis, To Do), keine Mail, kein Weblink */
export function isImageAttachment(a: TaskAttachment): boolean {
  if (a.conversationId || !isImageName(a.name)) return false;
  if (a.todo) return a.todo.kind === "file";
  return !!(a.fileId || a.ref || a.blob);
}

export const imageAttachments = (t: Task): TaskAttachment[] => (t.attachments ?? []).filter(isImageAttachment);

const EXT_OF_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/avif": "avif",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/tiff": "tif",
};

/** Typ eines Bilds nach der Endung (To-Do-Anhang ohne Datei der Ablage) */
export function imageMime(name: string): string {
  const ext = IMAGE_EXT.exec(name)?.[1]?.toLowerCase();
  if (!ext) return "application/octet-stream";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "tif" || ext === "tiff") return "image/tiff";
  return `image/${ext}`;
}

/** Endung für ein Bild: aus dem Typ, sonst aus dem Namen, sonst png */
export function imageExt(mime: string | undefined, name: string | undefined): string {
  return EXT_OF_MIME[(mime ?? "").toLowerCase()] ?? IMAGE_EXT.exec(name ?? "")?.[1]?.toLowerCase() ?? "png";
}

/** Bildschirmfoto und Zwischenablage liefern Allerweltsnamen („image.png“) – die bekommen den Namen der Aufgabe */
export const genericImageName = (name: string | undefined) => !name?.trim() || /^(image|bild|unnamed|untitled|unbenannt|clipboard|screenshot|paste(d)?)(\s*\(\d+\))?(-\d+)?\.[a-z0-9]+$/i.test(name.trim());

/** Aufgabentitel als Dateiname (OneDrive/SharePoint verbieten " * : < > ? / \ |, kein Punkt/Leerzeichen am Ende) */
export function fileBase(title: string, fallback: string): string {
  const base = title
    .replace(/["*:<>?/\\|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .replace(/[.\s]+$/, "");
  return base || fallback;
}

/** „Aufgabentitel 1.png“, „… 2.png“: die erste Nummer, die weder im Ordner noch unter den Anhängen der Aufgabe steht */
export function numberedImageName(base: string, ext: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  for (let n = 1; ; n += 1) {
    const name = `${base} ${n}.${ext}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}

/** Eingangsname behalten (aus dem Explorer gezogen), bei Gleichnamigem „ (2)“ wie beim Ablegen */
function keptName(name: string, taken: Set<string>): string {
  const m = /^(.*?)(\.[^.]+)?$/.exec(name.trim())!;
  let candidate = name.trim();
  for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) candidate = `${m[1]} (${n})${m[2] ?? ""}`;
  return candidate;
}

/** Ein Bild, so wie es aus der Zwischenablage bzw. vom Ziehen kommt (Inhalt schon im Gerätespeicher) */
export interface IncomingImage {
  /** Name der Quelle („image.png“ aus der Zwischenablage, „Riss Nordwand.jpg“ aus dem Explorer) */
  name: string;
  mime: string;
  size: number;
  /** SHA-256 der Bytes (hex): dasselbe Bild zweimal eingefügt ergibt keine zweite Datei */
  sha: string;
  content: FileContent;
}

export type PlacedImage =
  /** als Datei im Projektordner abgelegt und angehängt */
  | { kind: "file"; attachmentId: ID; fileId: ID; name: string }
  /** To Do ohne Projektablage: direkt als To-Do-Anhang */
  | { kind: "todo"; attachmentId: ID; name: string }
  /** hängt schon an der Aufgabe (gleiche Bytes) */
  | { kind: "dup"; attachmentId: ID }
  /** Aufgabe weg, oder weder Projektablage noch To Do */
  | { kind: "none" };

/** Liegt die Aufgabe (bzw. ihr Projekt, solange sie noch nicht angelegt ist) in To Do? */
function inTodo(s: State, t: Task): boolean {
  if (t.graph) return !!t.graph.extra?.todoListId;
  return !!s.projects.find((p) => p.id === t.projectId)?.graph?.extra?.todoListId;
}

/**
 * Bild an die Aufgabe (im Entwurf von `mutate`): Datei im Eingangsordner des Projekts (fehlt er, wird er angelegt wie
 * beim Ablegen) plus Anhang, der nach Planner bzw. To Do geht (Operation `task.attachments`). `how`: Zwischenablage
 * bekommt immer den Aufgabennamen, Gezogenes behält einen sprechenden Namen.
 */
export function placeTaskImage(s: State, taskId: ID, img: IncomingImage, how: "paste" | "drop", fallbackBase: string): PlacedImage {
  const t = s.tasks.find((x) => x.id === taskId && !x.deleted);
  if (!t) return { kind: "none" };
  const key = img.content.type === "blob" ? img.content.key : null;
  const sameBlob = (a: TaskAttachment) => !!key && (a.blob === key || (!!a.fileId && s.files.some((f) => f.id === a.fileId && !f.trashedAt && f.content?.type === "blob" && f.content.key === key)));
  const dup = (t.attachments ?? []).find((a) => a.sha === img.sha || sameBlob(a));
  if (dup) return { kind: "dup", attachmentId: dup.id };
  const ext = imageExt(img.mime, img.name);
  const attNames = (t.attachments ?? []).map((a) => a.name);
  const nameIn = (taken: string[]) => {
    const all = new Set([...taken, ...attNames].map((n) => n.toLowerCase()));
    return how === "drop" && !genericImageName(img.name) ? keptName(img.name, all) : numberedImageName(fileBase(t.title, fallbackBase), ext, all);
  };
  const had = projectDropTarget(s, t.projectId)?.parentId ?? null;
  const target: Target | null = ensureDropTarget(s, t.projectId);
  if (target) {
    // Eingangsordner eben erst angelegt: entsteht mit dem Bild in der Bibliothek (Pfad-Upload legt ihn an), nicht auf der Platte
    if (target.parentId && target.parentId !== had) markCloudFirst(s, [target.parentId]);
    const at = resolveTarget(s, target);
    const name = nameIn(childrenOf(s, at.rootId, at.parentId).map((f) => f.name));
    const file = createFile(s, { rootId: target.rootId, parentId: target.parentId, name, content: img.content, size: img.size, mime: img.mime });
    markCloudFirst(s, [file.id]);
    const a: TaskAttachment = { id: uid("ta"), name: file.name, fileId: file.id, sha: img.sha };
    t.attachments = [...(t.attachments ?? []), a];
    return { kind: "file", attachmentId: a.id, fileId: file.id, name: file.name };
  }
  if (inTodo(s, t) && img.content.type === "blob") {
    const a: TaskAttachment = { id: uid("ta"), name: nameIn([]), blob: img.content.key, sha: img.sha };
    t.attachments = [...(t.attachments ?? []), a];
    return { kind: "todo", attachmentId: a.id, name: a.name };
  }
  return { kind: "none" };
}

/**
 * Neue Dateien bzw. Ordner einer Aufgabe zuerst in Microsoft 365 anlegen (#308): direkter Upload über Graph statt
 * Sync-Ordner, damit der Verweis in Planner/To Do sofort steht (`FileNode.cloudFirst`). Nur, was noch nicht oben ist.
 */
export function markCloudFirst(s: State, ids: ID[]): void {
  for (const id of ids) {
    const f = s.files.find((x) => x.id === id);
    if (f && !f.graph && !f.trashedAt && inCloudLibrary(s, f.rootId)) f.cloudFirst = true;
  }
}

/** Ablage ist eine Bibliothek in Microsoft 365 (SharePoint, OneDrive) – nicht Netzlaufwerk, nicht nur auf diesem Gerät */
export function inCloudLibrary(s: State, rootId: ID): boolean {
  const storage = s.fileRoots.find((r) => r.id === rootId)?.storage;
  return !!storage && storage.kind !== "network";
}

/** Schlüssel der eingefügten Bytes im Gerätespeicher (pasteImages.ts): Vorschaubild sofort, auch vor dem Upload */
export const ownImageKey = (sha: string) => `img-${sha.slice(0, 40)}`;
