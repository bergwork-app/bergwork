// Ordnerbaum einer Ablage in Microsoft 365 für die Vorschau „Projekte liegen N Ebenen tiefer“ (Einrichtung und
// Unternehmenseinstellungen, domain/project-depth.ts splitByDepth/suggestDepth): Ebene für Ebene per $batch, mit
// Angabe, ob ein Ordner Dateien enthält. Nur lesen, begrenzt (große Ablagen bleiben schnell).

import type { FolderNode } from "../domain/project-depth";
import type { StorageLocation } from "../domain/types";
import type { GraphTransport } from "./types";
import { batchGet } from "./util";
import { resolveStorage, type GDriveItem } from "./pull";

const SELECT = "id,name,folder,file,webUrl,lastModifiedDateTime";

/**
 * Unterordner der Ablage bis `levels` Ebenen tief (Standard 3 = Vorschau bis „2 Ebenen tiefer“ samt Projektebene und
 * deren Inhalt für den Vorschlag). Höchstens `limit` Ordner je Ebene werden weiter geöffnet.
 */
export async function readDriveTree(t: GraphTransport, loc: StorageLocation | { driveId: string; itemId: string }, levels = 3, limit = 200): Promise<FolderNode[]> {
  // fester Ort (Einrichtung: Drive-/Item-ID, auch an StorageLocation) zuerst, sonst über Adresse/Pfad auflösen
  const { driveId, itemId } = loc.driveId && loc.itemId ? { driveId: loc.driveId, itemId: loc.itemId } : await resolveStorage(t, loc as StorageLocation);
  const top: FolderNode[] = [];
  let level: { id: string; into: FolderNode[]; node?: FolderNode }[] = [{ id: itemId, into: top }];
  for (let depth = 0; depth < levels && level.length; depth += 1) {
    const pages = await batchGet<{ value: GDriveItem[] }>(t, level.slice(0, limit).map((x) => `/drives/${driveId}/items/${x.id}/children?$top=999&$select=${SELECT}`));
    const next: typeof level = [];
    level.slice(0, limit).forEach((x, i) => {
      const items = pages[i]?.value ?? [];
      if (x.node) x.node.hasFiles = items.some((c) => c.file);
      for (const c of items) {
        if (!c.folder || c.name.startsWith(".")) continue;
        const node: FolderNode = { id: c.id, name: c.name, webUrl: c.webUrl, modifiedAt: c.lastModifiedDateTime, children: [] };
        x.into.push(node);
        next.push({ id: c.id, into: node.children!, node });
      }
    });
    level = next;
  }
  // unterste gelesene Ebene: Inhalt unbekannt (nicht „leer“)
  for (const x of level) delete x.node?.children;
  return top;
}
