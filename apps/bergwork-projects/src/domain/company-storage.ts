// Unternehmensablage ohne eigenen Ort (Leitstand-Entscheidung 20.11.2026, Abnahme 0.1.15): Fehlt eine eigene
// Unternehmensablage, wird sie aus der Hauptablage erkannt – sichtbar als „erkannt aus … · ändern“. Pfade im Bereich
// „Unternehmen“ (Vorlagen der Automationen, Dokumentvorlagen, Ablage aus Mail/Chat) gelten dann relativ zu ihr.
// Befund 0.1.15: Bei Netzlaufwerk-Hauptablage hatte „Unternehmen“ keinen Ordner, die Automation „Konfigurationsdatei“
// fand ihre Vorlage nicht.
//
// 0.1.19 (Rückmeldung 23.11.: der Begriff „Unternehmensablage“ ist unklar – er sollte den Firmenordner im Explorer suchen):
// - SharePoint-Hauptablage: die Unternehmensablage ist die **Bibliothek** der Hauptablage (Wurzel, z. B. „… - Dokumente“
//   mit `Extern/Projekte` darin), auf dem PC über den OneDrive-Sync-Ordner gefunden (`rootLocalPath`, Registry).
//   Netzlaufwerk und eigenes OneDrive: die Hauptablage selbst (deren Wurzel wäre der Server bzw. das ganze OneDrive).
// - Gewählt gilt die Hauptablage auch bei Einrichtungen ohne Stempel `origin` (vor 0.1.15 angelegt): abgeschlossen oder
//   als Einrichtungsdatei in Microsoft 365 vorhanden. Vorher blieb die Ableitung dort aus.
//
// Nie aus der geratenen Standard-Bibliothek. Wer einen eigenen Ordner verbindet, beendet die Ableitung (`storageFrom`
// fällt weg).

import type { Device, FileRoot, State, StorageLocation } from "./types";
import { COMPANY_ROOT } from "./files";
import { storageLabel } from "./workspace";
import { companyFolder } from "../i18n";

export const isDerivedFromMain = (root: FileRoot | undefined) => root?.storageFrom === "main";

/** Ist auf diesem Gerät nur der Rückgriff (Hauptablage) lokal, nicht die ganze Bibliothek? */
export const onFallback = (root: FileRoot, device: Device | undefined, localOf: (storage: StorageLocation, device: Device) => string | null) =>
  !!device && !!root.storage && !!root.storageFallback && !root.localPaths?.[device.id] && !localOf(root.storage, device) && !!localOf(root.storageFallback, device);

/** Hat die Unternehmensablage einen eigenen Ort (vom Nutzer verbunden bzw. aus Microsoft 365)? */
function hasOwn(root: FileRoot): boolean {
  if (root.storageFrom === "main") return false;
  return !!(root.location || root.storage || Object.keys(root.localPaths ?? {}).length);
}

/** Wurde die Hauptablage bewusst festgelegt (nicht die geratene Standard-Bibliothek)? */
function mainChosen(s: State): boolean {
  const setup = s.setup;
  if (!setup?.projectsStorage?.url) return false;
  return !!(setup.origin || setup.completedAt || s.graph?.docs?.setup || setup.projectsStorage.kind === "network");
}

/** Ort der Unternehmensablage zur Hauptablage: SharePoint = Wurzel der Bibliothek, sonst die Hauptablage selbst */
export function companyStorageFor(main: StorageLocation): StorageLocation {
  if (main.kind !== "sharepoint") return { ...main };
  const out: StorageLocation = { ...main, path: "" };
  delete out.itemId;
  if (main.crumbs?.length) out.crumbs = main.crumbs.slice(0, 2);
  return out;
}

