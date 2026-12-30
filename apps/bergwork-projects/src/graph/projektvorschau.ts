import { newerDoc } from "../domain/doc-format";
import { existingChild } from "../domain/folder-projects";
import { itemKey, placeKey } from "../domain/release-project";
import type { State, StorageLocation } from "../domain/types";
import { beginneVorschau, type VorschauZeile } from "../store/projektvorschau";
import { readPersonal, type PersonalDoc, type ProjectDoc } from "./docs";
import type { GDriveItem, GraphSnapshot } from "./pull";
import { localId } from "./util";

export type OrdnerGelesen = (folder: GDriveItem, status: number, json: unknown, done: number, total: number) => void;

// Nur die schon gelesenen Sichtbarkeitsmerkmale verwenden. Keine Zwischenstände anwenden,
// keine Aktivitäten, Aufgaben oder Berechtigungen aus einer Ordnerliste ableiten.
export function projektvorschau(s: State) {
  if (s.projects.length || !s.graph?.account || s.graph.docs?.storageRead) return;
  const account = s.graph.account;
  const lauf = beginneVorschau(account);
  return {
    ...lauf,
    leser(snap: GraphSnapshot, base: StorageLocation, driveId: string, groups: GDriveItem[], baseId?: string): OrdnerGelesen | undefined {
      // Auch die Antwort muss zum gebundenen Konto gehören. Ohne sicheren Stand
      // der Löschungen und persönlichen Ausnahmen bleibt nur die Ladeanzeige.
      if (account.userId ? account.userId.toLowerCase() !== snap.me.id.toLowerCase()
        : ![snap.me.mail, snap.me.userPrincipalName].some((mail) => mail?.toLowerCase() === account.email.toLowerCase())) return;
      if (snap.limited.some((x) => x.includes("projectDeletions") || x.includes("personal")) ||
          (snap.deletions && snap.deletions.entries === undefined && !snap.deletions.etag) ||
          (snap.docs.personal && !snap.docs.personal.json && !snap.docs.personal.item.eTag)) return;
      const personal = snap.docs.personal?.json;
      // i18n-ignore (Dateiname)
      if (personal && newerDoc(personal, "einstellungen.json")) return;
      const prefs = personal ? readPersonal(personal as PersonalDoc).personalSetup : undefined;
      const lokal = s.personalSetup?.[s.me];
      if (prefs?.releasedFolders !== undefined && !Array.isArray(prefs.releasedFolders)) return;
      const released = new Set([...(lokal?.releasedFolders ?? []), ...(prefs?.releasedFolders ?? [])]);
      const pins = prefs?.pinnedProjects ?? lokal?.pinnedProjects;
      const deleted = snap.deletions?.entries === null ? {} : snap.deletions?.entries ?? s.graph?.deletions?.entries ?? {};
      const keys = new Set(Object.values(deleted).flatMap((d) => d.keys));
      const paths = new Map<string, string>();
      for (const g of groups) paths.set(g.id, (paths.get(g.parentReference?.id ?? "") ?? "") + g.name + "/");
      const basis = baseId && s.personalSetup?.[s.me]?.projectFolders?.find((f) => f.id === baseId);
      function zeile(folder: GDriveItem, status: number, json: unknown): VorschauZeile | undefined {
        if (folder.deleted || (status !== 404 && status !== 200)) return;
        const path = paths.get(folder.parentReference?.id ?? "") ?? "";
        const ort = placeKey(existingChild(base, path + folder.name));
        const key = itemKey(driveId, folder.id);
        if (released.has(key) || released.has(ort) || keys.has(key) || keys.has(ort)) return;
        const doc = json as Partial<ProjectDoc> | null;
        if (status === 404) {
          if (!baseId && s.folderCandidates?.some((c) => c.ignored && c.name === folder.name)) return;
        } else if (!doc || (doc.archived !== undefined && doc.archived !== false) || newerDoc(doc, "projekt.json") || typeof doc.id !== "string" || !doc.id) return;
        const id = doc?.id ?? localId("pf", folder.id);
        if (deleted[id]) return;
        const pin = Array.isArray(pins) ? pins.indexOf(id) : -1;
        return {
          id, driveId, folderId: folder.id, name: folder.name,
          number: typeof doc?.number === "string" ? doc.number : "",
          icon: typeof doc?.icon === "string" ? doc.icon : "folder-kanban",
          emoji: typeof doc?.emoji === "string" ? doc.emoji : undefined,
          iconColor: typeof doc?.iconColor === "string" ? doc.iconColor : undefined,
          gruppe: [basis && basis.name, path.slice(0, -1)].filter(Boolean).join(" / "),
          pin: pin < 0 ? undefined : pin,
        };
      }
      return (folder, status, json, done, total) => lauf.zeige(zeile(folder, status, json), done, total);
    },
  };
}
