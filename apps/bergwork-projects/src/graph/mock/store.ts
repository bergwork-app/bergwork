// Datenhaltung des Mock-Graph-Servers: ein kleiner Microsoft-365-Mandant im Speicher.
// Objekte sehen aus wie in Graph (Feldnamen aus der offiziellen API), Hilfsfelder beginnen mit `_`.

export type Json = Record<string, any>;

export interface MockUser {
  id: string;
  displayName: string;
  mail: string;
  userPrincipalName: string;
  jobTitle?: string;
  mobilePhone?: string | null;
  businessPhones?: string[];
}

export interface MockMailbox {
  address: string;
  userId?: string;
  folders: Map<string, Json>;
  messages: Map<string, Json>;
  /** Delta-Protokoll: je Änderung Ordner + Nachricht */
  log: { seq: number; folder: string; id: string; type: "upsert" | "remove" }[];
  contacts: Map<string, Json>;
  /** Kontaktordner unter „Kontakte“ (`_parent` = übergeordneter Ordner); Kontakte darin tragen `_folder` */
  contactFolders?: Map<string, Json>;
  events: Map<string, Json>;
  /** Outlook-Hauptkategorien (`/outlook/masterCategories`) */
  categories?: Json[];
  /** Arbeitszeiten (`/mailboxSettings/workingHours`) */
  workingHours?: Json;
  /** weitere Kalender (der Standardkalender ist implizit); Termine darin tragen `_calendarId` */
  calendars?: Map<string, Json>;
  /** Delta-Protokoll der Termine in weiteren Kalendern */
  eventLog?: { seq: number; calendar: string; id: string; type: "upsert" | "remove" }[];
  /**
   * Freigabe für Kollegen wie Outlook: bearbeiten, lesen (canEdit false), `denied` = nur Frei/Gebucht (Standard in
   * Microsoft 365: calendarView 403, getSchedule liefert Zeiten), `limited` = Titel und Orte, `none` = gar nichts
   * (calendarView 403, getSchedule mit Fehler je Eintrag)
   */
  calendarAccess?: "edit" | "read" | "denied" | "limited" | "none";
  /** Farbe des Standardkalenders (`calendar.color`, Standard „auto“) */
  calendarColor?: string;
}

export interface MockDriveItem {
  id: string;
  name: string;
  parentId: string | null;
  folder?: boolean;
  mimeType?: string;
  /** Inhalt als Base64 */
  content?: string;
  version: number;
  /** Dateifassung ohne reine Metadatenänderungen */
  contentVersion?: number;
  createdDateTime: string;
  lastModifiedDateTime: string;
  lastModifiedBy?: string;
  /** Systemordner von OneDrive (Dokumente, Bilder …) */
  specialFolder?: string;
  /** Personen (Benutzer-IDs), für die das Element (samt Inhalt) über `invite` freigegeben ist */
  grants?: string[];
  /** Änderungszeit, die der Client der Datei mitgab (`fileSystemInfo`, OneDrive-Client: die der Platte); fehlt = Serverzeit */
  fileModified?: string;
  /** frühere Fassungen (Versionsverlauf von OneDrive/SharePoint), älteste zuerst */
  history?: { version: number; content?: string; lastModifiedDateTime: string; lastModifiedBy?: string }[];
}

/** Vor dem Ändern des Inhalts: bisherige Fassung in den Versionsverlauf (wie OneDrive/SharePoint, höchstens 50) */
export function keepVersion(item: MockDriveItem) {
  if (item.folder) return;
  item.history = [...(item.history ?? []), { version: item.version, content: item.content, lastModifiedDateTime: item.lastModifiedDateTime, lastModifiedBy: item.lastModifiedBy }].slice(-50);
}

export interface MockDrive {
  id: string;
  name: string;
  webUrl: string;
  rootId: string;
  items: Map<string, MockDriveItem>;
  /** Benutzer-ID (OneDrive) oder Gruppen-ID (Team-Ablage) */
  owner?: string;
}

