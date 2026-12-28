// Downloads als offene Punkte – Ändern und Menü-Helfer (nur nachgeladene Ansichten: Dateien, Einstellungen,
// Ordnererkennung). Zählen: domain/downloads.ts.

import type { FileNode, ID, ISO, PersonalSetup, State } from "./types";
import { rawItems } from "./draft";
import { nodeById, rootById, transferNodes, type Resolution, type Target } from "./files";
import { doneKey, downloadsRoot, openDownloads, type DownloadsCount } from "./downloads";
import { ensurePersonalSetup } from "./personal-setup";

/** Ist dieser Knoten ein offener Download? (Markierung in der Liste) */
export function isOpenDownload(s: State, f: FileNode): boolean {
  const root = downloadsRoot(s);
  return !!root && f.rootId === root.id && f.parentId === null && openDownloads(s).some((x) => x.id === f.id);
}

/** Liegt der Knoten direkt im Downloads-Ordner? (Menü „Erledigt“) */
export function inDownloadsTop(s: State, f: Pick<FileNode, "rootId" | "parentId">): boolean {
  const root = downloadsRoot(s);
  return !!root && f.rootId === root.id && f.parentId === null;
}

/** Eigene persönliche Einrichtung (angelegt, falls sie fehlt – mit den Standardwerten, `ensurePersonalSetup`) */
const ownSetup = (s: State): PersonalSetup => ensurePersonalSetup(s);

/** Ohne bekannten Beginn mit berg:work zählt „seit Einrichtung“ ab dem ersten Erkennen bzw. Einschalten */
function ensureFrom(own: PersonalSetup, now: Date): NonNullable<PersonalSetup["downloads"]> {
  const next = { ...(own.downloads ?? {}) };
  if (!own.since && !own.completedAt && !next.from) next.from = now.toISOString();
  return next;
}

/** „Erledigt“ ohne Verschieben (bzw. zurücknehmen). Merker verschwundener Dateien werden dabei aufgeräumt. */
export function setDownloadsDone(s: State, nodes: Pick<FileNode, "name">[], done: boolean, now = new Date()) {
  const root = downloadsRoot(s);
  if (!root) return;
  const own = ownSetup(s);
  const present = new Set(rawItems(s.files).filter((f) => f.rootId === root.id && f.parentId === null && !f.trashedAt).map((f) => doneKey(f.name)));
  const map: Record<string, ISO> = {};
  for (const [k, v] of Object.entries(own.downloads?.done ?? {})) if (present.has(k)) map[k] = v;
  for (const n of nodes) {
    if (done) map[doneKey(n.name)] = now.toISOString();
    else delete map[doneKey(n.name)];
  }
  const next: NonNullable<PersonalSetup["downloads"]> = { ...(own.downloads ?? {}), done: map };
  if (!Object.keys(map).length) delete next.done;
  own.downloads = next;
}

/**
 * Kopieren bzw. Verschieben (domain/files `transferNodes`); aus Downloads in ein Projekt kopiert gilt als einsortiert
 * und zählt nicht mehr als offen – wie verschoben (Rückmeldung 23.11.: zwischen Fenstern wird kopiert).
 */
export function transferSorting(s: State, ids: ID[], target: Target, mode: "move" | "copy", resolution?: Resolution): ID[] {
  const sorted = mode === "copy" && rootById(s, target.rootId)?.kind === "project" ? ids.map((id) => nodeById(s, id)).filter((n): n is FileNode => !!n && inDownloadsTop(s, n)) : [];
  const result = transferNodes(s, ids, target, mode, resolution);
  if (sorted.length) setDownloadsDone(s, sorted, true);
  return result;
}

/** Zeitraum ändern (seit Einrichtung / alle / aus) */
export function setDownloadsCountMode(s: State, mode: DownloadsCount, now = new Date()) {
  const own = ownSetup(s);
  const next = ensureFrom(own, now);
  if (mode === "since") delete next.count;
  else next.count = mode;
  own.downloads = next;
}

/**
 * Downloads-Ordner dieses Geräts setzen (erkannt aus der Systemabfrage oder selbst gewählt). Vorhandene Wurzel zieht
 * um (der Abgleich liest den neuen Ort ein), sonst wird sie unter „Meine Dateien“ angelegt.
 */
export function setDownloadsFolder(s: State, input: { path: string; deviceId: ID; label: string; auto: boolean }, now = new Date()): ID {
  const own = ownSetup(s);
  own.downloads = ensureFrom(own, now);
  const root = downloadsRoot(s);
  if (root) {
    // derselbe Ordner noch einmal gewählt: nichts umziehen (sonst gingen alle gezeigten Downloads in den Papierkorb)
    const norm = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
    const before = root.localPaths?.[input.deviceId];
    if (before && norm(before) === norm(input.path)) {
      if (input.auto) root.extra!.auto = true;
      else delete root.extra!.auto;
      return root.id;
    }
    root.location = input.path;
    root.localPaths = { ...(root.localPaths ?? {}), [input.deviceId]: input.path };
    if (input.auto) root.extra!.auto = true;
    else delete root.extra!.auto;
    // Knoten des alten Orts: der Abgleich liest den neuen ein
    s.files = s.files.filter((f) => f.rootId !== root.id);
    return root.id;
  }
  const id = `root:local:downloads:${s.me}`;
  const order = Math.max(-1, ...s.fileRoots.filter((r) => r.extra && r.ownerId === s.me).map((r) => r.extra!.order)) + 1;
  s.fileRoots.push({
    id,
    kind: "personal",
    ownerId: s.me,
    label: input.label,
    location: input.path,
    localPaths: { [input.deviceId]: input.path },
    extra: { order, preset: "downloads", ...(input.auto ? { auto: true as const } : {}) },
  });
  return id;
}
