// Schutz beim Rückgängigmachen eines automatischen Ablegens (#407): Strg Z nach dem Zuordnen nimmt Zuordnen und Ablegen
// der Anhänge in einem Schritt zurück (store.ts `mutateSplit` `folgtAuf`). Dabei wird nie gelöscht, was der Nutzer
// inzwischen hat: eine abgelegte Datei, die seitdem bearbeitet wurde, und ein abgelegter Ordner, in dem inzwischen
// anderes liegt. Was vorher schon da war, legt das Ablegen nicht an – seine Gegenänderung entfernt es also nie.
//
// „Bearbeitet“ erkennt an, was der Abgleich nicht selbst schreibt: Beim Hochladen setzt er nur `graph` (id, ETag), das
// Einlesen aus Microsoft 365 überschreibt `modifiedAt` mit der Serverzeit (graph/map.ts), das Schreiben auf die Platte
// setzt deren Zeitstempel auf `modifiedAt` (filesync.ts `writeNew`). Was hier geschützt bleibt, steht nach dem
// Rückgängigmachen weiter im Projekt.

import type { Patch } from "../store/patches";
import type { FileNode, ID, State } from "./types";
import { relativePath } from "./files";

/** Toleranz für `modifiedAt` auf der Platte (Dateisysteme runden auf bis zu 2 s) */
const UHR_TOLERANZ_MS = 2_000;
/** Microsoft 365 setzt nach dem Hochladen teils noch Eigenschaften (neue Fassung ohne Bearbeitung) */
const SERVER_NACHLAUF_MS = 60_000;

/**
 * Seit dem Ablegen von jemandem bearbeitet? (im Zweifel ja: dann bleibt die Datei)
 *
 * Die Größe zählt nicht: Outlook meldet für Anhänge eine ungefähre Größe, nach dem Schreiben steht die echte da.
 * Auf der Platte zählt `modifiedAt` (das Einlesen übernimmt die Zeit der Datei nur, wenn sie sich gegenüber dem
 * eigenen Schreiben geändert hat, localfs.ts), in Microsoft 365 der Abstand der Serverzeiten und wer zuletzt geändert hat.
 */
export function bearbeitetSeit(damals: FileNode, jetzt: FileNode): boolean {
  if (jetzt.kind !== "file") return false;
  // umbenannt oder verschoben (auch ein vom Schreiben vergebener Ersatzname zählt: lieber bleibt die Datei)
  if (jetzt.name !== damals.name || jetzt.parentId !== damals.parentId) return true;
  if (jetzt.modifiedBy && damals.modifiedBy && jetzt.modifiedBy !== damals.modifiedBy) return true;
  const zeit = (x: string) => Date.parse(x);
  if (jetzt.graph && jetzt.createdAt !== damals.createdAt) {
    // eingelesen: Anlegen und letzte Änderung sind Serverzeiten
    const angelegt = zeit(jetzt.createdAt);
    const geaendert = zeit(jetzt.modifiedAt);
    return !Number.isFinite(angelegt) || !Number.isFinite(geaendert) || geaendert - angelegt > SERVER_NACHLAUF_MS;
  }
  const a = zeit(damals.modifiedAt);
  const b = zeit(jetzt.modifiedAt);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return damals.modifiedAt !== jetzt.modifiedAt;
  return Math.abs(a - b) > UHR_TOLERANZ_MS;
}

/** Eingefügte Dateiknoten eines Schritts (aus seinen Vorwärts-Patches) */
export function angelegteKnoten(vorwaerts: readonly Patch[]): FileNode[] {
  return vorwaerts.flatMap((p) => (p.op === "ins" && p.path.length === 1 && p.path[0] === "files" ? [p.value as unknown as FileNode] : []));
}

/**
 * Schutz für den Rückgängig-Schritt eines Ablegens: entfernt aus den Gegen-Patches das Entfernen von Knoten, die nicht
 * mehr gefahrlos weg dürfen – bearbeitete Dateien und Ordner, in denen etwas bleibt (Fremdes, auch im Papierkorb, oder
 * eine bearbeitete Datei), samt der Ordner darüber. `angelegt` wird erst beim Rückgängigmachen gelesen: Läufe, die an
 * denselben Schritt anhängen, ergänzen es.
 */