export interface MockTenant {
  tenantId: string;
  personal: boolean;
  /**
   * Ordner liefern einen cTag (Inhalt samt aller Nachfahren). Laut driveItem-Doku nur OneDrive Personal; SharePoint und
   * OneDrive for Business geben ihn für Ordner nicht zurück. Fehlt = wie `personal`.
   */
  folderCTag?: boolean;
  organization: Json | null;
  users: Map<string, MockUser>;
  mailboxes: Map<string, MockMailbox>;
  team: (Json & { members: Json[]; channels: Map<string, Json & { messages: Map<string, Json> }> }) | null;
  /** weitere Teams des Mandanten (nicht das gemeinsame Bergwork-Team) – Teams-Ansicht zeigt alle Teams des Kontos */
  otherTeams: (Json & { members: Json[]; channels: Map<string, Json & { messages: Map<string, Json> }> })[];
  chats: Map<string, Json & { messages: Map<string, Json>; pinned: Map<string, string> }>;
  plans: Map<string, Json>;
  buckets: Map<string, Json>;
  tasks: Map<string, Json>;
  details: Map<string, Json>;
  todo: Map<string, { lists: Map<string, Json & { tasks: Map<string, Json> }> }>;
  /** OneNote je Besitzer („user:<id>“ bzw. Gruppen-ID) */
  onenote: Map<string, { notebooks: Map<string, Json>; sections: Map<string, Json>; pages: Map<string, Json>; /** Bilder/Dateien der Seiten (`…/resources/{id}/$value`) */ resources?: Map<string, { mime: string; b64: string }> }>;
  drives: Map<string, MockDrive>;
  /** SharePoint-Sites: „host:/sites/Name“ → Site mit Bibliotheken */
  sites: Map<string, { id: string; webUrl: string; drives: string[] }>;
  /** Gruppen-ID → Drive-ID */
  groupDrives: Map<string, string>;
  /** Benutzer-ID → OneDrive-ID */
  userDrives: Map<string, string>;
  /** Firmenpostfächer (Adresse), auf die niemand Vollzugriff hat (Probe → 403) */
  noAccess?: Set<string>;
  /** Benutzer-ID → Site-IDs, denen die Person in SharePoint folgt (`/me/followedSites`) */
  followedSites?: Map<string, string[]>;
  /** Drive-IDs, die `/search/query` noch nicht kennt (Suchindex hinkt hinterher) */
  unindexed?: Set<string>;
  /**
   * Einladungen wie Exchange zustellen: Termin mit Kollegen als Teilnehmer → Kopie in deren Kalender (gleiche iCalUId,
   * eigene ID, ohne die erweiterten Eigenschaften des Organisators); Änderungen des Organisators wandern mit
   */
  deliverInvites?: boolean;
  /**
   * Körper von createReply/createForward-Entwürfen. Nicht gegen echtes Exchange belegt (kein Mitschnitt mit Inhalt):
   * „outlook“ (Standard) mit Outlooks Marken `appendonsend`/`divRplyFwdMsg`, „ohne-ids“ nur Trennlinie + „From:“-Kopf,
   * „ohne-kopf“ nur der Körper des Originals – die App muss mit allen drei richtig senden
   */
  replyDraftHtml?: "outlook" | "ohne-ids" | "ohne-kopf" | "leer";
  /** PATCH entfernt `id`-Attribute aus HTML-Körpern (falls Exchange sie beim Speichern bereinigt) */
  stripBodyIds?: boolean;
  /**
   * Was Exchange an ANDERE verschicken würde (Einladung, Aktualisierung, Absage) – nur Mock-Nachbildung nach der
   * Microsoft-Doku (interne Notiz aussenwirkung-termine), nicht gegen echtes Microsoft 365 geprüft
   */
  post?: { art: "invite" | "update" | "cancel" | "mail" | "assign" | "response" | "message" | "reaction" | "team" | "share" | "channel"; an: string; von: string; betreff: string; via: string }[];
  seq: number;
}

