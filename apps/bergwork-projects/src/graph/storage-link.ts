// Eingefügten OneDrive-/SharePoint-Link (Freigabelink „Link kopieren“ oder Browser-Adresse) zu einem Ablageort auflösen:
// `/shares/u!{base64url}/driveItem` (Files.ReadWrite.All reicht, keine neue Berechtigung), dann die Bibliothek.

import type { StorageLocation } from "../domain/types";
import { normalizeStorageLink, shareId, storageFromDriveItem } from "../domain/storage-pick";
import type { GraphTransport } from "./types";
import { appLog } from "../platform/applog";
import { t as tr } from "../i18n";

export type LinkResult = { ok: true; storage: StorageLocation } | { ok: false; reason: string };

export async function resolveStorageLink(t: GraphTransport, raw: string): Promise<LinkResult> {
  const link = normalizeStorageLink(raw);
  if (!link) return { ok: false, reason: tr("storage.linkNotSharePoint") };
  const item = await t.request<{ name: string; root?: unknown; folder?: unknown; parentReference?: { driveId?: string; path?: string } }>({
    method: "GET",
    path: `/shares/${shareId(link)}/driveItem?$select=id,name,root,folder,parentReference,webUrl`,
  });
  if (item.status < 200 || item.status >= 300) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "hauptablage", `Link auflösen: HTTP ${item.status} ${JSON.stringify(item.body).slice(0, 300)}`);
    return { ok: false, reason: item.status === 403 || item.status === 401 ? tr("storage.linkNoAccess") : tr("storage.linkNotFound", { status: item.status }) };
  }
  if (!item.body.folder && item.body.root === undefined) return { ok: false, reason: tr("storage.linkNotFolder") };
  const driveId = item.body.parentReference?.driveId;
  if (!driveId) return { ok: false, reason: tr("storage.linkNotFound", { status: 0 }) };
  const drive = await t.request<{ id: string; webUrl: string; name?: string; driveType?: string; owner?: { user?: { displayName?: string } } }>({ method: "GET", path: `/drives/${driveId}?$select=id,webUrl,name,driveType,owner` });
  if (drive.status < 200 || drive.status >= 300) return { ok: false, reason: tr("storage.linkNotFound", { status: drive.status }) };
  const mine = await t.request<{ id: string }>({ method: "GET", path: "/me/drive?$select=id" });
  const storage = storageFromDriveItem(item.body, drive.body, mine.status === 200 ? mine.body.id : undefined);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "hauptablage", `Link aufgelöst: ${storage.kind}, Bibliothek ${drive.body.driveType ?? "?"}, Unterordner ${storage.path ? "ja" : "nein"}`);
  return { ok: true, storage };
}
