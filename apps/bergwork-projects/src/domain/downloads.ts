// Downloads als offene Punkte (Rückmeldung 21.11.2026: Dateien im Download-Ordner als offene Punkte mit Zahl zeigen,
// damit sie einsortiert werden).
//
// - Ort: die Wurzel „Downloads“ unter „Meine Dateien“ (domain/files-roots.ts, Vorlage `downloads`). Am Desktop legt sie
//   features/files/downloads-detect.ts aus der Systemabfrage an (Windows Known Folder, XDG, macOS) – verlegte Ordner
//   kommen mit ihrem echten Ort. Aktuell hält sie der gewöhnliche Dateiabgleich (platform/filesync, Watcher in Rust):
//   die oberste Ebene jeder lokalen Wurzel steht immer im Zustand. Kein eigener Wächter.
// - Gezählt: fertige Dateien und Ordner der obersten Ebene. Nicht: halbe Downloads (.crdownload, .part, .tmp,
//   .download …), versteckte und Systemdateien.
// - Zeitraum wie bei den Mails: Standard „seit Einrichtung von berg:work“ (ältere gelten als erledigt), sonst alle oder
//   aus (persönliche Einstellung, über das Konto synchron).
// - Weg aus der Zahl: verschieben (in ein Projekt), löschen oder „Erledigt“ (Merker je Datei, ohne Verschieben). Wird
//   eine erledigte Datei später durch eine neue gleichen Namens ersetzt, zählt sie wieder.
// Die Zahl fließt in die Zahl am eigenen Namen (domain/intake.ts) und steht an der Downloads-Wurzel im Dateibaum.
// Hier nur, was der Start zum Zählen braucht (Startpfad-Budget); Ändern steht in domain/downloads-edit.ts.

import type { FileNode, FileRoot, ID, PersonalSetup, State } from "./types";
import { memoOn } from "./indexes";
import { rawItems } from "./draft";
import { digestKey, fromDigest } from "./digest";

export type DownloadsCount = NonNullable<NonNullable<PersonalSetup["downloads"]>["count"]>;

/** Zeitraum (Standard: seit Einrichtung) */
export const downloadsCountMode = (s: State, userId: ID = s.me): DownloadsCount => s.personalSetup?.[userId]?.downloads?.count ?? "since";

/** Die Downloads-Wurzel der Person (eine je Gerät/Zustand), sonst undefined */
export function downloadsRoot(s: State, userId: ID = s.me): FileRoot | undefined {
  return s.fileRoots.find((r) => r.extra?.preset === "downloads" && r.ownerId === userId);
}

/**
 * Fertiger, sichtbarer Eintrag? Nicht: unfertige Downloads (Chrome/Edge, Firefox, Safari, Opera, allgemein),
 * versteckte und Punkt-Dateien. desktop.ini, Thumbs.db und Office-Sperrdateien filtert schon der Scan (Rust `is_junk`).
 */
export const isFinishedDownload = (node: Pick<FileNode, "name" | "hidden">): boolean => !node.hidden && !/^[.~]|\.(crdownload|part|partial|tmp|temp|download|opdownload|!ut|aria2)$/i.test(node.name);

/** Zeitpunkt, ab dem gezählt wird (Modus „since“): Beginn mit berg:work, sonst erstes Erkennen des Ordners */
function countFrom(s: State): number | null {
  const ps = s.personalSetup?.[s.me];
  // derselbe Beginn wie bei den Mails (von Hand gesetzt schlägt automatisch, domain/selectors.ts bergworkStartOf)
  const at = ps?.startOverride ?? ps?.since ?? ps?.completedAt ?? ps?.downloads?.from;
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

/** Wann die Datei in den Ordner kam: das Spätere aus Anlage und Änderung (Kopie behält die alte Änderung) */
const arrivedAt = (f: FileNode) => Math.max(Date.parse(f.createdAt) || 0, Date.parse(f.modifiedAt) || 0);

/** Schlüssel des Erledigt-Merkers (Name, ohne Groß-/Kleinschreibung) */
export const doneKey = (name: string) => name.toLowerCase();

/** Als erledigt gemerkt – und seitdem nicht durch eine neue Datei gleichen Namens ersetzt */
export function isDownloadDone(s: State, f: FileNode): boolean {
  const at = s.personalSetup?.[s.me]?.downloads?.done?.[doneKey(f.name)];
  return !!at && arrivedAt(f) <= Date.parse(at);
}

const memoRoot = new WeakMap<object, unknown>();

/** Offene Downloads (oberste Ebene, fertig, im Zeitraum, nicht erledigt) */
export function openDownloads(s: State): FileNode[] {
  const root = downloadsRoot(s);
  if (!root || downloadsCountMode(s) === "off") return [];
  const make = () => {
    const from = downloadsCountMode(s) === "since" ? countFrom(s) : null;
    const out: FileNode[] = [];
    for (const f of rawItems(s.files)) {
      if (f.rootId !== root.id || f.parentId !== null || f.trashedAt || !isFinishedDownload(f)) continue;
      if (from !== null && arrivedAt(f) < from) continue;
      if (isDownloadDone(s, f)) continue;
      out.push(f);
    }
    return out;
  };
  return memoOn(memoRoot, [s.files, s.fileRoots, s.personalSetup], `dl|${s.me}`, make) ?? make();
}

/** Zahl der offenen Downloads (Start: aus dem Auszug, solange die Dateiliste noch nicht geparst ist) */
export function openDownloadsCount(s: State): number {
  if (!downloadsRoot(s) || downloadsCountMode(s) === "off") return 0;
  const early = fromDigest<number>(s, digestKey.downloads(s.me), "files");
  return early ?? openDownloads(s).length;
}
