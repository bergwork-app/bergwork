// „Dieser PC“ (Rückmeldung 23.11.2026: im eigenen Bereich den ganzen PC wie im Explorer sehen; einen USB-Stick anheften
// und am Namen wiedererkennen).
//
// Jedes Laufwerk dieses Rechners ist eine Wurzel mit `drive` (kind "personal", ohne `extra`): Inhalt nur beim Öffnen
// gelesen (Rust: Rolle ohne Ort, src-tauri/src/drives.rs), nie Index, Inhaltssuche oder Texterkennung, außer
// „In Suche aufnehmen“. Wiedererkannt am Datenträger (`volume`), nicht am Buchstaben: kommt der Stick als F: statt E:,
// bleibt es derselbe Eintrag. Nicht angeheftete Laufwerke verschwinden beim Abziehen; angeheftete bleiben mit
// „Nicht eingesteckt“. Angeheftete Ordner auf einem Laufwerk sind Wurzeln unter „Meine Dateien“ (`extra` + `drive.sub`).
//
// Abgleich mit der Laufwerksliste nur über `applyExternal` (platform/drives.ts): Verschwindet eine Wurzel, plant der
// Dateiabgleich daraus nie eine Löschung auf der Platte.

import type { DriveRef, FileRoot, ID, State } from "./types";
import type { Drive } from "../platform/types";
import { t } from "../i18n";
import "../i18n/laufwerke";
import { browseOnly, setInSearch } from "./search-scope";

const idPart = (volume: string) => volume.replace(/[^A-Za-z0-9_-]/g, "_");
export const driveRootId = (volume: string) => `root:drive:${idPart(volume)}`;

/** Ganze Laufwerke (nicht angeheftete Ordner darauf) */
export const isDriveRoot = (r: FileRoot | undefined): r is FileRoot & { drive: DriveRef } => !!r?.drive && !r.drive.sub;

/** „AUSSENDIENST (E:)“, ohne Bezeichnung wie der Explorer „USB-Laufwerk (E:)“ */
export function driveName(d: Pick<DriveRef, "name" | "kind" | "letter">): string {
  const name = d.name || (d.kind === "removable" ? t("drives.usbDrive") : d.kind === "network" ? t("drives.networkDrive") : d.kind === "optical" ? t("drives.opticalDrive") : t("drives.localDisk"));
  return d.letter ? t("drives.withLetter", { name, letter: d.letter }) : name;
}

const join = (base: string, sub: string | undefined, sep: string) => {
  if (!sub) return base;
  const b = base.endsWith(sep) || base.endsWith("/") ? base : base + sep;
  return b + sub.split("/").join(sep);
};

const ohneTrenner = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
/** liegt `p` unter `base` (gleich oder darunter; Groß-/Kleinschreibung egal wie unter Windows)? */
const unter = (p: string, base: string) => {
  const b = ohneTrenner(base);
  const x = p.toLowerCase();
  return x === b || x.startsWith(`${b}\\`) || x.startsWith(`${b}/`);
};

/**
 * Laufwerk zu einem Ort (#406). Eine Kennung, ein Laufwerk: dieses. Mehrere mit derselben Kennung (geklonte Platte; vor
 * #406 auch `subst`, das die Seriennummer seines Ziels trägt): derselbe Buchstabe, sonst das, unter dessen Pfad der Ort
 * bisher lag. Bleibt es unklar: keines – der Ort gilt als nicht verbunden, statt woandershin zu zeigen (vorher gewann das
 * letzte Laufwerk der Liste, angeheftete Orte auf C: zeigten auf das subst-Laufwerk X:).
 */
export function laufwerkFuer(r: FileRoot, drives: readonly Drive[], deviceId?: ID): Drive | undefined {
  const ref = r.drive;
  if (!ref || ref.substUnklar) return undefined;
  const passend = drives.filter((d) => d.volume === ref.volume);
  if (passend.length <= 1) return passend[0];
  const gleich = passend.filter((d) => !!d.letter && d.letter === ref.letter);
  if (gleich.length === 1) return gleich[0];
  const bisher = (deviceId ? r.localPaths?.[deviceId] : undefined) ?? r.location;
  const darunter = bisher ? passend.filter((d) => unter(bisher, d.path)) : [];
  return darunter.length === 1 ? darunter[0] : undefined;
}

/** Steckt der Datenträger gerade (laut Laufwerksliste)? */
export function driveHere(r: FileRoot, drives: readonly Drive[], deviceId?: ID): Drive | undefined {
  return laufwerkFuer(r, drives, deviceId);
}

