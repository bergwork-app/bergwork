// Ort der Hauptablage aus dem Fundort der Einrichtung (Wahrheitsquellen-Plan Schritt 11, Karte #8).
//
// Die Hauptablage stand zweimal: als Ort, an dem `.bergwork/einrichtung.json` liegt (Wegweiser, Anker), und als Feld
// `setup.projectsStorage` **in** der Datei. Verschiebt jemand den Ordner im Explorer bzw. in SharePoint, bleibt die
// Item-ID, Pfad und Brotkrumen im Feld zeigen aber auf den alten Ort – bis jemand die Einrichtung neu schreibt.
// Jetzt gilt, wo die Datei gefunden wurde: Drive- und Item-ID des Ordners über `.bergwork`, Pfad aus dessen
// `parentReference.path`. `setup.projectsStorage` ist nur noch Zwischenspeicher (für ältere App-Stände und den Start).
//
// Vorsicht beim Ablagewechsel (graph/exec.ts `forwardSetup`, fix/projects-projekte-nach-ablagewechsel): wartet eine
// eigene Änderung an der Einrichtung, gilt der eigene neue Ort (map.ts übernimmt dann nichts); zum Einlesen der
// Projekte nimmt pull.ts den Fundort nur, wenn der gemerkte Ort keine IDs hat oder dieselben.

import type { StorageLocation } from "../domain/types";

/** Fundort der Einrichtung: Ordner, in dem `.bergwork/einrichtung.json` liegt */
export interface SetupHome {
  driveId: string;
  itemId: string;
  /** Pfad in der Bibliothek, „/“-getrennt, leer = Bibliothekswurzel */
  path: string;
  /** Web-Adresse der Bibliothek (aus der Adresse der Datei), falls ableitbar */
  libraryUrl?: string;
}

const segs = (p: string) => p.split("/").filter(Boolean);

function decode(x: string): string {
  try {
    return decodeURIComponent(x);
  } catch {
    return x;
  }
}

/**
 * Fundort aus Anker (`<driveId>/<itemId>`) und gelesener Datei (`parentReference.path` = `/drives/…/root:/…/.bergwork`).
 * null für ältere Lagen (eigener App-Ordner, Team-Ablage) und wenn der Pfad nicht zum Muster passt.
 */
export function setupHomeOf(anchor: string | undefined, item: { webUrl?: string; parentReference?: { path?: string; driveId?: string } } | undefined): SetupHome | null {
  if (!anchor || !/^[^/:]+\/[^/:]+$/.test(anchor) || !item) return null;
  const [driveId, itemId] = anchor.split("/") as [string, string];
  // `/drives/<id>/root:/…` (Abruf über die Drive-ID) bzw. `/drive/root:/…`
  const m = /^\/drive(?:s\/[^/]+)?\/root:(.*)\/\.bergwork$/i.exec(item.parentReference?.path ?? "");
  if (!m) return null;
  const path = segs(decode(m[1]!)).join("/");
  const home: SetupHome = { driveId, itemId, path };
  // Bibliotheks-Adresse: Adresse der Datei ohne „/<Pfad>/.bergwork/einrichtung.json“
  const web = item.webUrl ? decode(item.webUrl) : "";
  const tail = `/${[...segs(path), ".bergwork"].join("/")}/`;
  const at = web.toLowerCase().lastIndexOf(tail.toLowerCase());
  if (at > 0) home.libraryUrl = web.slice(0, at);
  return home;
}

const norm = (p: string | undefined) => segs(decode(p ?? "")).join("/").toLowerCase();

/** Stimmt der gemerkte Ort schon mit dem Fundort überein? */
export function sameHome(storage: StorageLocation, home: SetupHome): boolean {
  return storage.driveId === home.driveId && storage.itemId === home.itemId && norm(storage.path) === norm(home.path);
}

/**
 * Gemerkte Hauptablage auf den Fundort bringen – nur derselbe Ordner: gleiche IDs → aktueller Pfad und Brotkrumen
 * (verschoben/umbenannt); ohne IDs, aber gleicher Pfad → IDs nachtragen. Ein anderer Ordner (Ablagewechsel, Kopie der
 * Einrichtung) wird nie still übernommen – dort entscheidet der Inhalt der Datei bzw. die eigene Wahl. null = nichts zu
 * ändern bzw. nicht anwendbar (Netzlaufwerk liest das Gerät selbst).
 */
export function storageAtHome(storage: StorageLocation, home: SetupHome): StorageLocation | null {
  if (storage.kind === "network" || sameHome(storage, home)) return null;
  const hasIds = !!(storage.driveId && storage.itemId);
  if (hasIds && (storage.driveId !== home.driveId || storage.itemId !== home.itemId)) return null;
  if (!hasIds && norm(storage.path) !== norm(home.path)) return null;
  const next: StorageLocation = { ...storage, driveId: home.driveId, itemId: home.itemId, path: home.path };
  if (storage.crumbs?.length) next.crumbs = [...storage.crumbs.slice(0, 2), ...segs(home.path)];
  return next;
}

/** Zum Einlesen der Projekte: derselbe Ordner mit aktuellem Pfad (nie ein anderer, nie mitten im Ablagewechsel) */
export function readingStorage(storage: StorageLocation | undefined, home: SetupHome | null): StorageLocation | undefined {
  if (!storage || !home) return storage;
  return storageAtHome(storage, home) ?? storage;
}
