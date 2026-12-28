// Unternehmensablage und weitere Projektordner fürs Team (Wahrheitsquellen-Plan Schritt 4, Karte #17 und #34).
//
// Bisher stand ein selbst verbundener Ort der Unternehmensablage und jeder weitere Ordner eines Projekts (NAS, CAD)
// nur im Zustand des Geräts: Florian verbindet `\\nas\cad\Projekt` – Martin sieht ihn nicht, Florians Laptop auch
// nicht; Dokumentvorlagen lagen bei ihm woanders als bei Martin.
//
// Jetzt: neue Datei `.bergwork/ablagen.json` neben der Einrichtung (gleicher Ort wie `einrichtung.json`, eine neue
// Datei, weil 0.1.19 unbekannte Schlüssel in den alten Dateien beim Schreiben verliert). Darin:
// - `company`: eigener Ort der Unternehmensablage (SharePoint/OneDrive-Ordner bzw. UNC-Pfad). Fehlt er, rechnet jedes
//   Gerät die Unternehmensablage beim Lesen aus der Hauptablage (domain/company-storage.ts).
// - `projects.<Projekt-ID>.<Schlüssel>`: weitere Ordner eines Projekts. Schlüssel = Ort in Kleinschrift.
// Je Eintrag `at`/`by`, gelöscht als Grabstein `removed` (nie still verschwunden). Lokaler Pfad je Gerät bleibt am Gerät
// (OneDrive-Sync bzw. UNC-Pfad, den jedes Windows-Gerät direkt öffnet). Laufwerksbuchstaben und lokale Ordner sind
// Gerätesache und kommen nie in die Datei (platform/ablagen-local.ts wandelt Netzlaufwerke in UNC-Pfade).
//
// Schreiben: Unternehmensablage wer die Einrichtung verwaltet; weitere Projektordner Projektmitglieder (SharePoint
// prüft die Rechte, 403 wird sichtbar). Gelesen vor jedem Schreiben, je Eintrag zusammengeführt, If-Match/412,
// unbekannte Felder bleiben (graph/exec.ts `doc.ablagen`).
//
// Zurück auf die Hauptablage für alle: Eintrag im Menü der Ablage (nur Verwalter, mit Rückfrage) schreibt den Grabstein;
// danach rechnet jedes Gerät die Ablage wieder aus der Hauptablage.
//
// Übergang: Ein selbst verbundener Ort der Unternehmensablage der verwaltenden Person wird einmal vorgeschlagen
// (Hinweis „für alle übernehmen?“), nie still übernommen. Weitere Projektordner trägt das Gerät ein, das sie hat.

import type { FileRoot, ID, ISO, State, StorageLocation } from "./types";
import { linkFolder, linkedRoots, unlinkFolder } from "./folder-projects";
import { storageLabel } from "./workspace";
import { deriveCompanyStorage } from "./company-storage";

export const ABLAGEN_FILE = "ablagen.json";
/** Bauart dieser App; höher = nicht verstanden, nie schreiben (domain/doc-format.ts) */
export const ABLAGEN_FORMAT = 1;
/** älteste App-Fassung, die die Datei kennt */
export const ABLAGEN_MIN_APP = "0.1.22";
export const COMPANY_KEY = "company";

export interface AblageEntry {
  storage?: StorageLocation;
  label?: string;
  order?: number;
  /** zuletzt gesetzt bzw. gelöscht */
  at: ISO;
  /** Entra-ID bzw. Adresse */
  by?: string;
  /** Grabstein: verknüpfter Ordner gelöst (bzw. Unternehmensablage wieder aus der Hauptablage) */
  removed?: ISO;
  [extra: string]: unknown;
}

export interface AblagenDoc {
  format: number;
  minApp?: string;
  company?: AblageEntry;
  projects?: Record<ID, Record<string, AblageEntry>>;
  [extra: string]: unknown;
}