/** Verdacht aus dem Bestand vor #406: wo der angeheftete Ordner liegen kann */
export interface SubstVerdacht {
  rootId: ID;
  /** auf der Platte selbst (`C:\sub`) */
  platte?: string;
  /** unter dem subst-Laufwerk (`X:\sub`) */
  subst?: string;
  substVolume?: string;
  substLetter?: string;
}

/**
 * #406 Bestand: Vor dem Fix trug ein `subst`-Laufwerk die Seriennummer der Platte, auf der sein Ziel liegt; die Platte
 * wurde in der Laufwerksliste durch das subst-Laufwerk ersetzt. Ein angehefteter Ordner dieser Platte, der bisher unter
 * dem Buchstaben des subst-Laufwerks lag, kann deshalb auf der Platte oder unter dem subst-Laufwerk angeheftet worden
 * sein – das sagt nur ein Blick auf die Platte. Liefert solche Orte (neu verdächtigt oder noch offen).
 */
export function substVerdacht(s: State, drives: readonly Drive[], deviceId: ID, sep: string): SubstVerdacht[] {
  const out: SubstVerdacht[] = [];
  for (const r of s.fileRoots) {
    const ref = r.drive;
    if (!ref?.sub || ref.substGeprueft || ref.geklaert?.[deviceId]) continue;
    const platte = drives.find((d) => d.volume === ref.volume && !d.subst);
    // bisher: verbundener Pfad, sonst der beim Buchstabenwechsel gemerkte (subst per Anmeldeskript erst später da)
    const bisher = r.localPaths?.[deviceId] ?? ref.gemerkt?.[deviceId];
    const ueber = drives.find((d) => !!d.subst && !!platte && unter(d.subst, platte.path) && (ref.substUnklar ? d.letter === ref.substUnklar : !!bisher && unter(bisher, d.path)));
    if (!ueber && !ref.substUnklar) continue;
    out.push({
      rootId: r.id,
      ...(platte ? { platte: join(platte.path, ref.sub, sep) } : {}),
      ...(ueber ? { subst: join(ueber.path, ref.sub, sep), substVolume: ueber.volume, substLetter: ueber.letter } : {}),
    });
  }
  return out;
}

/**
 * Ergebnis des Blicks auf die Platte (#406): nur unter dem subst-Laufwerk da → dorthin umhängen; nur auf der Platte da
 * → bleibt; beides oder keins → bleibt „nicht verbunden“ (`substUnklar`), nie raten. Bewegt keine Dateien.
 * Liefert die Zahl der entschiedenen Orte.
 */
export function substEntscheiden(s: State, befunde: readonly (SubstVerdacht & { platteDa: boolean; substDa: boolean })[], deviceId?: ID): number {
  let n = 0;
  for (const b of befunde) {
    const ref = s.fileRoots.find((r) => r.id === b.rootId)?.drive;
    if (!ref) continue;
    if (b.substDa && !b.platteDa && b.substVolume) {
      ref.volume = b.substVolume;
      if (b.substLetter) ref.letter = b.substLetter;
      if (deviceId && b.subst) ref.gemerkt = { ...ref.gemerkt, [deviceId]: b.subst };
    } else if (b.platteDa && !b.substDa) {
      // liegt auf der Platte: das ist ab jetzt der bisherige Pfad (sonst hielte der Buchstabenwechsel ihn fest)
      if (deviceId && b.platte) ref.gemerkt = { ...ref.gemerkt, [deviceId]: b.platte };
    } else {
      if (b.substLetter) ref.substUnklar = b.substLetter;
      continue;
    }
    delete ref.substUnklar;
    ref.substGeprueft = true;
    n += 1;
  }
  return n;
}

/** #406: angeheftete Ordner, deren neuer Ort nach einem Buchstabenwechsel noch nachzusehen ist */
export function ortPruefen(s: State, deviceId: ID): { rootId: ID; pfad: string }[] {
  return s.fileRoots.filter((r) => r.drive?.pruefen?.[deviceId] && !r.drive.substUnklar).map((r) => ({ rootId: r.id, pfad: r.drive!.pruefen![deviceId]! }));
}

/** #406: Ordner am neuen Ort da → verbinden (neuer bisheriger Pfad); nicht da → bleibt nicht verbunden, alter Pfad gemerkt */
export function ortEntscheiden(s: State, deviceId: ID, befunde: readonly { rootId: ID; pfad: string; da: boolean }[]): number {
  let n = 0;
  for (const b of befunde) {
    const r = s.fileRoots.find((x) => x.id === b.rootId);
    if (!b.da || !r?.drive || r.drive.pruefen?.[deviceId] !== b.pfad) continue;
    r.drive.gemerkt = { ...r.drive.gemerkt, [deviceId]: b.pfad };
    n += 1;
  }
  return n;
}

