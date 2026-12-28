// „Pfad kopieren“ wie im Explorer („Als Pfad kopieren“): der echte Pfad auf diesem PC – Sync-Ordner des
// OneDrive-Clients (`C:\Users\…\OneDrive - …\…`), einmal gewählter Ordner oder Netzlaufwerk/UNC aus dem Ortsregister
// der Ablagen (platform/localfs.ts `rootLocalPath`, dieselbe Quelle wie der Dateiabgleich). Ohne lokalen Ordner (Handy,
// nicht synchronisierte Bibliothek) bleibt der Speicherort wie bisher; „Link kopieren“ ist der Weg für SharePoint.
// Mehrfachauswahl: ein Pfad je Zeile.

import type { Device, FileNode, FileRoot, State } from "../../domain/types";
import { ancestorsOf, fullPath, rootById, rootLabel } from "../../domain/files";
import { isMobileDevice } from "../../domain/workspace";
import { joinPath, rootLocalPath, sepOf } from "../../platform/localfs";

/** Lokaler Ordner einer Ablage auf diesem Gerät (null: Handy, kein Gerät, nicht synchronisiert) */
export function localRootPath(root: FileRoot, device: Device | undefined): string | null {
  return device && !isMobileDevice(device) ? rootLocalPath(root, device) : null;
}

const sepFor = (base: string, device: Device | undefined) => (base.includes("\\") ? "\\" : base.includes("/") ? "/" : sepOf(device));

/** Pfad einer Ablage-Wurzel zum Kopieren */
export function rootPathToCopy(s: State, root: FileRoot, device: Device | undefined): string {
  return localRootPath(root, device) ?? root.location ?? rootLabel(s, root);
}

/** Pfad einer Datei bzw. eines Ordners zum Kopieren; `virtual`: Wurzel-Eintrag ohne eigenen Knoten */
export function pathToCopy(s: State, node: FileNode, device: Device | undefined, virtual = false): string {
  const root = rootById(s, node.rootId);
  if (virtual) return root ? rootPathToCopy(s, root, device) : node.name;
  const base = root ? localRootPath(root, device) : null;
  if (!base) return fullPath(s, node);
  return joinPath(base, [...ancestorsOf(s, node).map((a) => a.name), node.name], sepFor(base, device));
}

/** Mehrere Pfade: einer je Zeile (Windows mit CRLF wie der Explorer) */
export function joinPaths(paths: string[], device: Device | undefined): string {
  return paths.join(device?.platform === "windows" ? "\r\n" : "\n");
}