export function emptyTenant(tenantId: string, personal: boolean): MockTenant {
  return {
    tenantId,
    personal,
    organization: null,
    users: new Map(),
    mailboxes: new Map(),
    team: null,
    otherTeams: [],
    chats: new Map(),
    plans: new Map(),
    buckets: new Map(),
    tasks: new Map(),
    details: new Map(),
    todo: new Map(),
    onenote: new Map(),
    drives: new Map(),
    sites: new Map(),
    groupDrives: new Map(),
    userDrives: new Map(),
    seq: 1,
  };
}

let idCounter = 0;
/** Deterministische, Graph-artige IDs */
export function mockId(prefix: string): string {
  idCounter += 1;
  const n = idCounter.toString(16).padStart(8, "0");
  return `${prefix}${n}`;
}
/**
 * Neue Element-ID in einem Laufwerk, die es dort noch nicht gibt. Der ID-Zähler ist global und wird je neuem Mandanten
 * zurückgesetzt (gleiche IDs je Lauf); arbeitet ein älterer Mandant im Hintergrund weiter (Abgleich eines vorigen
 * Tests), vergäbe er sonst vorhandene IDs neu – ein Ordner würde sein eigener Elternordner (Endlosschleife in `itemPath`).
 */
export function newItemId(d: MockDrive): string {
  let id = mockId("itm");
  while (d.items.has(id)) id = mockId("itm");
  return id;
}

export function resetIds() {
  idCounter = 0;
}