const ohne = <T,>(rec: Record<ID, T> | undefined, key: ID): Record<ID, T> | undefined => {
  if (!rec || !(key in rec)) return rec;
  const { [key]: _weg, ...rest } = rec;
  return Object.keys(rest).length ? rest : undefined;
};

/**
 * Laufwerksliste → Wurzeln. Steckende Laufwerke bekommen ihren Pfad auf diesem Gerät, fehlende verlieren ihn;
 * nicht angeheftete fehlende Laufwerke dieses Geräts verschwinden samt gespiegelter Knoten (nur aus der Liste).
 * Liefert, ob sich etwas geändert hat.
 */
export function syncDrives(s: State, drives: readonly Drive[], deviceId: ID, sep: string, opts: { now?: Date; mirror?: boolean } = {}): boolean {
  const now = opts.now ?? new Date();
  const iso = now.toISOString();
  let changed = false;
  const drop = new Set<ID>();
  // gesehene Laufwerke (am Pfad, nicht an der Kennung: zwei Laufwerke können dieselbe tragen, #406)
  const seen = new Set<string>();
  // #406 Bestand: womöglich über ein subst-Laufwerk verwechselte Orte erst nach dem Blick auf die Platte verbinden
  for (const v of substVerdacht(s, drives, deviceId, sep)) {
    const ref = s.fileRoots.find((r) => r.id === v.rootId)?.drive;
    if (ref && !ref.substUnklar && v.substLetter) {
      ref.substUnklar = v.substLetter;
      changed = true;
    }
  }
  // #406 Bestand, ganzes Laufwerk: angeheftetes „X:“ trug die Seriennummer der Platte, auf der das Ziel des
  // subst-Laufwerks liegt. Der gemerkte Buchstabe entscheidet: dorthin umhängen, sobald das subst-Laufwerk da ist
  for (const r of s.fileRoots) {
    const ref = r.drive;
    if (!ref?.pinned || ref.sub || !ref.letter || ref.volume.startsWith("subst:") || ref.geklaert?.[deviceId]) continue;
    const platte = drives.find((d) => d.volume === ref.volume && !d.subst);
    const ueber = drives.find((d) => d.letter === ref.letter && !!d.subst && !!platte && unter(d.subst, platte.path));
    if (!ueber || platte?.letter === ref.letter) continue;
    ref.volume = ueber.volume;
    // ein schon von selbst angelegter, nicht angehefteter Eintrag desselben subst-Laufwerks geht im angehefteten auf
    const doppelt = s.fileRoots.find((x) => x !== r && x.drive && !x.drive.sub && !x.drive.pinned && x.drive.volume === ueber.volume);
    if (doppelt) drop.add(doppelt.id);
    changed = true;
  }
  for (const r of s.fileRoots) {
    const ref = r.drive;
    if (!ref || drop.has(r.id)) continue;
    const d = laufwerkFuer(r, drives, deviceId);
    // #406: angeheftet auf einem fest eingebauten Laufwerk, dessen Buchstabe gewechselt hat (bisheriger Pfad liegt nicht
    // darunter): nicht verbinden. Ein Ordner wird verbunden, wenn es ihn am neuen Ort gibt (platform/drives.ts sieht nach),
    // ein ganzes Laufwerk nur am gemerkten Buchstaben. USB-Sticks wechseln den Buchstaben ständig – dort wie bisher.
    const bisher = r.localPaths?.[deviceId] ?? ref.gemerkt?.[deviceId];
    // (subst-Laufwerk: seine Kennung ist der Ordner selbst, ein neuer Buchstabe ist dort unbedenklich)
    if (d && ref.pinned && !ref.geklaert?.[deviceId] && d.kind === "fixed" && !d.subst && bisher && !unter(bisher, d.path)) {
      const neu = join(d.path, ref.sub, sep);
      if (ref.gemerkt?.[deviceId] !== bisher) {
        ref.gemerkt = { ...ref.gemerkt, [deviceId]: bisher };
        changed = true;
      }
      if (ref.sub && ref.pruefen?.[deviceId] !== neu) {
        ref.pruefen = { ...ref.pruefen, [deviceId]: neu };
        changed = true;
      }
      if (r.localPaths?.[deviceId]) {
        r.localPaths = ohne(r.localPaths, deviceId);
        changed = true;
      }
      continue;
    }
    if (d) {
      if (!ref.sub) seen.add(d.path);
      // einmal richtig verbunden: auf diesem Gerät geklärt, folgt ab jetzt jedem neuen Buchstaben
      if (!ref.geklaert?.[deviceId]) {
        ref.geklaert = { ...ref.geklaert, [deviceId]: true };
        changed = true;
      }
      if (ref.gemerkt?.[deviceId] !== undefined || ref.pruefen?.[deviceId] !== undefined) {
        ref.gemerkt = ohne(ref.gemerkt, deviceId);
        ref.pruefen = ohne(ref.pruefen, deviceId);
        if (!ref.gemerkt) delete ref.gemerkt;
        if (!ref.pruefen) delete ref.pruefen;
        changed = true;
      }
      const path = join(d.path, ref.sub, sep);
      if (r.localPaths?.[deviceId] !== path) {
        r.localPaths = { ...(r.localPaths ?? {}), [deviceId]: path };
        r.location = path;
        changed = true;
      }
      const letter = d.letter;
      if (ref.name !== d.label || ref.letter !== letter || ref.kind !== d.kind) {
        ref.name = d.label;
        if (letter) ref.letter = letter;
        else delete ref.letter;
        ref.kind = d.kind;
        changed = true;
      }
      if (!ref.sub) {
        const label = driveName(ref);
        if (r.label !== label) {
          r.label = label;
          changed = true;
        }
      }
      // „zuletzt gesehen“ ungefähr (stündlich), damit der Zustand nicht bei jedem Abgleich wechselt
      if (!ref.lastSeen || now.getTime() - Date.parse(ref.lastSeen) > 3_600_000) {
        ref.lastSeen = iso;
        changed = true;
      }
      if (!ref.pinned && !ref.sub && ref.deviceId !== deviceId) {
        ref.deviceId = deviceId;
        changed = true;
      }
      continue;
    }
    // fehlt
    if (r.localPaths?.[deviceId]) {
      const { [deviceId]: _gone, ...rest } = r.localPaths;
      r.localPaths = Object.keys(rest).length ? rest : undefined;
      ref.lastSeen = iso;
      changed = true;
    }
    if (!ref.pinned && !ref.sub && (!ref.deviceId || ref.deviceId === deviceId)) drop.add(r.id);
  }
  for (const d of drives) {
    if (seen.has(d.path)) continue;
    // ein ganzes Laufwerk mit dieser Kennung gibt es schon (an anderem Buchstaben, z. B. geklonte Platte): eigener Eintrag
    const vergeben = (id: ID) => s.fileRoots.some((r) => r.id === id);
    const id = vergeben(driveRootId(d.volume)) ? driveRootId(`${d.volume}-${d.letter ?? d.path}`) : driveRootId(d.volume);
    if (vergeben(id)) continue;
    const ref: DriveRef = { volume: d.volume, name: d.label, kind: d.kind, lastSeen: iso, deviceId, geklaert: { [deviceId]: true }, ...(d.letter ? { letter: d.letter } : {}), ...(d.system ? { system: true as const } : {}) };
    s.fileRoots.push({ id, kind: "personal", ownerId: s.me, label: driveName(ref), location: d.path, localPaths: { [deviceId]: d.path }, drive: ref });
    changed = true;
  }
  // Abgezogen und nicht angeheftet: Eintrag weg. Gespiegelte Knoten angehefteter, fehlender Laufwerke auch (sie sind
  // nur ein Abbild der Platte und werden beim nächsten Öffnen neu gelesen)
  // (Web-Vorschau ohne Platte: die Knoten sind der Inhalt, sie bleiben)
  const stale = new Set(opts.mirror === false ? [] : s.fileRoots.filter((r) => r.drive && !r.localPaths?.[deviceId] && !drop.has(r.id)).map((r) => r.id));
  if (drop.size) s.fileRoots = s.fileRoots.filter((r) => !drop.has(r.id));
  if (drop.size || stale.size) {
    const before = s.files.length;
    s.files = s.files.filter((f) => !drop.has(f.rootId) && !stale.has(f.rootId));
    if (s.files.length !== before) changed = true;
  }
  return changed;
}