/** Unternehmensablage aus der Hauptablage ableiten bzw. nachführen. Liefert true bei Änderung. Idempotent. */
export function deriveCompanyStorage(s: State): boolean {
  if (!mainChosen(s)) return false;
  const main = s.setup!.projectsStorage;
  let root = s.fileRoots.find((r) => r.id === COMPANY_ROOT);
  if (root && hasOwn(root)) return false;
  if (!root) {
    root = { id: COMPANY_ROOT, kind: "company", label: s.company.name || companyFolder() };
    s.fileRoots.push(root);
  }
  const storage = companyStorageFor(main);
  const location = storageLabel(storage);
  // Rückgriff je PC: ist dort nur die Hauptablage (bzw. ein Unterordner der Bibliothek) synchronisiert, gilt ihr Ordner
  const fallback = main.kind === "sharepoint" ? { ...main } : undefined;
  if (root.storageFrom === "main" && root.location === location && JSON.stringify(root.storage) === JSON.stringify(storage) && JSON.stringify(root.storageFallback) === JSON.stringify(fallback)) return false;
  root.storage = storage;
  root.location = location;
  root.storageFrom = "main";
  if (fallback) root.storageFallback = fallback;
  else delete root.storageFallback;
  return true;
}

const isPersonalUrl = (url: string) => /-my\.sharepoint\.|\/personal\//i.test(url);

/**
 * Vorschlag für den Firmenordner, wenn nichts erkannt wurde: ein mit OneDrive synchronisierter SharePoint-Ordner dieses
 * Geräts – zuerst der der Hauptablage, sonst der erste. Liefert den lokalen Pfad oder null.
 */
export function suggestCompanyFolder(s: State, device: Device | undefined): string | null {
  // nur Einträge, deren Ordner die ganze Bibliothek ist (Unterordner-Sync/Verknüpfung wäre nicht die Bibliothek)
  const libs = (device?.syncs ?? []).filter((x) => x.url && x.localPath && !isPersonalUrl(x.url) && !x.scope && x.scope !== null);
  if (!libs.length) return null;
  const main = s.setup?.projectsStorage;
  const norm = (u: string) => {
    let d = u;
    try {
      d = decodeURIComponent(u);
    } catch {
      /* unvollständig kodiert: wie geschrieben vergleichen */
    }
    return d.replace(/\/+$/, "").toLowerCase();
  };
  const own = main?.kind === "sharepoint" && main.url ? libs.find((x) => norm(main.url).startsWith(norm(x.url)) || norm(x.url).startsWith(norm(main.url))) : undefined;
  return (own ?? libs[0])!.localPath;
}

/** Letzter Teil eines lokalen Pfads („C:\…\Firma - Dokumente“ → „Firma - Dokumente“) */
export const folderName = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

/** Herkunft der erkannten Unternehmensablage für „erkannt aus …“: Sync-Ordner dieses PCs, sonst Seite › Bibliothek */
export function detectedFrom(root: FileRoot, localPath: string | null): string {
  if (localPath) return folderName(localPath);
  if (root.storage) return root.storage.library ? `${root.storage.site} › ${root.storage.library}` : root.storage.site;
  return root.location ?? "";
}

const segs = (p: string) => p.replace(/\\/g, "/").split("/").map((x) => x.trim()).filter(Boolean);

/**
 * Pfad in der Unternehmensablage gegen beide Wurzeln auflösen (Umzug 0.1.15–0.1.19 Hauptablage → 0.1.20 Bibliothek):
 * erst wie angegeben, dann als alter Pfad in der Hauptablage (`Extern/Projekte/…`), auf einem PC mit Rückgriff (dort
 * ist die Wurzel die Hauptablage) auch ohne deren Vorsatz. Nichts wird umgeschrieben – Automationen, Vorlagenordner
 * und Projektvorlagen behalten ihre Einstellung und finden ihr Ziel weiter.
 */
export function companyPathVariants(s: State, path: string): string[] {
  const p = segs(path).join("/");
  const root = s.fileRoots.find((r) => r.id === COMPANY_ROOT);
  const main = s.setup?.projectsStorage;
  if (!root || !isDerivedFromMain(root) || main?.kind !== "sharepoint" || !segs(main.path).length) return [p];
  const prefix = segs(main.path).join("/");
  const out = [p, p ? `${prefix}/${p}` : prefix];
  if (p.toLowerCase().startsWith(`${prefix.toLowerCase()}/`)) out.push(p.slice(prefix.length + 1));
  return [...new Set(out)];
}
