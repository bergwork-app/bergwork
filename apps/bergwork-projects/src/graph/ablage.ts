// Ablage-Baustein, Microsoft-365-Seite (Einrichtung › „Wo liegen eure Projekte?“, ABLAUF.md Grundsatz 2/3):
// einen Ordner auf drei Wegen finden (Liste echter Ablagen, Ordner im Explorer, eingefügter Link), ihn mit echten
// Unterordnern und Brotkrumen bestätigen und als feste Drive-/Item-ID speichern. Dazu: liegt dort schon eine
// Einrichtung (beitreten statt überschreiben), Team aus der Bibliothek ableiten, Firmenpostfach und Kalender prüfen.
// Keine neue Berechtigung: Files.ReadWrite.All, Sites.Read.All, Mail.*.Shared, Calendars.*.Shared reichen.

import type { MailboxProbe, StorageLocation } from "../domain/types";
import { libraryParts, normalizeStorageLink, shareId, storageFromLocalPath, type SyncedRoot } from "../domain/storage-pick";
import { driveByUrl } from "./pull";
import type { GraphTransport } from "./types";
import { GraphError, get, getAll, getOrNull } from "./util";
import { appLog } from "../platform/applog";
import { t as tr } from "../i18n";
import "../i18n/einrichtung";

interface GItem {
  id: string;
  name: string;
  webUrl?: string;
  root?: unknown;
  folder?: { childCount?: number };
  file?: unknown;
  parentReference?: { id?: string; driveId?: string; path?: string };
  /** Verknüpfung („Zu Meine Dateien hinzufügen“): der eigentliche Ordner liegt in einem anderen Drive */
  remoteItem?: { id: string; name?: string; folder?: unknown; parentReference?: { driveId?: string } };
}

interface GDrive {
  id: string;
  name?: string;
  webUrl: string;
  driveType?: string;
  owner?: { user?: { displayName?: string; id?: string }; group?: { id?: string; displayName?: string } };
}

const ITEM = "id,name,webUrl,root,folder,file,parentReference,remoteItem";

/** Bestätigungsansicht eines Ordners: Ort, Brotkrumen, echte Unterordner */
export interface FolderView {
  location: StorageLocation;
  name: string;
  /** Ordner darüber (null = Wurzel der Bibliothek) */
  parentId: string | null;
  children: { id: string; name: string }[];
  /** Bibliothek gehört zu dieser Microsoft-365-Gruppe (Team) */
  groupId?: string;
}

export type FolderResult = { ok: true; view: FolderView } | { ok: false; reason: string; needLink?: boolean };

const drives = new Map<string, GDrive>();
let myDrive: string | undefined;

async function driveOf(t: GraphTransport, driveId: string): Promise<GDrive> {
  const hit = drives.get(driveId);
  if (hit) return hit;
  const d = await get<GDrive>(t, `/drives/${driveId}?$select=id,name,webUrl,driveType,owner`);
  drives.set(driveId, d);
  return d;
}

async function myDriveId(t: GraphTransport): Promise<string | undefined> {
  if (myDrive) return myDrive;
  const res = await t.request<{ id: string }>({ method: "GET", path: "/me/drive?$select=id" });
  myDrive = res.status === 200 ? res.body.id : undefined;
  return myDrive;
}

/** Für Tests: zwischengespeicherte Bibliotheken vergessen */
export function forgetDrives() {
  drives.clear();
  myDrive = undefined;
}

/** Pfad unterhalb der Bibliothekswurzel aus `parentReference.path` („/drives/x/root:/Extern“) + Name */
function pathBelowRoot(item: GItem): string[] {
  if (item.root !== undefined) return [];
  const parent = item.parentReference?.path ?? "";
  const below = parent.includes("root:") ? decodeURIComponent(parent.slice(parent.indexOf("root:") + 5)) : "";
  return [...below.split("/").filter(Boolean), item.name];
}

/** Ordner öffnen (Bestätigung): Ort mit Drive-/Item-ID, Brotkrumen, Unterordner (ohne „.bergwork“ & Co.) */
export async function openFolder(t: GraphTransport, driveId: string, itemId: string): Promise<FolderView> {
  const [item, drive, mine] = await Promise.all([get<GItem>(t, `/drives/${driveId}/items/${itemId}?$select=${ITEM}`), driveOf(t, driveId), myDriveId(t)]);
  const children = await getAll<GItem>(t, `/drives/${driveId}/items/${itemId}/children?$top=999&$select=id,name,folder,remoteItem`);
  const path = pathBelowRoot(item);
  const url = drive.webUrl.replace(/\/+$/, "");
  const own = !!mine && drive.id === mine;
  const parts = libraryParts(url);
  // Seite: Gruppe/Team bzw. Besitzer des OneDrive, sonst aus der Adresse
  const site = drive.owner?.group?.displayName || (drive.driveType === "business" || drive.driveType === "personal" ? drive.owner?.user?.displayName : "") || parts.site;
  const library = drive.name || parts.library;
  const personalOther = !own && (drive.driveType === "business" || drive.driveType === "personal");
  const location: StorageLocation = {
    kind: own ? "onedrive" : "sharepoint",
    site: site ?? "",
    library,
    path: path.join("/"),
    url,
    driveId,
    itemId: item.id,
    crumbs: [own ? "OneDrive" : site || library, ...(own ? [] : [library]), ...path].filter(Boolean),
    ...(personalOther ? { sharedBy: drive.owner?.user?.displayName ?? site } : {}),
  };
  return {
    location,
    name: item.root !== undefined ? library : item.name,
    parentId: item.root !== undefined ? null : (item.parentReference?.id ?? null),
    children: children.filter((c) => (c.folder || c.remoteItem?.folder) && !c.name.startsWith(".")).map((c) => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name, "de")),
    groupId: drive.owner?.group?.id,
  };
}