/** Laufwerke unter „Dieser PC“: steckende dieses Geräts, dazu angeheftete (auch fehlende); Netzlaufwerke zuletzt */
export function thisPcRoots(s: State, deviceId: ID): FileRoot[] {
  const rank = (r: FileRoot) => (r.drive!.system ? 0 : r.drive!.kind === "network" ? 3 : r.drive!.kind === "fixed" ? 1 : 2);
  return s.fileRoots
    .filter((r) => isDriveRoot(r) && (r.ownerId ?? s.me) === s.me && (r.localPaths?.[deviceId] || r.drive.pinned))
    .sort((a, b) => rank(a) - rank(b) || (a.drive!.letter ?? "~").localeCompare(b.drive!.letter ?? "~") || a.label.localeCompare(b.label));
}

/** Anheften bzw. lösen; ein gelöstes, fehlendes Laufwerk verschwindet beim nächsten Abgleich */
export function setDrivePinned(s: State, rootId: ID, pinned: boolean, deviceId: ID) {
  const r = s.fileRoots.find((x) => x.id === rootId);
  if (!r?.drive) return;
  if (pinned) {
    r.drive.pinned = true;
    // seit #406 hat ein subst-Laufwerk eine eigene Kennung: neu angeheftet ist geklärt
    r.drive.geklaert = { ...r.drive.geklaert, [deviceId]: true };
    delete r.drive.deviceId;
    return;
  }
  delete r.drive.pinned;
  if (r.drive.sub) {
    // angehefteter Ordner: Eintrag weg (der Ordner auf dem Stick bleibt)
    s.fileRoots = s.fileRoots.filter((x) => x.id !== rootId);
    s.files = s.files.filter((f) => f.rootId !== rootId);
    return;
  }
  if (r.localPaths?.[deviceId]) r.drive.deviceId = deviceId;
  else {
    s.fileRoots = s.fileRoots.filter((x) => x.id !== rootId);
    s.files = s.files.filter((f) => f.rootId !== rootId);
  }
}

