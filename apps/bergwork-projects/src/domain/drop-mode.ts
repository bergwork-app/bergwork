// Dateien ziehen: kopieren oder verschieben? Im selben Fenster wie der Explorer (und Finder, Total Commander): innerhalb
// derselben Ablage verschieben, in eine andere Ablage bzw. auf ein anderes Laufwerk kopieren. Von Fenster zu Fenster
// immer kopieren (Rückmeldung 23.11.: mit einem eigenen Fenster für den eigenen Bereich Dateien von Fenster zu Fenster
// ziehen, immer als Kopie; Leitstand: nach seinem Wortlaut, auch zwischen zwei
// Projektfenstern derselben Hauptablage). Umschalt erzwingt Verschieben, Strg Kopieren (macOS: Befehl bzw. Wahl).
//
// Ablage = wo die Dateien wirklich liegen: Bibliothek in SharePoint bzw. OneDrive (Projektordner derselben
// Hauptablage teilen sie), Freigabe eines Netzlaufwerks, sonst das Laufwerk des lokalen Ordners (C:, \\server\freigabe,
// /media/…/Stick). Persönliches OneDrive und Unternehmens-SharePoint sind damit verschiedene Ablagen, zwei Projekte
// derselben Hauptablage dieselbe.

import type { FileRoot, ID, State } from "./types";
import { nodeById, rootById, type Target } from "./files";

export type DropMode = "copy" | "move";

/** Gedrückte Tasten beim Ablegen bzw. Überfahren (aus dem Maus- oder Ziehereignis) */
export interface DropKeys {
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

/** Laufwerk eines lokalen Pfads: Laufwerksbuchstabe, UNC-Freigabe bzw. Einhängepunkt (Wechseldatenträger) */
export function volumeOf(path: string): string {
  const p = path.trim();
  const letter = /^([a-zA-Z]):/.exec(p);
  if (letter) return `${letter[1]!.toLowerCase()}:`;
  const unc = /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)/.exec(p);
  if (unc) return `\\\\${unc[1]}\\${unc[2]}`.toLowerCase();
  const mount = /^\/(?:run\/media\/[^/]+\/[^/]+|media\/[^/]+\/[^/]+|mnt\/[^/]+|Volumes\/[^/]+)/.exec(p);
  return mount ? mount[0] : "/";
}

/** Kennung der Ablage einer Wurzel (gleiche Kennung = verschieben) */
export function storageOf(root: FileRoot | undefined, deviceId?: ID | null): string {
  if (!root) return "";
  const st = root.storage;
  if (st) {
    if (st.kind === "network") return `net:${st.site}\\${st.library}`.toLowerCase();
    if (st.url) return `lib:${st.url.replace(/\/+$/, "")}`.toLowerCase();
    if (st.driveId) return `drive:${st.driveId}`.toLowerCase();
    return `lib:${st.site}/${st.library}`.toLowerCase();
  }
  const local = (deviceId && root.localPaths?.[deviceId]) || Object.values(root.localPaths ?? {})[0];
  if (local) return `vol:${volumeOf(local)}`;
  // ohne Ort (Beispieldaten, noch nicht eingerichtet): persönliche Ablage je Person, sonst die des Unternehmens
  return root.kind === "personal" ? `personal:${root.ownerId ?? ""}` : "company";
}

/** Liegen alle gezogenen Elemente in derselben Ablage wie das Ziel? */
export function sameStorage(s: State, ids: ID[], target: Target, deviceId?: ID | null): boolean {
  const to = storageOf(rootById(s, target.rootId), deviceId);
  return ids.every((id) => {
    const node = nodeById(s, id);
    return !node || storageOf(rootById(s, node.rootId), deviceId) === to;
  });
}

/**
 * Ohne Taste: im selben Fenster wie der Explorer, aus einem anderen Fenster immer kopieren (Rückmeldung 23.11.: Dateien
 * beim Ziehen von Fenster zu Fenster immer kopieren, Leitstand: nach seinem Wortlaut, die sichere
 * Variante). Umschalt (macOS Befehl) = verschieben, Strg (macOS Wahl) = kopieren.
 */
export function dropMode(s: State, ids: ID[], target: Target, keys: DropKeys, deviceId?: ID | null, opts: { otherWindow?: boolean } = {}): DropMode {
  const copy = !!(keys.ctrlKey || keys.altKey);
  const move = !!(keys.shiftKey || keys.metaKey);
  if (copy && !move) return "copy";
  if (move && !copy) return "move";
  if (opts.otherWindow) return "copy";
  return sameStorage(s, ids, target, deviceId) ? "move" : "copy";
}
