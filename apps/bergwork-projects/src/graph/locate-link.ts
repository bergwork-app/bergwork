// Ort → Kontext für Freigabelinks („Link kopieren“ in OneDrive/SharePoint, …/:f:/s/…): über `/shares/…/driveItem`
// auflösen (Files.ReadWrite.All, keine neue Berechtigung), dann wie jeder andere Ort (`domain/locate.ts`). Zuerst über
// die Graph-ID (Projektordner, Datei, Gruppe – hält auch nach Umbenennen), sonst über die echte Adresse.

import type { State } from "../domain/types";
import { locate, type Located } from "../domain/locate";
import { baseIdOf } from "../domain/project-bases";
import { normalizeStorageLink, shareId, storageFromDriveItem } from "../domain/storage-pick";
import type { GraphTransport } from "./types";

type Item = { id: string; name: string; webUrl?: string; root?: unknown; folder?: unknown; file?: unknown; parentReference?: { driveId?: string; path?: string } };

/** Beliebige Eingabe → Kontext; Freigabelinks über Microsoft Graph, alles andere sofort (ohne Netz) */
export async function locateAny(t: GraphTransport | null, s: State, input: string, opts: Parameters<typeof locate>[2] = {}): Promise<Located | null> {
  const first = locate(s, input, opts);
  if (first?.kind !== "shareLink") return first;
  if (!t) return { kind: "outside", input, via: "web" };
  const link = normalizeStorageLink(first.url) ?? first.url;
  const res = await t.request<Item>({ method: "GET", path: `/shares/${shareId(link)}/driveItem?$select=id,name,webUrl,root,folder,file,parentReference` });
  if (res.status < 200 || res.status >= 300) return { kind: "outside", input, via: "web" };
  const item = res.body;
  // 1) über die ID: Projektordner, Datei/Ordner in einem Projekt, Gruppe
  const root = s.fileRoots.find((r) => r.graph?.id === item.id);
  if (root) return locate(s, root.storage ? webOf(root.storage) : root.graph?.webUrl ?? input, opts) ?? null;
  const node = s.files.find((f) => f.graph?.id === item.id && !f.trashedAt);
  if (node) {
    const r = s.fileRoots.find((x) => x.id === node.rootId);
    const p = r?.projectId ? s.projects.find((x) => x.id === r.projectId) : undefined;
    const folderId = node.kind === "folder" ? node.id : node.parentId;
    const fileId = node.kind === "file" ? node.id : undefined;
    if (p && r) return { kind: "project", projectId: p.id, baseId: baseIdOf(p), groupIds: chain(s, p.groupId), rootId: r.id, folderId, ...(fileId ? { fileId } : {}), missing: [], via: "web" };
    if (r) return { kind: "root", rootId: r.id, folderId, ...(fileId ? { fileId } : {}), missing: [], via: "web" };
  }
  const group = s.projectGroups?.find((g) => g.graph?.id === item.id);
  if (group) return { kind: "container", baseId: baseIdOf(group), groupIds: chain(s, group.id), missing: [], via: "web" };
  // 2) über die Adresse (Bibliothek + Pfad)
  const driveId = item.parentReference?.driveId;
  if (driveId) {
    const drive = await t.request<{ id: string; webUrl: string; name?: string }>({ method: "GET", path: `/drives/${driveId}?$select=id,webUrl,name` });
    if (drive.status === 200) {
      const loc = storageFromDriveItem(item, drive.body);
      const hit = locate(s, webOf(loc), opts);
      if (hit && hit.kind !== "outside") return hit;
    }
  }
  return { kind: "outside", input, via: "web" };
}

const webOf = (loc: { url: string; path: string }) => [loc.url.replace(/\/+$/, ""), ...loc.path.split("/").filter(Boolean).map(encodeURIComponent)].join("/");

const chain = (s: State, groupId: string | undefined): string[] => {
  const out: string[] = [];
  for (let g = s.projectGroups?.find((x) => x.id === groupId); g; g = s.projectGroups?.find((x) => x.id === g!.parentId)) out.unshift(g.id);
  return out;
};