/** Wurzel einer Bibliothek öffnen */
export async function openLibrary(t: GraphTransport, driveId: string): Promise<FolderView> {
  const root = await get<{ id: string }>(t, `/drives/${driveId}/root?$select=id`);
  return openFolder(t, driveId, root.id);
}

/** Unterordner öffnen – folgt einer Verknüpfung (`remoteItem`) in das Drive, in dem der Ordner wirklich liegt */
export async function openChild(t: GraphTransport, driveId: string, childId: string): Promise<FolderView> {
  const item = await get<GItem>(t, `/drives/${driveId}/items/${childId}?$select=${ITEM}`);
  const remote = item.remoteItem;
  if (remote?.parentReference?.driveId) return openFolder(t, remote.parentReference.driveId, remote.id);
  return openFolder(t, driveId, item.id);
}

/**
 * Pfad Ordner für Ordner gehen (ab `itemId`), Verknüpfungen folgen. null = ein Teil fehlt (z. B. nur ein Unterordner
 * der Bibliothek synchronisiert: der lokale Pfad beginnt dann nicht an der Bibliothekswurzel).
 */
export async function walk(t: GraphTransport, driveId: string, itemId: string, segments: string[]): Promise<{ driveId: string; itemId: string } | null> {
  let cur = { driveId, itemId };
  for (const seg of segments) {
    const item = await getOrNull<GItem>(t, `/drives/${cur.driveId}/items/${cur.itemId}:/${encodeURIComponent(seg)}?$select=${ITEM}`);
    if (!item) return null;
    cur = item.remoteItem?.parentReference?.driveId ? { driveId: item.remoteItem.parentReference.driveId, itemId: item.remoteItem.id } : { driveId: cur.driveId, itemId: item.id };
  }
  return cur;
}

/**
 * Ordner aus dem Explorer → Ort in Microsoft 365, geprüft. Liegt er in keinem Sync-Ordner: Netzlaufwerk/lokal (ehrlich
 * so gekennzeichnet). Findet Microsoft 365 ihn nicht unter dem erkannten Pfad, wird über den Ordnernamen gesucht –
 * nur ein eindeutiger Treffer zählt, sonst „bitte Link einfügen“ (nicht raten).
 */
export async function folderFromLocalPath(t: GraphTransport | null, path: string, roots: SyncedRoot[], ownOneDrive: StorageLocation): Promise<FolderResult | { ok: true; network: StorageLocation }> {
  const loc = storageFromLocalPath(path, roots, ownOneDrive);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "hauptablage", `Explorer-Ordner → ${loc.kind}${loc.path ? " mit Unterordner" : ""} (${roots.length} Sync-Ordner bekannt)`);
  if (loc.kind === "network") return { ok: true, network: loc };
  if (!t) return { ok: false, reason: tr("einr.pick.offline") };
  const segments = loc.path.split("/").filter(Boolean);
  const drive: GDrive = loc.kind === "onedrive" ? await get<GDrive>(t, "/me/drive?$select=id,name,webUrl,driveType,owner") : await driveByUrl(t, loc.url);
  const root = await get<{ id: string }>(t, `/drives/${drive.id}/root?$select=id`);
  const hit = await walk(t, drive.id, root.id, segments);
  if (hit) return { ok: true, view: await openFolder(t, hit.driveId, hit.itemId) };
  // Teilweise synchronisiert: per Name suchen, Treffer muss mit dem lokalen Restpfad enden
  const name = segments.at(-1);
  if (name) {
    const res = await t.request<{ value: GItem[] }>({ method: "GET", path: `/drives/${drive.id}/search(q='${encodeURIComponent(name.replace(/'/g, "''"))}')?$select=${ITEM}&$top=50` });
    const tail = segments.join("/").toLowerCase();
    const found = res.status === 200 ? res.body.value.filter((x) => x.folder && x.name.toLowerCase() === name.toLowerCase() && pathBelowRoot(x).join("/").toLowerCase().endsWith(tail)) : [];
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "hauptablage", `Pfad nicht an der Bibliothekswurzel, Suche nach Ordnername: ${found.length} passende Treffer (HTTP ${res.status})`);
    if (found.length === 1) return { ok: true, view: await openFolder(t, drive.id, found[0]!.id) };
  }
  return { ok: false, reason: tr("einr.pick.ambiguous"), needLink: true };
}