export function ablageSchutz(angelegt: readonly FileNode[]): (s: State, patches: Patch[]) => Patch[] {
  return (s, patches) => {
    const weg = new Set<ID>();
    for (const p of patches) if (p.op === "rem" && p.path.length === 1 && p.path[0] === "files") weg.add(p.id);
    if (!weg.size) return patches;
    const jetzt = new Map(s.files.map((f) => [f.id, f]));
    const bleibt = new Set<ID>();
    for (const f of angelegt) {
      const x = jetzt.get(f.id);
      if (x && weg.has(x.id) && bearbeitetSeit(f, x)) bleibt.add(x.id);
    }
    // was bleibt (nicht entfernt oder geschützt), behält seine Ordner
    for (const x of s.files) {
      if (weg.has(x.id) && !bleibt.has(x.id)) continue;
      let p = x.parentId;
      while (p && weg.has(p) && !bleibt.has(p)) {
        bleibt.add(p);
        p = jetzt.get(p)?.parentId ?? null;
      }
    }
    if (!bleibt.size) return patches;
    return patches.filter((p) => !(p.op === "rem" && p.path.length === 1 && p.path[0] === "files" && bleibt.has(p.id)));
  };
}

// ---------------------------------------------------------------- Beleg für den Abgleich
//
// Was ein Rückgängigmachen mit Schutz entfernt hat, darf der Abgleich auch dort nachträglich löschen, wo es erst danach
// ankommt: online, wenn das Hochladen beim Strg Z noch lief (graph/exec-dateien.ts `inzwischenWeg`), und auf der Platte
// nur, wenn die Datei dort noch so ist wie beim Strg Z (filesync.ts). Ohne diesen Beleg löscht er nichts nach – ein
// Eintrag verschwindet auch anders aus dem Zustand (Ort aus berg:work genommen, Einlesen der Platte, anderer Zustand).
// Nur im Speicher: nach einem Neustart bleibt die Datei, das ist gewollt.

export interface AblageBeleg {
  /** wann entfernt (ms) */
  at: number;
  rootId: ID;
  kind: FileNode["kind"];
  /** Größe und Änderungszeit der eigenen Datei auf der Platte beim Strg Z (aus dem Inhalts-Schlüssel `local:…`) */
  platte?: { size: number; mtimeMs: number };
  /** Pfad in der Ablage beim Strg Z (Trenner `\\`) */
  rel: string;
}

const belege = new Map<ID, AblageBeleg>();
const BELEGE_MAX = 2_000;

/** `local:<id>@<size>-<mtime>` (platform/localfs.ts `localKey`) → Größe und Änderungszeit */
function platteAus(f: FileNode): AblageBeleg["platte"] {
  const key = f.content?.type === "blob" ? f.content.key : "";
  const m = /^local:.*@(\d+)-(\d+)$/.exec(key);
  return m ? { size: Number(m[1]), mtimeMs: Number(m[2]) } : undefined;
}

/** Beim Rückgängigmachen mit Schutz (store.ts): diese Knoten von `s` werden jetzt durch `patches` entfernt */
export function ablageBelegen(s: State, patches: readonly Patch[], at = Date.now()): void {
  const ids = new Set<ID>();
  for (const p of patches) if (p.op === "rem" && p.path.length === 1 && p.path[0] === "files") ids.add(p.id);
  if (!ids.size) return;
  for (const f of s.files) {
    if (!ids.has(f.id)) continue;
    const platte = platteAus(f);
    belege.delete(f.id);
    belege.set(f.id, { at, rootId: f.rootId, kind: f.kind, rel: relativePath(s, f), ...(platte ? { platte } : {}) });
  }
  while (belege.size > BELEGE_MAX) belege.delete(belege.keys().next().value!);
}

/** Wieder im Zustand (Strg Y, Strg Z eines „Lauf rückgängig“): der Beleg gilt nicht mehr */
export function ablageWiederDa(patches: readonly Patch[]): void {
  if (!belege.size) return;
  for (const p of patches) if (p.op === "ins" && p.path.length === 1 && p.path[0] === "files") belege.delete(p.value.id);
}

/** Beleg, dass das Rückgängigmachen eines Ablegens diesen Knoten entfernt hat (seit `seit`, ms) */
export function ablageEntfernt(id: ID, seit = 0): AblageBeleg | undefined {
  const b = belege.get(id);
  return b && b.at >= seit ? b : undefined;
}

/** Tests bzw. neuer Zustand */
export function ablageBelegeLeeren(): void {
  belege.clear();
}
