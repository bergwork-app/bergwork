// Ort einer Ablage in Microsoft 365 und ihre obersten Ebenen (#334): für die Prüfung „lokal ≠ online“ und den Link
// zum Synchronisieren (platform/ablage-zustand.ts). Billig: ein bis zwei Anfragen je Ablage, nur auf Verdacht bzw. auf
// Wunsch, gezählt (#329, http.ts) und bei Drosselung nicht gesendet (#332, `maxWaitMs` 0).

import type { ID, State } from "../domain/types";
import type { GraphTransport } from "./types";
import { resolveStorage } from "./pull";
import { projectRootId } from "../domain/files";
import type { Kopf, SpIds } from "../platform/ablage-sicher";

export interface AblageOrt {
  driveId: string;
  itemId: string;
  webUrl?: string;
  ids?: SpIds;
}

/** Gedrosselt bzw. nicht erreichbar: nichts gesendet bzw. keine Antwort, später erneut */
export type Gedrosselt = { gedrosselt: true };

/** Drive und Item der Ablage: schon bekannt (online gelesen, Projektordner), sonst über Adresse und Pfad */
async function placeOf(t: GraphTransport, s: State, rootId: ID): Promise<{ driveId: string; itemId: string } | null> {
  const root = s.fileRoots.find((r) => r.id === rootId);
  const storage = root?.storage;
  if (!root || !storage || storage.kind === "network" || !storage.url) return null;
  if (root.graph?.id && root.graph.extra?.driveId) return { driveId: root.graph.extra.driveId, itemId: root.graph.id };
  const project = root.projectId ? s.projects.find((p) => p.id === root.projectId && projectRootId(p.id) === rootId) : undefined;
  const folder = project?.graph?.extra;
  if (folder?.folderId && folder.driveId) return { driveId: folder.driveId, itemId: folder.folderId };
  if (storage.driveId && storage.itemId) return { driveId: storage.driveId, itemId: storage.itemId };
  const got = await resolveStorage({ ...t, maxWaitMs: 0, request: (req) => t.request({ ...req, maxWaitMs: 0 }) }, storage).catch(() => null);
  return got ? { driveId: got.driveId, itemId: got.itemId } : null;
}

const failed = (status: number, notSent?: boolean) => notSent || status === 429 || status === 503 || status === 0;

/** Ort samt Web-Adresse und SharePoint-Kennungen (für `odopen://sync`) */
export async function ablageOrtLesen(t: GraphTransport, s: State, rootId: ID): Promise<AblageOrt | Gedrosselt | null> {
  const place = await placeOf(t, s, rootId);
  if (!place) return null;
  const res = await t.request<{ id: string; webUrl?: string; sharepointIds?: SpIds }>({ method: "GET", path: `/drives/${place.driveId}/items/${place.itemId}?$select=id,webUrl,sharepointIds`, maxWaitMs: 0 });
  if (failed(res.status, res.notSent)) return { gedrosselt: true };
  if (res.status !== 200) return { ...place };
  return { ...place, webUrl: res.body.webUrl, ...(res.body.sharepointIds ? { ids: res.body.sharepointIds } : {}) };
}

/**
 * Oberste Ebenen online: Ordner und Dateien direkt im Ordner der Ablage und die Einträge in diesen Ordnern
 * (`folder.childCount`) – eine Anfrage, eine Seite.
 */
export async function ablageKopfLesen(t: GraphTransport, s: State, rootId: ID): Promise<(Kopf & { webUrl?: string }) | Gedrosselt | null> {
  const place = await placeOf(t, s, rootId);
  if (!place) return null;
  type Child = { id: string; name?: string; folder?: { childCount?: number }; file?: unknown };
  const res = await t.request<{ value?: Child[]; "@odata.nextLink"?: string }>({ method: "GET", path: `/drives/${place.driveId}/items/${place.itemId}/children?$select=id,name,folder,file&$top=999`, maxWaitMs: 0 });
  if (failed(res.status, res.notSent)) return { gedrosselt: true };
  if (res.status !== 200) return null;
  const k: Kopf = { ordner: 0, dateien: 0, darunter: 0 };
  for (const c of res.body.value ?? []) {
    // eigene Dateien der App (.bergwork) zählen nicht, wie lokal
    if (c.name?.startsWith(".")) continue;
    if (c.folder) {
      k.ordner += 1;
      k.darunter += c.folder.childCount ?? 0;
    } else k.dateien += 1;
  }
  if (res.body["@odata.nextLink"]) k.mehr = true;
  return k;
}

/**
 * Projektordner online (#381): Name und Namen der Einträge darin (eine Anfrage, höchstens die erste Seite). Für den
 * Rückfall „OneDrive zieht die Umbenennung nicht nach“ (platform/filesync.ts `checkRenames`): Nur wenn Microsoft 365
 * den Ordner nachweislich schon unter dem neuen Namen führt, benennt die App den lokalen Ordner selbst um.
 */
export async function projektordnerOnlineLesen(t: GraphTransport, s: State, rootId: ID): Promise<{ name: string; kinder: string[] } | Gedrosselt | null> {
  const root = s.fileRoots.find((r) => r.id === rootId);
  const project = root?.projectId ? s.projects.find((p) => p.id === root.projectId && projectRootId(p.id) === rootId) : undefined;
  const x = project?.graph?.extra;
  if (!x?.folderId || !x.driveId) return null;
  const res = await t.request<{ name?: string; children?: { name?: string }[] }>({ method: "GET", path: `/drives/${x.driveId}/items/${x.folderId}?$select=id,name&$expand=children($select=name)`, maxWaitMs: 0 });
  if (failed(res.status, res.notSent)) return { gedrosselt: true };
  if (res.status !== 200 || !res.body.name) return null;
  return { name: res.body.name, kinder: (res.body.children ?? []).map((c) => c.name ?? "").filter((n) => n && !n.startsWith(".")) };
}
