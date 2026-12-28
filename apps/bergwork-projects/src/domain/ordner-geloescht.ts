// Projektordner in Microsoft 365 gelöscht (#357): eigene kleine Datei, weil Warteschlange und Hinweise (graph/auftrag-
// hinweis.ts) sie brauchen, ohne den Rest von domain/folder-projects.ts zu laden.

import type { Project } from "./types";

/**
 * Projekt aktiv, sein Ordner ist in Microsoft 365 nachweislich gelöscht (Leseanfrage auf die Ordner-ID → 404): Lage „in
 * Microsoft 365 gelöscht“ – archiviert wird nie still. Bestätigt von graph/projektordner-pruefen.ts (nach dem Lesen der
 * Hauptablage) bzw. graph/exec.ts `projektordnerGeloescht` (404 beim Schreiben).
 */
export const ordnerGeloescht = (p: Pick<Project, "archived" | "ordnerGeloeschtAt" | "graph">) => !p.archived && !!p.ordnerGeloeschtAt && !!p.graph?.extra?.folderId;

/**
 * Ordner fehlt beim Lesen der Hauptablage (graph/map.ts `folderVanished`, aktiv gelassen), ob gelöscht oder nur woanders
 * (Tiefe geändert, in SharePoint verschoben), ist noch nicht geprüft
 */
export const ordnerUngeprueft = (p: Pick<Project, "archived" | "vanishedAt" | "ordnerGeloeschtAt" | "graph">) => !p.archived && !!p.vanishedAt && !p.ordnerGeloeschtAt && !!p.graph?.extra?.folderId && !!p.graph.extra.driveId;

/**
 * Papierkorb der Website, in der ein Ordner lag (SharePoint-Website bzw. OneDrive): `<Website>/_layouts/15/RecycleBin.aspx`.
 * Wiederherstellen per Graph gibt es für SharePoint-Bibliotheken nicht (nur OneDrive privat), darum der Link.
 */
export function papierkorbUrl(webUrl: string | undefined): string | null {
  if (!webUrl) return null;
  try {
    const u = new URL(webUrl);
    const teile = u.pathname.split("/").filter(Boolean);
    const website = (teile[0] === "sites" || teile[0] === "teams" || teile[0] === "personal") && teile[1] ? `/${teile[0]}/${teile[1]}` : "";
    return `${u.origin}${website}/_layouts/15/RecycleBin.aspx`;
  } catch {
    return null;
  }
}