export function guid(n: number | string): string {
  let h = 2166136261;
  const s = String(n);
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  const hex = (h.toString(16).padStart(8, "0") + h.toString(16).padStart(8, "0").split("").reverse().join("")).repeat(2);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function mailbox(t: MockTenant, address: string, userId?: string): MockMailbox {
  const key = address.toLowerCase();
  let mb = t.mailboxes.get(key);
  if (!mb) {
    mb = { address, userId, folders: new Map(), messages: new Map(), log: [], contacts: new Map(), events: new Map() };
    t.mailboxes.set(key, mb);
  }
  return mb;
}

export function newDrive(t: MockTenant, name: string, webUrl: string, owner?: string): MockDrive {
  const id = `b!${mockId("drv")}`;
  const rootId = mockId("root");
  const now = new Date().toISOString();
  const drive: MockDrive = { id, name, webUrl, rootId, owner, items: new Map([[rootId, { id: rootId, name: "root", parentId: null, folder: true, version: 1, createdDateTime: now, lastModifiedDateTime: now }]]) };
  t.drives.set(id, drive);
  return drive;
}

export function driveChild(d: MockDrive, parentId: string, name: string): MockDriveItem | undefined {
  for (const item of d.items.values()) if (item.parentId === parentId && item.name.toLowerCase() === name.toLowerCase()) return item;
  return undefined;
}

export function drivePath(d: MockDrive, from: string, path: string, create = false, by?: string): MockDriveItem | undefined {
  let cur = d.items.get(from);
  for (const seg of path.split("/").filter(Boolean)) {
    if (!cur) return undefined;
    let next = driveChild(d, cur.id, decodeURIComponent(seg));
    if (!next && create) {
      const now = new Date().toISOString();
      next = { id: newItemId(d), name: decodeURIComponent(seg), parentId: cur.id, folder: true, version: 1, createdDateTime: now, lastModifiedDateTime: now, lastModifiedBy: by };
      d.items.set(next.id, next);
    }
    cur = next;
  }
  return cur;
}

export function putFile(d: MockDrive, parentId: string, name: string, content: string, mimeType: string, by?: string): MockDriveItem {
  const existing = driveChild(d, parentId, name);
  const now = new Date().toISOString();
  if (existing) {
    keepVersion(existing);
    existing.content = content;
    existing.mimeType = mimeType;
    existing.version += 1;
    existing.contentVersion = existing.version;
    existing.lastModifiedDateTime = now;
    existing.lastModifiedBy = by;
    return existing;
  }
  const item: MockDriveItem = { id: newItemId(d), name, parentId, mimeType, content, version: 1, createdDateTime: now, lastModifiedDateTime: now, lastModifiedBy: by };
  d.items.set(item.id, item);
  return item;
}

export const b64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
export const unb64 = (data: string) => {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
};

export function itemPath(d: MockDrive, item: MockDriveItem): string {
  const parts: string[] = [];
  let cur: MockDriveItem | undefined = item;
  const seen = new Set<string>();
  while (cur && cur.parentId) {
    // Zyklus (kaputter Mock-Zustand): laut abbrechen statt endlos laufen
    if (seen.has(cur.id)) throw new Error(`Mock-Laufwerk ${d.id}: Ordnerzyklus bei ${cur.id}`);
    seen.add(cur.id);
    parts.unshift(cur.name);
    cur = d.items.get(cur.parentId);
  }
  return parts.join("/");
}

/**
 * eTag eines driveItems wie SharePoint/OneDrive: `"{GUID},Version"`. Die GUID ist die, die Teams als `id` eines
 * Datei-Anhangs (`contentType: reference`) verlangt.
 */
export const itemGuid = (id: string) => guid(`item:${id}`).toUpperCase();
export const itemETag = (item: MockDriveItem) => `"{${itemGuid(item.id)}},${item.version}"`;

/** cTag eines Ordners: ändert sich mit Inhalt oder Metadaten jedes Nachfahren (driveItem-Doku, Hinweis zu Containern) */
export function folderCTag(d: MockDrive, item: MockDriveItem): string {
  const parts: string[] = [];
  const walk = (id: string) => {
    for (const x of d.items.values()) if (x.parentId === id) {
      parts.push(`${x.id}:${x.name}:${x.version}`);
      walk(x.id);
    }
  };
  walk(item.id);
  let h = 0;
  for (const ch of parts.sort().join("|")) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return `"c:{${itemGuid(item.id)}},${(h >>> 0).toString(16)}"`;
}

export function driveItemJson(t: MockTenant, d: MockDrive, item: MockDriveItem): Json {
  const by = item.lastModifiedBy ? t.users.get(item.lastModifiedBy) : undefined;
  const path = itemPath(d, item);
  const parentPath = path.split("/").slice(0, -1).join("/");
  return {
    id: item.id,
    name: item.name,
    eTag: itemETag(item),
    webUrl: item.parentId ? `${d.webUrl}/${path.split("/").map(encodeURIComponent).join("/")}` : d.webUrl,
    size: item.content ? Math.floor((item.content.length * 3) / 4) - (item.content.endsWith("==") ? 2 : item.content.endsWith("=") ? 1 : 0) : 0,
    createdDateTime: item.createdDateTime,
    lastModifiedDateTime: item.lastModifiedDateTime,
    ...(item.folder ? {} : { fileSystemInfo: { createdDateTime: item.createdDateTime, lastModifiedDateTime: item.fileModified ?? item.lastModifiedDateTime } }),
    ...(by ? { lastModifiedBy: { user: { id: by.id, email: by.mail, displayName: by.displayName } } } : {}),
    ...(item.parentId ? { parentReference: { driveId: d.id, id: item.parentId, path: `/drive/root:${parentPath ? `/${parentPath}` : ""}` } } : { root: {}, parentReference: { driveId: d.id } }),
    ...(item.specialFolder ? { specialFolder: { name: item.specialFolder } } : {}),
    ...(item.folder ? { folder: { childCount: [...d.items.values()].filter((x) => x.parentId === item.id).length } } : { file: { mimeType: item.mimeType ?? "application/octet-stream" } }),
    ...(item.folder ? ((t.folderCTag ?? t.personal) ? { cTag: folderCTag(d, item) } : {}) : { cTag: `"c:${itemGuid(item.id)},${item.contentVersion ?? 1}"` }),
  };
}