/** Ordner auf einem Laufwerk anheften (unter „Meine Dateien“); liefert die Wurzel (vorhandene statt doppelt) */
export function pinDriveFolder(s: State, driveRootId: ID, sub: string, name: string, deviceId: ID, sep: string): ID | null {
  const drive = s.fileRoots.find((r) => r.id === driveRootId);
  if (!drive?.drive || !sub) return null;
  const key = sub.toLowerCase();
  // derselbe Ordner desselben Laufwerks (am Eintrag des Laufwerks, nicht nur an der Kennung: zwei Laufwerke können sie teilen, #406)
  const existing = s.fileRoots.find((r) => r.id.startsWith(`${driveRootId}:`) && r.drive?.volume === drive.drive!.volume && r.drive.sub?.toLowerCase() === key);
  if (existing) return existing.id;
  const base = drive.localPaths?.[deviceId];
  const path = base ? join(base, sub, sep) : undefined;
  const order = Math.max(-1, ...s.fileRoots.filter((r) => r.extra && r.ownerId === s.me).map((r) => r.extra!.order)) + 1;
  const id = `${driveRootId}:${idPart(key)}`;
  const { deviceId: _here, pinned: _pinned, search: _search, ...ref } = drive.drive;
  s.fileRoots.push({
    id,
    kind: "personal",
    ownerId: s.me,
    label: name,
    location: path,
    localPaths: path ? { [deviceId]: path } : undefined,
    extra: { order, preset: "custom" },
    drive: { ...ref, sub, pinned: true, geklaert: { [deviceId]: true } },
  });
  return id;
}

/** „In Suche aufnehmen“ (Index, Inhalte, Texterkennung) bzw. wieder nur beim Öffnen lesen – derselbe Baustein wie für
 * Ordner (domain/search-scope.ts) */
export function setDriveSearch(s: State, rootId: ID, on: boolean) {
  setInSearch(s, rootId, null, on);
}

/** Nur beim Öffnen lesen? (Rust: Rolle ohne Ort) */
export { browseOnly };

/** Ein Datenträger je Wurzel (Explorer-Regel: zwischen Laufwerken kopiert Ziehen, auf demselben verschiebt es).
 * Ablagen ohne Laufwerk zählen als eigener Datenträger je Ablage. */
export function volumeOf(s: State, rootId: ID): string {
  const r = s.fileRoots.find((x) => x.id === rootId);
  return r?.drive ? `vol:${r.drive.volume}` : `root:${rootId}`;
}

/** Ziehen ohne Taste: kopieren, wenn ein Laufwerk beteiligt ist und es ein anderer Datenträger ist */
export function dropCopies(s: State, sourceRootIds: readonly ID[], targetRootId: ID): boolean {
  const target = s.fileRoots.find((x) => x.id === targetRootId);
  const targetVol = volumeOf(s, targetRootId);
  return sourceRootIds.some((id) => {
    const src = s.fileRoots.find((x) => x.id === id);
    if (!src?.drive && !target?.drive) return false;
    return volumeOf(s, id) !== targetVol;
  });
}