/** Eingefügter Link (Freigabelink, Browser-Adresse) → Ordner, geprüft */
export async function folderFromLink(t: GraphTransport, raw: string): Promise<FolderResult> {
  const link = normalizeStorageLink(raw);
  if (!link) return { ok: false, reason: tr("storage.linkNotSharePoint") };
  const res = await t.request<GItem>({ method: "GET", path: `/shares/${shareId(link)}/driveItem?$select=${ITEM}` });
  if (res.status < 200 || res.status >= 300) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "hauptablage", `Link auflösen: HTTP ${res.status}`);
    return { ok: false, reason: res.status === 403 || res.status === 401 ? tr("storage.linkNoAccess") : tr("storage.linkNotFound", { status: res.status }) };
  }
  const item = res.body;
  const remote = item.remoteItem;
  if (remote?.parentReference?.driveId) return { ok: true, view: await openFolder(t, remote.parentReference.driveId, remote.id) };
  if (!item.folder && item.root === undefined) return { ok: false, reason: tr("storage.linkNotFolder") };
  if (!item.parentReference?.driveId) return { ok: false, reason: tr("storage.linkNotFound", { status: 0 }) };
  return { ok: true, view: await openFolder(t, item.parentReference.driveId, item.id) };
}

// ---------------------------------------------------------------- Einrichtung am Ort

/** Kopf einer gefundenen Einrichtung (für „Eingerichtet von Jonas am … – beitreten“) */
export interface SetupHeader {
  company: string;
  by?: string;
  at?: string;
  steward?: string;
}

/** Liegt in diesem Ordner schon eine Einrichtung (`.bergwork/einrichtung.json`)? */
export async function setupAt(t: GraphTransport, driveId: string, itemId: string): Promise<SetupHeader | null> {
  // kodierung-ok: eigene JSON-Datei der App (.bergwork/einrichtung.json, immer UTF-8)
  const res = await t.request<string>({ method: "GET", path: `/drives/${driveId}/items/${itemId}:/.bergwork/einrichtung.json:/content`, responseType: "text" });
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) throw new GraphError(res.status, String(res.status), tr("einr.pick.setupUnreadable"));
  try {
    const doc = (typeof res.body === "string" ? JSON.parse(res.body) : res.body) as { company?: { name?: string }; setup?: { origin?: { name?: string; at?: string }; steward?: { name?: string } } };
    return { company: doc.company?.name ?? "", by: doc.setup?.origin?.name, at: doc.setup?.origin?.at, steward: doc.setup?.steward?.name };
  } catch {
    return { company: "" };
  }
}

/**
 * Einrichtung an anderer Stelle derselben Bibliothek (Wegweiser an der Bibliothekswurzel zeigt dorthin)? Für „hier ist
 * schon eingerichtet – dieser beitreten“, bevor jemand eine zweite Firma in derselben Bibliothek anlegt (Prüfung
 * Übernahme 21.11.2026). null: kein Wegweiser, er zeigt auf diesen Ordner oder die Einrichtung dort ist nicht lesbar.
 */
export async function setupInLibrary(t: GraphTransport, driveId: string, itemId: string): Promise<{ header: SetupHeader; driveId: string; itemId: string } | null> {
  // kodierung-ok: eigene JSON-Datei der App (.bergwork/wegweiser.json, immer UTF-8)
  const res = await t.request<string>({ method: "GET", path: `/drives/${driveId}/root:/.bergwork/wegweiser.json:/content`, responseType: "text" });
  if (res.status !== 200) return null;
  let at: { driveId?: string; itemId?: string } | undefined;
  try {
    at = ((typeof res.body === "string" ? JSON.parse(res.body) : res.body) as { einrichtung?: { driveId?: string; itemId?: string } }).einrichtung;
  } catch {
    return null;
  }
  if (!at?.driveId || !at.itemId || (at.driveId === driveId && at.itemId === itemId)) return null;
  // still: Einrichtung: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
  const header = await setupAt(t, at.driveId, at.itemId).catch(() => null);
  return header ? { header, driveId: at.driveId, itemId: at.itemId } : null;
}

/** Team zur Bibliothek: die Microsoft-365-Gruppe, der die Bibliothek gehört – wenn das Konto in ihrem Team ist */
export function teamOfView(view: FolderView, teams: { id: string; name: string }[]): { id: string; name: string } | undefined {
  return view.groupId ? teams.find((x) => x.id === view.groupId) : undefined;
}

// ---------------------------------------------------------------- Proben (je Person, nicht je Rolle)

/** Firmenpostfach lesbar? 200 = ja, 403 = kein Vollzugriff, 404 = kein Postfach (Verteiler/Gruppe?) */
export async function probeMailbox(t: GraphTransport, address: string): Promise<MailboxProbe> {
  const res = await t.request({ method: "GET", path: `/users/${encodeURIComponent(address.trim())}/mailFolders/inbox?$select=id` });
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "einrichtung", `Postfach-Probe: HTTP ${res.status}`);
  if (res.status >= 200 && res.status < 300) return "ok";
  if (res.status === 403 || res.status === 401) return "forbidden";
  if (res.status === 404 || res.status === 400) return "notFound";
  return "error";
}