/** Was ein Eintrag beim Schreiben trägt (ohne Stempel) */
export interface AblageValue {
  storage: StorageLocation;
  label?: string;
  order?: number;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** Gelesene Datei prüfen: kaputter Inhalt = null (nie überschreiben); unbekannte Felder bleiben im Ergebnis */
export function parseAblagen(json: unknown): AblagenDoc | null {
  if (!isObj(json) || typeof json.format !== "number") return null;
  if (json.company !== undefined && !isObj(json.company)) return null;
  if (json.projects !== undefined && !isObj(json.projects)) return null;
  return json as AblagenDoc;
}

export const isUnc = (p: string | undefined) => !!p && /^[\\/]{2}[^\\/]+[\\/]+[^\\/]+/.test(p);

/**
 * Ort zu einem UNC-Pfad: ganze Adresse in `url`, kein Unterpfad (so löst platform/localfs.ts `storageLocalPath` ihn auf
 * jedem Gerät gleich auf: `url` + `path`)
 */
export function uncStorage(unc: string): StorageLocation {
  const url = `\\\\${unc.replace(/\//g, "\\").replace(/^\\+/, "").replace(/\\+$/, "")}`;
  const [server = "", share = ""] = url.slice(2).split("\\");
  return { kind: "network", site: server, library: share, path: "", url };
}

/** UNC-Pfad eines Netzlaufwerk-Orts (`\\server\freigabe\pfad`); null bei Laufwerksbuchstabe/Einhängepunkt */
export function uncOf(loc: StorageLocation | undefined): string | null {
  if (!loc || loc.kind !== "network" || !isUnc(loc.url)) return null;
  return [loc.url.replace(/\//g, "\\").replace(/\\+$/, ""), ...loc.path.split("/").filter(Boolean)].join("\\");
}

/** Ort, den jedes Gerät des Teams erreicht: SharePoint/OneDrive mit Adresse, Netzlaufwerk nur als UNC-Pfad */
export function teamStorage(loc: StorageLocation | undefined): StorageLocation | null {
  if (!loc) return null;
  if (loc.kind === "network") return uncOf(loc) ? loc : null;
  return loc.url ? loc : null;
}

const normUrl = (u: string) => {
  let d = u;
  try {
    d = decodeURIComponent(u);
  } catch {
    /* wie geschrieben */
  }
  return d.replace(/\/+$/, "").toLowerCase();
};

/** Schlüssel eines Orts (Kleinschrift, ohne Kodierung); gleiche Orte = gleicher Schlüssel auf jedem Gerät */
export function storageKey(loc: StorageLocation): string {
  if (loc.kind === "network") return (uncOf(loc) ?? loc.url).replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  return `${normUrl(loc.url)}/${loc.path.split("/").filter(Boolean).join("/").toLowerCase()}`;
}

/** Anzeige eines Orts (UNC-Pfad bzw. „SharePoint – Seite › …“) */
export const ablageLabel = (loc: StorageLocation) => uncOf(loc) ?? storageLabel(loc);

/** Projekte, deren weitere Ordner fürs Team gelten: Firmenprojekte (persönliche Überordner bleiben persönlich) */
const teamProject = (s: State, projectId: ID | undefined) => {
  const p = projectId ? s.projects.find((x) => x.id === projectId) : undefined;
  return !!p && !p.baseId;
};

/** Eigener, fürs Team geltender Ort der Unternehmensablage (nicht aus der Hauptablage gerechnet) */
export function companyTeamStorage(root: FileRoot | undefined): StorageLocation | null {
  if (!root || root.storageFrom === "main") return null;
  return teamStorage(root.storage);
}

/**
 * Was dieses Gerät fürs Team hält: Schlüssel `company` bzw. `p:<Projekt>:<Ort>` → Wert. Nur Wurzeln mit `team: "shared"`
 * (übernommen aus der Datei bzw. bewusst geteilt); Grundlage für das Schreiben (graph/ops.ts, Unterschied vorher/nachher).
 */
export function ablagenView(s: State): Record<string, AblageValue> {
  const out: Record<string, AblageValue> = {};
  const company = s.fileRoots.find((r) => r.kind === "company");
  const own = company?.team === "shared" ? companyTeamStorage(company) : null;
  if (own) out[COMPANY_KEY] = { storage: own };
  for (const r of s.fileRoots) {
    if (!r.linked || r.team !== "shared" || !teamProject(s, r.projectId)) continue;
    const st = teamStorage(r.storage);
    if (st) out[`p:${r.projectId}:${storageKey(st)}`] = { storage: st, label: r.label, order: r.linked.order };
  }
  return out;
}

/** Schlüssel `p:<Projekt>:<Ort>` zerlegen (Projekt-IDs enthalten keinen Doppelpunkt am Anfang; der Ort darf welche haben) */
export function splitKey(key: string): { projectId: ID; key: string } | null {
  if (!key.startsWith("p:")) return null;
  const rest = key.slice(2);
  const at = rest.indexOf(":");
  return at > 0 ? { projectId: rest.slice(0, at), key: rest.slice(at + 1) } : null;
}

/** Eintrag zu einem Schlüssel in der Datei */
export function entryOf(doc: AblagenDoc | null | undefined, key: string): AblageEntry | undefined {
  if (!doc) return undefined;
  if (key === COMPANY_KEY) return doc.company;
  const k = splitKey(key);
  return k ? doc.projects?.[k.projectId]?.[k.key] : undefined;
}

/**
 * Änderungen in die gelesene Datei einsetzen (je Eintrag, unbekannte Felder bleiben). `null` = Grabstein. Liefert die
 * neue Datei; Grundlage ist immer die eben gelesene (bzw. eine neue, wenn es keine gibt).
 */
export function mergeAblagen(read: AblagenDoc | null, changes: Record<string, AblageValue | null>, at: ISO, by: string | undefined): AblagenDoc {
  const doc: AblagenDoc = read ? { ...read, projects: { ...(read.projects ?? {}) } } : { format: ABLAGEN_FORMAT, minApp: ABLAGEN_MIN_APP, projects: {} };
  doc.minApp ??= ABLAGEN_MIN_APP;
  const stamp = (old: AblageEntry | undefined, value: AblageValue | null): AblageEntry => {
    if (!value) return { ...(old ?? {}), at, ...(by ? { by } : {}), removed: at };
    const { removed: _removed, ...keep } = old ?? ({} as AblageEntry);
    void _removed;
    return { ...keep, ...value, at, ...(by ? { by } : {}) };
  };
  for (const [key, value] of Object.entries(changes)) {
    if (key === COMPANY_KEY) {
      doc.company = stamp(doc.company, value);
      continue;
    }
    const k = splitKey(key);
    if (!k) continue;
    const list = { ...(doc.projects![k.projectId] ?? {}) };
    // Grabstein nur für einen Eintrag, den es gibt (sonst nichts zu lösen)
    if (!value && !list[k.key]) continue;
    list[k.key] = stamp(list[k.key], value);
    doc.projects![k.projectId] = list;
  }
  if (!Object.keys(doc.projects!).length) delete doc.projects;
  return doc;
}

/**
 * Gelesene Datei auf diesen Zustand anwenden (vor `deriveCompanyStorage`). Liefert true bei Änderung. Wartet eine eigene
 * Änderung an der Datei, ruft der Abgleich das nicht auf (sonst holte er den alten Stand zurück).
 */
export function applyAblagen(s: State, doc: AblagenDoc): boolean {
  let changed = false;
  // ---- Unternehmensablage
  const company = s.fileRoots.find((r) => r.kind === "company");
  const entry = doc.company;
  const live = entry && !entry.removed ? teamStorage(entry.storage) : null;
  // „Nur hier“ (bewusst eigener Ort auf diesem Gerät) bleibt; sonst gilt der Ort des Teams
  if (company && live && company.team !== "local") {
    const cur = companyTeamStorage(company);
    if (!cur || storageKey(cur) !== storageKey(live) || company.team !== "shared") {
      company.storage = { ...live };
      company.location = ablageLabel(live);
      delete company.storageFrom;
      delete company.storageFallback;
      // lokaler Ordner des alten Orts gilt nicht mehr; der neue kommt aus dem OneDrive-Sync bzw. dem UNC-Pfad
      delete company.localPaths;
      company.team = "shared";
      changed = true;
    }
  } else if (company?.team === "shared" && entry?.removed) {
    // wieder aus der Hauptablage (deriveCompanyStorage rechnet sie danach)
    delete company.storage;
    delete company.location;
    delete company.localPaths;
    delete company.team;
    changed = true;
  }
  // ---- weitere Projektordner
  for (const [projectId, list] of Object.entries(doc.projects ?? {})) {
    if (!isObj(list) || !teamProject(s, projectId)) continue;
    for (const [key, e] of Object.entries(list)) {
      if (!isObj(e)) continue;
      const here = linkedRoots(s, projectId).find((r) => {
        const st = teamStorage(r.storage);
        return !!st && storageKey(st) === key;
      });
      if (e.removed) {
        // später hier neu verknüpft: bleibt (das Gerät trägt ihn wieder ein)
        if (here && !(here.linked?.at && here.linked.at > e.removed)) {
          unlinkFolder(s, here.id);
          changed = true;
        }
        continue;
      }
      const st = teamStorage(e.storage);
      if (!st || storageKey(st) !== key) continue;
      if (!here) {
        const id = linkFolder(s, projectId, { label: e.label || ablageLabel(st), storage: st, location: uncOf(st) ?? undefined });
        const root = s.fileRoots.find((r) => r.id === id);
        if (root?.linked) {
          root.team = "shared";
          if (uncOf(st)) root.location = uncOf(st)!;
          root.linked.at = e.at;
          if (typeof e.order === "number") root.linked.order = e.order;
        }
        changed = true;
        continue;
      }
      if (here.team !== "shared") (here.team = "shared"), (changed = true);
      if (e.label && here.label !== e.label) (here.label = e.label), (changed = true);
      if (typeof e.order === "number" && here.linked && here.linked.order !== e.order) (here.linked.order = e.order), (changed = true);
    }
  }
  return changed;
}

/**
 * Übergang (erster Abgleich mit gelesener Datei): weitere Projektordner dieses Geräts, die die Datei noch nicht kennt,
 * eintragen; Wurzeln ohne Team-Ort bleiben am Gerät. Nie die Unternehmensablage (die wird nur vorgeschlagen).
 */
export function missingInAblagen(s: State, doc: AblagenDoc | null): Record<string, AblageValue> {
  const out: Record<string, AblageValue> = {};
  for (const r of s.fileRoots) {
    if (!r.linked || r.team === "local" || !teamProject(s, r.projectId)) continue;
    const st = teamStorage(r.storage);
    if (!st) continue;
    const key = `p:${r.projectId}:${storageKey(st)}`;
    const e = entryOf(doc, key);
    // gelöscht und hier nicht neu verknüpft: nicht wieder eintragen (applyAblagen löst ihn)
    if (e && (!e.removed || !(r.linked.at && r.linked.at > e.removed))) continue;
    out[key] = { storage: st, label: r.label, order: r.linked.order };
  }
  return out;
}

/** Ort, der der verwaltenden Person „für alle übernehmen?“ vorgeschlagen wird (null = nichts vorzuschlagen) */
export function companyOffer(s: State, doc: AblagenDoc | null): string | null {
  if (doc?.company && !doc.company.removed) return null;
  const root = s.fileRoots.find((r) => r.kind === "company");
  if (!root || root.team) return null;
  const own = companyTeamStorage(root);
  return own ? ablageLabel(own) : null;
}

/** Unternehmensablage bewusst fürs Team (Hinweis „Für alle“ bzw. Verbinden durch die verwaltende Person) */
export function shareCompanyStorage(s: State, on: boolean) {
  const root = s.fileRoots.find((r) => r.kind === "company");
  if (!root) return;
  root.team = on ? "shared" : "local";
}

/** Weiterer Projektordner wird verknüpft: gilt fürs Team, sobald der Ort für alle erreichbar ist */
export function shareLinked(s: State, rootId: ID) {
  const r = s.fileRoots.find((x) => x.id === rootId);
  if (!r?.linked || !teamProject(s, r.projectId) || !teamStorage(r.storage)) return;
  r.team = "shared";
  r.linked.at = new Date().toISOString();
  // Anzeige: der UNC-Pfad selbst (statt „Netzlaufwerk – Server › Freigabe“)
  const unc = uncOf(r.storage);
  if (unc) r.location = unc;
}

/**
 * Unternehmensablage für alle wieder aus der Hauptablage (Menü der Ablage, nur wer die Einrichtung verwaltet): der
 * eigene Ort fällt weg, das Gerät rechnet die Ablage wieder; graph/ops.ts schreibt dafür den Grabstein. Ordner und
 * Dateien bleiben unberührt.
 */
export function revertCompanyStorage(s: State) {
  const root = s.fileRoots.find((r) => r.kind === "company");
  if (!root) return;
  delete root.storage;
  delete root.location;
  delete root.localPaths;
  delete root.storageFallback;
  delete root.team;
  deriveCompanyStorage(s);
}

/** Wurde die Unternehmensablage bewusst auf die Hauptablage zurückgesetzt (kein eigener Ort, nicht „nur hier“)? */
export function companyReverted(s: State): boolean {
  const root = s.fileRoots.find((r) => r.kind === "company");
  return !!root && !root.team && !companyTeamStorage(root);
}
