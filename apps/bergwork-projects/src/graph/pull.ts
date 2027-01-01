// Lesen aus Microsoft 365: holt die Rohdaten aller Dienste (Mail mit Delta, Kalender inkl. Serien, Kontakte,
// Teams, Planner, OneNote, Projektablage in SharePoint, Bergwork-Dateien) als `GraphSnapshot`.
// Die Abbildung auf den Zustand macht map.ts. Delta-Links liegen im KeyValueStore.

import { boxThrottledFor, throttledFor } from "./throttle";
import type { PrefFile } from "../domain/account-prefs";
import { PREF_FILES } from "./prefs-sync";
import type { ID, JoinedSetup, ProjectDeletion, SetupProposal, SetupRoster, StorageLocation } from "../domain/types";
import { newerJoined } from "../domain/einrichtung";
import { parseRoster, rosterPath } from "./setup-roster";
import { readingStorage, setupHomeOf, type SetupHome } from "./setup-home";
import { ABLAGEN_FILE, parseAblagen, type AblagenDoc } from "../domain/ablagen";
import type { projektvorschau, OrdnerGelesen } from "./projektvorschau";
import { readDeletions } from "./deletions-file";
import type { Capabilities } from "./capabilities";
import type { GraphResponse, GraphTransport, KeyValueStore } from "./types";
import { msId } from "../domain/ms-pruefung";
import { EXPAND_EVENT_PROPS, EXPAND_MAIL_PROPS, EXPAND_PROPS, GraphError, MAIL_PROPS_VERSION, batchGet, delta, get, getAll, getOrNull, ok, trackDeltaKey, type DeltaResult } from "./util";
import { dateiOk, docLabel, fetchDoc, meldeUnlesbar } from "./doc-file";
import { pullTimeCalendar, type TimeCalendarContext, type TimeCalendarPull } from "./timecal";
import { FREEBUSY_INTERVAL, freeBusyWindow, getSchedule, type ScheduleBusy } from "./schedule";
import { documentsLibrary, projectsFolder, t as tr } from "../i18n";
import type { ParsedMime } from "./mime";
import { MAIL_DIR, type MailIndexDoc } from "./mailshare";
import { LINK_FILE, type EventLinkDoc } from "../domain/event-links";
import { MAIL_LINK_FILE, type MailLinkDoc } from "../domain/mail-links";
import { APP_FOLDER_FALLBACK, TEAM_FILE, type TeamDoc } from "./docs";
import { HOURS_DIR, hoursFile, type HoursPull } from "./hours-share";
import { NOTICE_DIR, type NoticePull } from "./notice-share";
import { appLog, errorText, heapMb, kurz, logInfo } from "../platform/applog";
import { setSyncDetail, setSyncProgress, type SyncStep } from "./progress";
import { runActivity, startActivity, storageShort } from "../platform/activity";
import { lastWakeInfo, noteAlive } from "../platform/wake";
import { pullChannels, teamOfStorage, type ChannelPull, type JoinedTeam, type TeamSource } from "./teams";

/** Erster Abgleich eines Postfachs: nur so viele Tage (schnell sichtbar), der Rest folgt beim nächsten Abgleich */
export const FIRST_MAIL_WINDOW_DAYS = 30;

/** Bereichsname (wie in `limited`) → Schritt der Verbindungsseite */
function stepOf(name: string): SyncStep {
  if (name === "mail") return "mail";
  if (name === "sharedMailbox") return "sharedMail";
  if (name.startsWith("calendar") || name === "timeCalendar") return "calendar";
  if (name === "projectsDrive" || name.startsWith("projectFolder:")) return "projects";
  if (name.includes("ontacts")) return "contacts";
  if (["team", "teamMembers", "channels", "chats"].includes(name)) return "teams";
  if (name === "planner" || name === "todo") return "tasks";
  if (name === "onenote") return "notes";
  if (name === "organization") return "account";
  return "files";
}

/** Anzahl für das Protokoll (nur Zahlen, nie Inhalte) */
function sizeOf(value: unknown): string {
  if (value == null) return "leer"; // i18n-ignore (Protokoll)
  if (Array.isArray(value)) return `${value.length} Einträge`; // i18n-ignore
  const v = value as { messages?: Record<string, { items: unknown[] }>; events?: unknown[]; items?: unknown[]; folders?: unknown[]; pulls?: unknown[]; listed?: unknown[] };
  // Planner: gelesene Pläne (von allen der Liste, wenn welche ausgelassen wurden)
  if (v.pulls) return `${v.pulls.length}${v.listed && v.listed.length !== v.pulls.length ? `/${v.listed.length}` : ""} Einträge`; // i18n-ignore
  if (v.messages) return `${Object.values(v.messages).reduce((n, r) => n + r.items.length, 0)} Mails in ${v.folders?.length ?? 0} Ordnern`; // i18n-ignore
  if (v.events) return `${v.events.length} Termine`; // i18n-ignore
  if (v.items) return `${v.items.length} Einträge`; // i18n-ignore
  return "ok";
}

// ---------------------------------------------------------------- Graph-Objekte (nur genutzte Felder)

export interface GEmail {
  emailAddress: { name?: string; address?: string };
}
export interface GProps {
  singleValueExtendedProperties?: { id: string; value: string }[];
}
export interface GUser {
  id: string;
  displayName: string;
  mail?: string | null;
  userPrincipalName?: string;
  jobTitle?: string | null;
  mobilePhone?: string | null;
  businessPhones?: string[];
}
export interface GMailFolder {
  id: string;
  displayName: string;
  parentFolderId?: string;
  childFolderCount?: number;
  /** von pull ergänzt: Standardordner */
  wellKnown?: string;
}
export interface GAttachment {
  id: string;
  name: string;
  contentType?: string;
  size: number;
  isInline?: boolean;
  /** `#microsoft.graph.fileAttachment` | `…itemAttachment` (eingebettete Mail/Termin) | `…referenceAttachment` (Link) */
  "@odata.type"?: string;
}
export interface GMessage extends GProps {
  id: string;
  conversationId: string;
  parentFolderId: string;
  subject?: string;
  body?: { contentType: string; content: string };
  from?: GEmail;
  replyTo?: GEmail[];
  toRecipients?: GEmail[];
  ccRecipients?: GEmail[];
  bccRecipients?: GEmail[];
  receivedDateTime?: string;
  sentDateTime?: string;
  isRead?: boolean;
  isDraft?: boolean;
  flag?: { flagStatus: "notFlagged" | "flagged" | "complete"; dueDateTime?: { dateTime: string; timeZone: string } };
  categories?: string[];
  hasAttachments?: boolean;
  changeKey?: string;
  webLink?: string;
  internetMessageId?: string;
  /** von pull ergänzt */
  attachments?: GAttachment[];
}
export interface GDateTime {
  dateTime: string;
  timeZone: string;
}
export interface GRecurrence {
  pattern: { type: string; interval: number; daysOfWeek?: string[]; dayOfMonth?: number; month?: number; firstDayOfWeek?: string; index?: string };
  range: { type: "endDate" | "noEnd" | "numbered"; startDate: string; endDate?: string; numberOfOccurrences?: number; recurrenceTimeZone?: string };
}
export interface GEvent extends GProps {
  id: string;
  subject?: string;
  start: GDateTime;
  end: GDateTime;
  isAllDay?: boolean;
  location?: { displayName?: string };
  locations?: { displayName?: string; locationType?: string; locationEmailAddress?: string }[];
  isOnlineMeeting?: boolean;
  attendees?: (GEmail & { type?: string; status?: { response?: string } })[];
  onlineMeeting?: { joinUrl?: string } | null;
  organizer?: GEmail;
  isOrganizer?: boolean;
  body?: { contentType: string; content: string };
  bodyPreview?: string;
  responseStatus?: { response?: string };
  recurrence?: GRecurrence | null;
  type?: "singleInstance" | "occurrence" | "exception" | "seriesMaster";
  seriesMasterId?: string;
  /** gleich in allen Kopien derselben Besprechung (bei Serien je Vorkommen verschieden) */
  iCalUId?: string;
  /** Vorkommen/Ausnahme einer Serie: ursprünglicher Beginn */
  originalStart?: string;
  sensitivity?: string;
  reminderMinutesBeforeStart?: number;
  isReminderOn?: boolean;
  showAs?: string;
  categories?: string[];
  changeKey?: string;
  webLink?: string;
  isCancelled?: boolean;
}
export interface GContact extends GProps {
  id: string;
  displayName?: string;
  companyName?: string;
  jobTitle?: string;
  emailAddresses?: { name?: string; address?: string }[];
  businessPhones?: string[];
  mobilePhone?: string | null;
  homePhones?: string[];
  businessAddress?: { street?: string; postalCode?: string; city?: string };
  personalNotes?: string;
  createdDateTime?: string;
  changeKey?: string;
}
export interface GTeamMember {
  id: string;
  userId?: string;
  displayName?: string;
  email?: string;
  roles?: string[];
}
export interface GChannel {
  id: string;
  displayName: string;
  description?: string;
  membershipType?: string;
  webUrl?: string;
}
export interface GChatMessage {
  id: string;
  replyToId?: string | null;
  createdDateTime: string;
  lastModifiedDateTime?: string;
  lastEditedDateTime?: string | null;
  deletedDateTime?: string | null;
  messageType?: string;
  from?: { user?: { id: string; displayName?: string } | null } | null;
  body: { contentType: "text" | "html"; content: string };
  reactions?: { reactionType: string; displayName?: string; user: { user?: { id: string } } }[];
  attachments?: { id: string; contentType: string; contentUrl?: string | null; name?: string | null; content?: string | null; thumbnailUrl?: string | null }[];
  /** Systemereignis (messageType „systemEventMessage“), z. B. Besprechung gestartet/beendet */
  eventDetail?: { "@odata.type"?: string; callDuration?: string | null } | null;
  webUrl?: string;
  etag?: string;
  replies?: GChatMessage[];
}
export interface GChat {
  id: string;
  topic?: string | null;
  chatType: "oneOnOne" | "group" | "meeting";
  webUrl?: string;
  /** Besprechungschat: Link zum Beitreten */
  onlineMeetingInfo?: { joinWebUrl?: string | null } | null;
  lastUpdatedDateTime?: string;
  members?: { userId?: string; displayName?: string; email?: string }[];
  messages?: GChatMessage[];
  pinnedMessages?: { id: string; message?: GChatMessage }[];
  /** Gelesen-Stand der angemeldeten Person (Teams, auf allen Geräten gleich) */
  viewpoint?: { isHidden?: boolean; lastMessageReadDateTime?: string } | null;
}
export interface GPlan {
  id: string;
  title: string;
  "@odata.etag"?: string;
}
export interface GBucket {
  id: string;
  name: string;
  planId: string;
  orderHint: string;
  "@odata.etag"?: string;
}
export interface GTask {
  id: string;
  planId: string;
  bucketId: string;
  title: string;
  orderHint?: string;
  percentComplete: number;
  priority?: number;
  dueDateTime?: string | null;
  createdDateTime?: string;
  createdBy?: { user?: { id?: string | null } | null } | null;
  completedDateTime?: string | null;
  assignments?: Record<string, unknown>;
  appliedCategories?: Record<string, boolean>;
  "@odata.etag"?: string;
}
/**
 * Von mir angelegt? (verlorene Antwort beim Anlegen: nur die eigene Aufgabe verknüpfen bzw. zurückhalten, nie die
 * gleichnamige eines Kollegen im selben Plan). Ohne Ersteller in der Antwort oder ohne eigene Objekt-ID wie bisher:
 * gleicher Titel, nach dem Einreihen entstanden.
 */
export function createdByMe(g: Pick<GTask, "createdBy">, myId: string | null | undefined): boolean {
  const by = g.createdBy?.user?.id;
  return !by || !myId || by.toLowerCase() === myId.toLowerCase();
}
export interface GTaskDetails {
  id: string;
  description?: string;
  checklist?: Record<string, { title: string; isChecked: boolean; orderHint?: string } | null>;
  references?: Record<string, { alias?: string; type?: string } | null>;
  "@odata.etag"?: string;
}
export interface GTodoList {
  id: string;
  displayName: string;
  wellknownListName?: string;
}
export interface GTodoTask {
  id: string;
  title: string;
  status: "notStarted" | "inProgress" | "completed" | "waitingOnOthers" | "deferred";
  importance?: "low" | "normal" | "high";
  body?: { content: string; contentType: string };
  dueDateTime?: GDateTime | null;
  reminderDateTime?: GDateTime | null;
  isReminderOn?: boolean;
  createdDateTime?: string;
  completedDateTime?: GDateTime | null;
  categories?: string[];
  checklistItems?: { id: string; displayName: string; isChecked: boolean }[];
  hasAttachments?: boolean;
  /** Dateien (ohne Inhalt; `undefined` = nicht gelesen) */
  attachments?: { id: string; name?: string; size?: number; contentType?: string }[];
  /** Links (`undefined` = nicht gelesen) */
  linkedResources?: { id: string; webUrl?: string | null; displayName?: string | null; applicationName?: string | null }[];
  "@odata.etag"?: string;
}
export interface GNotebook {
  id: string;
  displayName: string;
  links?: { oneNoteWebUrl?: { href: string }; oneNoteClientUrl?: { href: string } };
  sections?: GSection[];
  sectionGroups?: GSectionGroup[];
}
export interface GSectionGroup {
  id: string;
  displayName: string;
  sections?: GSection[];
  sectionGroups?: GSectionGroup[];
}
export interface GSection {
  id: string;
  displayName: string;
  links?: GNotebook["links"];
}
export interface GPage {
  id: string;
  title: string;
  createdDateTime?: string;
  lastModifiedDateTime?: string;
  order?: number;
  links?: GNotebook["links"];
  /** von pull ergänzt (nur geänderte Seiten) */
  content?: string;
}
export interface GDriveItem {
  id: string;
  cTag?: string;
  name: string;
  eTag?: string;
  webUrl?: string;
  size?: number;
  folder?: { childCount?: number };
  /** Systemordner von OneDrive (Dokumente, Bilder, App-Ordner …) */
  specialFolder?: { name?: string };
  file?: { mimeType?: string };
  createdDateTime?: string;
  lastModifiedDateTime?: string;
  lastModifiedBy?: { user?: { id?: string; email?: string; displayName?: string } };
  parentReference?: { id?: string; driveId?: string; path?: string };
  deleted?: unknown;
}

// ---------------------------------------------------------------- Snapshot

export interface MailboxPull {
  kind: "personal" | "shared";
  address: string;
  userId?: string;
  displayName: string;
  /** vollständige Ordnerliste */
  folders: GMailFolder[];
  /** je synchronisiertem Ordner (Graph-ID) Delta-Ergebnis */
  messages: Record<string, DeltaResult<GMessage>>;
  /** Nachrichten ab diesem Zeitpunkt sind vollständig */
  windowStart: string;
  /** Outlook-Hauptkategorien (`/outlook/masterCategories`); fehlt = nicht lesbar (Berechtigung MailboxSettings.Read) */
  categories?: { displayName: string; color: string }[];
  /** Arbeitszeiten (`/me/mailboxSettings` → `workingHours`, nur eigenes Postfach); fehlt = nicht lesbar */
  workingHours?: GWorkingHours;
  /**
   * Ordner (Graph-IDs), deren Delta ohne Bergwork-Eigenschaften liest (Microsoft lehnt $expand ab): Antwort-Kopfzeilen
   * liest der Hintergrund-Leser gezielt nach (#371, graph/kopf-nachlesen.ts)
   */
  ohneEigenschaften?: string[];
  /** Delta-Link vor diesem Lesen je Ordner (fehlt bei vollem Lesen): bleibt etwas liegen, gilt er wieder (`keepMailLinks`) */
  linksBefore?: Record<string, string>;
}

export interface GWorkingHours {
  daysOfWeek?: string[];
  /** „08:00:00.0000000“ */
  startTime?: string;
  endTime?: string;
  timeZone?: { name?: string };
}

export interface CalendarPull {
  ownerEmail: string;
  ownerUserId?: string;
  from: string;
  to: string;
  /** Einzeltermine und Ausnahmen im Zeitraum */
  instances: GEvent[];
  /** Serienmuster der Serien im Zeitraum */
  masters: GEvent[];
  /** Kalender anderer: Bearbeiten erlaubt (`calendar.canEdit`); fehlt = eigener Kalender */
  canEdit?: boolean;
  /** Farbe des Kalenders in Outlook (`calendar.color`/`hexColor`) – Startwert der Personenfarbe */
  color?: string;
  hexColor?: string;
}

export interface PlanPull {
  plan: GPlan;
  buckets: GBucket[];
  tasks: GTask[];
  details: Record<string, GTaskDetails>;
}

export interface TodoPull {
  list: GTodoList;
  tasks: GTodoTask[];
}

export interface NotebookPull {
  notebook: GNotebook;
  /** "me" oder Gruppen-ID (Team-Notizbuch) */
  owner: string;
  sections: (GSection & { pages: GPage[] })[];
  /** nur diese Abschnitte gelesen (Projekt mit eigenem Abschnitt), nicht das ganze Notizbuch (#307) */
  partialSections?: boolean;
}

/** Was die Notizen eines Projekts sind: Notizbuch bzw. Abschnitt (Graph-IDs) oder nur der Name (#307) */
export interface ProjectNotesTarget {
  owner: string;
  notebookId?: string;
  sectionId?: string;
  name?: string;
}

const PAGE_SELECT = "$select=id,title,createdDateTime,lastModifiedDateTime,order,links&$top=100";

/** Seitenlisten der Abschnitte (Inhalte nicht: die lädt die Seite beim Öffnen, graph/note-refresh.ts) */
async function sectionPages(t: GraphTransport, base: string, sections: GSection[]): Promise<(GSection & { pages: GPage[] })[]> {
  const failed: { index: number; status: number }[] = [];
  const pages = await batchGet<{ value: GPage[]; "@odata.nextLink"?: string }>(t, sections.map((s) => `${base}/sections/${s.id}/pages?${PAGE_SELECT}`), undefined, failed);
  // eine Seitenliste fehlt (gedrosselt, Fehler): nichts übernehmen – eine leere Liste hieße „alle Seiten weg“
  if (failed.length) throw new GraphError(failed[0]!.status || 429, "pagesNotRead", tr("sync.onenotePagesNotRead"));
  for (const res of pages) if (res?.["@odata.nextLink"]) res.value = [...res.value, ...(await getAll<GPage>(t, res["@odata.nextLink"]))];
  return sections.map((s, i) => ({ ...s, pages: pages[i]?.value ?? [] }));
}

/**
 * Notizen genau eines Projekts lesen, erst beim Klick auf „Notizen“ (#307, Rückmeldung 04.12.2026: Notizen erst
 * abfragen, wenn jemand sie im Projekt öffnet): das Notizbuch mit Abschnitten
 * und Seitenlisten bzw. nur den eigenen Abschnitt. `null`: nichts gefunden.
 */
export async function pullProjectNotes(t: GraphTransport, target: ProjectNotesTarget): Promise<NotebookPull | null> {
  const base = target.owner === "me" ? "/me/onenote" : `/groups/${target.owner}/onenote`;
  // eine Anfrage: Notizbücher mit Abschnitten (wie bisher im Abgleich), daraus nur das des Projekts
  const notebooks = await getAll<GNotebook>(t, `${base}/notebooks?$expand=sections,sectionGroups($expand=sections)`).catch((e: unknown) => {
    if (e instanceof GraphError && e.status === 400) return getAll<GNotebook>(t, `${base}/notebooks?$expand=sections`);
    throw e;
  });
  if (target.sectionId) {
    for (const nb of notebooks) {
      const sec = notebookSections(nb).find((x) => x.id === target.sectionId);
      if (sec) return { notebook: { ...nb, sections: undefined }, owner: target.owner, sections: await sectionPages(t, base, [sec]), partialSections: true };
    }
    return null;
  }
  const nb = notebooks.find((n) => (target.notebookId ? n.id === target.notebookId : n.displayName === target.name));
  if (!nb) return null;
  return { notebook: { ...nb, sections: undefined }, owner: target.owner, sections: await sectionPages(t, base, notebookSections(nb)) };
}

/** Alle Notizbücher (Notizen außerhalb eines Projekts), erst beim Klick auf „Notizen“ (#307) */
export async function pullAllNotes(t: GraphTransport, teamId: string | undefined, ctx: PullContext): Promise<NotebookPull[]> {
  return pullNotebooks(t, teamId, ctx, false);
}

export interface DocPull<T = unknown> {
  item: GDriveItem;
  /** null = unverändert seit letztem Abruf (ETag gleich) */
  json: T | null;
}

export interface ProjectsDrivePull {
  driveId: string;
  folderId: string;
  webUrl?: string;
  /** Projektordner (bei Tiefe > 0 aus den Gruppenordnern; `parentReference.id` = Elternordner) */
  folders: GDriveItem[];
  /** Gruppenordner zwischen Hauptablage und Projektordnern, Ebene für Ebene (`parentReference.id` = Elternordner) */
  groups?: GDriveItem[];
  /** Gruppenordner, deren Inhalt nicht gelesen werden konnte (Projekte darin gelten nicht als verschwunden) */
  unread?: string[];
  /** je Projektordner-ID die Metadatei .bergwork/projekt.json */
  metas: Record<string, DocPull>;
  /** je Projektordner-ID die geteilten Projektmails (.bergwork/mails/index.json, neue .eml gelesen) */
  mails?: Record<string, { index: DocPull<MailIndexDoc>; emls: Record<string, ParsedMime> }>;
  /**
   * Mail-Listen, die dieser Durchgang ganz gelesen hat (Element → ETag, Stichprobe). Erst nach dem Übernehmen ins
   * Gedächtnis (graph/sync.ts `rememberIndexes`) – ein verworfener Abgleich darf keine Liste als bekannt hinterlassen.
   */
  indexSeen?: Record<string, { etag: string; probe?: string }>;
  /**
   * je Projektordner-ID die Terminzuordnungen (.bergwork/termine.json, domain/event-links.ts); `item` null = sicher
   * nicht vorhanden (404). Fehlt der Ordner hier, wurde die Datei diesmal nicht gelesen (Fehler, Drosselung).
   */
  links?: Record<string, { item: GDriveItem | null; json: EventLinkDoc | null }>;
  /** ebenso die Mail-Zuordnungen (.bergwork/mails.json, domain/mail-links.ts) */
  mailLinks?: Record<string, { item: GDriveItem | null; json: MailLinkDoc | null }>;
  /** ebenso `.bergwork/projekt-team.json` (Stempel, Widersprüche, persönliche Projektkontakte; graph/docs.ts `TeamDoc`) */
  team?: Record<string, { item: GDriveItem | null; json: TeamDoc | null }>;
  /**
   * je Projektordner-ID die Stundendateien `.bergwork/zeiten/*.json` (graph/hours-share.ts); leer = kein Ordner bzw.
   * keine Datei. `json` null = unverändert (bekannter ETag) bzw. die eigene (nie gelesen). Fehlt der Ordner hier, wurde
   * diesmal nicht gelesen (Fehler, Drosselung) – der bekannte Stand bleibt.
   */
  hours?: Record<string, (HoursPull & { item: GDriveItem; own?: true })[]>;
  /** ebenso die Hinweis-Dateien `.bergwork/hinweise/*.json` („Benachrichtigen“, graph/notice-share.ts) */
  notices?: Record<string, (NoticePull & { item: GDriveItem; own?: true })[]>;
  /**
   * Ort des Überordners, wie Microsoft 365 ihn bei diesem Abgleich nennt (#333): Pfad in der Bibliothek aus
   * `parentReference.path` und Name, dazu seine Adresse. Weicht er vom gemerkten Ort ab, wurde der Ordner bzw. ein Ordner
   * darüber umbenannt oder verschoben – das Delta meldet das nicht als Änderung der Projektordner (graph/map.ts).
   */
  mainAt?: { path: string; webUrl?: string };
  /** Elemente, die das Delta dieses Abgleichs als gelöscht meldet (#333: gemerkte lokale Einträge mit dieser ID entfallen) */
  gone?: string[];
}

export interface FilesPull {
  rootId: string;
  driveId: string;
  rootItemId: string;
  items: GDriveItem[];
  /**
   * Ordner, deren Inhalt diesmal nicht lesbar war (403/404 u. a. auf die Teilanfrage, #326), ihr Elternordner listet sie
   * aber noch (bzw. die Ablage selbst, `rootItemId`): Ihr bisheriger Teilbaum bleibt (`applyFiles`), statt als gelöscht zu
   * gelten. Fehlt = alles gelesen.
   */
  unreadable?: string[];
  /** Auf der Lesegrenze stehen gebliebene Ordner sind nicht leer (#445). */
  deferred?: string[];
}

export interface GraphSnapshot {
  at: string;
  me: GUser;
  organization?: { displayName: string; verifiedDomains?: { name: string; isDefault?: boolean }[]; street?: string | null; postalCode?: string | null; city?: string | null; state?: string | null; countryLetterCode?: string | null };
  /** gemeinsames Team (Firmenteam) und woher es stammt */
  team?: { id: string; displayName: string; webUrl?: string; source?: TeamSource };
  /** alle Teams des Kontos (Auswahl in der Einrichtung) */
  joinedTeams?: { id: string; displayName: string; driveUrl?: string; driveName?: string; driveId?: string; rootId?: string }[];
  members?: GTeamMember[];
  /** Das gewählte gemeinsame Team ist nicht (mehr) unter den eigenen Teams – nur, wenn `/me/joinedTeams` gelesen wurde */
  teamMissing?: { id: string; name?: string };
  /** Gruppen, die das Konto besitzt (`/me/ownedObjects`, nur ohne gelesene Teamrollen): Team-Besitzer erkennen */
  ownedGroups?: string[];
  /** Wo die Einrichtung gelesen wurde: `<driveId>/<itemId>` (Hauptablage), `team:<id>` (alte Lage), `approot` */
  setupAnchor?: string;
  /** Fundort der Einrichtung in der Hauptablage mit aktuellem Pfad (graph/setup-home.ts); gilt vor `setup.projectsStorage` */
  setupHome?: SetupHome;
  /** gemerkte Einrichtung, wie dieser Abruf sie nahm (neuerer Stand aus Gerät und `einstellungen.json`) */
  joinedSetup?: JoinedSetup;
  /** gefunden über die gemerkte Einrichtung (sonst Hauptablage dieses Geräts bzw. Suche) */
  setupViaJoined?: boolean;
  /** Einrichtung in der Hauptablage, aber ohne Wegweiser an der Bibliothekswurzel (Kollegen finden sie nicht) */
  signMissing?: boolean;
  /** Ablageort, zu dem `projectsDrive` gelesen wurde */
  projectsDriveOf?: StorageLocation;
  /** der Abgleich hat nach dem Wegweiser gesehen (`PullContext.checkSign`) */
  signProbed?: boolean;
  /** der Abgleich hat SharePoint-Seiten bzw. Microsoft Search nach der Einrichtung durchsucht (`PullContext.searchSites`) */
  sitesSearched?: boolean;
  /** Beitrittsmarken an der Hauptablage: Entra-IDs (fehlt = nicht gelesen) und wo sie liegen */
  joined?: { ids: string[]; anchor: string };
  /** Chats und Nachrichten (Chats, Kanäle) in diesem Abgleich gelesen (sonst nur die Kanalliste) */
  teamsRead?: boolean;
  /** nach einer zweiten Einrichtung gesucht (`PullContext.checkRival`): gefunden bzw. `null` = keine */
  rivalSetup?: RivalSetup | null;
  /**
   * Mitarbeiterliste an der Hauptablage (graph/setup-roster.ts): `roster` undefined = unverändert (ETag), null = keine
   * Datei; fehlt das Feld ganz, wurde nicht gelesen (dann bleibt der letzte Stand)
   */
  roster?: { etag?: string; roster?: SetupRoster | null; /** von Hand unlesbar gemacht: nicht überschreiben (graph/doc-file.ts) */ unreadable?: true };
  /**
   * `.bergwork/ablagen.json` neben der Einrichtung (domain/ablagen.ts): `doc` undefined = unverändert (ETag), null = keine
   * Datei; `broken` = nicht lesbar (letzter Stand bleibt, nie überschrieben); fehlt das Feld, wurde nicht gelesen
   */
  ablagen?: { etag?: string; doc?: AblagenDoc | null; broken?: true };
  /**
   * Gelöschte Projekte an der Hauptablage (`.bergwork/geloescht.json`, graph/project-delete.ts): `entries` undefined =
   * unverändert (ETag), null = keine Datei; fehlt das Feld, wurde nicht gelesen (letzter Stand bleibt)
   */
  deletions?: { etag?: string; entries?: Record<ID, ProjectDeletion> | null };
  /** Vorschläge der Kollegen (`PullContext.readProposals`); undefined = nicht gelesen */
  proposals?: SetupProposal[];
  /** Konto des Verwalters existiert nicht mehr (Entra-ID bzw. Adresse); fehlt = vorhanden oder nicht geprüft */
  stewardDeleted?: string;
  /** Verwalter wurde geprüft (auch wenn vorhanden) – sonst bleibt der letzte Stand */
  stewardChecked?: boolean;
  /** Einrichtung am bekannten Ort nicht gefunden: nur die Datei fehlt (`.bergwork` gelöscht) bzw. der Ordner selbst */
  setupLost?: "file" | "folder";
  mailboxes: MailboxPull[];
  calendars: CalendarPull[];
  contacts: { mailbox: string; items: GContact[] }[];
  /** Kanäle aller Teams des Kontos */
  channels?: ChannelPull[];
  /** Teams, deren Kanäle gelesen wurden (nur dort darf ein fehlender Kanal „gelöscht“ heißen) */
  channelTeams?: string[];
  chats?: GChat[];
  plans?: PlanPull[];
  /**
   * alle Pläne der Teamliste, auch die diesmal nicht gelesenen (gedrosselt/gestört): ein ausgelassener Plan gilt nicht als
   * verschwunden (seine Aufgaben blieben sonst einen Abgleich lang „gelöscht“). Fehlt = wie `plans`
   */
  plansListed?: string[];
  todo?: TodoPull[];
  notebooks?: NotebookPull[];
  projectsDrive?: ProjectsDrivePull;
  /**
   * persönliche Projekt-Überordner (domain/project-bases.ts), gleiche Form; `sharedWith`: wer den Ordner außer mir
   * noch sieht (Namen/Adressen, Freigabelinks als „link:anonymous“ bzw. „link:organization“); fehlt = nicht lesbar
   */
  personalDrives?: (ProjectsDrivePull & { baseId: string; sharedWith?: string[] })[];
  docs: { setup?: DocPull; personal?: DocPull; time?: DocPull; /** Einstellungen, die dem Konto folgen (graph/prefs-sync.ts); json null = unverändert */ prefs?: Partial<Record<PrefFile, { etag?: string; json: unknown }>> };
  files?: FilesPull[];
  /** Zeitkalender „Bergwork Zeiten“ (Zeitsegmente, Delta) */
  timeCalendar?: TimeCalendarPull;
  /** übersprungen wegen fehlender Berechtigung/Einrichtung */
  limited: string[];
  /** Kalender der Kollegen, die nicht freigegeben sind (403/404, Mailadressen) */
  calendarsDenied?: string[];
  /**
   * Frei/Gebucht der Kollegen, deren Kalender `calendarView` mit 403 ablehnt (Outlook „Kann sehen, wann ich beschäftigt
   * bin“): eine `getSchedule`-Anfrage je Abgleich für alle zusammen (#178). Je Adresse die belegten Zeiten oder
   * `denied` (auch Frei/Gebucht verweigert); fehlt eine Adresse, war keine Aussage möglich (alter Stand bleibt).
   */
  freeBusy?: { from: string; to: string; schedules: { email: string; busy?: ScheduleBusy[]; denied?: boolean }[] };
  /** Ergebnis je Microsoft-Prüfung aus diesem Abruf (domain/ms-pruefung.ts, Kennung → ok/Status/Code) */
  checks?: Record<string, { ok: boolean; status?: number; code?: string; temp?: boolean; teil?: "freeBusy" | "limited" | "none" }>;
  /** Planner des Firmenteams: gelesen oder warum nicht (Aufgaben › Alle nennt die Lücke, domain/tasks-access.ts) */
  plannerRead?: "ok" | "noTeam" | "notMember" | "denied" | "temporary";
}

export interface PullContext {
  /** Erster Abgleich ohne vorhandene Projekte: Ordner direkt nach der Einrichtung lesen. */
  projectsFirst?: boolean;
  vorschau?: ReturnType<typeof projektvorschau>;
  /** Abschluss nach dem Übernehmen des Stands (sync.ts): Aktivitäten, die erst dann „Fertig“ sind */
  onApplied?: (() => void)[];
  /** „Erneut versuchen“ einer fehlgeschlagenen Arbeit (Abgleich neu starten) */
  retry?: () => void;
  /** eigene Stundendatei im Projektordner (`<Entra-ID>.json`): nie gelesen, nur ihr ETag (graph/hours-share.ts) */
  ownHoursFile?: string;
  caps: Capabilities;
  /** Name des gemeinsamen Teams (leer → über .bergwork/einrichtung.json in den Teams suchen) */
  teamName?: string;
  /** bekanntes Team (Graph-ID) */
  teamId?: string;
  /** Verwalter der Einrichtung, wenn nicht ich selbst: Konto noch da? (Probe ohne neue Berechtigung) */
  steward?: { aad?: string; email: string };
  /** Adressen der auf diesem Gerät vom OneDrive-Client synchronisierten Bibliotheken (Einrichtung suchen) */
  syncedLibraries?: string[];
  /** Verwalter-Gerät: prüfen, ob an der Bibliothekswurzel der Hauptablage ein Wegweiser liegt */
  checkSign?: boolean;
  /** noch keine Einrichtung: auch gefolgte SharePoint-Seiten und Microsoft Search durchsuchen (sync.ts drosselt) */
  searchSites?: boolean;
  /** einmal je Start: gibt es neben der eigenen eine zweite Einrichtung (Teams, synchronisierte Bibliotheken)? */
  checkRival?: boolean;
  /** Verwalter-Gerät: Vorschläge der Kollegen lesen (graph/setup-join.ts) */
  readProposals?: boolean;
  /** gemerkte Firmen-Einrichtung dieser Person (Stand dieses Geräts; `einstellungen.json` liest der Abruf selbst) */
  joinedSetup?: JoinedSetup;
  /** ETag der zuletzt gelesenen Mitarbeiterliste (`.bergwork/mitarbeiter.json`): gleich = Inhalt nicht neu lesen */
  rosterEtag?: string;
  /** ETag der zuletzt gelesenen `.bergwork/ablagen.json`: gleich = Inhalt nicht neu lesen */
  ablagenEtag?: string;
  /** ETag der zuletzt gelesenen Liste gelöschter Projekte (`.bergwork/geloescht.json`) */
  deletionsEtag?: string;
  /** Herkunft des bekannten Teams (bleibt beim Wiederfinden über die ID erhalten) */
  teamSource?: TeamSource;
  /** Einrichtung ausdrücklich „Ohne Team“: kein Firmenteam raten (Hauptablage, Name) – Planner wartet auf die Wahl */
  noTeam?: boolean;
  sharedMailbox?: string;
  projectsStorage?: StorageLocation;
  /** Projekte liegen so viele Ebenen unter der Hauptablage (0 = direkt; Ebenen darüber = Gruppen) */
  projectDepth?: number;
  /** persönliche Projekt-Überordner in Microsoft 365 (lokale/Netzlaufwerk-Ordner liest das Gerät selbst) */
  personalBases?: { id: string; storage: StorageLocation; depth: number }[];
  /** zusätzliche Kalender (E-Mail-Adressen der Kollegen) */
  calendars: string[];
  /** Dateien online lesen (mobil/ohne Sync) – je Wurzel der Ablageort */
  onlineRoots: { rootId: string; storage: StorageLocation }[];
  mailWindowDays: number;
  /** erster Abgleich eines Postfachs nur so viele Tage (0 = gleich das ganze Fenster) */
  firstMailWindowDays?: number;
  calendarFrom: string;
  calendarTo: string;
  /** Chats und Teams-Nachrichten lesen (fehlt = ja); sonst nur die Kanalliste (#216: alle 5 min statt jede Minute) */
  teamsMessages?: boolean;
  /** OneNote (Notizbücher, Seitenlisten, Inhalte) lesen (fehlt = ja); sonst bleibt der bekannte Stand (#307) */
  notes?: boolean;
  /** Zeitsegmente mit dem Outlook-Zeitkalender abgleichen (fehlt = aus) */
  timeCalendar?: TimeCalendarContext;
  /** ETags/Änderungszeiten, die schon im Zustand sind (spart Inhaltsabrufe) */
  known: {
    pageModified(graphId: string): string | undefined;
    docEtag(graphId: string): string | undefined;
    sharedMail?(projectFolderId: string, file: string): boolean;
    /** Planner-Aufgabe im Zustand: ETag der Aufgabe und ob ihre Details schon gelesen sind (spart Detail-Abrufe) */
    task?(graphId: string): { etag?: string; details: boolean } | undefined;
    /** Plan steht schon im Zustand (ein Projekt nennt ihn): nach einem Neustart reihum statt alle auf einmal (#372) */
    plan?(planId: string): boolean;
  };
  /** Gedächtnis über Abgleiche hinweg (graph/sync.ts, je Sitzung): fehlt = alles jedes Mal voll lesen */
  memo?: PullMemo;
  /** Uhr (Tests) */
  now?: () => number;
  /** ETag der zuletzt übernommenen ansichten.json/chat.json (domain/account-prefs.ts) */
  prefEtags?: Partial<Record<PrefFile, string>>;
  /** Datenbibliothek „berg:work-Daten“ gefunden (#344, graph/datenbibliothek.ts): eigenes Delta für den Zustand */
  daten?: PullDaten;
}

/** Was der Durchgang über die Datenbibliothek wissen muss (#344) */
export interface PullDaten {
  driveId: string;
  /** Ordner der Datenbibliothek → Ordner mit `.bergwork` (gelernt beim Lesen) */
  ankerVon(dirId: string | undefined): string | undefined;
  merkeOrdner(dirId: string, anker: string): void;
  /** Geräte mit alter Fassung aktiv: deren Änderungen in `.bergwork/` in die Datenbibliothek nachziehen */
  alte(): boolean;
  /** graph/datenbibliothek-pflege.ts `nachziehen` (nachgeladen): betroffene Ordner */
  nachziehen(t: GraphTransport, driveId: string, items: GDriveItem[]): Promise<string[]>;
}

// ---------------------------------------------------------------- Abgleich im Büro (Drosselung, Hänger, Anfragen)

/** Lesen im Abgleich wartet bei Drosselung höchstens so lange; länger gedrosselte Teile holt der nächste Abgleich */
export const SYNC_MAX_WAIT_MS = 5000;
/** Kein Bereich darf den Abgleich länger aufhalten; danach gilt er als vorübergehend gestört (nächster Abgleich) */
export const AREA_DEADLINE_MS = 10 * 60_000;
/** Details unveränderter Planner-Aufgaben: je Abgleich höchstens dieser Anteil neu (alle spätestens nach 5 Abgleichen) */
export const DETAILS_ROTATION = 5;
/** Pläne ohne Anlass spätestens nach so vielen Abgleichen neu lesen */
export const PLAN_ROTATION = 10;
/** Reihum erst ab so vielen Plänen (wenige Pläne: jeder Abgleich liest alle, wie bisher) */
export const PLAN_ROTATION_FROM = 12;
/**
 * Projektordner trotz Delta spätestens nach dieser Zeit wieder voll lesen (Sicherheitsnetz). Bis 0.1.75 10 min – mit
 * ~600 Anfragen je Durchgang allein 6 volle Durchgänge je Stunde (#327); Änderungen liest seither das Delta gezielt nach.
 */
export const DRIVE_FULL_MS = 60 * 60_000;
/** Gezielt nachlesen bis zu so vielen Projektordnern (bzw. der Hälfte der Projekte), darüber voll */
const TARGETED_MIN = 20;
/** Gedrosselte Projektordner (#327): Pause mindestens so lang (bzw. Retry-After), bei Wiederholung doppelt bis AREA_PAUSE_MAX_MS */
export const DRIVE_THROTTLE_PAUSE_MS = 5 * 60_000;
export function drivePauseMs(retryAfterMs: number, fails: number): number {
  return Math.max(retryAfterMs, Math.min(DRIVE_THROTTLE_PAUSE_MS * 2 ** Math.max(0, fails - 1), AREA_PAUSE_MAX_MS));
}

/** Stand eines voll gelesenen Projekt-Überordners: Delta-Link des Laufwerks und was zu ihm gehört */
interface DriveMemo {
  deltaLink: string;
  /** gelesene Ordner → „Name|Elternordner“ (leer = unbekannt: Hauptablage, .bergwork-, Mail-Ordner) */
  folders: Map<string, string>;
  /** Hauptablage und Gruppenordner: ein neuer Ordner darin ist ein neues Projekt bzw. eine neue Gruppe */
  containers: Set<string>;
  /** Projektordner und ihre .bergwork-Ordner: ein neuer .bergwork- bzw. Mail-Ordner darin zählt */
  projectDirs: Set<string>;
  /** gelesene Dateien (projekt.json, Mail-Index, Zuordnungen, projekt-team.json, Stundendateien) */
  files: Set<string>;
  /** Stunden- und Hinweis-Ordner (`.bergwork/zeiten`, `.bergwork/hinweise`): eine neue Datei darin zählt */
  hourDirs?: Set<string>;
  /** gemerkte Dateien und innere Ordner (.bergwork, Mail-, Stunden-, Hinweis-Ordner) → Projektordner (#327) */
  owners: Map<string, string>;
  pull: ProjectsDrivePull;
  /** Zeit des letzten vollen Durchgangs */
  at: number;
  /** Projektordner, die zuletzt nicht ganz gelesen wurden: der nächste Takt liest sie gezielt nach */
  pending?: Set<string>;
  /** gedrosselt beim letzten Lesen: bis dahin nichts fragen (wachsend wie die Bereichspause) */
  hold?: { until: number; fails: number };
  /** Delta der Datenbibliothek (#344): Laufwerk und Link fürs nächste Mal */
  daten?: { driveId: string; link: string };
}

export interface PullMemo {
  /** Planner-Aufgabe → wann ihre Details zuletzt gelesen wurden */
  detailsAt: Map<string, number>;
  /** Planner-Plan → wann er zuletzt gelesen wurde (Pläne reihum) */
  plansAt?: Map<string, number>;
  /** Pläne, deren projekt.json sich im letzten Abgleich geändert hat (Kollege hat in berg:work etwas geändert): sofort */
  hotPlans?: Set<string>;
  /** Planner-Aufgabe → ETag der Aufgabe, als ihre Details gelesen wurden (auch für Aufgaben, die nicht im Zustand stehen) */
  detailsEtag?: Map<string, string>;
  /** je Projekt-Überordner (`driveId:itemId:Tiefe`) */
  drives: Map<string, DriveMemo>;
  /** ausgelassene Bereiche nach bleibendem Fehler (`pullAll` guard) */
  pauses?: Map<string, AreaPause>;
  /** letzte Verwalter-Prüfung mit Antwort „Konto da“ (pullAll) */
  steward?: { who: string; at: number };
  /** geteilte Mail-Listen (`.bergwork/mails/index.json`): Element → ETag und Zeit, als sie ganz gelesen wurde */
  indexEtags?: Map<string, { etag: string; at: number; probe?: string }>;
}

/** Unveränderte index.json spätestens nach dieser Zeit trotzdem neu lesen (Sicherheitsnetz, falls ein Abgleich verworfen wurde) */
const INDEX_REREAD_MS = 30 * 60_000;

/**
 * Nach dem Übernehmen eines Abgleichs: ganz gelesene Mail-Listen als bekannt merken. Nicht, solange eigene Änderungen an
 * geteilten Mails unterwegs sind – deren Einträge hat das Übernehmen ausgelassen (eigene Änderung wartet), sie müssen
 * beim nächsten Durchgang wieder gelesen werden.
 */
export function rememberIndexes(memo: PullMemo, seen: ProjectsDrivePull["indexSeen"], at: number): void {
  for (const [id, v] of Object.entries(seen ?? {})) (memo.indexEtags ??= new Map()).set(id, { ...v, at });
}

/**
 * Mail-Liste eines Projektordners unverändert und ihr Inhalt schon im Zustand? ETag wie beim letzten vollständigen
 * Lesen, nicht zu alt, und eine ihrer Mails steht im Zustand (sonst – Neubeginn, Kontowechsel – neu lesen).
 * `now` null: ohne Altersgrenze (Delta-Weg, #372 – das Sicherheitsnetz `INDEX_REREAD_MS` gilt nur im vollen Durchgang)
 */
function indexKnown(ctx: PullContext, folder: string, item: GDriveItem, now: number | null): boolean {
  const seen = item.eTag ? ctx.memo?.indexEtags?.get(item.id) : undefined;
  return !!seen && seen.etag === item.eTag && (now === null || now - seen.at < INDEX_REREAD_MS) && (!seen.probe || !!ctx.known.sharedMail?.(folder, seen.probe));
}

export const createPullMemo = (): PullMemo => ({ detailsAt: new Map(), drives: new Map(), pauses: new Map() });

/** Lesen im Abgleich: GET und $batch warten bei Drosselung höchstens `SYNC_MAX_WAIT_MS` (graph/throttle.ts) */
export function readingTransport(t: GraphTransport, maxWaitMs = SYNC_MAX_WAIT_MS): GraphTransport {
  return {
    request: (req) => t.request(req.method === "GET" || req.path === "/$batch" ? { maxWaitMs, ...req } : req),
    ...(t.uploadChunk ? { uploadChunk: t.uploadChunk.bind(t) } : {}),
    ...(t.uploadStatus ? { uploadStatus: t.uploadStatus.bind(t) } : {}),
    maxWaitMs,
  };
}

/** Verwalter-Konto noch da? Antwortet Microsoft „da“, erst nach dieser Zeit wieder fragen */
const STEWARD_RECHECK_MS = 6 * 60 * 60_000;

/**
 * Zeitgrenze für einen Bereich des Abgleichs (ein hängender Schritt hielt im Büro alles 10–20 Stunden auf). Schlaf des
 * Rechners zählt nicht: beim Aufwachen feuert die Uhr sofort, die Anfragen setzt graph/http.ts neu an – dann bekommt
 * der Bereich die volle Zeit noch einmal.
 */
export function deadline<T>(p: Promise<T>, ms: number, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seenWake = lastWakeInfo();
  const limit = new Promise<never>((_, reject) => {
    const fire = () => {
      noteAlive();
      const wake = lastWakeInfo();
      if (wake !== seenWake) {
        seenWake = wake;
        timer = setTimeout(fire, ms);
        return;
      }
      // i18n-ignore (Protokoll)
      reject(new Error(`${name}: nach ${Math.round(ms / 1000)} s abgebrochen (hängt), nächster Abgleich versucht es wieder`));
    };
    timer = setTimeout(fire, ms);
  });
  // still: verspätetes Ergebnis/Fehler des abgebrochenen Bereichs
  p.catch(() => undefined);
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

export const MSG_SELECT =
  "id,conversationId,parentFolderId,subject,body,from,replyTo,toRecipients,ccRecipients,bccRecipients,receivedDateTime,sentDateTime,isRead,isDraft,flag,categories,hasAttachments,changeKey,webLink,internetMessageId";
export const EVENT_SELECT =
  "id,subject,start,end,isAllDay,location,locations,isOnlineMeeting,onlineMeeting,attendees,organizer,isOrganizer,body,responseStatus,recurrence,type,seriesMasterId,reminderMinutesBeforeStart,isReminderOn,showAs,categories,changeKey,webLink,isCancelled,iCalUId,originalStart,sensitivity";
const DRIVE_SELECT = "id,name,eTag,cTag,webUrl,size,folder,file,createdDateTime,lastModifiedDateTime,lastModifiedBy,parentReference";
const UTC = { prefer: 'outlook.timezone="UTC"' };

/** Standardordner, deren Nachrichten Bergwork nicht zeigt */
const SKIP_FOLDERS = ["junkemail", "outbox", "conversationhistory", "syncissues", "conflicts", "localfailures", "serverfailures", "scheduled", "searchfolders", "clutter"];
const SHOW_FOLDERS = ["inbox", "sentitems", "drafts", "archive", "deleteditems"];

/**
 * Frei/Gebucht für alle Kollegen mit verweigertem Kalender in einer Anfrage (bis 20 Adressen je Anfrage, graph/schedule.ts).
 * Nur lesend, keine Außenwirkung. Die Prüfstelle erfährt, was freigegeben ist: Frei/Gebucht, Titel und Orte, oder nichts.
 */
async function pullFreeBusy(t: GraphTransport, snapshot: GraphSnapshot, emails: string[], guard: <T>(name: string, fn: () => Promise<T>) => Promise<T | undefined>, now: number) {
  const { from, to } = freeBusyWindow(now);
  const list = await guard("calendarFreeBusy", () => getSchedule(t, emails, from, to, FREEBUSY_INTERVAL));
  if (!list) return;
  const schedules: NonNullable<GraphSnapshot["freeBusy"]>["schedules"] = [];
  for (const r of list) {
    const c = snapshot.checks?.[msId("kalender", r.email)];
    if (r.busy) {
      schedules.push({ email: r.email, busy: r.busy });
      if (c && !c.ok) c.teil = r.busy.some((x) => x.subject || x.location) ? "limited" : "freeBusy";
    } else if (r.error && r.error !== "missing") {
      schedules.push({ email: r.email, denied: true });
      if (c && !c.ok) c.teil = "none";
    }
  }
  snapshot.freeBusy = { from: from.toISOString(), to: to.toISOString(), schedules };
}

/** Ergebnis einer Prüfung aus dem Abruf merken (ohne Fehler = ok; Netz/Drosselung/Störung = ohne Aussage) */
function check(snap: GraphSnapshot, id: string, fail: { status: number; code?: string } | undefined) {
  (snap.checks ??= {})[id] = !fail ? { ok: true } : { ok: false, status: fail.status, ...(fail.code ? { code: fail.code } : {}), ...(fail.status === 429 || fail.status >= 500 || !fail.status ? { temp: true } : {}) };
}

/**
 * Bereiche, die mit einem bleibenden Fehler (400/403/404) scheitern, eine Weile auslassen: 5 min, dann doppelt so
 * lang bis 30 min. Im Büro scheiterten OneNote und eine verschwundene Ablage bei jedem Abgleich (jede Minute) neu.
 * Ausgelassen gilt wie gescheitert: nichts wird gelöscht, `limited` bleibt. Nie: Grundbereiche (Konto, Einrichtung,
 * Team) und der eigene Kalender. Kollegenkalender nur bei 403 und nur CALENDAR_PAUSE_MS (fest, nicht verdoppelt): Seit
 * #178 kommen deren Zeiten über `getSchedule`, `calendarView` scheiterte im Büro bei jedem Abgleich neu (#219); eine neue
 * Freigabe zeigt sich damit spätestens nach 15 min (Gesamtliste #163: nie dauerhaft „nicht freigegeben“).
 * „Neu prüfen“ (sync.ts `refreshAccess`) hebt alle Pausen auf.
 */
interface AreaPause {
  until: number;
  fails: number;
  fail: { status: number; code?: string };
  /** Pause folgt der Sperre dieses Dienstes (graph/throttle.ts, #332): endet mit ihr */
  service?: string;
  /** … für dieses Postfach (Adresse bzw. `me`, #338) */
  box?: string;
}
const NEVER_PAUSE = new Set(["organization", "team", "personal", "setup"]);
const AREA_PAUSE_MS = 5 * 60_000;
const AREA_PAUSE_MAX_MS = 30 * 60_000;
const CALENDAR_PAUSE_MS = 15 * 60_000;
/**
 * Kollegenkalender bleibt verweigert (#372, Rückmeldung 21.12.2026: alle 15 min derselbe 403, 49-mal in Folge): die Pause
 * verdoppelt sich bis zu einem Tag – praktisch einmal je Start bzw. Tag. „Neu prüfen“ und eine gelungene Prüfung heben
 * sie sofort auf (`clearAreaPause`).
 */
export const CALENDAR_PAUSE_MAX_MS = 24 * 3_600_000;

/**
 * Bereich nur teilweise gelesen, weil Microsoft 365 Teilanfragen gedrosselt hat (#321): nichts übernehmen, der Bereich
 * pausiert bis Retry-After (`retryAfterMs`, 0 = keine Angabe → der nächste Takt liest gleich neu).
 */
export class ThrottledRead extends GraphError {
  /** `backoff`: Pause mindestens `DRIVE_THROTTLE_PAUSE_MS`, wachsend bei Wiederholung (Projektordner, #327) */
  constructor(status: number, readonly retryAfterMs: number, message: string, readonly backoff = false) {
    super(status, "throttled", message);
  }
}

/**
 * Kollegenkalender nicht (ganz) freigegeben: 403, oder 404 ErrorItemNotFound – Exchange antwortet auf `calendarView`
 * eines fremden Kalenders ohne Ordnerrecht mit „not found in the store“ (die Live-Prüfung findet dann Frei/Gebucht).
 */
export function calendarDenied(status: number, code: string | undefined): boolean {
  return status === 403 || (status === 404 && code === "ErrorItemNotFound");
}

export function clearAreaPauses(memo: PullMemo): void {
  memo.pauses?.clear();
}

/** Eine Pause aufheben („Neu prüfen“ an einem Kollegenkalender, #219); Groß-/Kleinschreibung der Adresse egal */
export function clearAreaPause(memo: PullMemo, name: string): void {
  for (const key of [...(memo.pauses?.keys() ?? [])]) if (key.toLowerCase() === name.toLowerCase()) memo.pauses!.delete(key);
}

/**
 * Dienst eines Bereichs des Abgleichs (graph/throttle.ts `serviceOf`), für die Pause bei Drosselung (#332). Nur
 * Inhaltsbereiche; Konto, Team, Einrichtung und persönliche Einstellungen laufen immer (`NEVER_PAUSE` und Anker).
 * Projektordner (`projectsDrive`, `projectFolder:`) pausieren über ihre eigene Sperre aus #327 (`DriveMemo.hold`, mit
 * Retry-After aus graph/throttle.ts), nicht hier.
 */
export function serviceOfArea(name: string): string | undefined {
  const n = name.toLowerCase();
  if (n === "mail" || n === "sharedmailbox") return "mail";
  if (n.startsWith("calendar") || n === "timecalendar") return "calendar";
  if (n === "channels" || n === "chats" || n === "teammembers" || n === "channelmessages") return "teams";
  if (n === "planner") return "planner";
  if (n === "onenote") return "onenote";
  if (n === "todo") return "todo";
  if (n === "contacts" || n === "sharedcontacts") return "contacts";
  if (n.startsWith("files:")) return "drive";
  return undefined;
}

/**
 * Postfach eines Bereichs des Abgleichs (#338: Outlook drosselt je Postfach, graph/throttle.ts `gateOf`): `me` für das
 * eigene, die Adresse für Kollegenkalender und das Firmenpostfach, sonst nichts (Sperre des ganzen Dienstes).
 */
export function boxOfArea(name: string, sharedMailbox?: string): string | undefined {
  const n = name.toLowerCase();
  if (n === "mail" || n === "calendar" || n === "timecalendar" || n === "contacts" || n === "calendarfreebusy") return "me";
  if (n.startsWith("calendar:")) return name.slice("calendar:".length);
  if (n === "sharedmailbox" || n === "sharedcontacts") return sharedMailbox;
  return undefined;
}

/**
 * Wache je Bereich des Abgleichs: Protokoll (Dauer, Anzahl, Fehler), Frist je Bereich, Pausen nach wiederholtem
 * 400/403/404 (`areaPauses`), gestörte Bereiche in `limited` statt Abbruch (nur 401 bricht ab). Auch die Nachlese neuer
 * Online-Ablagen (#318) läuft darüber.
 */
export function areaGuard(ctx: Pick<PullContext, "now">, limited: string[], areaPauses: Map<string, AreaPause>, melde: (name: string) => void = (name) => setSyncProgress(stepOf(name), undefined, name), sharedMailbox: () => string | undefined = () => undefined): <T>(name: string, fn: () => Promise<T>) => Promise<T | undefined> {
  return async <T>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
    // Protokoll je Bereich: Dauer, Anzahl, Fehler (Bereichsnamen mit Adresse werden in applog gekürzt)
    const started = Date.now();
    const paused = areaPauses.get(name);
    if (paused && (paused.service ? boxThrottledFor(paused.service, paused.box) > SYNC_MAX_WAIT_MS : paused.until > (ctx.now?.() ?? Date.now()))) {
      limited.push([403, 404].includes(paused.fail.status) ? name : tr("sync.temporary", { name }));
      return undefined;
    }
    // Dienst bzw. Postfach gedrosselt (Retry-After, Dauerdrosselung; #332, #338): der ganze Bereich pausiert bis zum Ende
    // der Sperre, statt jede seiner Anfragen einzeln auszulassen
    const service = serviceOfArea(name);
    const box = boxOfArea(name, sharedMailbox());
    const held = service ? boxThrottledFor(service, box) : 0;
    if (held > SYNC_MAX_WAIT_MS) {
      areaPauses.set(name, { until: (ctx.now?.() ?? Date.now()) + held, fails: paused?.fails ?? 0, fail: { status: 429, code: "throttled" }, service, ...(box ? { box } : {}) });
      limited.push(tr("sync.temporary", { name }));
      // i18n-ignore (Protokoll, nicht für Nutzer)
      logInfo("abgleich", `${name}: ausgelassen für ${Math.round(held / 1000)} s (${service} gedrosselt)`);
      return undefined;
    }
    melde(name);
    try {
      const out = await deadline(fn(), AREA_DEADLINE_MS, name);
      logInfo("abgleich", `${name}: ${sizeOf(out)} in ${Date.now() - started} ms`);
      if (paused) areaPauses.delete(name);
      return out;
    } catch (error) {
      // Ein gestörter Bereich bricht nicht den ganzen Abruf ab; gelöscht wird nur in tatsächlich gelesenen Bereichen.
      // Auch unerwartete Fehler (Daten, die anders aussehen als gedacht) bleiben im Bereich – nur eine abgelaufene
      // Anmeldung (401) beendet den Abruf.
      if (error instanceof GraphError && error.status === 401) throw error;
      const status = error instanceof GraphError ? error.status : 0;
      // gedrosselt (#321): Pause bis Retry-After, danach liest der nächste Takt den Bereich ganz neu
      if (error instanceof ThrottledRead) {
        limited.push(tr("sync.temporary", { name }));
        const fails = (paused?.fails ?? 0) + 1;
        const ms = error.backoff ? drivePauseMs(error.retryAfterMs, fails) : error.retryAfterMs;
        areaPauses.set(name, { until: (ctx.now?.() ?? Date.now()) + ms, fails, fail: { status, code: error.code } });
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `${name}: ausgelassen für ${Math.round(ms / 1000)} s (HTTP ${status}, gedrosselt${error.backoff ? `, ${fails}. Mal in Folge: ${error.message}` : ""})`);
        return undefined;
      }
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog(status ? "warn" : "error", "abgleich", `${name}: Fehler nach ${Date.now() - started} ms – ${status ? `HTTP ${status} ${error instanceof GraphError ? error.code : ""} ${(error as Error).message}` : errorText(error)}`);
      limited.push([403, 404].includes(status) ? name : tr("sync.temporary", { name }));
      // gedrosselt ohne eigene Behandlung im Bereich (#332): Pause bis zum Ende der Sperre des Dienstes
      const heldNow = (status === 429 || status === 503) && service ? boxThrottledFor(service, box) : 0;
      if (heldNow > 0) {
        areaPauses.set(name, { until: (ctx.now?.() ?? Date.now()) + heldNow, fails: (paused?.fails ?? 0) + 1, fail: { status, code: (error as GraphError).code }, service, ...(box ? { box } : {}) });
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `${name}: ausgelassen für ${Math.round(heldNow / 1000)} s (HTTP ${status}, ${service} gedrosselt)`);
        return undefined;
      }
      const colleagueCalendar = name.startsWith("calendar:");
      if ([400, 403, 404].includes(status) && !NEVER_PAUSE.has(name) && (!name.startsWith("calendar") || (colleagueCalendar && calendarDenied(status, (error as GraphError).code)))) {
        const fails = (paused?.fails ?? 0) + 1;
        const ms = colleagueCalendar ? Math.min(CALENDAR_PAUSE_MS * 2 ** (fails - 1), CALENDAR_PAUSE_MAX_MS) : Math.min(AREA_PAUSE_MS * 2 ** (fails - 1), AREA_PAUSE_MAX_MS);
        areaPauses.set(name, { until: (ctx.now?.() ?? Date.now()) + ms, fails, fail: { status, code: (error as GraphError).code } });
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `${name}: ausgelassen für ${Math.round(ms / 60_000)} min (HTTP ${status}, ${fails}. Fehlschlag in Folge)`);
      }
      return undefined;
    }
  };
}

/** Holt alles; einzelne Bereiche, die an Berechtigungen scheitern, landen in `limited` */
export async function pullAll(t: GraphTransport, ctx: PullContext, kv: KeyValueStore): Promise<GraphSnapshot> {
  const limited: string[] = [];
  const begun = Date.now();
  // ohne Gedächtnis (Tests, Einzelabruf): keine Pausen über diesen Abruf hinaus
  const areaPauses = ctx.memo?.pauses ?? new Map<string, AreaPause>();
  // Planner, Projektordner, Kanäle: gedrosselte Teile auslassen statt den Abgleich bis zu 2 min aufzuhalten
  const reading = readingTransport(t);
  // Die Einrichtung darf länger warten. Bei schon überschrittenem Lesebudget den großen
  // Projektabruf trotzdem erst im nächsten Durchgang beginnen.
  const drivePause = throttledFor("/drives/");
  // `ctx` bekommt das Firmenpostfach erst aus der Einrichtung (unten): die Wache liest es jeweils frisch
  const guard = areaGuard(ctx, limited, areaPauses, undefined, () => ctx.sharedMailbox);

  setSyncProgress("account");
  const me = await get<GUser>(t, "/me?$select=id,displayName,mail,userPrincipalName,jobTitle,mobilePhone,businessPhones");
  // eigene Stundendatei im Projektordner: nie lesen (graph/hours-share.ts)
  if (me.id) ctx.ownHoursFile ??= hoursFile(me.id);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  logInfo("abgleich", `Start: Konto ${ctx.caps.account}, Fähigkeiten ${Object.entries(ctx.caps).filter(([, v]) => v === true).map(([k]) => k).join(",")}`);
  const organization = ctx.caps.account === "personal" ? undefined : await guard("organization", async () => (await get<{ value: GraphSnapshot["organization"][] }>(t, "/organization?$select=displayName,verifiedDomains,street,postalCode,city,state,countryLetterCode")).value[0]);

  // Einrichtung zuerst (ABLAUF.md Grundsatz 3: die Hauptablage ist der Anker), dann das Team daraus
  const caps = ctx.caps;
  // Teams des Kontos vollständig (ohne Parameter, F: `$select/$top` lieferte 400). undefined = nicht gelesen (gestört/
  // keine Berechtigung) – dann bleiben Teamrollen, wie sie sind (H)
  const joinedRead: JoinedTeam[] | undefined = caps.teams ? await guard("team", async () => teamDrives(t, await getAll<{ id: string; displayName: string; webUrl?: string }>(t, "/me/joinedTeams"))) : undefined;
  const listed = { ok: !!joinedRead };
  const joinedTeams: JoinedTeam[] = joinedRead ?? [];
  const docs: GraphSnapshot["docs"] = {};
  // persönliche Einstellungen vor der Suche: dort steht, mit welcher Einrichtung diese Person verbunden ist – ein neues
  // Gerät (bzw. eines mit veraltetem Stand) nimmt zuerst diese, nie still eine frühere eigene
  const personal = caps.onedrive ? ((await guard("personal", () => pullAppDoc(t, "einstellungen.json", ctx))) ?? undefined) : undefined; // i18n-ignore (Dateiname)
  const joinedSetup = newerJoined(ctx.joinedSetup, joinedOf(personal?.json));
  ctx = { ...ctx, joinedSetup };
  const setupTrace: SearchTrace = { checked: [], problems: [] };
  let found = caps.onedrive ? await guard("setup", () => findSetup(t, ctx, joinedTeams, setupTrace)) : undefined;
  // gemerkte nicht lesbar (Rechte, gedrosselt, offline): eine frühere eigene nicht stattdessen nehmen
  const myAddress0 = (me.mail ?? me.userPrincipalName ?? "").toLowerCase();
  const foundOrigin = (found?.doc.json as { setup?: { origin?: { at?: string; email?: string } } } | null | undefined)?.setup?.origin;
  if (found && setupTrace.joinedUnreadable && joinedSetup?.originAt && foundOrigin?.at && foundOrigin.at !== joinedSetup.originAt && foundOrigin.email?.toLowerCase() === myAddress0) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "abgleich", "gemerkte Einrichtung nicht lesbar – eine frühere eigene wird nicht stattdessen genommen");
    found = undefined;
  }
  if (found) docs.setup = found.doc;
  // am bekannten Ort nichts: fehlt nur die Datei (Verwalter legt sie neu an) oder der ganze Ordner (Hauptablage weg)?
  const known = ctx.projectsStorage;
  const lost = !found && !setupTrace.movedUnreadable && !setupTrace.joinedUnreadable && caps.onedrive && known?.driveId && known.itemId ? await guard("setupLost", async () => ((await getOrNull<{ id: string }>(t, `/drives/${known.driveId}/items/${known.itemId}?$select=id`)) ? ("file" as const) : ("folder" as const))) : undefined;
  // Beitrittsmarken (wer ist verbunden): nur an der Hauptablage; nicht lesbar = unbekannt (nichts falsch melden)
  let joined: { ids: string[]; anchor: string } | undefined;
  if (found?.anchor.includes("/")) {
    try {
      joined = await readJoined(t, found.anchor);
    } catch (error) {
      if (error instanceof GraphError && error.status === 401) throw error;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "abgleich", `Beitrittsmarken nicht lesbar: ${error instanceof GraphError ? `HTTP ${error.status} ${error.code}` : errorText(error)}`);
    }
  }
  // Mitarbeiterliste der Einrichtung (nur an der Hauptablage; nicht lesbar = letzter Stand bleibt)
  const roster = found?.anchor.includes("/") && caps.account === "work" ? await guard("setupRoster", () => readRoster(t, found.anchor, ctx.rosterEtag)) : undefined;
  // Unternehmensablage und weitere Projektordner (neben der Einrichtung; nicht lesbar = letzter Stand bleibt)
  const ablagenAt = found && caps.account === "work" ? setupPath(found.anchor, caps.account)?.replace(/einrichtung\.json$/, ABLAGEN_FILE) : undefined;
  const ablagen = ablagenAt ? await guard("ablagen", () => readAblagen(t, ablagenAt, ctx.ablagenEtag)) : undefined;
  // Gelöschte Projekte („Projekt löschen…“, domain/project-delete.ts): wer was gelöscht hat (nicht lesbar = letzter Stand)
  const deletions = found?.anchor.includes("/") && caps.account === "work" ? await guard("projectDeletions", () => readDeletions(t, found.anchor, ctx.deletionsEtag)) : undefined;
  const setupTeam = (found?.doc.json as { setup?: { teamId?: string } } | null | undefined)?.setup?.teamId;
  const team = caps.teams ? pickTeam(ctx, joinedTeams, setupTeam ?? ctx.teamId, found?.teamId) : undefined;
  if (caps.onedrive) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    docs.personal = personal;
    docs.time = (await guard("time", () => pullAppDoc(t, "zeiten.json", ctx))) ?? undefined;
    // ansichten.json, chat.json: unveränderter ETag → Inhalt nicht neu lesen
    docs.prefs = {};
    for (const f of PREF_FILES) {
      const d = await guard("personal", () => pullAppDoc(t, `${f}.json`, { ...ctx, known: { ...ctx.known, docEtag: () => ctx.prefEtags?.[f] } }));
      if (d) docs.prefs[f] = { etag: d.item.eTag, json: d.json };
    }
  }

  // Erster Abruf auf diesem Gerät: Firmenpostfach steht erst in der Einrichtungsdatei
  const setupDoc = docs.setup?.json as { company?: { sharedMailbox?: string } } | null | undefined;
  ctx = { ...ctx, sharedMailbox: ctx.sharedMailbox ?? setupDoc?.company?.sharedMailbox };
  // zweite Einrichtung (anderer Ursprung) neben der gefundenen: sichtbar machen statt still zwei Firmen (einmal je Start)
  const rival = found && ctx.checkRival && caps.account === "work" ? await guard("setupRival", () => findRival(t, ctx, joinedTeams, found, !setupTrace.sitesSearched, { address: me.mail ?? me.userPrincipalName ?? "", joined: joined?.ids ?? [] })) : undefined;
  const proposals = found && ctx.readProposals && ctx.projectsStorage?.driveId ? await guard("setupProposals", () => pullProposals(t, ctx.projectsStorage!)) : undefined;
  const home = setupHomeOf(found?.anchor, found?.doc.item);
  const snapshot: GraphSnapshot = { at: new Date().toISOString(), me, organization, team, joinedTeams: listed.ok ? joinedTeams.map(({ id, displayName, driveUrl, driveId, rootId }) => ({ id, displayName, driveUrl, driveId, rootId })) : undefined, mailboxes: [], calendars: [], contacts: [], docs, limited, setupAnchor: found?.anchor, ...(home ? { setupHome: home } : {}), ...(joinedSetup ? { joinedSetup } : {}), ...(found?.viaJoined ? { setupViaJoined: true } : {}), ...(found?.signMissing ? { signMissing: true } : {}), ...(found?.signProbed ? { signProbed: true } : {}), ...(setupTrace.sitesSearched ? { sitesSearched: true } : {}), ...(joined ? { joined } : {}), ...(roster ? { roster } : {}), ...(ablagen ? { ablagen } : {}), ...(deletions ? { deletions } : {}), ...(lost ? { setupLost: lost } : {}), ...(rival !== undefined ? { rivalSetup: rival } : {}), ...(proposals ? { proposals } : {}) };

  // Team-Bibliotheken, Einrichtung, persönliche Ausnahmen und Löschungen stehen fest.
  // Mailordner, Kanäle und Aufgaben werden erst in applySnapshot zugeordnet. Die gezielte
  // Plan-Nachlese unten wartet weiterhin auf Projektdateien UND Planner.
  async function readProjectDrives() {
    // Hauptablage: aus dem Zustand, beim ersten Abruf aus der Einrichtungsdatei; persönlich immer OneDrive/Projekte
    const setupJson = (docs.setup?.json as { setup?: { projectsStorage?: StorageLocation; projectDepth?: number } } | null)?.setup;
    // gilt, wo die Einrichtung gefunden wurde (graph/setup-home.ts) – nie mitten im Ablagewechsel
    let storage = readingStorage(ctx.projectsStorage ?? setupJson?.projectsStorage, home);
    ctx.projectDepth ??= setupJson?.projectDepth;
    if (caps.account === "personal" && storage?.kind !== "onedrive") storage = { kind: "onedrive", site: me.displayName, library: documentsLibrary(), path: projectsFolder(), url: "" };
    // Netzlaufwerk/lokaler Ordner: liest das Gerät selbst (features/projects/localCandidates.ts), nicht Microsoft 365
    if (caps.onedrive && storage && storage.kind !== "network" && (storage.kind === "onedrive" || caps.sharepoint)) {
      snapshot.projectsDrive = await guard("projectsDrive", () => readingProjects("projects:main", storage!, ctx, async (p) => {
        if (drivePause > SYNC_MAX_WAIT_MS) throw new ThrottledRead(429, throttledFor("/drives/"), "throttled", true);
        return pullProjectsDrive(reading, storage!, ctx, undefined, p, snapshot);
      }));
      if (snapshot.projectsDrive) snapshot.projectsDriveOf = storage;
      else ctx.vorschau?.verwerfen();
    }
    // persönliche Projekt-Überordner: dieselbe Logik je Ordner, dazu wer ihn außer mir noch sieht (Freigaben)
    if (caps.onedrive && ctx.personalBases?.length) {
      snapshot.personalDrives = [];
      for (const b of ctx.personalBases) {
        if (b.storage.kind === "network" || (b.storage.kind === "sharepoint" && !caps.sharepoint)) continue;
        const d = await guard(`projectFolder:${b.id}`, () => readingProjects(`projects:${b.id}`, b.storage, ctx, (p) => pullProjectsDrive(reading, b.storage, ctx, b.depth, p, snapshot, b.id)));
        if (!d) {
          ctx.vorschau?.verwerfen();
          continue;
        }
        // still: Lesehilfe: bei Fehler bleibt der bekannte Stand; fehlende Rechte meldet `limited`
        const perms = await getOrNull<{ value: { roles?: string[]; grantedToV2?: { user?: { displayName?: string; email?: string } }; grantedToIdentitiesV2?: { user?: { displayName?: string; email?: string } }[]; link?: { scope?: string } }[] }>(t, `/drives/${d.driveId}/items/${d.folderId}/permissions`).catch(() => null);
        const others = new Set<string>();
        for (const p of perms?.value ?? []) {
          if (p.roles?.includes("owner")) continue;
          // Freigabelinks als Kennung „link:anonymous“ / „link:organization“ (die Oberfläche übersetzt)
          if (p.link?.scope === "anonymous" || p.link?.scope === "organization") others.add(`link:${p.link.scope}`);
          for (const u of [p.grantedToV2?.user, ...(p.grantedToIdentitiesV2 ?? []).map((x) => x.user)]) if (u && (u.email ?? "").toLowerCase() !== (me.mail ?? me.userPrincipalName ?? "").toLowerCase()) others.add(u.displayName || u.email || "");
        }
        snapshot.personalDrives.push({ ...d, baseId: b.id, ...(perms ? { sharedWith: [...others].filter(Boolean) } : {}) });
      }
    }
  }
  if (ctx.projectsFirst) await readProjectDrives();

  // Verwalter-Konto noch da? (Rückmeldung 21.11.: sonst darf übernehmen, wer kann). Ohne User.Read.All über das Postfach:
  // „ErrorInvalidUser“ = es gibt das Konto nicht (fehlender Zugriff wäre 403, Konto ohne Postfach ein anderer 404-Code)
  // erster Abruf: Verwalter steht erst in der gerade gelesenen Einrichtung
  const fromDoc = (found?.doc.json as { setup?: { steward?: { aad?: string; email?: string } } } | null | undefined)?.setup?.steward;
  const myAddress = (me.mail ?? me.userPrincipalName ?? "").toLowerCase();
  const steward = ctx.steward ?? (fromDoc?.email && fromDoc.aad !== me.id && fromDoc.email.toLowerCase() !== myAddress ? { aad: fromDoc.aad, email: fromDoc.email } : undefined);
  const stewardWho = steward?.aad ?? steward?.email;
  const stewardSeen = ctx.memo?.steward;
  const stewardDue = !stewardSeen || stewardSeen.who !== stewardWho || (ctx.now?.() ?? Date.now()) - stewardSeen.at >= STEWARD_RECHECK_MS;
  if (steward && caps.account === "work" && caps.sharedMailbox && stewardDue) {
    const who = steward.aad ?? steward.email;
    // still: Prüfung „Verwalter-Konto gelöscht“: ohne Antwort keine Aussage
    const res = await t.request<{ error?: { code?: string } }>({ method: "GET", path: `/users/${encodeURIComponent(who)}/mailFolders/inbox?$select=id` }).catch(() => null);
    if (res && res.status !== 401 && res.status < 500) {
      snapshot.stewardChecked = true;
      const code = (typeof res.body === "object" ? res.body?.error?.code : undefined) ?? "";
      if (res.status === 404 && /ErrorInvalidUser|Request_ResourceNotFound/i.test(code)) snapshot.stewardDeleted = who;
      // Konto da (auch „Default folder … not found“ ohne Zugriff aufs Postfach): erst nach STEWARD_RECHECK_MS wieder fragen
      else if (ctx.memo) ctx.memo.steward = { who: who!, at: ctx.now?.() ?? Date.now() };
    }
  }
  // Prüfung 20.11.2026, Befund 7: ausgetreten/entfernt/Team gelöscht → eigene Teamrolle zurücknehmen (nicht still behalten)
  const wanted = setupTeam ?? ctx.teamId;
  if (joinedRead && wanted && !team) snapshot.teamMissing = { id: wanted, name: ctx.teamName };
  const ownAddress = me.mail ?? me.userPrincipalName ?? "";

  // Mail
  const own = caps.mail ? await guard("mail", () => pullMailbox(t, kv, "/me", "personal", ownAddress, me.displayName, ctx.mailWindowDays, me.id, (n) => setSyncProgress("mail", n), ctx.firstMailWindowDays)) : undefined;
  if (own) snapshot.mailboxes.push(own);
  if (caps.mail && caps.sharedMailbox && ctx.sharedMailbox && ctx.sharedMailbox.toLowerCase() !== ownAddress.toLowerCase()) {
    let fail: { status: number; code?: string } | undefined;
    const shared = await guard("sharedMailbox", () => pullMailbox(t, kv, `/users/${encodeURIComponent(ctx.sharedMailbox!)}`, "shared", ctx.sharedMailbox!, ctx.sharedMailbox!, ctx.mailWindowDays, undefined, (n) => setSyncProgress("sharedMail", n), ctx.firstMailWindowDays).catch((e: unknown) => {
      if (e instanceof GraphError) fail = { status: e.status, code: e.code };
      throw e;
    }));
    if (shared) snapshot.mailboxes.push(shared);
    // Prüfstelle (domain/ms-pruefung.ts): Vollzugriff aufs Firmenpostfach, spätestens hier neu geprüft
    check(snapshot, msId("postfach", ctx.sharedMailbox), shared ? undefined : (fail ?? { status: 0 }));
  }

  // Kalender (eigener + freigegebene der Kollegen)
  const cal = caps.calendar ? await guard("calendar", () => pullCalendar(t, "/me", ownAddress, ctx.calendarFrom, ctx.calendarTo, me.id)) : undefined;
  if (cal) snapshot.calendars.push(cal);
  const freeBusyWanted: string[] = [];
  for (const email of caps.calendar && caps.account === "work" ? ctx.calendars : []) {
    if (email.toLowerCase() === ownAddress.toLowerCase()) continue;
    let fail: { status: number; code?: string } | undefined;
    const cal = await guard(`calendar:${email}`, () => pullCalendar(t, `/users/${encodeURIComponent(email)}`, email, ctx.calendarFrom, ctx.calendarTo).catch((e: unknown) => {
      if (e instanceof GraphError) fail = { status: e.status, code: e.code };
      throw e;
    }));
    // ausgelassen nach 403 (#219): gilt weiter als 403 – Prüfstelle und Frei/Gebucht wie beim letzten Lesen
    if (!cal && !fail) fail = areaPauses.get(`calendar:${email}`)?.fail;
    // Prüfstelle: Freigabe jedes eingebundenen Kalenders bei jedem Abgleich neu (ein alter Fehlschlag bleibt nie stehen)
    check(snapshot, msId("kalender", email), cal ? undefined : (fail ?? { status: 0 }));
    if (cal) snapshot.calendars.push(cal);
    // nicht freigegeben (Outlook „Freigeben“ fehlt): in der Kalenderleiste zeigen statt still leer
    else if (snapshot.limited.includes(`calendar:${email}`)) (snapshot.calendarsDenied ??= []).push(email);
    // Details verweigert: vielleicht nur Frei/Gebucht freigegeben (Outlook zeigt den Kalender dann grau mit Zeiten)
    if (!cal && fail && calendarDenied(fail.status, fail.code)) freeBusyWanted.push(email);
  }
  if (freeBusyWanted.length) await pullFreeBusy(t, snapshot, freeBusyWanted, guard, ctx.now?.() ?? Date.now());

  // Zeitkalender: Segmente der Stempeluhr als Termine (eigener Kalender, Delta)
  if (caps.calendar && ctx.timeCalendar) snapshot.timeCalendar = await guard("timeCalendar", () => pullTimeCalendar(t, kv, ownAddress, ctx.calendarFrom, ctx.calendarTo, ctx.timeCalendar!));

  // Kontakte (eigene, Firmenpostfach = Unternehmenskontakte)
  const contacts = caps.contacts ? await guard("contacts", () => pullContacts(t, "/me")) : undefined;
  if (contacts) snapshot.contacts.push({ mailbox: "me", items: contacts });
  if (caps.contacts && caps.sharedMailbox && ctx.sharedMailbox) {
    const shared = await guard("sharedContacts", () => pullContacts(t, `/users/${encodeURIComponent(ctx.sharedMailbox!)}`));
    if (shared) snapshot.contacts.push({ mailbox: ctx.sharedMailbox, items: shared });
  }

  // Kanäle aller Teams des Kontos (wie Teams: „Teams und Kanäle“), nicht nur des Firmenteams
  if (listed.ok) {
    const read = await guard("channels", () => pullChannels(reading, joinedTeams, caps, limited, (id) => tr("sync.channelmessagesTemporary", { id }), ctx.teamsMessages !== false));
    if (read) {
      snapshot.channels = read.channels;
      snapshot.channelTeams = read.teams;
    }
  }
  // Teamliste gerade nicht lesbar (Teams gedrosselt bzw. gestört), das Firmenteam aber bekannt: Planner trotzdem lesen.
  // Rückmeldung 21.12.2026 (#372): ein 429 auf /me/joinedTeams machte eine Minute lang „kein gemeinsames Team“ – Pläne nicht
  // gelesen, „Planner nicht erreichbar“, stattdessen To-Do-Listen gelesen
  const planTeam = team?.id ?? (!listed.ok && caps.teams && !ctx.noTeam ? (setupTeam ?? ctx.teamId) : undefined);
  if (team) {
    if (caps.teamMembers) snapshot.members = await guard("teamMembers", () => getAll<GTeamMember>(t, `/teams/${team.id}/members`));
    // Ohne Teamrollen (Admin-Freigabe fehlt): wenigstens die eigene Besitzer-Rolle über die eigenen Gruppen
    else if (caps.account === "work") snapshot.ownedGroups = (await guard("ownedGroups", () => getAll<{ id: string }>(t, "/me/ownedObjects?$select=id")))?.map((g) => g.id);
  }
  if (planTeam) {
    if (caps.tasks === "planner") {
      let status = 0;
      const read = await guard("planner", () => pullPlans(reading, planTeam, ctx).catch((e: unknown) => {
        status = e instanceof GraphError ? e.status : 0;
        throw e;
      }));
      snapshot.plans = read?.pulls;
      if (read) snapshot.plansListed = read.listed;
      snapshot.plannerRead = snapshot.plans ? "ok" : [403, 404].includes(status) ? "denied" : "temporary";
    }
  }
  // Kein Team gelesen: Planner bleibt ungelesen – nicht still (Einrichtung nennt ein Team, in dem ich nicht bin)
  if (caps.tasks === "planner" && caps.account === "work" && !planTeam) {
    const wanted = setupTeam ?? ctx.teamId;
    // Teamliste nicht lesbar: ohne Berechtigung gesperrt, sonst vorübergehend (nächster Abgleich)
    snapshot.plannerRead = !caps.teams ? "denied" : !listed.ok ? "temporary" : wanted && !joinedTeams.some((x) => x.id === wanted) ? "notMember" : "noTeam";
  }
  // To Do auch im Planner-Betrieb, sobald es persönliche Projekt-Überordner gibt (deren Aufgaben liegen in To Do)
  if (caps.tasks === "todo" || (caps.tasks === "planner" && (!planTeam || ctx.personalBases?.length))) snapshot.todo = await guard("todo", () => pullTodo(t));
  // Chats und Nachrichten nur alle paar Minuten (Rückmeldung 26.11.: vorerst lieber seltener; Microsoft erlaubt Teams nicht
  // im Takt abzufragen – teams-api-overview#polling-requirements); dazwischen der offene Chat und die Klingel (graph/klingel.ts)
  if (caps.chats && ctx.teamsMessages !== false) snapshot.chats = await guard("chats", () => pullChats(t));
  if (ctx.teamsMessages !== false) snapshot.teamsRead = true;
  // OneNote nur, wenn fällig (#307: beim Start, alle 15 min, beim Öffnen der Notizen) und nicht pausiert – jede Anfrage
  // während einer Drosselung verlängert sie (Rückmeldung 03./04.12.2026: 429 Grund 20166 bis zu 1.666-mal je Stunde)
  if (caps.onenote && ctx.notes !== false && !throttledFor("/me/onenote/notebooks")) snapshot.notebooks = await guard("onenote", () => pullNotebooks(t, team?.id, ctx));

  if (!ctx.projectsFirst) await readProjectDrives();
  // gedrosselte Teilanfragen auslassen statt warten (#321): die Ablage pausiert, der nächste Takt liest sie neu
  if (caps.onedrive && ctx.onlineRoots.length) snapshot.files = await pullOnlineRoots(reading, ctx.onlineRoots, guard);
  // geänderte projekt.json (ein Kollege hat in berg:work etwas geändert): deren Plan noch in DIESEM Abgleich gezielt
  // lesen – nur Pläne, die oben nicht schon gelesen wurden (keine Doppelabfrage, kein zweiter Abgleich)
  if (ctx.memo) {
    const hot = new Set<string>();
    for (const d of [snapshot.projectsDrive, ...(snapshot.personalDrives ?? [])])
      for (const meta of Object.values(d?.metas ?? {})) {
        const planId = (meta?.json as { m365?: { planId?: string } } | null | undefined)?.m365?.planId;
        if (planId) hot.add(planId);
      }
    for (const p of snapshot.plans ?? []) hot.delete(p.plan.id);
    if (hot.size && snapshot.plans && team && snapshot.plannerRead === "ok") {
      const more = await guard("planner", () => pullPlans(reading, team.id, ctx, hot));
      if (more) snapshot.plans.push(...more.pulls);
      // nicht gelesen (gedrosselt): im nächsten Abgleich zuerst
      else for (const id of hot) (ctx.memo.hotPlans ??= new Set()).add(id);
    }
  }
  const heap = heapMb();
  // i18n-ignore (Protokoll, nicht für Nutzer)
  logInfo("abgleich", `gelesen in ${Date.now() - begun} ms${heap ? `, JS-Heap ${heap} MB` : ""}${limited.length ? `, eingeschränkt: ${limited.join(", ")}` : ""}`);
  return snapshot;
}

// ---------------------------------------------------------------- Team

/** Dokumentbibliothek je Team (echte Adresse und ID für die Wahl der Hauptablage statt geratener Site-Namen); die Liste
 * selbst bleibt vollständig (vorher nur 20 – das 21. Team fehlte in Auswahl und Chat), Bibliotheken nur der ersten 20 */
async function teamDrives<T extends { id: string; displayName: string }>(t: GraphTransport, teams: T[]): Promise<(T & { driveUrl?: string; driveId?: string; rootId?: string })[]> {
  const list = teams.slice(0, 20);
  // Wurzel der Standardbibliothek: ihre Adresse ist die der Bibliothek (resolveStorage vergleicht damit)
  const roots = await batchGet<{ id?: string; webUrl?: string; parentReference?: { driveId?: string } }>(t, list.map((x) => `/groups/${x.id}/drive/root?$select=id,webUrl,parentReference`)).catch(() => list.map(() => null));
  return teams.map((x, i) => ({ ...x, driveUrl: roots[i]?.webUrl ?? undefined, driveId: roots[i]?.parentReference?.driveId, rootId: roots[i]?.id }));
}

/**
 * Gemeinsames Team mit Herkunft, nichts geraten (Rückmeldung 20.11.; H Befund 15: gelöschtes Team + neues gleichnamiges
 * wurde still übernommen): gespeicherte Wahl bzw. Team aus der Einrichtung (ID). Ist keine ID festgelegt: Team, in
 * dessen Ablage Einrichtung/Wegweiser lag, sonst Team, dessen Bibliothek die Hauptablage enthält. Kein Abgleich über
 * den Namen; fehlt das gewählte Team, meldet der Abgleich `teamMissing` statt still zu wechseln.
 */
export function pickTeam(ctx: PullContext, teams: JoinedTeam[], teamId: string | undefined, foundIn: string | undefined): GraphSnapshot["team"] {
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (ctx.noTeam) return void logInfo("abgleich", "Einrichtung ohne Firmenteam – keins geraten");
  const pick = (x: JoinedTeam | undefined, source: TeamSource) => x && { id: x.id, displayName: x.displayName, webUrl: x.webUrl, source };
  const byId = pick(teamId ? teams.find((x) => x.id === teamId) : undefined, teamId === ctx.teamId ? (ctx.teamSource ?? "chosen") : "setup");
  if (byId) return byId;
  const legacy = teamId ? undefined : pick(foundIn ? teams.find((x) => x.id === foundIn) : undefined, "setup");
  if (legacy) return legacy;
  const byStorage = teamId ? undefined : pick(teamOfStorage(ctx.projectsStorage, teams), "storage");
  if (byStorage) return byStorage;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  logInfo("abgleich", `kein gemeinsames Team festgelegt (${teams.length} Teams des Kontos${teamId ? ", gewähltes Team nicht darunter" : ""}) – Wahl in der Chat-Ansicht`);
  return undefined;
}

/** Pfad der Einrichtungsdatei zu ihrem Ort (`<driveId>/<itemId>`, `team:<id>`, `root:<driveId>`, `approot`) */
export function setupPath(anchor: string | undefined, account: "work" | "personal"): string | null {
  if (anchor?.includes("/")) {
    const [driveId, itemId] = anchor.split("/");
    return `/drives/${driveId}/items/${itemId}:/.bergwork/einrichtung.json`;
  }
  if (anchor?.startsWith("team:")) return `/groups/${anchor.slice(5)}/drive/root:/.bergwork/einrichtung.json`;
  if (anchor?.startsWith("root:")) return `/drives/${anchor.slice(5)}/root:/.bergwork/einrichtung.json`;
  if (anchor === "approot" || account === "personal") return "/me/drive/special/approot:/einrichtung.json";
  return null;
}

export interface FoundSetup {
  doc: DocPull;
  /** `<driveId>/<itemId>` der Hauptablage, `team:<id>` (alte Lage in der Team-Ablage), `root:<driveId>`, `approot` */
  anchor: string;
  /** Team, in dessen Ablage Einrichtung oder Wegweiser lag */
  teamId?: string;
  /** in der Hauptablage gelesen, aber an der Bibliothekswurzel fehlt der Wegweiser (nur mit `checkSign` geprüft) */
  signMissing?: boolean;
  /** Wegweiser geprüft */
  signProbed?: boolean;
  /** über die gemerkte Einrichtung der Person gefunden */
  viaJoined?: boolean;
}

/** Wegweiser in einer Bibliothekswurzel: wo die Einrichtung (Hauptablage) liegt, wenn sie in einem Unterordner ist */
export interface Wegweiser {
  format: 1;
  einrichtung: { driveId: string; itemId: string };
  company?: string;
}

// i18n-ignore-start (Ortsnamen und Dateipfade nur fürs Protokoll, nicht für Nutzer)
/** Ordner der Beitrittsmarken unter `.bergwork` der Hauptablage */
export const JOINED_DIR = "verbunden";

/** Pfad der Beitrittsmarke einer Person (Dateiname = Entra-ID; Inhalt nur Format und Zeitpunkt, nichts Persönliches) */
export function joinMarkPath(anchor: string, aadId: string): string {
  const [driveId, itemId] = anchor.split("/");
  return `/drives/${driveId}/items/${itemId}:/.bergwork/${JOINED_DIR}/${encodeURIComponent(aadId)}.json`;
}

/** Beitrittsmarken lesen: Entra-IDs aller, die sich verbunden haben (Ordner fehlt = noch niemand) */
async function readJoined(t: GraphTransport, anchor: string): Promise<{ ids: string[]; anchor: string }> {
  const [driveId, itemId] = anchor.split("/");
  const res = await t.request<{ value: { name: string }[]; "@odata.nextLink"?: string }>({ method: "GET", path: `/drives/${driveId}/items/${itemId}:/.bergwork/${JOINED_DIR}:/children?$select=name&$top=999` });
  if (res.status === 404) return { ids: [], anchor };
  const first = ok(res);
  const items = [...first.value, ...(first["@odata.nextLink"] ? await getAll<{ name: string }>(t, first["@odata.nextLink"]) : [])];
  return { ids: items.map((x) => x.name).filter((n) => /\.json$/i.test(n)).map((n) => decodeURIComponent(n.replace(/\.json$/i, ""))), anchor };
}

/** gemerkte Einrichtung aus `einstellungen.json` (Format 2: `setup.joinedSetup`, Format 1: `personalSetup.joinedSetup`) */
export function joinedOf(json: unknown): JoinedSetup | undefined {
  const doc = json as { format?: number; personalSetup?: { joinedSetup?: unknown }; "setup.joinedSetup"?: unknown } | null | undefined;
  const v = (doc?.format === 2 ? doc["setup.joinedSetup"] : doc?.personalSetup?.joinedSetup) as Partial<JoinedSetup> | undefined;
  return v && typeof v.anchor === "string" && v.anchor.includes("/") && typeof v.at === "string" ? { anchor: v.anchor, at: v.at, ...(typeof v.originAt === "string" ? { originAt: v.originAt } : {}), ...(typeof v.by === "string" ? { by: v.by } : {}) } : undefined;
}

/** Mitarbeiterliste lesen (graph/setup-roster.ts); gleicher ETag = Inhalt nicht neu lesen, 404 = keine */
async function readRoster(t: GraphTransport, anchor: string, etag: string | undefined): Promise<NonNullable<GraphSnapshot["roster"]>> {
  const item = await getOrNull<GDriveItem>(t, `${rosterPath(anchor)}?$select=id,eTag,webUrl,parentReference`);
  if (!item) return { roster: null };
  if (etag && item.eTag === etag) return { etag };
  const driveId = item.parentReference?.driveId ?? anchor.split("/")[0];
  const parsed = await fetchDoc((req) => t.request(req), `/drives/${driveId}/items/${item.id}/content`);
  const where = { file: "mitarbeiter.json", label: docLabel("mitarbeiter.json"), driveId, itemId: item.id, webUrl: item.webUrl }; // i18n-ignore (Dateiname)
  if (parsed && !parsed.ok) {
    // von Hand kaputt: die bekannte Liste bleibt (nicht „keine Liste“), nichts wird überschrieben
    meldeUnlesbar(where, parsed.problem, parsed.detail);
    return { unreadable: true };
  }
  dateiOk(where);
  const json: unknown = parsed?.doc ?? null;
  return { etag: item.eTag, roster: parseRoster(json) };
}

/** `.bergwork/ablagen.json` lesen (domain/ablagen.ts); gleicher ETag = Inhalt nicht neu lesen, 404 = keine */
async function readAblagen(t: GraphTransport, path: string, etag: string | undefined): Promise<NonNullable<GraphSnapshot["ablagen"]>> {
  const item = await getOrNull<GDriveItem>(t, `${path}?$select=id,eTag,webUrl,parentReference`);
  if (!item) return { doc: null };
  if (etag && item.eTag === etag) return { etag };
  const driveId = item.parentReference?.driveId;
  // Bytes (BOM, UTF-16), graph/doc-file.ts; unlesbar: letzter Stand bleibt, nie überschrieben, Hinweis
  const parsed = await fetchDoc((req) => t.request(req), driveId ? `/drives/${driveId}/items/${item.id}/content` : `${path}:/content`);
  if (!parsed) return { doc: null };
  const doc = parsed.ok ? parseAblagen(parsed.doc) : null;
  const where = { file: ABLAGEN_FILE, label: docLabel(ABLAGEN_FILE), driveId, itemId: item.id, webUrl: item.webUrl };
  if (!doc) {
    meldeUnlesbar(where, parsed.ok ? "notObject" : parsed.problem, parsed.ok ? "Aufbau" : parsed.detail); // i18n-ignore (Protokoll)
    return { broken: true };
  }
  dateiOk(where);
  return { etag: item.eTag, doc };
}

/** Zweite Einrichtung neben der geltenden, mit Herkunft (wo gefunden), damit sie nie still bleibt */
export interface RivalSetup {
  anchor: string;
  company?: string;
  by?: string;
  at?: string;
  /** gefunden in: Team-Ablage, hier synchronisierter Bibliothek, gefolgter SharePoint-Seite, Microsoft-Suche */
  via?: "team" | "library" | "site" | "search";
  /** Name des Teams bzw. der SharePoint-Seite */
  place?: string;
}

/** Ort, an dem nach Wegweiser bzw. Einrichtung gesucht wird: Bibliothekswurzel oder (Teil-Sync) ein Ordner darin */
interface SearchBase {
  /** Graph-Pfad der Datei `.bergwork/<name>` an diesem Ort */
  at: (name: string) => string;
  /** Herkunft für die Anzeige (Name des Teams bzw. der Seite) */
  place?: string;
  /** für das Protokoll (ohne Adressen) */
  label: string;
  teamId?: string;
  driveId?: string;
  /** Ordner unter der Bibliothekswurzel (Teil-Sync); leer = Wurzel */
  folder?: string;
}

const rootBase = (root: string, label: string, ids: { teamId?: string; driveId?: string; place?: string } = {}): SearchBase => ({ at: (name) => `${root}:/.bergwork/${name}`, label, ...ids });

/** Seite einer Bibliothek aus ihrer Adresse (`…/sites/<Seite>/<Bibliothek>` → „Seite“), sonst der Bibliotheksname */
const siteName = (webUrl: string | undefined, fallback?: string) => {
  try {
    const parts = decodeURIComponent(new URL(webUrl ?? "").pathname).split("/").filter(Boolean);
    return ["sites", "teams"].includes((parts[0] ?? "").toLowerCase()) && parts[1] ? parts[1] : fallback;
  } catch {
    return fallback;
  }
};

/** Name des Teams bzw. der Seite, zu der eine Bibliothek gehört (Herkunft einer gefundenen Einrichtung) */
async function placeOfDrive(t: GraphTransport, driveId: string): Promise<string | undefined> {
  const d = await getOrNull<{ name?: string; webUrl?: string; owner?: { group?: { displayName?: string } } }>(t, `/drives/${driveId}?$select=id,name,webUrl,owner`).catch((error) => (error instanceof GraphError && error.status === 401 ? Promise.reject(error) : null));
  return d?.owner?.group?.displayName || siteName(d?.webUrl, d?.name);
}

/** Ergebnis der Suche je Ort fürs Protokoll: geprüft, Probleme (nie still) */
interface SearchTrace {
  checked: string[];
  problems: string[];
  /** SharePoint-Seiten bzw. Microsoft Search wurden durchsucht */
  sitesSearched?: boolean;
  /** gefunden, aber verlegt und der neue Ort nicht lesbar (dann nicht „Datei fehlt“ melden) */
  movedUnreadable?: boolean;
  /** gemerkte Einrichtung nicht lesbar (außer 404) */
  joinedUnreadable?: boolean;
}

const problemText = (error: unknown) => (error instanceof GraphError ? `HTTP ${error.status} ${error.code}` : errorText(error));

/** Wegweiser bzw. Einrichtung an diesen Orten (ein $batch), Wegweiser zuerst */
async function searchRoots(t: GraphTransport, ctx: PullContext, bases: SearchBase[], trace: SearchTrace): Promise<FoundSetup | undefined> {
  const failed: { index: number; status: number }[] = [];
  // i18n-ignore (Dateipfade)
  const hits = await batchGet<{ id: string }>(t, bases.flatMap((b) => [`${b.at("wegweiser.json")}?$select=id`, `${b.at("einrichtung.json")}?$select=id`]), undefined, failed);
  trace.checked.push(...bases.map((b) => b.label));
  for (const f of failed) trace.problems.push(`${bases[Math.floor(f.index / 2)]!.label}: HTTP ${f.status}`);
  for (let i = 0; i < bases.length; i += 1) {
    const b = bases[i]!;
    if (!hits[2 * i]) continue;
    // kodierung-ok: eigene JSON-Datei der App (.bergwork/wegweiser.json)
    const res = await t.request<string>({ method: "GET", path: `${b.at("wegweiser.json")}:/content`, responseType: "text" });
    let sign: Wegweiser | null = null;
    try {
      sign = res.status === 200 ? (JSON.parse(typeof res.body === "string" ? res.body : JSON.stringify(res.body)) as Wegweiser) : null;
    } catch {
      sign = null;
    }
    const at = sign?.einrichtung;
    let doc: DocPull | undefined;
    try {
      doc = at?.driveId && at.itemId ? await pullDoc(t, `/drives/${at.driveId}/items/${at.itemId}:/.bergwork/einrichtung.json`, ctx) : undefined;
    } catch (error) {
      if (error instanceof GraphError && error.status === 401) throw error;
      trace.problems.push(`Einrichtung hinter Wegweiser (${b.label}): ${problemText(error)}`); // i18n-ignore (Protokoll)
    }
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("abgleich", `Wegweiser in ${b.label} ${kurz(b.teamId ?? b.driveId)} gefunden, zeigt auf ${kurz(sign?.einrichtung?.itemId)}, Einrichtung ${doc ? "gelesen" : "nicht lesbar"}`);
    if (doc && at) return { doc, anchor: `${at.driveId}/${at.itemId}`, teamId: b.teamId };
  }
  for (let i = 0; i < bases.length; i += 1) {
    const b = bases[i]!;
    if (!hits[2 * i + 1]) continue;
    let doc: DocPull | undefined;
    try {
      doc = await pullDoc(t, b.at("einrichtung.json"), ctx);
    } catch (error) {
      if (error instanceof GraphError && error.status === 401) throw error;
      trace.problems.push(`Einrichtung in ${b.label}: ${problemText(error)}`); // i18n-ignore (Protokoll)
      continue;
    }
    if (!doc) continue;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("abgleich", `Einrichtung in ${b.label} ${kurz(b.teamId ?? b.driveId)} gefunden`);
    if (b.teamId) return { doc, anchor: `team:${b.teamId}`, teamId: b.teamId };
    if (!b.folder) return { doc, anchor: `root:${b.driveId}` };
    // Ordner (Teil-Sync): fester Ort = dieser Ordner (Drive-/Item-ID)
    const folder = await getOrNull<{ id: string }>(t, `/drives/${b.driveId}/root:/${encodePath(b.folder)}?$select=id`).catch(() => null);
    if (folder) return { doc, anchor: `${b.driveId}/${folder.id}` };
  }
  return undefined;
}

/**
 * Einrichtung finden (ABLAUF.md „wer dazukommt“): in der bekannten Hauptablage (Drive-/Item-ID); sonst in den Ablagen
 * der Teams des Kontos und den auf diesem Gerät synchronisierten Bibliotheken bzw. Ordnern (Wegweiser bzw.
 * Einrichtung an der Wurzel bzw. im synchronisierten Ordner, ältere Lage); persönliches Konto bzw. älterer Stand: im
 * eigenen App-Ordner. Ein gestörter Ort bricht die Suche nicht ab; findet sie nichts, steht im Protokoll, welche Orte
 * geprüft wurden und woran es lag (Rückmeldung 23.11.: auch das muss robust sein).
 */
async function findSetup(t: GraphTransport, ctx: PullContext, teams: { id: string; displayName: string }[], trace: SearchTrace = { checked: [], problems: [] }): Promise<FoundSetup | undefined> {
  const located = await locateSetup(t, ctx, teams, trace);
  const found = located && (await followMoved(t, ctx, located, trace));
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (found && trace.problems.length) appLog("warn", "abgleich", `Einrichtung gefunden; nicht prüfbar waren: ${trace.problems.join("; ")}`);
  // Verwalter-Gerät: fehlt der Wegweiser an der Bibliothekswurzel, findet niemand die Einrichtung (sync.ts legt ihn an)
  if (found && ctx.checkSign && found.anchor.includes("/")) {
    const driveId = found.anchor.split("/")[0]!;
    const [sign, atRoot] = await batchGet<{ id: string }>(t, [`/drives/${driveId}/root:/.bergwork/wegweiser.json?$select=id`, `/drives/${driveId}/root:/.bergwork/einrichtung.json?$select=id`]).catch(() => [{ id: "" }, null]);
    found.signProbed = true;
    if (!sign && !atRoot) found.signMissing = true;
  }
  return found;
}

/**
 * Einrichtung verlegt (`movedTo`, exec.ts `forwardSetup`): immer dem neuen Ort folgen, auch wenn sie in einer
 * Team-Ablage, Bibliothek oder über die Suche gefunden wurde. Ist der neue Ort nicht lesbar, nie den alten Stand
 * nehmen (Rückmeldung 23.11.: ein zweites Gerät liest nie den alten Stand) – dann gilt sie als nicht gefunden.
 */
async function followMoved(t: GraphTransport, ctx: PullContext, found: FoundSetup, trace: SearchTrace): Promise<FoundSetup | undefined> {
  const moved = (found.doc.json as { movedTo?: { anchor?: string } } | null | undefined)?.movedTo?.anchor;
  if (!moved || moved === found.anchor || moved === "approot") return found;
  const path = setupPath(moved, ctx.caps.account);
  let there: DocPull | undefined;
  try {
    there = path ? await pullDoc(t, path, ctx) : undefined;
  } catch (error) {
    if (error instanceof GraphError && error.status === 401) throw error;
    trace.problems.push(`Einrichtung verlegt, neuer Ort: ${problemText(error)}`); // i18n-ignore (Protokoll)
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  logInfo("abgleich", `Einrichtung verlegt – neuer Ort ${there ? "gelesen" : "nicht lesbar, alter Stand wird nicht verwendet"}`);
  if (there) return { doc: there, anchor: moved, teamId: found.teamId, ...(found.viaJoined ? { viaJoined: true } : {}) };
  trace.movedUnreadable = true;
  return undefined;
}

/**
 * Zweite Einrichtung neben der gefundenen: Wegweiser bzw. Einrichtung an den Wurzeln der Teams und der hier
 * synchronisierten Bibliotheken, deren Ursprung ein anderer ist (z. B. Martin hat selbst eingerichtet, bevor er
 * Florians fand). `null` = keine. Ein $batch für die Suche, gelesen wird nur, was es gibt.
 */
async function findRival(t: GraphTransport, ctx: PullContext, teams: { id: string; displayName: string }[], found: FoundSetup, search = true, who: { address: string; joined: string[] } = { address: "", joined: [] }): Promise<GraphSnapshot["rivalSetup"]> {
  const current = (found.doc.json as { setup?: { origin?: { at?: string; email?: string } } } | null)?.setup?.origin;
  const own = current?.at;
  const mine = (email?: string) => !!email && !!who.address && email.toLowerCase() === who.address.toLowerCase();
  const bases: (SearchBase & { via: RivalSetup["via"] })[] = teams.slice(0, 25).map((x, i) => ({ ...rootBase(`/groups/${x.id}/drive/root`, `Team-Ablage ${i + 1}`, { teamId: x.id, place: x.displayName }), via: "team" as const }));
  for (const url of (ctx.syncedLibraries ?? []).slice(0, 10)) {
    // still: Lesehilfe: bei Fehler bleibt der bekannte Stand; fehlende Rechte meldet `limited`
    const lib = await libraryOfUrl(t, url).catch(() => null);
    if (lib && !bases.some((b) => b.driveId === lib.drive.id)) bases.push({ ...rootBase(`/drives/${lib.drive.id}/root`, "synchronisierte Bibliothek", { driveId: lib.drive.id, place: siteName(lib.drive.webUrl, lib.drive.name) }), via: "library" });
  }
  const seen = new Set<string>([found.anchor]);
  const rivalOf = (json: unknown, anchor: string, from: Pick<RivalSetup, "via" | "place"> = {}): RivalSetup | null => {
    const j = json as { company?: { name?: string }; setup?: { origin?: { at?: string; name?: string; email?: string; aad?: string } }; movedTo?: unknown } | null | undefined;
    const origin = j?.setup?.origin;
    if (!j || j.movedTo || !origin?.at || origin.at === own) return null;
    // verlassen: die eigene, nachdem ich einer anderen beigetreten bin, bzw. die eines Kollegen, der meiner beigetreten ist
    if ((mine(origin.email) && !mine(current?.email)) || (!!origin.aad && who.joined.includes(origin.aad))) return null;
    return { anchor, company: j.company?.name, by: origin.name, at: origin.at, ...(from.via ? { via: from.via } : {}), ...(from.place ? { place: from.place } : {}) };
  };
  // SharePoint-Seiten außerhalb der eigenen Teams und Bibliotheken: Microsoft-Suche (Rechte prüft Microsoft)
  const viaSearch = async () => {
    // gerade erst über die Suche gefunden: nicht im selben Abgleich noch einmal suchen (nächster Start prüft)
    if (!ctx.caps.sharepoint || !search) return null;
    const hit = await searchSetupFiles(t, ctx, { checked: [], problems: [] }, (x) => !seen.has(x.anchor) && !!rivalOf(x.doc.json, x.anchor)).catch((error) => (error instanceof GraphError && error.status === 401 ? Promise.reject(error) : undefined));
    if (!hit) return null;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("abgleich", "zweite Einrichtung gefunden (Microsoft-Suche)");
    const driveId = hit.anchor.includes("/") ? hit.anchor.split("/")[0]! : hit.anchor.startsWith("root:") ? hit.anchor.slice(5) : "";
    return rivalOf(hit.doc.json, hit.anchor, { via: "search", place: driveId ? await placeOfDrive(t, driveId) : undefined });
  };
  // gefolgte SharePoint-Seiten (Seiten, auf die das Konto Zugriff hat und die es in SharePoint „folgt“): ein Blick an die
  // Wurzel ihrer Bibliotheken, bevor die Microsoft-Suche gefragt wird
  const viaSites = async () => {
    if (!ctx.caps.sharepoint || !search) return null;
    const known = new Set(bases.map((b) => b.driveId).filter((x): x is string => !!x));
    const sites = await followedLibraries(t, known, { checked: [], problems: [] }).catch((error) => (error instanceof GraphError && error.status === 401 ? Promise.reject(error) : []));
    return sites.length ? scan(sites.map((b) => ({ ...b, via: "site" as const }))) : null;
  };
  const scan = async (list: (SearchBase & { via: RivalSetup["via"] })[]): Promise<RivalSetup | null> => {
    const hits = await batchGet<{ id: string }>(t, list.flatMap((b) => [`${b.at("wegweiser.json")}?$select=id`, `${b.at("einrichtung.json")}?$select=id`]));
    for (let i = 0; i < list.length; i += 1) {
      const b = list[i]!;
      const candidates: { path: string; anchor: string }[] = [];
      if (hits[2 * i]) {
        // kodierung-ok: eigene JSON-Datei der App (.bergwork/wegweiser.json)
        const res = await t.request<string>({ method: "GET", path: `${b.at("wegweiser.json")}:/content`, responseType: "text" });
        const at = (() => {
          try {
            return (JSON.parse(typeof res.body === "string" ? res.body : JSON.stringify(res.body)) as Wegweiser).einrichtung;
          } catch {
            return undefined;
          }
        })();
        if (at?.driveId && at.itemId) candidates.push({ path: `/drives/${at.driveId}/items/${at.itemId}:/.bergwork/einrichtung.json`, anchor: `${at.driveId}/${at.itemId}` });
      }
      if (hits[2 * i + 1]) candidates.push({ path: b.at("einrichtung.json"), anchor: b.teamId ? `team:${b.teamId}` : `root:${b.driveId}` });
      for (const c of candidates) {
        if (seen.has(c.anchor)) continue;
        seen.add(c.anchor);
        // still: Lesehilfe: bei Fehler bleibt der bekannte Stand; fehlende Rechte meldet `limited`
        const doc = await pullDoc(t, c.path, ctx).catch(() => undefined);
        const rival = rivalOf(doc?.json, c.anchor, { via: b.via, place: b.place });
        if (!rival) continue;
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `zweite Einrichtung gefunden (${b.label})`);
        return rival;
      }
    }
    return null;
  };
  return (bases.length ? await scan(bases) : null) ?? (await viaSites()) ?? viaSearch();
}


async function locateSetup(t: GraphTransport, ctx: PullContext, teams: { id: string; displayName: string }[], trace: SearchTrace): Promise<FoundSetup | undefined> {
  const attempt = async <T,>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof GraphError && error.status === 401) throw error;
      trace.problems.push(`${label}: ${problemText(error)}`);
      return undefined;
    }
  };
  const st = ctx.projectsStorage;
  // gemerkte Einrichtung der Person zuerst (neues Gerät, veralteter Stand, alte eigene Bibliothek noch synchronisiert)
  const joined = ctx.joinedSetup?.anchor;
  if (joined?.includes("/") && joined !== `${st?.driveId}/${st?.itemId}`) {
    trace.checked.push("gemerkte Einrichtung");
    const [driveId, itemId] = joined.split("/");
    try {
      const doc = await pullDoc(t, `/drives/${driveId}/items/${itemId}:/.bergwork/einrichtung.json`, ctx);
      if (doc) return { doc, anchor: joined, viaJoined: true };
    } catch (error) {
      if (error instanceof GraphError && error.status === 401) throw error;
      trace.problems.push(`gemerkte Einrichtung: ${problemText(error)}`); // i18n-ignore (Protokoll)
      if (!(error instanceof GraphError && error.status === 404)) trace.joinedUnreadable = true;
    }
  }
  if (st?.driveId && st.itemId) {
    trace.checked.push("Hauptablage");
    const hit = await attempt("Hauptablage", async () => {
      // Hauptablage verlegt (exec.ts `forwardSetup`): `findSetup` folgt dem neuen Ort
      const doc = await pullDoc(t, `/drives/${st.driveId}/items/${st.itemId}:/.bergwork/einrichtung.json`, ctx);
      return doc ? ({ doc, anchor: `${st.driveId}/${st.itemId}` } as FoundSetup) : undefined;
    });
    if (hit) return hit;
  }
  // Wurzeln: erst das bekannte Team (eine Anfrage), dann die übrigen Teams und die hier synchronisierten Bibliotheken
  const known = teams.filter((x) => x.id === ctx.teamId).map((x) => rootBase(`/groups/${x.id}/drive/root`, "Ablage des bekannten Teams", { teamId: x.id }));
  const hit = known.length ? await attempt("bekanntes Team", () => searchRoots(t, ctx, known, trace)) : undefined;
  if (hit) return hit;
  const rest: SearchBase[] = teams
    .filter((x) => x.id !== ctx.teamId)
    .slice(0, 25)
    .map((x, i) => rootBase(`/groups/${x.id}/drive/root`, `Team-Ablage ${i + 1}`, { teamId: x.id }));
  const synced = (ctx.caps.account === "work" ? (ctx.syncedLibraries ?? []) : []).slice(0, 10);
  for (let i = 0; i < synced.length; i += 1) {
    const label = `synchronisierte Bibliothek ${i + 1}`;
    const lib = await attempt(label, () => libraryOfUrl(t, synced[i]!));
    if (!lib) continue;
    if (!rest.some((b) => b.driveId === lib.drive.id && !b.folder)) rest.push(rootBase(`/drives/${lib.drive.id}/root`, label, { driveId: lib.drive.id }));
    // nur ein Ordner synchronisiert: auch dort (Hauptablage selbst bzw. ein Ordner darüber)
    if (lib.path) rest.push({ at: (name) => `/drives/${lib.drive.id}/root:/${encodePath(lib.path)}/.bergwork/${name}`, label: `${label} (Ordner)`, driveId: lib.drive.id, folder: lib.path });
  }
  const other = rest.length ? await attempt("Teams und Bibliotheken", () => searchRoots(t, ctx, rest, trace)) : undefined;
  if (other) return other;
  // persönliches Konto (keine Teams) bzw. älterer Stand eines Arbeitskontos ohne Team: eigener App-Ordner
  trace.checked.push("eigener App-Ordner");
  const own = await attempt("eigener App-Ordner", () => pullDoc(t, "/me/drive/special/approot:/einrichtung.json", ctx).catch((error) => (error instanceof GraphError && error.status === 400 ? undefined : Promise.reject(error))));
  // in die Hauptablage umgezogen (graph/setup-move.ts): `findSetup` folgt dem neuen Ort, nie dem alten Stand
  if (own) return { doc: own, anchor: "approot" };
  // SharePoint-Seiten des Kontos (wie Teams/OneDrive geteilte Bibliotheken finden): gefolgte Seiten, dann Microsoft Search
  if (ctx.searchSites && ctx.caps.account === "work" && ctx.caps.sharepoint) {
    trace.sitesSearched = true;
    const seen = new Set(rest.map((b) => b.driveId).filter((x): x is string => !!x));
    const sites = await attempt("gefolgte SharePoint-Seiten", () => followedLibraries(t, seen, trace));
    const viaSite = sites?.length ? await attempt("Bibliotheken gefolgter Seiten", () => searchRoots(t, ctx, sites, trace)) : undefined;
    if (viaSite) return viaSite;
    trace.checked.push("Microsoft-Suche");
    const viaSearch = await attempt("Microsoft-Suche", () => searchSetupFiles(t, ctx, trace));
    if (viaSearch) return viaSearch;
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog(trace.problems.length ? "warn" : "info", "abgleich", `keine Einrichtung gefunden – geprüft: ${trace.checked.join(", ") || "nichts"} (${teams.length} Teams, ${(ctx.syncedLibraries ?? []).length} synchronisierte Bibliotheken)${trace.problems.length ? `; nicht prüfbar: ${trace.problems.join("; ")}` : ""}`);
  return undefined;
}

/** Dokumentbibliotheken der SharePoint-Seiten, denen das Konto folgt (je Seite einzeln, höchstens 10 Seiten/30 Bibliotheken) */
async function followedLibraries(t: GraphTransport, seen: Set<string>, trace: SearchTrace): Promise<SearchBase[]> {
  const sites = await getAll<{ id: string; webUrl?: string; displayName?: string }>(t, "/me/followedSites?$select=id,webUrl,displayName", undefined, 50);
  const out: SearchBase[] = [];
  for (let i = 0; i < Math.min(10, sites.length); i += 1) {
    let drives: { id: string; driveType?: string }[] = [];
    try {
      drives = await getAll<{ id: string; driveType?: string }>(t, `/sites/${sites[i]!.id}/drives?$select=id,driveType`);
    } catch (error) {
      if (error instanceof GraphError && error.status === 401) throw error;
      trace.problems.push(`gefolgte Seite ${i + 1}: ${problemText(error)}`);
      continue;
    }
    drives.forEach((d, j) => {
      if (seen.has(d.id) || (d.driveType && d.driveType !== "documentLibrary")) return;
      seen.add(d.id);
      out.push(rootBase(`/drives/${d.id}/root`, `Bibliothek ${j + 1} der gefolgten Seite ${i + 1}`, { driveId: d.id, place: sites[i]!.displayName || siteName(sites[i]!.webUrl) }));
    });
  }
  return out.slice(0, 30);
}

/** Treffer der Microsoft-Suche (driveItem) */
interface SearchHitItem {
  id?: string;
  name?: string;
  parentReference?: { driveId?: string; id?: string; path?: string };
}

/**
 * Microsoft Search nach Wegweiser und Einrichtung (Rechte prüft Microsoft; der Index kann einige Minuten hinterherhinken,
 * darum wiederholt der Abgleich die Suche). Nur Dateien in einem Ordner `.bergwork`, Wegweiser zuerst.
 */
async function searchSetupFiles(t: GraphTransport, ctx: PullContext, trace: SearchTrace, accept: (found: FoundSetup) => boolean = () => true): Promise<FoundSetup | undefined> {
  const body = { requests: [{ entityTypes: ["driveItem"], query: { queryString: 'filename:"wegweiser.json" OR filename:"einrichtung.json"' }, from: 0, size: 25, fields: ["id", "name", "parentReference"] }] };
  const res = ok(await t.request<{ value?: { hitsContainers?: { hits?: { resource?: SearchHitItem }[] }[] }[] }>({ method: "POST", path: "/search/query", body }));
  const items = (res.value?.[0]?.hitsContainers?.[0]?.hits ?? []).map((h) => h.resource).filter((r): r is SearchHitItem => !!r?.id && !!r.parentReference?.driveId && /\/\.bergwork$/i.test(r.parentReference.path ?? ""));
  const signs = items.filter((r) => r.name?.toLowerCase() === "wegweiser.json");
  const setups = items.filter((r) => r.name?.toLowerCase() === "einrichtung.json");
  // i18n-ignore (Protokoll, nicht für Nutzer)
  logInfo("abgleich", `Microsoft-Suche: ${signs.length} Wegweiser, ${setups.length} Einrichtungen`);
  for (const [i, r] of signs.entries()) {
    try {
      // kodierung-ok: eigene JSON-Datei der App (.bergwork/wegweiser.json)
      const text = ok(await t.request<string>({ method: "GET", path: `/drives/${r.parentReference!.driveId}/items/${r.id}/content`, responseType: "text" }));
      const at = (JSON.parse(typeof text === "string" ? text : JSON.stringify(text)) as Wegweiser).einrichtung;
      const doc = at?.driveId && at.itemId ? await pullDoc(t, `/drives/${at.driveId}/items/${at.itemId}:/.bergwork/einrichtung.json`, ctx) : undefined;
      if (doc && accept({ doc, anchor: `${at.driveId}/${at.itemId}` })) return { doc, anchor: `${at.driveId}/${at.itemId}` };
    } catch (error) {
      if (error instanceof GraphError && error.status === 401) throw error;
      trace.problems.push(`Wegweiser ${i + 1} aus der Suche: ${problemText(error)}`);
    }
  }
  for (const [i, r] of setups.entries()) {
    try {
      const driveId = r.parentReference!.driveId!;
      // Ordner über `.bergwork` = Hauptablage (Pfad aus der Suche, ohne Laufwerksvorsatz)
      const folder = decodeURIComponent((r.parentReference!.path ?? "").replace(/^.*?root:/, "")).replace(/\/?\.bergwork$/i, "").replace(/^\/+/, "");
      const doc = await pullDoc(t, `/drives/${driveId}/items/${r.id}`, ctx);
      if (!doc) continue;
      if (!folder) {
        if (accept({ doc, anchor: `root:${driveId}` })) return { doc, anchor: `root:${driveId}` };
        continue;
      }
      const item = await getOrNull<{ id: string }>(t, `/drives/${driveId}/root:/${encodePath(folder)}?$select=id`);
      if (item && accept({ doc, anchor: `${driveId}/${item.id}` })) return { doc, anchor: `${driveId}/${item.id}` };
    } catch (error) {
      if (error instanceof GraphError && error.status === 401) throw error;
      trace.problems.push(`Einrichtung ${i + 1} aus der Suche: ${problemText(error)}`);
    }
  }
  return undefined;
}

// i18n-ignore-end

// ---------------------------------------------------------------- Bergwork-Dateien (JSON in OneDrive/SharePoint)

/** Datei im App-Ordner; lehnt der ab (400) oder fehlt sie dort, im Ersatzordner (exec.ts `appFolderFallback`) */
async function pullAppDoc(t: GraphTransport, name: string, ctx: PullContext): Promise<DocPull | undefined> {
  let found: DocPull | undefined;
  try {
    found = await pullDoc(t, `/me/drive/special/approot:/${name}`, ctx);
  } catch (error) {
    if (!(error instanceof GraphError) || error.status !== 400) throw error;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "abgleich", `App-Ordner lehnt ab (HTTP 400 ${error.code}), lese ${APP_FOLDER_FALLBACK}`);
  }
  return found ?? (await pullDoc(t, `/me/drive/root:/${APP_FOLDER_FALLBACK}/${name}`, ctx).catch((error) => (error instanceof GraphError && error.status === 400 ? undefined : Promise.reject(error))));
}

async function pullDoc(t: GraphTransport, itemPath: string, ctx: PullContext): Promise<DocPull | undefined> {
  const item = await getOrNull<GDriveItem>(t, `${itemPath}?$select=${DRIVE_SELECT}`);
  if (!item) return undefined;
  return { item, json: await docContent(t, item, ctx) };
}

async function docContent(t: GraphTransport, item: GDriveItem, ctx: PullContext, name?: string): Promise<unknown | null> {
  if (item.eTag && ctx.known.docEtag(item.id) === item.eTag) return null;
  const driveId = item.parentReference?.driveId;
  const path = driveId ? `/drives/${driveId}/items/${item.id}/content` : `/me/drive/items/${item.id}/content`;
  // Bytes, nicht Text: UTF-8 mit BOM und UTF-16 aus dem Windows-Editor gelten (graph/doc-file.ts)
  const parsed = await fetchDoc((req) => t.request(req), path);
  if (!parsed) throw new GraphError(404, "itemNotFound", item.name); // i18n-ignore (Protokoll)
  const where = { file: item.name, label: docLabel(item.name, name), driveId: driveId ?? undefined, itemId: item.id, webUrl: item.webUrl };
  if (!parsed.ok) {
    // von Hand kaputt, leer, UTF-16 ohne BOM …: bekannter Stand bleibt, nie überschreiben; ETag nicht merken, damit der
    // nächste Abgleich die reparierte Datei liest
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "datei", `${item.name} ${kurz(item.id)} nicht lesbar (${parsed.problem}: ${parsed.detail}) – bekannter Stand bleibt, nichts überschrieben`);
    meldeUnlesbar(where, parsed.problem, parsed.detail);
    item.eTag = undefined;
    return null;
  }
  dateiOk(where);
  return parsed.doc;
}

// ---------------------------------------------------------------- Mail

async function pullMailbox(t: GraphTransport, kv: KeyValueStore, base: string, kind: "personal" | "shared", address: string, displayName: string, maxWindowDays: number, userId?: string, onCount?: (n: number) => void, firstWindowDays = FIRST_MAIL_WINDOW_DAYS): Promise<MailboxPull> {
  const top = await getAll<GMailFolder>(t, `${base}/mailFolders?$top=100&$select=id,displayName,parentFolderId,childFolderCount`);
  const folders: GMailFolder[] = [];
  const queue = [...top];
  while (queue.length) {
    const f = queue.shift()!;
    folders.push(f);
    if (f.childFolderCount) queue.push(...(await getAll<GMailFolder>(t, `${base}/mailFolders/${f.id}/childFolders?$top=100&$select=id,displayName,parentFolderId,childFolderCount`)));
  }
  const wellKnown = [...SHOW_FOLDERS, ...SKIP_FOLDERS];
  const ids = await batchGet<{ id: string }>(t, wellKnown.map((w) => `${base}/mailFolders/${w}?$select=id`));
  wellKnown.forEach((w, i) => {
    const f = folders.find((x) => x.id === ids[i]?.id);
    if (f) f.wellKnown = w;
  });
  // Unterordner von Systemordnern (z. B. „Synchronisierungsprobleme › Konflikte“) sind ebenfalls Systemordner
  const skipped = new Set(folders.filter((f) => f.wellKnown && SKIP_FOLDERS.includes(f.wellKnown)).map((f) => f.id));
  for (let changed = true; changed; ) {
    changed = false;
    for (const f of folders)
      if (!f.wellKnown && f.parentFolderId && skipped.has(f.parentFolderId)) {
        f.wellKnown = "syncissues";
        skipped.add(f.id);
        changed = true;
      }
  }

  const stateKey = `delta:${address.toLowerCase()}`;
  const windowKey = `mailWindow:${address.toLowerCase()}`;
  let links = (await kv.get<Record<string, string>>(stateKey)) ?? {};
  // Erster Abgleich in Etappen: zuerst nur die letzten Wochen (schnell sichtbar, wenig Speicher), beim nächsten
  // Abgleich das ganze Fenster (Delta von vorn, die ersten Wochen sind dann schon da)
  const had = await kv.get<number>(windowKey);
  let windowDays = maxWindowDays;
  // Delta-Links merken ihr $expand: liest der Abgleich neue Bergwork-Eigenschaften, einmal das ganze Fenster neu lesen
  const propsKey = `mailProps:${address.toLowerCase()}`;
  // Ordner, deren Delta $expand ablehnt (400, Rückmeldung 17.12.2026: „Value cannot be null“ in allen Ordnern): der Delta-Link
  // ist dann ohne Eigenschaften – die Eigenschaften der gelieferten Mails einzeln nachlesen (#371)
  const plainKey = `mailPlain:${address.toLowerCase()}`;
  const plainBefore = new Set((await kv.get<string[]>(plainKey)) ?? []);
  const plainNow = new Set<string>();
  // Geräte bis 0.1.93 haben keine Marke, ihr Delta-Link kann seit einem Rückfall ohne Eigenschaften sein: einmal je
  // Postfach mit EINER Anfrage prüfen, ob Microsoft $expand im Delta ablehnt – kein volles Neulesen (#371b: das Update
  // soll im Büro nicht selbst eine Drosselung auslösen)
  const probeKey = `mailPlainProbe:${address.toLowerCase()}`;
  const probe = !!Object.keys(links).length && !plainBefore.size && !(await kv.get<boolean>(probeKey));
  let probeOffen = false;
  if (Object.keys(links).length && (await kv.get<number>(propsKey)) !== MAIL_PROPS_VERSION) {
    links = {};
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("abgleich", `Postfach ${kind}: Mail-Eigenschaften v${MAIL_PROPS_VERSION} – Fenster einmal neu gelesen`);
  } else if (!Object.keys(links).length) windowDays = firstWindowDays > 0 ? Math.min(maxWindowDays, firstWindowDays) : maxWindowDays;
  else if ((had ?? maxWindowDays) < maxWindowDays) links = {};
  const windowStart = new Date(Date.now() - windowDays * 86_400_000).toISOString();
  if (probe) {
    const first = folders.find((f) => links[f.id] && !(f.wellKnown && SKIP_FOLDERS.includes(f.wellKnown)));
    if (first) {
      const res = await t.request({ method: "GET", path: `${base}/mailFolders/${first.id}/messages/delta?$select=id&$filter=receivedDateTime+ge+${windowStart}&$expand=${EXPAND_MAIL_PROPS}`, headers: { prefer: "odata.maxpagesize=1" } });
      // wie im Büro: lehnt ein Ordner ab, dann alle (Mandant) – die bestehenden Links gelten als ohne Eigenschaften
      if (res.status === 400) for (const f of folders) if (links[f.id]) plainBefore.add(f.id);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      logInfo("abgleich", `Postfach ${kind}: Prüfung $expand im Delta: HTTP ${res.status}${res.status === 400 ? `, ${plainBefore.size} Ordner lesen ohne Eigenschaften` : ""}`);
      // gestört (Drosselung, Netz, 5xx): beim nächsten Abgleich noch einmal prüfen
      if (res.status >= 500 || res.status === 429 || res.status === 0) probeOffen = true;
    }
  }
  const messages: MailboxPull["messages"] = {};
  const nextLinks: Record<string, string> = {};
  const linksBefore: Record<string, string> = {};
  let count = 0;
  let failed = 0;
  for (const f of folders) {
    if (f.wellKnown && SKIP_FOLDERS.includes(f.wellKnown)) continue;
    const plain = `${base}/mailFolders/${f.id}/messages/delta?$select=${MSG_SELECT}&$filter=receivedDateTime+ge+${windowStart}`;
    const onPage = (n: number) => onCount?.(count + n);
    let result: DeltaResult<GMessage>;
    // gemerkter Delta-Link ohne $expand (Rückfall eines früheren Abgleichs; liest Graph von vorn, gilt wieder $expand)
    let withoutProps = !!links[f.id] && plainBefore.has(f.id);
    try {
      try {
        result = await delta<GMessage>(t, `${plain}&$expand=${EXPAND_MAIL_PROPS}`, links[f.id], { prefer: "odata.maxpagesize=100" }, onPage);
        if (result.full) withoutProps = false;
      } catch (error) {
        // Manche Ordner/Postfächer lehnen $expand im Delta ab (400): ohne Bergwork-Eigenschaften weiterlesen
        if (!(error instanceof GraphError) || error.status !== 400) throw error;
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("info", "abgleich", `Mailordner ${folders.indexOf(f)}: HTTP 400 mit $expand (${error.code}), lese ohne`);
        result = await delta<GMessage>(t, plain, null, { prefer: "odata.maxpagesize=100" }, onPage);
        withoutProps = true;
      }
      await fillPartialMessages(t, base, result.items);
      if (withoutProps) plainNow.add(f.id);
      // Anhänge (nur Metadaten; Inhalte bei Bedarf über `attachmentContent`)
      const withAtt = result.items.filter((m) => m.hasAttachments);
      const atts = await batchGet<{ value: GAttachment[] }>(t, withAtt.map((m) => `${base}/messages/${m.id}/attachments?$select=id,name,contentType,size,isInline`));
      withAtt.forEach((m, i) => (m.attachments = atts[i]?.value)); // nicht gelesen: bekannte Anhänge bleiben
    } catch (error) {
      // Ein Ordner, der nicht lesbar ist, hält das Postfach nicht auf (beim nächsten Abgleich neu versucht)
      if (error instanceof GraphError && error.status === 401) throw error;
      failed += 1;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "abgleich", `Mailordner ${folders.indexOf(f)} (${f.wellKnown ?? "eigener"}) übersprungen: ${error instanceof GraphError ? `HTTP ${error.status} ${error.code}` : errorText(error)}`);
      continue;
    }
    count += result.items.length;
    onCount?.(count);
    messages[f.id] = result;
    nextLinks[f.id] = result.deltaLink;
    if (links[f.id] && !result.full) linksBefore[f.id] = links[f.id]!;
  }
  if (failed && failed === folders.filter((f) => !(f.wellKnown && SKIP_FOLDERS.includes(f.wellKnown))).length) throw new Error(`Postfach: kein Ordner lesbar (${failed})`); // i18n-ignore (Protokoll)
  await kv.set(stateKey, nextLinks);
  await kv.set(windowKey, windowDays);
  await kv.set(propsKey, MAIL_PROPS_VERSION);
  // übersprungene Ordner verlieren ihren Delta-Link (nicht in `nextLinks`, lesen von vorn): ihre Marke fällt mit ihm
  await kv.set(plainKey, [...plainNow]);
  // Delta-Links dieser Fassung tragen ihre Marke: nur Geräte bis 0.1.93 prüfen einmal (nicht jeder zweite Abgleich)
  if (!probeOffen) await kv.set(probeKey, true);
  await trackDeltaKey(kv, stateKey, windowKey, propsKey, plainKey, probeKey);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  logInfo("abgleich", `Postfach ${kind}: ${count} Mails in ${Object.keys(messages).length}/${folders.length} Ordnern, Fenster ${windowDays} Tage${failed ? `, ${failed} Ordner übersprungen` : ""}`);
  // Kategorien verwaltet Outlook; ohne MailboxSettings.Read bleibt die bekannte Liste stehen
  const categories = await getAll<{ displayName: string; color: string }>(t, `${base}/outlook/masterCategories`).catch(() => undefined);
  // Arbeitszeiten (Sollzeit, Terminvorschläge) – nur das eigene Postfach, Berechtigung MailboxSettings.Read
  const workingHours = kind === "personal" ? await t.request<{ workingHours?: GWorkingHours }>({ method: "GET", path: `${base}/mailboxSettings` }).then((r) => ok(r).workingHours).catch(() => undefined) : undefined;
  return { kind, address, userId, displayName, folders, messages, windowStart, categories, workingHours, linksBefore, ...(plainNow.size ? { ohneEigenschaften: [...plainNow] } : {}) };
}

/**
 * Beim Übernehmen blieb in diesen Ordnern etwas liegen, weil an der Mail noch eine eigene Änderung wartete (graph/map.ts
 * `heldMail`). Graph meldet eine Änderung nur einmal je Delta-Link; geht die eigene Änderung nie hinaus (Senden
 * angehalten, zurückgenommen), fehlte sie dauerhaft. Der nächste Abgleich liest ab dem vorigen Link noch einmal.
 */
export async function keepMailLinks(kv: KeyValueStore, boxes: Pick<MailboxPull, "address" | "linksBefore">[], held: { address: string; folder: string }[]): Promise<number> {
  let n = 0;
  for (const box of boxes) {
    const back = held.filter((h) => h.address === box.address && box.linksBefore?.[h.folder]);
    if (!back.length) continue;
    const key = `delta:${box.address.toLowerCase()}`;
    const links = { ...((await kv.get<Record<string, string>>(key)) ?? {}) };
    for (const h of back) links[h.folder] = box.linksBefore![h.folder]!;
    await kv.set(key, links);
    n += back.length;
  }
  return n;
}

/**
 * Teilantworten im Delta (Rückmeldung 23.11.2026: neueste Mail ohne Betreff und Absender, in Outlook vollständig): Mails
 * ohne Betreff oder Absender einzeln nachladen und nur fehlende Felder ergänzen. Schlägt das fehl, bleibt die
 * Teilantwort – graph/map.ts `mailFrom` behält dann die bekannten Werte.
 */
export async function fillPartialMessages(t: GraphTransport, base: string, items: GMessage[]): Promise<number> {
  const partial = items.filter((m) => m.subject === undefined || m.from === undefined || m.receivedDateTime === undefined);
  if (!partial.length) return 0;
  // still: Lesehilfe: bei Fehler bleibt der bekannte Stand; fehlende Rechte meldet `limited`
  const full = await batchGet<GMessage>(t, partial.map((m) => `${base}/messages/${m.id}?$select=${MSG_SELECT}`)).catch(() => []);
  let n = 0;
  partial.forEach((m, i) => {
    const f = full[i];
    if (!f) return;
    for (const [k, v] of Object.entries(f)) if (v !== undefined && (m as unknown as Record<string, unknown>)[k] === undefined) (m as unknown as Record<string, unknown>)[k] = v;
    n += 1;
  });
  // i18n-ignore (Protokoll, nicht für Nutzer)
  logInfo("abgleich", `Mails mit Teilantwort im Delta: ${partial.length}, nachgeladen: ${n}`);
  return n;
}

/** Anhang-Inhalt (Base64) bei Bedarf, z. B. für Vorschau oder Ablage */
export async function attachmentContent(t: GraphTransport, mailboxAddress: string | "me", messageId: string, attachmentId: string, onProgress?: (loaded: number, total?: number) => void): Promise<string> {
  const base = mailboxAddress === "me" ? "/me" : `/users/${encodeURIComponent(mailboxAddress)}`;
  const res = await t.request<string>({ method: "GET", path: `${base}/messages/${messageId}/attachments/${attachmentId}/$value`, responseType: "base64", ...(onProgress ? { onProgress } : {}) });
  return ok(res);
}

/**
 * Ältere Mails eines Outlook-Ordners (vor dem Abgleichsfenster) samt Anhang-Metadaten, z. B. ein Projektordner beim
 * Öffnen (Mail #7). Höchstens `limit` Mails, neueste zuerst.
 */
export async function pullOlderMessages(t: GraphTransport, mailboxAddress: string | "me", folderGraphId: string, before: string, limit = 1000): Promise<GMessage[]> {
  const base = mailboxAddress === "me" ? "/me" : `/users/${encodeURIComponent(mailboxAddress)}`;
  const path = `${base}/mailFolders/${folderGraphId}/messages?$select=${MSG_SELECT}&$filter=receivedDateTime+lt+${before}&$orderby=receivedDateTime+desc&$top=${Math.min(100, limit)}`;
  const items = (await getAll<GMessage>(t, path, undefined, limit)).slice(0, limit);
  const withAtt = items.filter((m) => m.hasAttachments);
  const atts = await batchGet<{ value: GAttachment[] }>(t, withAtt.map((m) => `${base}/messages/${m.id}/attachments?$select=id,name,contentType,size,isInline`));
  withAtt.forEach((m, i) => (m.attachments = atts[i]?.value)); // nicht gelesen: bekannte Anhänge bleiben
  return items;
}

export interface ServerHit {
  id: string;
  subject: string;
  from: string;
  date: string;
  webLink?: string;
}

/**
 * Suche im ganzen Postfach in Microsoft 365 (`$search`, KQL), auch außerhalb des abgeglichenen Zeitfensters (Mail #7).
 * Liefert nur Kopfdaten zum Öffnen in Outlook – nichts davon wird in den Zustand übernommen.
 */
export async function searchMailbox(t: GraphTransport, mailboxAddress: string | "me", text: string, top = 25): Promise<ServerHit[]> {
  const base = mailboxAddress === "me" ? "/me" : `/users/${encodeURIComponent(mailboxAddress)}`;
  const q = text.replace(/["\\]/g, " ").trim();
  if (!q) return [];
  // Leerzeichen als %20 (nicht „+“ wie bei URLSearchParams): Graph liest die Suche wörtlich
  const params = `$search=${encodeURIComponent(`"${q}"`)}&$top=${top}&$select=id,subject,from,receivedDateTime,webLink`;
  const body = await get<{ value: { id: string; subject?: string; from?: { emailAddress?: { name?: string; address?: string } }; receivedDateTime?: string; webLink?: string }[] }>(t, `${base}/messages?${params}`);
  return (body.value ?? []).map((m) => ({ id: m.id, subject: m.subject ?? "", from: m.from?.emailAddress?.name || m.from?.emailAddress?.address || "", date: m.receivedDateTime ?? "", webLink: m.webLink }));
}

/** Datei-Inhalt (Base64) aus OneDrive/SharePoint, mobil oder ohne Sync */
export async function driveItemContent(t: GraphTransport, driveId: string, itemId: string): Promise<string> {
  return ok(await t.request<string>({ method: "GET", path: `/drives/${driveId}/items/${itemId}/content`, responseType: "base64" }));
}

// ---------------------------------------------------------------- Kalender

async function pullCalendar(t: GraphTransport, base: string, email: string, from: string, to: string, userId?: string): Promise<CalendarPull> {
  const q = new URLSearchParams({ startDateTime: from, endDateTime: to, $top: "250", $select: EVENT_SELECT, $expand: EXPAND_EVENT_PROPS });
  const instances = await getAll<GEvent>(t, `${base}/calendarView?${q.toString()}`, UTC);
  const masterIds = [...new Set(instances.map((e) => e.seriesMasterId).filter((x): x is string => !!x))];
  const masters = (await batchGet<GEvent>(t, masterIds.map((id) => `${base}/events/${id}?$select=${EVENT_SELECT}&$expand=${EXPAND_EVENT_PROPS}`), UTC)).filter((x): x is GEvent => !!x);
  // Kalender anderer: nur lesend freigegeben? (dann in Bergwork nicht bearbeitbar statt Fehler beim Speichern); Farbe als Startwert
  const info = await getOrNull<{ canEdit?: boolean; color?: string; hexColor?: string }>(t, `${base}/calendar?$select=canEdit,color,hexColor`);
  const canEdit = base === "/me" ? undefined : info?.canEdit !== false;
  return { ownerEmail: email, ownerUserId: userId, from, to, instances: instances.filter((e) => !e.isCancelled), masters, ...(canEdit === undefined ? {} : { canEdit }), ...(info?.color ? { color: info.color } : {}), ...(info?.hexColor ? { hexColor: info.hexColor } : {}) };
}

// ---------------------------------------------------------------- Teams-Chats, Planner, OneNote

const CHAT_LIMIT = 300;

async function pullChats(t: GraphTransport): Promise<GChat[]> {
  // weiterblättern (vorher nur die ersten 50 Chats, Audit Personen P3); Nachrichten nur für die 50 zuletzt aktiven –
  // ältere Chats behalten ihre schon gelesenen Nachrichten (chatMessages ergänzt nur). Besprechungschats mitlesen:
  // Teams zeigt sie, sobald darin geschrieben wurde (Auswahl in map.ts applyChats)
  const chats = await getAll<GChat>(t, "/me/chats?$expand=members&$top=50", undefined, CHAT_LIMIT);
  const recent = [...chats].sort((a, b) => (b.lastUpdatedDateTime ?? "").localeCompare(a.lastUpdatedDateTime ?? "")).slice(0, 50);
  const msgs = await batchGet<{ value: GChatMessage[] }>(t, recent.map((c) => `/chats/${c.id}/messages?$top=50`));
  const pins = await batchGet<{ value: { id: string; message?: GChatMessage }[] }>(t, recent.map((c) => `/chats/${c.id}/pinnedMessages?$expand=message`));
  recent.forEach((c, i) => {
    c.messages = msgs[i]?.value ?? [];
    c.pinnedMessages = pins[i]?.value ?? [];
  });
  return chats;
}

/**
 * Kontakte des Standardordners und aller Unterordner (bis 4 Ebenen) – vorher fehlten Kontakte in eigenen Ordnern
 * (Audit Personen P2-10). Ändern/Löschen geht über `/contacts/{id}` (gilt ordnerübergreifend).
 */
async function pullContacts(t: GraphTransport, base: string): Promise<GContact[]> {
  const out = await getAll<GContact>(t, `${base}/contacts?$top=500&$expand=${EXPAND_PROPS}`);
  const seen = new Set(out.map((c) => c.id));
  const walk = async (path: string, depth: number) => {
    for (const f of await getAll<{ id: string }>(t, path)) {
      for (const c of await getAll<GContact>(t, `${base}/contactFolders/${f.id}/contacts?$top=500&$expand=${EXPAND_PROPS}`)) if (!seen.has(c.id)) (seen.add(c.id), out.push(c));
      if (depth < 3) await walk(`${base}/contactFolders/${f.id}/childFolders`, depth + 1);
    }
  };
  // Unterordner nicht lesbar (z. B. eingeschränkter Zugriff aufs Firmenpostfach): wenigstens der Standardordner
  await walk(`${base}/contactFolders`, 0).catch((e: unknown) => {
    if (e instanceof GraphError && e.status === 401) throw e;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "abgleich", `Kontaktordner nicht gelesen: ${e instanceof GraphError ? `HTTP ${e.status}` : String(e)}`);
  });
  return out;
}

/**
 * Pläne des Teams: Buckets und Aufgaben aller Pläne gebündelt ($batch, 10 Pläne je Paket statt eines je Plan), Details
 * nur für neue bzw. geänderte Aufgaben (ETag) und je Abgleich ein Fünftel der übrigen (Textänderungen ohne neuen
 * ETag spätestens nach 5 Abgleichen). Vorher las jeder Abgleich alle Details – im Büro löste das alle 5 Minuten die
 * Drosselung von Planner aus (bis 2 min Warten). Ohne Gedächtnis (`ctx.memo`) wie bisher alle Details.
 */
export async function pullPlans(t: GraphTransport, groupId: string, ctx?: Pick<PullContext, "memo" | "known" | "now">, only?: Set<string>): Promise<{ pulls: PlanPull[]; listed: string[] }> {
  const listedPlans = await getAll<GPlan>(t, `/groups/${groupId}/planner/plans`);
  // gezielt (`only`): nur diese Pläne, ohne Reihum und ohne `/me/planner/tasks`
  const allPlans = only ? listedPlans.filter((p) => only.has(p.id)) : listedPlans;
  const memo0 = ctx?.memo;
  // Pläne reihum statt alle jede Minute (Rückmeldung 25.11.: 42 Pläne × Buckets + Aufgaben = 84 Anfragen je Abgleich, Planner
  // drosselte trotz weniger Details weiter). Sofort gelesen werden: Pläne, die noch nie gelesen wurden, und Pläne mit
  // einer geänderten mir zugewiesenen Aufgabe (`/me/planner/tasks`, eine Anfrage) und Pläne, deren projekt.json sich
  // geändert hat (`hotPlans`: ein Kollege hat in berg:work etwas geändert) – gezielt im nächsten Abgleich; die übrigen
  // (Änderungen direkt in Planner/Teams) im Hintergrund spätestens nach PLAN_ROTATION Abgleichen.
  let plans = allPlans;
  if (!only && memo0 && ctx?.known.task && allPlans.length > PLAN_ROTATION_FROM) {
    const plansAt = (memo0.plansAt ??= new Map());
    const mine = await getAll<GTask>(t, "/me/planner/tasks").catch(() => [] as GTask[]);
    const hot = new Set([...mine.filter((x) => ctx.known.task!(x.id)?.etag !== x["@odata.etag"]).map((x) => x.planId), ...(memo0.hotPlans ?? [])]);
    memo0.hotPlans?.clear();
    // nie gelesen heißt: weder in dieser Sitzung noch im Zustand. Rückmeldung 21.12.2026 (#372): nach jedem Neustart (Update)
    // las der erste Abgleich alle 72 Pläne samt 154 Details – Planner drosselte (21× 429), Aufgaben zeigten „Planner
    // nicht erreichbar“. Bekannte Pläne kommen jetzt reihum dran, die in dieser Sitzung ungelesenen zuerst
    const first = allPlans.filter((p) => hot.has(p.id) || (!plansAt.has(p.id) && !ctx.known.plan?.(p.id)));
    const rest = allPlans.filter((p) => !first.includes(p)).sort((a, b) => (plansAt.get(a.id) ?? 0) - (plansAt.get(b.id) ?? 0));
    plans = [...first, ...rest.slice(0, Math.ceil(allPlans.length / PLAN_ROTATION))];
  }
  // Details der Aktivität (gedrosselt gelesen): Pläne n von m, je Paket (zwei Anfragen je Plan)
  setSyncDetail(0, plans.length);
  const lists = await batchGet<{ value: any[]; "@odata.nextLink"?: string }>(t, plans.flatMap((plan) => [`/planner/plans/${plan.id}/buckets`, `/planner/plans/${plan.id}/tasks`]), undefined, undefined, undefined, (n) => setSyncDetail(Math.min(plans.length, Math.floor(n / 2)), plans.length));
  const read: { plan: GPlan; buckets: GBucket[]; tasks: GTask[] }[] = [];
  const more = async (page: { value: any[]; "@odata.nextLink"?: string }) => (page["@odata.nextLink"] ? page.value.concat(await getAll(t, page["@odata.nextLink"])) : page.value);
  for (let i = 0; i < plans.length; i += 1) {
    const plan = plans[i]!;
    const buckets = lists[2 * i];
    const tasks = lists[2 * i + 1];
    // Teilantwort fehlt (gestört, gedrosselt, kein Zugriff): Plan diesmal auslassen statt als „leer“ übernehmen (sonst
    // gälten alle seine Aufgaben als gelöscht); die anderen Pläne kommen trotzdem, der nächste Abgleich holt ihn nach
    if (!buckets || !tasks) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "abgleich", `Planner: Plan ${i + 1}/${plans.length} ${kurz(plan.id)} nicht vollständig gelesen (${!buckets ? "Buckets" : "Aufgaben"} fehlen – kein Zugriff/gestört/gedrosselt), bleibt unverändert`);
      continue;
    }
    read.push({ plan, buckets: (await more(buckets)) as GBucket[], tasks: (await more(tasks)) as GTask[] });
    memo0?.plansAt?.set(plan.id, ctx?.now?.() ?? Date.now());
  }
  const all = read.flatMap((r) => r.tasks);
  const memo = ctx?.memo;
  const now = ctx?.now?.() ?? Date.now();
  let wanted = all;
  if (memo && ctx?.known.task) {
    const fresh: GTask[] = [];
    const rest: GTask[] = [];
    for (const x of all) {
      const known = ctx.known.task(x.id);
      const etag = x["@odata.etag"];
      // neu, geändert oder Details noch nie gelesen: jetzt; sonst reihum. Auch Aufgaben, die nicht im Zustand stehen
      // (erledigte, Pläne ohne Projekt), zählen nach dem ersten Lesen als bekannt – sonst las jeder Abgleich ihre
      // Details neu (Rückmeldung 25.11.: 127 von 154 je Minute → Planner drosselte, Zuweisung eines Kollegen kam nicht an)
      const read = known?.details ? known.etag === etag : !!etag && memo.detailsEtag?.get(x.id) === etag;
      if (read) rest.push(x);
      else fresh.push(x);
    }
    rest.sort((a, b) => (memo.detailsAt.get(a.id) ?? 0) - (memo.detailsAt.get(b.id) ?? 0));
    wanted = [...fresh, ...rest.slice(0, Math.ceil(all.length / DETAILS_ROTATION))];
  }
  const got = await batchGet<GTaskDetails>(t, wanted.map((x) => `/planner/tasks/${x.id}/details`));
  const details = new Map<string, GTaskDetails>();
  wanted.forEach((x, i) => {
    const d = got[i];
    if (!d) return;
    details.set(x.id, d);
    memo?.detailsAt.set(x.id, now);
    if (memo && x["@odata.etag"]) (memo.detailsEtag ??= new Map()).set(x.id, x["@odata.etag"]);
  });
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (memo && (wanted.length < all.length || plans.length < allPlans.length)) logInfo("abgleich", `Planner: ${read.length}/${allPlans.length} Pläne, Details ${details.size}/${wanted.length} von ${all.length} Aufgaben gelesen`);
  const pulls = read.map(({ plan, buckets, tasks }) => ({
    plan,
    buckets,
    tasks,
    // nicht gelesene Details fehlen hier: map.ts behält dann Notizen und Checkliste der Aufgabe
    details: Object.fromEntries(tasks.flatMap((x) => (details.has(x.id) ? [[x.id, details.get(x.id)!]] : []))) as Record<string, GTaskDetails>,
  }));
  return { pulls, listed: listedPlans.map((x) => x.id) };
}

/** Schnellweg (#199): höchstens so viele geänderte Aufgaben je Puls gezielt lesen; mehr → voller Abgleich */
export const FAST_TASKS_MAX = 20;

export interface PlannerTasksPull {
  tasks: GTask[];
  details: Record<string, GTaskDetails>;
  /** in Planner nicht (mehr) vorhanden (404): bleibt fürs volle Lesen, der Schnellweg löscht nie */
  gone: string[];
  /** gedrosselt bzw. gestört (429/503/5xx): nicht gelesen, nichts davon übernehmen */
  throttled: boolean;
  /** sonst nicht gelesen (Rechte, Fehler): bleibt fürs volle Lesen */
  failed: string[];
}

/**
 * Schnellweg (#199): einzelne Planner-Aufgaben samt Details gezielt lesen ($batch, je Aufgabe zwei Teilanfragen).
 * Wartet nie auf eine Drosselung (`readingTransport(t, 0)`): gedrosselt → `throttled`, der Puls pausiert.
 */
export async function pullPlannerTasks(t: GraphTransport, ids: string[]): Promise<PlannerTasksPull> {
  const statuses: number[] = [];
  const got = await batchGet<GTask | GTaskDetails>(readingTransport(t, 0), ids.flatMap((id) => [`/planner/tasks/${id}`, `/planner/tasks/${id}/details`]), undefined, undefined, statuses);
  const out: PlannerTasksPull = { tasks: [], details: {}, gone: [], throttled: statuses.some((x) => x === 429 || x === 0 || x >= 500), failed: [] };
  ids.forEach((id, i) => {
    const task = got[2 * i] as GTask | null;
    const details = got[2 * i + 1] as GTaskDetails | null;
    if (statuses[2 * i] === 404) out.gone.push(id);
    else if (!task) out.failed.push(id);
    else {
      out.tasks.push(task);
      if (details) out.details[id] = details;
    }
  });
  return out;
}

async function pullTodo(t: GraphTransport): Promise<TodoPull[]> {
  const lists = await getAll<GTodoList>(t, "/me/todo/lists");
  const out: TodoPull[] = [];
  for (const [i, list] of lists.entries()) {
    setSyncDetail(i, lists.length, list.displayName);
    if (list.wellknownListName === "flaggedEmails") continue;
    const base = `/me/todo/lists/${list.id}/tasks`;
    // Links mitlesen; lehnt der Dienst die Erweiterung ab, ohne sie (die Anhänge bleiben dann, wie sie sind)
    const tasks = await getAll<GTodoTask>(t, `${base}?$expand=checklistItems,linkedResources&$top=100`, UTC).catch(async (error: unknown) => {
      if (!(error instanceof GraphError) || error.status !== 400) throw error;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "abgleich", "To Do: Links an Aufgaben nicht lesbar (400) – Anhänge bleiben unverändert");
      return getAll<GTodoTask>(t, `${base}?$expand=checklistItems&$top=100`, UTC);
    });
    // Dateien nur, wo es welche gibt (ohne Inhalt; nicht gelesen = bekannter Stand bleibt)
    const withFiles = tasks.filter((x) => x.hasAttachments);
    const files = await batchGet<{ value: NonNullable<GTodoTask["attachments"]> }>(t, withFiles.map((x) => `${base}/${x.id}/attachments?$select=id,name,size,contentType`));
    withFiles.forEach((x, i) => (x.attachments = files[i]?.value));
    for (const x of tasks) if (x.hasAttachments === false) x.attachments = [];
    out.push({ list, tasks });
  }
  return out;
}

/** Abschnitte eines Notizbuchs samt Abschnittsgruppen (Name „Gruppe › Abschnitt“), Reihenfolge wie in OneNote */
export function notebookSections(nb: GNotebook): GSection[] {
  const out: GSection[] = [...(nb.sections ?? [])];
  const walk = (groups: GSectionGroup[] | undefined, prefix: string) => {
    for (const g of groups ?? []) {
      const path = `${prefix}${g.displayName} › `;
      for (const sec of g.sections ?? []) out.push({ ...sec, displayName: `${path}${sec.displayName}` });
      walk(g.sectionGroups, path);
    }
  };
  walk(nb.sectionGroups, "");
  return out;
}

async function pullNotebooks(t: GraphTransport, teamId: string | undefined, ctx: PullContext, withContent = true): Promise<NotebookPull[]> {
  const owners: { owner: string; base: string }[] = [{ owner: "me", base: "/me/onenote" }];
  if (teamId) owners.push({ owner: teamId, base: `/groups/${teamId}/onenote` });
  const out: NotebookPull[] = [];
  let contentBudget = withContent ? 60 : 0;
  for (const { owner, base } of owners) {
    // Abschnittsgruppen (beliebig tief) mitlesen – sonst fehlten deren Abschnitte (Audit Aufgaben #8); lehnt Graph die
    // verschachtelte Erweiterung ab, wenigstens die Abschnitte direkt im Notizbuch
    // Graph erlaubt höchstens 2 Ebenen $expand („…at least 3 items deep, but the maximum allowed is 2“, Rückmeldung 25.11.: die
    // frühere Abfrage scheiterte bei jedem Abgleich, Abschnittsgruppen fehlten ganz): Gruppen der ersten Ebene mit ihren
    // Abschnitten; tiefer verschachtelte Gruppen fehlen weiter (im Büro keine)
    const notebooks = await getAll<GNotebook>(t, `${base}/notebooks?$expand=sections,sectionGroups($expand=sections)`).catch((e: unknown) => {
      if (e instanceof GraphError && e.status === 400) return getAll<GNotebook>(t, `${base}/notebooks?$expand=sections`);
      throw e;
    });
    for (const [i, nb] of notebooks.entries()) {
      setSyncDetail(i, notebooks.length, nb.displayName);
      const sections = notebookSections(nb);
      const withPages = await sectionPages(t, base, sections);
      // Inhalt nur für neue/geänderte Seiten (OneNote drosselt schnell)
      for (const s of withPages)
        for (const p of s.pages) {
          if (contentBudget <= 0 || (p.lastModifiedDateTime && ctx.known.pageModified(p.id) === p.lastModifiedDateTime)) continue;
          contentBudget -= 1;
          // kodierung-ok: OneNote-Seiten (HTML der Graph-API), keine Datei
          const res = await t.request<string>({ method: "GET", path: `${base}/pages/${p.id}/content`, responseType: "text" });
          if (res.status === 200) p.content = res.body;
        }
      out.push({ notebook: { ...nb, sections: undefined }, owner, sections: withPages });
      // i18n-ignore (Protokoll, nicht für Nutzer)
      logInfo("abgleich", `OneNote ${kurz(nb.id)}: ${sections.length} Abschnitte, ${withPages.reduce((n, x) => n + x.pages.length, 0)} Seiten, Inhalt gelesen ${withPages.reduce((n, x) => n + x.pages.filter((p) => p.content !== undefined).length, 0)}`);
    }
  }
  return out;
}

// ---------------------------------------------------------------- SharePoint/OneDrive

/** Bibliothek zu einer Web-Adresse (`https://…/sites/<Site>/<Bibliothek>`) – nie raten (früher drives[0]): sonst Fehler */
export async function driveByUrl(t: GraphTransport, libraryUrl: string, libraryName?: string): Promise<{ id: string; name: string; webUrl: string; driveType?: string }> {
  const hit = await libraryOfUrl(t, libraryUrl, libraryName);
  if (hit.path) throw new GraphError(404, "itemNotFound", tr("sync.libraryNotFound", { url: libraryUrl }));
  return hit.drive;
}

const normUrl = (u: string) => decodeURIComponent(u).replace(/\/+$/, "").toLowerCase();

/**
 * Bibliothek zu einer Web-Adresse, auch wenn sie in einen Ordner der Bibliothek zeigt (OneDrive synchronisiert oft nur
 * einen Unterordner, z. B. `…/Dokumente/Extern/Projekte`): `path` ist dann der Ordner unter der Bibliothekswurzel.
 */
export async function libraryOfUrl(t: GraphTransport, url: string, libraryName?: string): Promise<{ drive: { id: string; name: string; webUrl: string; driveType?: string }; path: string }> {
  const u = new URL(url);
  const parts = decodeURIComponent(u.pathname).split("/").filter(Boolean);
  // /sites/<Site>/<Bibliothek> bzw. /teams/<Site>/… bzw. /personal/<konto>/Documents; sonst Stammsite des Mandanten
  const scoped = ["sites", "teams", "personal"].includes((parts[0] ?? "").toLowerCase());
  const site = await get<{ id: string }>(t, scoped ? `/sites/${u.host}:/${encodePath(parts.slice(0, 2).join("/"))}?$select=id` : "/sites/root?$select=id");
  const drives = await getAll<{ id: string; name: string; webUrl: string; driveType?: string }>(t, `/sites/${site.id}/drives?$select=id,name,webUrl,driveType`);
  const want = normUrl(url);
  const exact = drives.find((d) => normUrl(d.webUrl) === want) ?? (libraryName ? drives.find((d) => d.name === libraryName) : undefined);
  if (exact) return { drive: exact, path: "" };
  // längste Bibliotheks-Adresse, unter der die Adresse liegt
  const under = drives.filter((d) => want.startsWith(`${normUrl(d.webUrl)}/`)).sort((a, b) => b.webUrl.length - a.webUrl.length)[0];
  if (!under) throw new GraphError(404, "itemNotFound", tr("sync.libraryNotFound", { url }));
  const path = decodeURIComponent(u.pathname).replace(/\/+$/, "").slice(decodeURIComponent(new URL(under.webUrl).pathname).replace(/\/+$/, "").length).replace(/^\/+/, "");
  return { drive: under, path };
}

/** Bibliothek + Ordner eines Ablageorts → Drive-ID und Item-ID (fester Ort aus der Einrichtung zuerst) */
export async function resolveStorage(t: GraphTransport, loc: StorageLocation): Promise<{ driveId: string; itemId: string; webUrl?: string; path?: string }> {
  if (loc.driveId && loc.itemId) {
    // Name und Elternpfad dazu (#333): der aktuelle Ort, auch wenn der Ordner bzw. einer darüber umbenannt wurde
    const item = await getOrNull<GDriveItem>(t, `/drives/${loc.driveId}/items/${loc.itemId}?$select=id,name,webUrl,parentReference`);
    if (item) return { driveId: loc.driveId, itemId: item.id, webUrl: item.webUrl, ...pathInfo(item) };
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "hauptablage", "fester Ort nicht mehr vorhanden (gelöscht/verschoben?) – versuche Adresse und Pfad");
  }
  // Eigenes OneDrive (persönlich oder geschäftlich): immer über /me/drive
  if (loc.kind === "onedrive") {
    const drive = await get<{ id: string }>(t, "/me/drive?$select=id");
    const item = await get<GDriveItem>(t, loc.path ? `/me/drive/root:/${encodePath(loc.path)}` : "/me/drive/root");
    return { driveId: drive.id, itemId: item.id, webUrl: item.webUrl };
  }
  const drive = await driveByUrl(t, loc.url, loc.library);
  const item = await get<GDriveItem>(t, loc.path ? `/drives/${drive.id}/root:/${encodePath(loc.path)}?$select=id,webUrl` : `/drives/${drive.id}/root?$select=id,webUrl`);
  return { driveId: drive.id, itemId: item.id, webUrl: item.webUrl };
}

export const encodePath = (p: string) => p.split("/").filter(Boolean).map(encodeURIComponent).join("/");

/**
 * Pfad eines Ordners in seiner Bibliothek („/“-getrennt, leer = Wurzel) aus `parentReference.path` (`/drives/<id>/root:/a/b`
 * bzw. `/drive/root:`) und Name. Die Bibliothekswurzel hat keinen Elternordner. Ohne Pfad (Delta, ältere Antwort): nichts.
 */
export function pathInfo(item: Pick<GDriveItem, "name" | "parentReference">): { path?: string } {
  if (!item.parentReference?.id && !item.parentReference?.path) return { path: "" };
  const m = /^\/drives?(?:\/[^/]+)?\/root:(.*)$/i.exec(item.parentReference.path ?? "");
  if (!m) return {};
  let parent = m[1]!;
  try {
    parent = decodeURIComponent(parent);
  } catch {
    // schon dekodiert
  }
  return { path: [...parent.split("/").filter(Boolean), item.name].join("/") };
}

/** Unterordner mehrerer Ordner auf einmal ($batch, Folgeseiten nachgeladen); `parentReference.id` gesetzt */
async function childFolders(t: GraphTransport, driveId: string, parents: string[], special = false, unread?: Set<string>): Promise<GDriveItem[]> {
  const pages = await batchGet<{ value: GDriveItem[]; "@odata.nextLink"?: string }>(t, parents.map((id) => `/drives/${driveId}/items/${id}/children?$top=999&$select=${DRIVE_SELECT}${special ? ",specialFolder" : ""}`));
  const out: GDriveItem[] = [];
  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    if (!page) {
      // nicht lesbar (keine Rechte, gestört): merken – was darin lag, gilt nicht als verschwunden
      unread?.add(parents[i]!);
      continue;
    }
    let list = page.value;
    if (page["@odata.nextLink"]) list = list.concat(await getAll<GDriveItem>(t, page["@odata.nextLink"]));
    for (const item of list) if (item.folder && !item.name.startsWith(".")) out.push({ ...item, parentReference: { ...item.parentReference, id: parents[i], driveId } });
  }
  return out;
}

/** Fortschritt beim Einlesen der Projektordner: gelesene / alle Ordner (platform/activity.ts) */
type FolderProgress = (done: number, total?: number) => void;


/** Projektordner einlesen als sichtbare Arbeit (Rückmeldung 23.11.2026: es ist nicht zu sehen, dass die App arbeitet) */
function readingProjects<T>(key: string, loc: StorageLocation, ctx: PullContext, run: (p: FolderProgress) => Promise<T>): Promise<T> {
  // „Fertig“ erst, wenn der gelesene Stand übernommen ist (sonst stand die Zeile auf Fertig, die Projekte aber noch
  // nicht da – bis der Rest des Abgleichs gelesen war; Spur L 26.11.): bis dahin Schritt „Übernehmen“
  if (!ctx.onApplied) return runActivity({ key, kind: "projects", scope: storageShort(loc), logArea: "abgleich", retry: ctx.retry }, (h) => run((done, total) => h.progress(done, total)));
  const h = startActivity({ key, kind: "projects", scope: storageShort(loc), logArea: "abgleich", retry: ctx.retry });
  return run((done, total) => h.progress(done, total)).then(
    (value) => {
      h.step(tr("sync.step.apply"));
      ctx.onApplied!.push(() => h.done());
      return value;
    },
    (error: unknown) => {
      h.fail(error);
      throw error;
    },
  );
}

/** Dateien, deren Neuanlage irgendwo im Laufwerk einen vollen Durchgang auslöst (auch in noch unbekannten Ordnern) */
const driveFile = (name: string) => name === "projekt.json" || name === "index.json" || name === LINK_FILE || name === MAIL_LINK_FILE || name === TEAM_FILE;
/** .bergwork bzw. dessen Mail-Ordner (MAIL_DIR = „.bergwork/mails“) */
const driveDir = (name: string) => name === ".bergwork" || MAIL_DIR.endsWith(`/${name}`) || HOURS_DIR.endsWith(`/${name}`) || NOTICE_DIR.endsWith(`/${name}`);

/** Projektordner, zu dem ein gemerkter Ordner bzw. eine gemerkte Datei gehört (der Projektordner selbst, sein .bergwork …) */
function driveOwner(memo: DriveMemo, id: string | undefined, fresh?: Map<string, string>): string | undefined {
  if (!id) return undefined;
  return memo.pull.folders.some((f) => f.id === id) ? id : (memo.owners.get(id) ?? fresh?.get(id));
}

type DeltaItem = GDriveItem & { deleted?: unknown };

/**
 * Was bedeutet eine Delta-Meldung für die Projektordner (#327)? `undefined` = nichts (normale Datei, Plan, PDF – die
 * liest der Dateien-Weg), `{ target }` = diesen Projektordner gezielt nachlesen, `{ full }` = voller Durchgang (neuer,
 * umbenannter, verschobener bzw. gelöschter Ordner auf Projekt- bzw. Gruppenebene; Projektdatei an unbekanntem Ort).
 * Gemeldete Elternordner (OneDrive meldet sie mit) zählen nur bei Umbenennen/Verschieben. `fresh`: in diesem Delta neu
 * entstandene innere Ordner (.bergwork, Mail-, Stunden-, Hinweis-Ordner) → Projektordner.
 */
function deltaMeaning(memo: DriveMemo, x: DeltaItem, fresh: Map<string, string>, daten = false): { target: string } | { full: string } | { legacy: true } | undefined {
  const parent = x.parentReference?.id ?? "";
  const target = (...ids: (string | undefined)[]) => {
    for (const id of ids) {
      const o = driveOwner(memo, id, fresh);
      if (o) return { target: o };
    }
    return { full: "Projektdatei ohne bekannten Projektordner" }; // i18n-ignore (Protokoll)
  };
  const sig = memo.folders.get(x.id);
  if (x.deleted) {
    if (sig !== undefined && (sig !== "" || x.id === memo.pull.folderId)) return { full: "Ordner gelöscht" }; // i18n-ignore (Protokoll)
    if (sig !== undefined || memo.files.has(x.id)) return target(x.id);
    return undefined;
  }
  if (x.folder) {
    // gemerkt: Projekt- bzw. Gruppenordner mit Name und Ort; „“ = Hauptablage, .bergwork, Mail-, Stunden-, Hinweis-Ordner
    if (sig !== undefined) return sig === "" || sig === `${x.name}|${parent}` ? undefined : { full: "Ordner umbenannt oder verschoben" }; // i18n-ignore (Protokoll)
    if (memo.containers.has(parent)) return x.name.startsWith(".") ? undefined : { full: "neuer Ordner auf Projektebene" }; // i18n-ignore (Protokoll)
    return fresh.has(x.id) ? target(x.id) : undefined;
  }
  if (memo.files.has(x.id) || memo.hourDirs?.has(parent) || fresh.has(parent)) return target(x.id, parent);
  // mit Datenbibliothek (#344): eine unbekannte Zustandsdatei in `.bergwork/` ist ein Spiegel bzw. die Schreibung
  // einer alten Fassung – kein Durchgang; Änderungen der Kollegen meldet das Delta der Datenbibliothek
  if (daten && driveFile(x.name)) return { legacy: true };
  return driveFile(x.name) ? target(parent) : undefined;
}

/**
 * Änderungen des ganzen Laufwerks seit dem letzten Stand (`root/delta`, OneDrive/SharePoint können Delta nur ab der
 * Wurzel), alle Seiten (`@odata.nextLink`): welche Projektordner gezielt nachzulesen sind bzw. warum voll. Gedrosselt
 * (429/503) = Pause des Bereichs (`ThrottledRead`), nicht gleich ein voller Durchgang (#327: der verbrauchte im Büro das
 * Anfragekontingent).
 */
async function driveDelta(t: GraphTransport, driveId: string, memo: DriveMemo, daten = false): Promise<{ deltaLink: string; items: number; targets: Set<string>; gone: string[]; legacy: DeltaItem[] } | { full: string }> {
  let next: string | undefined = memo.deltaLink;
  const all: DeltaItem[] = [];
  let deltaLink: string | undefined;
  for (let page = 0; next && page < 50; page += 1) {
    const res: GraphResponse<{ value?: DeltaItem[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string }> = await t.request({ method: "GET", path: next });
    // i18n-ignore (Protokoll)
    if (res.status === 429 || res.status === 503) throw new ThrottledRead(res.status, throttledFor(`/drives/${driveId}/root/delta`), "Delta der Projektordner gedrosselt", true);
    if (res.status === 410) return { full: `Delta neu aufsetzen (410), ${all.length} Änderungen gelesen` }; // i18n-ignore (Protokoll)
    if (res.status !== 200 || !res.body?.value) return { full: `Delta HTTP ${res.status}, ${all.length} Änderungen gelesen` }; // i18n-ignore (Protokoll)
    all.push(...res.body.value);
    deltaLink = res.body["@odata.deltaLink"];
    if (deltaLink) break;
    next = res.body["@odata.nextLink"];
  }
  if (!deltaLink) return { full: `${next ? "Delta mit zu vielen Seiten" : "Delta ohne Abschluss"}, ${all.length} Änderungen gelesen` }; // i18n-ignore (Protokoll)
  // neue innere Ordner (auch verschachtelt, in beliebiger Reihenfolge gemeldet) ihrem Projektordner zuordnen
  const fresh = new Map<string, string>();
  for (let grown = true; grown; ) {
    grown = false;
    for (const x of all) {
      if (x.deleted || !x.folder || memo.folders.has(x.id) || fresh.has(x.id) || !driveDir(x.name)) continue;
      const o = driveOwner(memo, x.parentReference?.id, fresh);
      if (o) {
        fresh.set(x.id, o);
        grown = true;
      }
    }
  }
  const targets = new Set<string>();
  const legacy: DeltaItem[] = [];
  for (const x of all) {
    const m = deltaMeaning(memo, x, fresh, daten);
    if (m && "full" in m) return { full: `${m.full}, Delta ${all.length} Änderungen` }; // i18n-ignore (Protokoll)
    if (m && "legacy" in m) legacy.push(x);
    else if (m) targets.add(m.target);
  }
  return { deltaLink, items: all.length, targets, gone: all.filter((x) => x.deleted).map((x) => x.id), legacy };
}

/**
 * Delta der Datenbibliothek (#344): nur Zustand, keine CAD-Speicherstände. Geänderte Dateien → Ordner mit `.bergwork`
 * (über die beim Lesen gelernten Ordner bzw. `ordner/<Item-ID>`), davon die Projektordner dieses Überordners.
 */
async function datenDelta(t: GraphTransport, d: PullDaten, link: string, folders: Set<string>): Promise<{ link: string; items: number; targets: Set<string> } | { full: string }> {
  let next: string | undefined = link;
  const all: DeltaItem[] = [];
  let deltaLink: string | undefined;
  for (let page = 0; next && page < 50; page += 1) {
    const res: GraphResponse<{ value?: DeltaItem[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string }> = await t.request({ method: "GET", path: next });
    // i18n-ignore (Protokoll)
    if (res.status === 429 || res.status === 503) throw new ThrottledRead(res.status, throttledFor(`/drives/${d.driveId}/root/delta`), "Delta der Datenbibliothek gedrosselt", true);
    if (res.status !== 200 || !res.body?.value) return { full: `Delta der Datenbibliothek HTTP ${res.status}` }; // i18n-ignore (Protokoll)
    all.push(...res.body.value);
    deltaLink = res.body["@odata.deltaLink"];
    if (deltaLink) break;
    next = res.body["@odata.nextLink"];
  }
  if (!deltaLink) return { full: "Delta der Datenbibliothek ohne Abschluss" }; // i18n-ignore (Protokoll)
  // Ordner `ordner/<Item-ID>` und darunter (Stunden, Hinweise, Mails) dem Ordner mit `.bergwork` zuordnen
  for (let grown = true; grown; ) {
    grown = false;
    for (const x of all) {
      if (!x.folder || x.deleted || d.ankerVon(x.id)) continue;
      const up = d.ankerVon(x.parentReference?.id);
      const anker = up ?? (folders.has(x.name) ? x.name : undefined);
      if (anker) {
        d.merkeOrdner(x.id, anker);
        grown = true;
      }
    }
  }
  const targets = new Set<string>();
  for (const x of all) {
    if (x.folder) continue;
    const anker = d.ankerVon(x.parentReference?.id);
    if (anker && folders.has(anker)) targets.add(anker);
  }
  return { link: deltaLink, items: all.length, targets };
}

/**
 * Unveränderte Projektordner: der gemerkte Stand, so wie ihn ein neuer Durchgang liefern würde – Inhalte mit bekanntem
 * ETag als `null` (unverändert, docContent), schon bekannte geteilte Mails ohne Inhalt. `missing`: Projektordner mit
 * einem Inhalt, den der Zustand nicht kennt und der gemerkte Stand nicht hat (Neubeginn, eigene Änderung zusammengeführt)
 * – die liest der Abgleich gezielt nach.
 */
function reuseDrive(pull: ProjectsDrivePull, ctx: PullContext): { pull: ProjectsDrivePull; missing: Set<string> } {
  const missing = new Set<string>();
  const doc = <T,>(folder: string, d: { item: GDriveItem; json: T | null }) => {
    const known = !!d.item.eTag && ctx.known.docEtag(d.item.id) === d.item.eTag;
    // ohne ETag: von Hand kaputte Datei (docContent) – ein neuer Durchgang brächte auch nur `null`
    if (!known && d.json === null && d.item.eTag) missing.add(folder);
    return { item: d.item, json: known ? null : d.json };
  };
  const links = <T,>(r: Record<string, { item: GDriveItem | null; json: T | null }> | undefined) => r && Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.item ? doc(k, { item: v.item, json: v.json }) : v]));
  // Mail-Listen, die dieser Durchgang mit Inhalt liefert und die ein früherer ganz gelesen hat: weiterreichen, damit ein
  // ruhiger Abgleich sie merkt (`rememberIndexes`). Rückmeldung 21.12.2026 (#372): stand beim vollen Durchgang etwas in der
  // Warteschlange, wurde nichts gemerkt, und jeder Delta-Abgleich wandte eine Stunde lang 46–48 Listen erneut an
  const seen: NonNullable<ProjectsDrivePull["indexSeen"]> = {};
  const index = (k: string, d: DocPull<MailIndexDoc>): DocPull<MailIndexDoc> => {
    // ganz gelesen und unverändert (ohne Altersgrenze): ohne Inhalt. Vorher galt eine Liste 30 min nach dem Merken als
    // „fehlt“ (der gemerkte Stand hat keinen Inhalt) – alle auf einmal, und das erzwang einen vollen Durchgang (#372)
    if (indexKnown(ctx, k, d.item, null)) return { item: d.item, json: null };
    const out = doc(k, d);
    const was = d.item.eTag ? pull.indexSeen?.[d.item.id] : undefined;
    if (out.json && was && was.etag === d.item.eTag) seen[d.item.id] = was;
    return out;
  };
  const out: ProjectsDrivePull = {
    ...pull,
    indexSeen: undefined,
    metas: Object.fromEntries(Object.entries(pull.metas).map(([k, v]) => [k, doc(k, v)])),
    // Mail-Listen: bekannt, wenn ganz gelesen (`indexEtags`) – dann ohne Inhalt, sonst wie die anderen Dateien
    ...(pull.mails ? { mails: Object.fromEntries(Object.entries(pull.mails).map(([k, v]) => [k, { index: index(k, v.index), emls: Object.fromEntries(Object.entries(v.emls).filter(([file]) => !ctx.known.sharedMail?.(k, file))) }])) } : {}),
    links: links(pull.links),
    mailLinks: links(pull.mailLinks),
    team: links(pull.team),
    // Stundendateien: die eigene nie lesen (nur ETag), fremde wie die anderen Dateien
    ...(pull.hours ? { hours: Object.fromEntries(Object.entries(pull.hours).map(([k, files]) => [k, files.map((f) => (f.own ? f : doc(k, f)))])) } : {}),
    // Hinweis-Dateien ebenso (die eigene nie lesen)
    ...(pull.notices ? { notices: Object.fromEntries(Object.entries(pull.notices).map(([k, files]) => [k, files.map((f) => (f.own ? f : doc(k, f)))])) } : {}),
  };
  if (Object.keys(seen).length) out.indexSeen = seen;
  return { pull: out, missing };
}

/**
 * Stundendateien der Projektordner (`.bergwork/zeiten`, graph/hours-share.ts): je Ordner eine Liste im selben $batch-
 * Takt wie die anderen Projektdateien, Inhalt nur bei geändertem ETag, die eigene Datei nie (nur ihr ETag)
 */
async function readHours(t: GraphTransport, driveId: string, folders: GDriveItem[], ctx: PullContext): Promise<PersonFiles<HoursPull>> {
  return readPersonFiles(t, driveId, folders, ctx, HOURS_DIR, "Stundendateien"); // i18n-ignore (Protokoll)
}

interface PersonFiles<T> {
  byFolder: Record<string, (T & { item: GDriveItem; own?: true })[]>;
  dirs: string[];
  complete: boolean;
  /** Projektordner, deren Liste bzw. Inhalt diesmal nicht gelesen wurde */
  failed: string[];
  /** davon gedrosselt bzw. gestört (429/5xx, nicht beantwortet) */
  throttled: boolean;
}

/**
 * Je-Person-Dateien eines Ordners in allen Projektordnern (Stunden `.bergwork/zeiten`, Hinweise `.bergwork/hinweise`):
 * eine Liste je Ordner im $batch-Takt, Inhalt nur bei geändertem ETag, die eigene Datei nie (nur ihr ETag)
 */
async function readPersonFiles(t: GraphTransport, driveId: string, folders: GDriveItem[], ctx: PullContext, dir: string, label: string): Promise<PersonFiles<HoursPull>> {
  const statuses: number[] = [];
  const pages = await batchGet<{ value: GDriveItem[] }>(t, folders.map((f) => `/drives/${driveId}/items/${f.id}:/${dir}:/children?$top=999&$select=${DRIVE_SELECT}`), undefined, undefined, statuses);
  const byFolder: Record<string, (HoursPull & { item: GDriveItem; own?: true })[]> = {};
  const dirs: string[] = [];
  const failedIds: string[] = [];
  let listed = 0;
  let read = 0;
  let same = 0;
  for (let i = 0; i < folders.length; i += 1) {
    const folder = folders[i]!;
    if (statuses[i] === 404) {
      byFolder[folder.id] = [];
      continue;
    }
    const page = pages[i];
    if (!page) {
      failedIds.push(folder.id);
      continue;
    }
    const list: (HoursPull & { item: GDriveItem; own?: true })[] = [];
    let ok = true;
    for (const item of page.value ?? []) {
      if (item.folder || !/\.json$/i.test(item.name)) continue;
      listed += 1;
      item.parentReference = { ...item.parentReference, driveId };
      if (item.parentReference.id && !dirs.includes(item.parentReference.id)) dirs.push(item.parentReference.id);
      if (item.name === ctx.ownHoursFile) {
        list.push({ item, json: null, own: true });
        continue;
      }
      const json = (await docContent(t, item, ctx, folder.name).catch(() => undefined)) as Record<string, unknown> | null | undefined;
      // nicht lesbar: diesen Ordner diesmal auslassen (bekannter Stand bleibt)
      if (json === undefined) {
        ok = false;
        break;
      }
      if (json) read += 1;
      else same += 1;
      list.push({ item, json });
    }
    if (ok) byFolder[folder.id] = list;
    else failedIds.push(folder.id);
  }
  const failed = failedIds.length;
  // Protokoll: je Durchgang nur Anzahlen (Rückmeldung 26.11.: bei jeder Korrektur, für die das Protokoll nicht reicht …)
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (listed || failed) logInfo("abgleich", `${label}: ${listed} in ${Object.values(byFolder).filter((x) => x.length).length} Projektordnern, ${read} gelesen, ${same} unverändert${failed ? `, ${failed} Ordner nicht lesbar` : ""}`);
  return { byFolder, dirs, complete: !failed && statuses.every((x) => x === 200 || x === 404), failed: failedIds, throttled: statuses.some((x) => x === 0 || x === 429 || x >= 500) };
}

/** Was ein Durchgang für eine Liste von Projektordnern liest (voll: alle, gezielt: die geänderten) */
type FolderRead = Pick<ProjectsDrivePull, "metas" | "indexSeen"> & Required<Pick<ProjectsDrivePull, "mails" | "links" | "mailLinks" | "team" | "hours" | "notices">> & {
  /** Projektordner, von denen diesmal etwas fehlt (gedrosselt, gestört, Mail-Budget): der nächste Takt liest sie gezielt */
  incomplete: Set<string>;
  /** etwas davon gedrosselt bzw. gestört: Pause vor dem Nachlesen */
  throttled: boolean;
};

/** projekt.json, Mail-Liste, Termin-/Mail-Zuordnungen, Team, Stunden und Hinweise der gegebenen Ordner */
async function readProjectFolders(t: GraphTransport, driveId: string, folders: GDriveItem[], ctx: PullContext, now: number, progress?: FolderProgress, gelesen?: OrdnerGelesen): Promise<FolderRead> {
  // Fortschritt: je Ordner die projekt.json gesucht (in 20er-Paketen), dann die gefundenen gelesen
  progress?.(0, folders.length);
  const metaStatus: number[] = [];
  const metaItems = await batchGet<GDriveItem>(t, folders.map((f) => `/drives/${driveId}/items/${f.id}:/.bergwork/projekt.json?$select=${DRIVE_SELECT}`), undefined, undefined, metaStatus, (n) => progress?.(n, folders.length));
  // projekt.json eines Ordners gedrosselt/gestört: nicht „kein Projekt“ daraus machen – ganzen Bereich diesmal auslassen,
  // mit Pause (#327: sonst wiederholte der nächste Takt den Durchgang gleich wieder)
  const unsure = metaStatus.filter((x) => x === 0 || x === 429 || x >= 500).length;
  // i18n-ignore (Protokoll)
  if (unsure) throw new ThrottledRead(429, throttledFor(`/drives/${driveId}/items`), `projekt.json in ${unsure} Projektordnern nicht gelesen (gedrosselt/gestört)`, true);
  const metas: ProjectsDrivePull["metas"] = {};
  for (let i = 0; i < folders.length; i += 1) {
    const item = metaItems[i];
    if (!item) {
      gelesen?.(folders[i]!, metaStatus[i]!, null, i + 1, folders.length);
      continue;
    }
    progress?.(folders.length, folders.length);
    item.parentReference = { ...item.parentReference, driveId };
    const folder = folders[i]!;
    const json = await docContent(t, item, ctx, folder.name);
    metas[folder.id] = { item, json };
    gelesen?.(folder, metaStatus[i]!, json, i + 1, folders.length);
  }
  const incomplete = new Set<string>();
  let throttled = false;
  // Geteilte Projektmails: Index je Projektordner (ETag spart unveränderte), neue Nachrichten als .eml lesen
  const projectFolders = folders.filter((f) => metas[f.id]);
  // Terminzuordnungen im selben Batch wie die Mail-Indexe (keine zusätzlichen Anfragen-Runden je Abruf)
  const statuses: number[] = [];
  // dazu die Mail-Zuordnungen (gleiche Bauart, domain/mail-links.ts)
  const n = projectFolders.length;
  const both = await batchGet<GDriveItem>(t, [...projectFolders.map((f) => `/drives/${driveId}/items/${f.id}:/${MAIL_DIR}/index.json?$select=${DRIVE_SELECT}`), ...projectFolders.map((f) => `/drives/${driveId}/items/${f.id}:/.bergwork/${LINK_FILE}?$select=${DRIVE_SELECT}`), ...projectFolders.map((f) => `/drives/${driveId}/items/${f.id}:/.bergwork/${MAIL_LINK_FILE}?$select=${DRIVE_SELECT}`), ...projectFolders.map((f) => `/drives/${driveId}/items/${f.id}:/.bergwork/${TEAM_FILE}?$select=${DRIVE_SELECT}`)], undefined, undefined, statuses);
  for (let j = 0; j < statuses.length; j += 1) {
    const s = statuses[j]!;
    if (s === 200 || s === 404) continue;
    incomplete.add(projectFolders[j % n]!.id);
    if (s === 0 || s === 429 || s >= 500) throttled = true;
  }
  const mailItems = both.slice(0, n);
  const readLinks = async <T,>(offset: number): Promise<Record<string, { item: GDriveItem | null; json: T | null }>> => {
    const out: Record<string, { item: GDriveItem | null; json: T | null }> = {};
    for (let i = 0; i < n; i += 1) {
      const item = both[offset + i];
      const status = statuses[offset + i];
      const folder = projectFolders[i]!.id;
      if (status === 404) out[folder] = { item: null, json: null };
      if (!item) continue;
      item.parentReference = { ...item.parentReference, driveId };
      // Inhalt nur bei geändertem ETag; nicht lesbar: diesmal nichts (der bekannte Stand bleibt)
      const json = (await docContent(t, item, ctx, projectFolders[i]!.name).catch(() => undefined)) as T | null | undefined;
      if (json !== undefined) out[folder] = { item, json };
      else incomplete.add(folder);
    }
    return out;
  };
  const links = await readLinks<EventLinkDoc>(n);
  const mailLinks = await readLinks<MailLinkDoc>(2 * n);
  const team = await readLinks<TeamDoc>(3 * n);
  const hours = await readHours(t, driveId, projectFolders, ctx);
  // „Benachrichtigen“ (#174): Hinweis-Dateien der Kollegen, gleiche Bauart wie die Stunden
  const notices = await readPersonFiles(t, driveId, projectFolders, ctx, NOTICE_DIR, "Hinweis-Dateien"); // i18n-ignore (Protokoll)
  for (const r of [hours, notices]) {
    for (const id of r.failed) incomplete.add(id);
    if (r.throttled) throttled = true;
  }
  const mails: NonNullable<ProjectsDrivePull["mails"]> = {};
  let emlBudget = 60;
  const indexSeen: NonNullable<ProjectsDrivePull["indexSeen"]> = {};
  for (let i = 0; i < projectFolders.length; i += 1) {
    const item = mailItems[i];
    if (!item) continue;
    item.parentReference = { ...item.parentReference, driveId };
    const folder = projectFolders[i]!.id;
    // Rückmeldung 25.11.2026 (stellt die App zu viele Anfragen an OneDrive?): die Mail-Listen wurden bei jedem vollen
    // Durchgang ganz geladen (14–20 je Durchgang), weil ihr ETag nirgends stand – jetzt nur bei geändertem ETag
    const json = indexKnown(ctx, folder, item, now) ? null : ((await docContent(t, item, ctx, projectFolders[i]!.name)) as MailIndexDoc | null);
    const emls: Record<string, ParsedMime> = {};
    let whole = true;
    for (const e of json?.mails ?? []) {
      if (ctx.known.sharedMail?.(folder, e.file)) continue;
      if (emlBudget <= 0) {
        whole = false;
        continue;
      }
      emlBudget -= 1;
      // kodierung-ok: geteilte .eml nur zur Anzeige parsen; zurückgeschrieben wird die .eml nie aus diesem Text
      const res = await t.request<string>({ method: "GET", path: `/drives/${driveId}/items/${folder}:/${MAIL_DIR}/${encodeURIComponent(e.file)}:/content`, responseType: "text" });
      // MIME-Parser erst bei geteilten Mails nachladen (nicht im Startpfad, scripts/bundle-budget.mjs)
      if (res.status === 200 && typeof res.body === "string") emls[e.file] = (await import("./mime")).parseMime(res.body);
      else {
        whole = false;
        if (res.status === 0 || res.status === 429 || res.status >= 500) throttled = true;
      }
    }
    if (json && whole && item.eTag) indexSeen[item.id] = { etag: item.eTag, ...(json.mails?.[0]?.file ? { probe: json.mails[0].file } : {}) };
    // Mail-Budget erschöpft bzw. .eml nicht gelesen: der nächste Takt liest diesen Ordner gezielt weiter
    if (!whole) incomplete.add(folder);
    mails[folder] = { index: { item, json }, emls };
  }
  return { metas, mails, links, mailLinks, team, hours: hours.byFolder, notices: notices.byFolder, ...(Object.keys(indexSeen).length ? { indexSeen } : {}), incomplete, throttled };
}

/** Stand eines Projekt-Überordners fürs nächste Delta: alles, was dazu gehört, aus dem gelesenen Stand abgeleitet */
function driveMemo(pull: ProjectsDrivePull, deltaLink: string, at: number, pending: Set<string>, hold?: DriveMemo["hold"]): DriveMemo {
  const folders = new Map<string, string>([[pull.folderId, ""]]);
  for (const f of [...(pull.groups ?? []), ...pull.folders]) folders.set(f.id, `${f.name}|${f.parentReference?.id ?? ""}`);
  const files = new Set<string>();
  const owners = new Map<string, string>();
  const projectDirs = new Set(pull.folders.map((f) => f.id));
  const hourDirs = new Set<string>();
  const note = (folder: string, item: GDriveItem | null, kind: "doc" | "index" | "person") => {
    if (!item) return;
    files.add(item.id);
    owners.set(item.id, folder);
    const dir = item.parentReference?.id;
    if (!dir) return;
    owners.set(dir, folder);
    if (!folders.has(dir)) folders.set(dir, "");
    // .bergwork-Ordner des Projekts (darin kann ein Mail-, Stunden-, Hinweis-Ordner neu entstehen)
    if (kind === "doc") projectDirs.add(dir);
    // Ordner der Je-Person-Dateien (Stunden, Hinweise): eine neue Datei darin zählt
    if (kind === "person") hourDirs.add(dir);
  };
  for (const [folder, d] of Object.entries(pull.metas)) note(folder, d.item, "doc");
  for (const [folder, m] of Object.entries(pull.mails ?? {})) note(folder, m.index.item, "index");
  for (const r of [pull.links, pull.mailLinks, pull.team]) for (const [folder, d] of Object.entries(r ?? {})) note(folder, d.item, "doc");
  for (const r of [pull.hours, pull.notices]) for (const [folder, list] of Object.entries(r ?? {})) for (const f of list) note(folder, f.item, "person");
  // eigene Kopie: die Übernahme darf den gelieferten Stand verändern
  return { deltaLink, folders, containers: new Set([pull.folderId, ...(pull.groups ?? []).map((g) => g.id)]), projectDirs, files, owners, hourDirs, pull: structuredClone(pull), at, ...(pending.size ? { pending } : {}), ...(hold ? { hold } : {}) };
}

/** Pause nach gedrosseltem Teil-Lesen (#327): wie die Bereichspause, wachsend bei Wiederholung */
function driveHold(driveId: string, read: FolderRead, prev: DriveMemo | undefined, now: number): DriveMemo["hold"] {
  if (!read.throttled) return undefined;
  const fails = (prev?.hold?.fails ?? 0) + 1;
  return { until: now + drivePauseMs(throttledFor(`/drives/${driveId}/items`), fails), fails };
}

/** Graph-Anfragen eines Durchgangs zählen, Teile eines $batch einzeln (so zählt sie auch SharePoint), nicht gesendete nicht */
function countingTransport(t: GraphTransport): { t: GraphTransport; count: () => number } {
  let n = 0;
  const counted: GraphTransport = {
    ...t,
    request: async (req) => {
      const k = req.path === "/$batch" ? ((req.body as { requests?: unknown[] } | undefined)?.requests?.length ?? 1) : 1;
      n += k;
      const res = await t.request(req);
      if ((res as { notSent?: boolean }).notSent) n -= k;
      return res;
    },
  } as GraphTransport;
  return { t: counted, count: () => n };
}

/**
 * Projektordner eines Überordners lesen (#327, Rückmeldung 17.12.2026: volle Durchgänge mit ~600 Anfragen bis zu 22-mal je
 * Stunde, SharePoint drosselte das Konto). Mit gemerktem Stand liest das Delta des Laufwerks, was sich geändert hat:
 * nichts Projektbezogenes = der gemerkte Stand, geänderte Projektdateien = nur diese Projektordner. Voll nur ohne
 * gemerkten Stand, nach `DRIVE_FULL_MS`, bei neuen/umbenannten/gelöschten Ordnern auf Projektebene und wenn das Delta
 * nicht auswertbar ist. Protokoll je Durchgang: wie gelesen, Grund, Anfragen an Microsoft 365.
 */
async function pullProjectsDrive(t0: GraphTransport, loc: StorageLocation, ctx: PullContext, depth = ctx.projectDepth ?? 0, progress?: FolderProgress, snap?: GraphSnapshot, baseId?: string): Promise<ProjectsDrivePull> {
  const counter = countingTransport(t0);
  const how: DriveHow = { text: "" };
  try {
    const out = await readProjectsDrive(counter.t, loc, ctx, depth, progress, how, snap, baseId);
    if (how.mainAt) out.mainAt = how.mainAt;
    if (how.gone?.length) out.gone = how.gone;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("abgleich", `Projektordner: ${how.text}, ${counter.count()} Anfragen`);
    return out;
  } catch (error) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("abgleich", `Projektordner: ${how.text || "abgebrochen"}, ${counter.count()} Anfragen bis zum Fehler`);
    // gedrosselt (429/503): Bereichspause mit Retry-After, mindestens DRIVE_THROTTLE_PAUSE_MS (areaGuard)
    if (error instanceof GraphError && !(error instanceof ThrottledRead) && (error.status === 429 || error.status === 503) && error.code !== "unreadable") throw new ThrottledRead(error.status, throttledFor("/drives/"), error.message, true);
    throw error;
  }
}

/** Was ein Durchgang fürs Protokoll und die Übernahme mitbringt: wie gelesen, Ort des Überordners, gelöschte Elemente */
interface DriveHow {
  text: string;
  mainAt?: ProjectsDrivePull["mainAt"];
  gone?: string[];
}

/** Gedrosselt beim letzten Nachlesen: bis zum Ende der Pause nichts fragen, der gemerkte Stand gilt */
function heldDrive(memo: DriveMemo, ctx: PullContext, now: number, how: { text: string }): ProjectsDrivePull {
  const kept = reuseDrive(memo.pull, ctx);
  how.text = `Pause nach Drosselung noch ${Math.round((memo.hold!.until - now) / 1000)} s, letzter Stand`; // i18n-ignore (Protokoll)
  if (!kept.missing.size) return structuredClone(kept.pull);
  // i18n-ignore (Protokoll)
  throw new ThrottledRead(429, memo.hold!.until - now, "Projektordner pausiert (gedrosselt)");
}

async function readProjectsDrive(t: GraphTransport, loc: StorageLocation, ctx: PullContext, depth: number, progress: FolderProgress | undefined, how: DriveHow, snap?: GraphSnapshot, baseId?: string): Promise<ProjectsDrivePull> {
  const now = ctx.now?.() ?? Date.now();
  const held = (m: DriveMemo | undefined) => !!m?.hold && m.hold.until > now && now - m.at < DRIVE_FULL_MS;
  // fester Ort (IDs aus der Einrichtung): in der Pause nicht einmal den Ort prüfen
  const early = loc.driveId && loc.itemId ? ctx.memo?.drives.get(`${loc.driveId}:${loc.itemId}:${depth}`) : undefined;
  if (held(early)) return heldDrive(early!, ctx, now, how);
  const { driveId, itemId, webUrl, path: mainPath } = await resolveStorage(t, loc);
  if (mainPath !== undefined) how.mainAt = { path: mainPath, ...(webUrl ? { webUrl } : {}) };
  const key = `${driveId}:${itemId}:${depth}`;
  const memo = ctx.memo?.drives.get(key);
  let reason = memo ? "Frist abgelaufen" : "ohne gemerkten Stand"; // i18n-ignore (Protokoll)
  if (memo && now - memo.at < DRIVE_FULL_MS) {
    if (held(memo)) return heldDrive(memo, ctx, now, how);
    const daten = ctx.daten;
    const delta = await driveDelta(t, driveId, memo, !!daten);
    // Datenbibliothek (#344): ihr Delta meldet die Zustandsänderungen der Kollegen; neu gefunden → einmal voll
    const dd = "full" in delta || !daten ? undefined : memo.daten?.driveId === daten.driveId ? await datenDelta(t, daten, memo.daten.link, new Set(memo.pull.folders.map((f) => f.id))) : { full: "Datenbibliothek neu" }; // i18n-ignore (Protokoll)
    if ("full" in delta) reason = delta.full;
    else if (dd && "full" in dd) reason = dd.full;
    else {
      how.gone = delta.gone;
      const kept = reuseDrive(memo.pull, ctx);
      // Änderungen alter Fassungen in `.bergwork/`: in die Datenbibliothek nachziehen, dann diese Ordner nachlesen
      const pulled = daten && delta.legacy.length && daten.alte() ? await daten.nachziehen(t, driveId, delta.legacy).catch(() => [] as string[]) : [];
      if (dd && memo.daten) memo.daten.link = dd.link;
      const targets = new Set([...delta.targets, ...(dd?.targets ?? []), ...pulled.filter((id) => memo.pull.folders.some((f) => f.id === id)), ...(memo.pending ?? []), ...kept.missing]);
      if (!targets.size) {
        memo.deltaLink = delta.deltaLink;
        how.text = `Delta ${delta.items} Änderungen${dd ? `, Datenbibliothek ${dd.items}` : ""}, 0 Projektordner nachgelesen`; // i18n-ignore (Protokoll)
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `Projektordner unverändert (Delta), ${Object.keys(memo.pull.metas).length} Projekte aus dem letzten Durchgang`);
        return structuredClone(kept.pull);
      }
      const sub = memo.pull.folders.filter((f) => targets.has(f.id));
      // viele Projektordner auf einmal: der volle Durchgang kostet kaum mehr
      if (sub.length <= Math.max(TARGETED_MIN, Object.keys(memo.pull.metas).length / 2)) {
        const read = await readProjectFolders(t, driveId, sub, ctx, now);
        const merged = structuredClone(memo.pull);
        for (const f of sub) {
          delete merged.metas[f.id];
          for (const r of [merged.mails, merged.links, merged.mailLinks, merged.team, merged.hours, merged.notices]) if (r) delete r[f.id];
        }
        Object.assign(merged.metas, read.metas);
        merged.mails = { ...merged.mails, ...read.mails };
        merged.links = { ...merged.links, ...read.links };
        merged.mailLinks = { ...merged.mailLinks, ...read.mailLinks };
        merged.team = { ...merged.team, ...read.team };
        merged.hours = { ...merged.hours, ...read.hours };
        merged.notices = { ...merged.notices, ...read.notices };
        // ganz gelesene Listen im gemerkten Stand (#372): ein späterer ruhiger Abgleich merkt sie noch
        if (read.indexSeen) merged.indexSeen = { ...merged.indexSeen, ...read.indexSeen };
        if (ctx.memo) ctx.memo.drives.set(key, { ...driveMemo(merged, delta.deltaLink, memo.at, read.incomplete, driveHold(driveId, read, memo, now)), ...(memo.daten ? { daten: memo.daten } : {}) });
        how.text = `Delta ${delta.items} Änderungen${dd ? `, Datenbibliothek ${dd.items}` : ""}, ${sub.length} Projektordner nachgelesen${read.incomplete.size ? `, ${read.incomplete.size} unvollständig` : ""}`; // i18n-ignore (Protokoll)
        const out = reuseDrive(merged, ctx).pull;
        if (read.indexSeen) out.indexSeen = { ...out.indexSeen, ...read.indexSeen };
        return out;
      }
      reason = `${sub.length} Projektordner geändert, Delta ${delta.items} Änderungen`; // i18n-ignore (Protokoll)
    }
  }
  ctx.memo?.drives.delete(key);
  how.text = `voll (${reason})`; // i18n-ignore (Protokoll)
  // Stand vor dem Durchgang: was sich währenddessen ändert, meldet das nächste Delta
  const latest = ctx.memo ? await t.request<{ "@odata.deltaLink"?: string }>({ method: "GET", path: `/drives/${driveId}/root/delta?token=latest` }).then((r) => (r.status === 200 ? r.body?.["@odata.deltaLink"] : undefined)).catch(() => undefined) : undefined;
  // Datenbibliothek (#344): ihr Stand vor dem Durchgang
  const datenLatest = ctx.memo && ctx.daten ? await t.request<{ "@odata.deltaLink"?: string }>({ method: "GET", path: `/drives/${ctx.daten.driveId}/root/delta?token=latest` }).then((r) => (r.status === 200 ? r.body?.["@odata.deltaLink"] : undefined)).catch(() => undefined) : undefined;
  // Projekte N Ebenen tiefer: die Ebenen darüber sind Gruppen (domain/project-depth.ts)
  const groups: GDriveItem[] = [];
  // Ganzes OneDrive als Hauptablage: Systemordner (Dokumente, Bilder, Apps, Aufnahmen … – laut Microsoft, Facette
  // `specialFolder`) sind keine Projekte (Audit Projekte P2; die Ansicht rät zu einem Unterordner)
  const oneDriveRoot = loc.kind === "onedrive" && !loc.path;
  const unread = new Set<string>();
  let folders = (await childFolders(t, driveId, [itemId], oneDriveRoot, unread)).filter((f) => !(oneDriveRoot && f.specialFolder));
  // Hauptablage selbst nicht lesbar: Bereich eingeschränkt, nichts archivieren
  if (unread.has(itemId)) throw new GraphError(503, "unreadable", "Hauptablage nicht lesbar"); // i18n-ignore (Protokoll)
  for (let level = 0; level < Math.min(3, depth) && folders.length; level += 1) {
    groups.push(...folders);
    folders = await childFolders(t, driveId, folders.map((f) => f.id), false, unread);
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (unread.size) appLog("warn", "abgleich", `Hauptablage: ${unread.size} Gruppenordner nicht lesbar, ihre Projekte bleiben unverändert`);
  const gelesen = snap && ctx.vorschau?.leser(snap, loc, driveId, groups, baseId);
  const read = await readProjectFolders(t, driveId, folders, ctx, now, progress, gelesen);
  const out: ProjectsDrivePull = { driveId, folderId: itemId, webUrl, folders, ...(groups.length ? { groups } : {}), ...(unread.size ? { unread: [...unread] } : {}), metas: read.metas, mails: read.mails, links: read.links, mailLinks: read.mailLinks, team: read.team, hours: read.hours, notices: read.notices, ...(read.indexSeen ? { indexSeen: read.indexSeen } : {}) };
  if (read.incomplete.size) how.text += `, ${read.incomplete.size} Projektordner unvollständig`; // i18n-ignore (Protokoll)
  // fürs nächste Mal merken. Unvollständige Projektordner liest der nächste Takt gezielt nach (gedrosselt: nach einer
  // Pause); nicht lesbare Gruppenordner holt ein voller Durchgang nach AREA_PAUSE_MS nach – vorher (bis 0.1.75) gab es
  // dann keinen gemerkten Stand und jeder Takt las wieder alles
  if (ctx.memo && latest) ctx.memo.drives.set(key, { ...driveMemo(out, latest, unread.size ? now - DRIVE_FULL_MS + AREA_PAUSE_MS : now, read.incomplete, driveHold(driveId, read, memo, now)), ...(ctx.daten && datenLatest ? { daten: { driveId: ctx.daten.driveId, link: datenLatest } } : {}) });
  return out;
}

/**
 * Dateien einer Wurzel online (mobil/ohne Sync): Ordner breitenweise per $batch, höchstens `limit` Einträge.
 * Gedrosselte bzw. gestörte Teilanfragen (429/503/5xx, nicht beantwortet) machen den Stand unvollständig (#321): Er wird
 * nicht übernommen (`ThrottledRead`) – sonst gälte, was in den ausgelassenen Ordnern liegt, als gelöscht (`applyFiles`).
 */
async function pullFiles(t: GraphTransport, rootId: string, at: { driveId: string; itemId: string }, limit = 3000, bekannt?: Map<string, GDriveItem[]>, geliehen?: Set<string>): Promise<FilesPull & { complete: boolean }> {
  const { driveId, itemId } = at;
  const items: GDriveItem[] = [];
  const unreadable: string[] = [];
  let level = [itemId];
  while (level.length && items.length < limit) {
    // schon vollständig gelesene innere Ablage (Projektordner vor der Hauptablage, #318): ihren Teilbaum übernehmen
    // statt die Ordner ein zweites Mal aufzulisten
    if (bekannt?.size) {
      for (const id of level)
        for (const i of bekannt.get(id) ?? []) {
          items.push({ ...i, parentReference: i.parentReference ? { ...i.parentReference } : i.parentReference });
          geliehen?.add(i.id);
        }
      level = level.filter((id) => !bekannt.has(id));
      if (!level.length) break;
    }
    const statuses: number[] = [];
    const pages = await batchGet<{ value: GDriveItem[]; "@odata.nextLink"?: string }>(t, level.map((id) => `/drives/${driveId}/items/${id}/children?$top=999&$select=${DRIVE_SELECT}`), undefined, undefined, statuses);
    const unsure = statuses.filter((x) => x === 0 || x === 429 || x >= 500);
    if (unsure.length) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "abgleich", `Dateien: ${unsure.length} Teilanfragen gedrosselt, Stand nicht übernommen`);
      const status = unsure.includes(429) || unsure.includes(0) ? 429 : 503;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      throw new ThrottledRead(status, throttledFor(`/drives/${driveId}/items/${itemId}/children`), `${unsure.length} Ordner nicht gelesen (gedrosselt/gestört)`);
    }
    const next: string[] = [];
    for (let i = 0; i < pages.length; i += 1) {
      const page = pages[i];
      if (!page) {
        // 403/404 u. a.: vorübergehend möglich (Freigabe wird geändert, Conditional Access, Ordner zwischen Auflisten und
        // Lesen verschoben) – den Ordner merken, sein bisheriger Stand bleibt (#326)
        unreadable.push(level[i]!);
        continue;
      }
      let list = page.value;
      if (page["@odata.nextLink"]) list = list.concat(await getAll<GDriveItem>(t, page["@odata.nextLink"]));
      for (const item of list) {
        if (item.name.startsWith(".")) continue;
        item.parentReference = { ...item.parentReference, id: item.parentReference?.id ?? level[i] };
        items.push(item);
        if (item.folder) next.push(item.id);
      }
    }
    level = next;
  }
  if (unreadable.length) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "abgleich", `Dateien: ${unreadable.length} Unterordner nicht lesbar (403/404), Stand behalten`);
  }
  // mit nicht lesbaren Ordnern nicht vollständig: innere Ablagen lesen dann selbst, statt einen leeren Teilbaum zu erben
  return { rootId, driveId, rootItemId: itemId, items, ...(level.length ? { deferred: level } : {}), complete: !level.length && !unreadable.length, ...(unreadable.length ? { unreadable } : {}) };
}

/**
 * Online geführte Ablagen (Handy/Web) je Ort einmal lesen – dasselbe Ort-Register-Modell wie am Desktop
 * (src-tauri/src/places.rs), Identität hier `driveId/itemId`: Liegt eine Ablage in oder auf einer schon gelesenen
 * (Projektordner in der Unternehmensablage = Hauptablage), wird ihr Teilbaum aus dieser herausgeschnitten statt die
 * Ordner ein zweites Mal über Graph zu lesen. Äußere zuerst (kürzerer Pfad); unvollständig gelesene Orte (Grenze
 * 3000 Einträge) teilen nicht, dort liest die innere Ablage selbst.
 */
async function pullOnlineRoots(t: GraphTransport, roots: PullContext["onlineRoots"], guard: <T>(name: string, fn: () => Promise<T>) => Promise<T | undefined>, zuerst?: (r: PullContext["onlineRoots"][number]) => number, vorrang?: () => string | undefined): Promise<FilesPull[]> {
  const depth = (r: (typeof roots)[number]) => r.storage.path.split("/").filter(Boolean).length;
  const places: (FilesPull & { complete: boolean; ids: Set<string> })[] = [];
  const out: FilesPull[] = [];
  // `zuerst` (Nachlese): Rang vor der Tiefe; eine äußere Ablage danach übernimmt die schon gelesenen inneren
  const rang = zuerst ? new Map(roots.map((r) => [r.rootId, zuerst(r)] as const)) : null;
  const order = [...roots].sort((a, b) => (rang ? rang.get(a.rootId)! - rang.get(b.rootId)! : 0) || depth(a) - depth(b));
  // Die Navigation kann während der Nachlese wechseln. Nur die nächste, noch nicht begonnene
  // Ablage vorziehen. Bereits gelesene Teilbäume bleiben im selben Register.
  let vorgezogen: string | undefined;
  for (let i = 0; i < order.length; i++) {
    const id = vorrang?.();
    if (id && id !== vorgezogen) {
      vorgezogen = id;
      const at = order.findIndex((x, j) => j >= i && x.rootId === id);
      if (at > i) order.splice(i, 0, order.splice(at, 1)[0]!);
    }
    const r = order[i]!;
    const f = await guard(`files:${r.rootId}`, async (): Promise<FilesPull> => {
      const at = await resolveStorage(t, r.storage);
      const outer = places.find((p) => p.driveId === at.driveId && p.complete && (p.rootItemId === at.itemId || p.ids.has(at.itemId)));
      if (outer) return { rootId: r.rootId, driveId: at.driveId, rootItemId: at.itemId, items: subtree(outer.items, outer.rootItemId === at.itemId ? null : at.itemId) };
      const inner = rang ? new Map(places.filter((p) => p.driveId === at.driveId && p.complete).map((p) => [p.rootItemId, p.items] as const)) : undefined;
      const geliehen = new Set<string>();
      const pulled = await pullFiles(t, r.rootId, at, undefined, inner, geliehen);
      places.push({ ...pulled, ids: new Set(pulled.items.filter((i) => i.folder).map((i) => i.id)) });
      // Einträge der inneren Ablagen gehören weiter ihr (wie in der Reihenfolge nach Tiefe: die innere übernimmt zuletzt)
      return geliehen.size ? { ...pulled, items: pulled.items.filter((i) => !geliehen.has(i.id)) } : pulled;
    });
    if (f) out.push({ rootId: f.rootId, driveId: f.driveId, rootItemId: f.rootItemId, items: f.items, ...(f.deferred ? { deferred: f.deferred } : {}), ...(f.unreadable ? { unreadable: f.unreadable } : {}) });
  }
  return out;
}

/** Nachlese abgebrochen, weil ein neuer Durchgang beginnt (kein Fehler des Dienstes) */
class NachleseAbgebrochen extends Error {}

/** Gesamtfrist der Nachlese neuer Online-Ablagen; der Rest kommt im nächsten Takt (#318) */
export const NACHLESE_FRIST_MS = 2 * 60_000;

/**
 * Nur die Dateien neu entstandener Online-Ablagen (#318): Der Abgleich, der sie anlegt (erste Anmeldung, Neubeginn,
 * neues Projekt), kannte sie beim Start noch nicht. Gelesen werden allein ihre Ordner – keine Mails, Termine usw.
 * - über die Wache des Abgleichs (`areaGuard`: Pausen, Protokoll) und lesend gedrosselt (`readingTransport`)
 * - Drosselung (429/503) während der Nachlese: diese Ablage nicht übernehmen (Teilstand), die übrigen nicht mehr fragen
 * - Gesamtfrist `fristMs`; was dann offen ist, liest der nächste Takt
 * - Reihenfolge nach `ctx.zuerst` (graph/sync.ts: Projekte, in denen ich arbeite, zuerst); eine äußere Ablage danach
 *   listet die schon gelesenen inneren nicht noch einmal
 */
export async function pullNewOnlineRoots(t: GraphTransport, roots: PullContext["onlineRoots"], ctx: { memo?: PullMemo; now?: () => number; vorrang?: () => string | undefined; limited?: string[]; /** Rang je Ablage, kleiner zuerst (Projekte, in denen ich arbeite) */ zuerst?: (r: PullContext["onlineRoots"][number]) => number; /** eigener Fortschritt der Nachlese (Ablage beginnt), nicht der des Abgleichs */ melde?: (name: string) => void }, fristMs = NACHLESE_FRIST_MS, abgebrochen: () => boolean = () => false, fertig?: (pull: FilesPull) => void): Promise<{ pulls: FilesPull[]; offen: number; grund?: "gedrosselt" | "frist" | "abbruch" }> {
  // eigener Fortschritt (graph/sync.ts: Aktivität „nachlese“): ihr Ende friert die Wache des Abgleichs nicht ein
  const guard = areaGuard(ctx, ctx.limited ?? [], ctx.memo?.pauses ?? new Map<string, AreaPause>(), ctx.melde ?? (() => undefined));
  const reading = readingTransport(t);
  const probe = (r: PullContext["onlineRoots"][number]) => `/drives/${r.storage.driveId ?? "x"}/items/${r.storage.itemId ?? "x"}/children`;
  let gedrosselt = roots.some((r) => throttledFor(probe(r)) > 0);
  const wache: GraphTransport = {
    ...reading,
    request: async (req) => {
      // abgebrochen (neuer Durchgang): nichts mehr senden (eigener Fehler, keine Pause, kein 404)
      if (abgebrochen()) throw new NachleseAbgebrochen();
      const res = await reading.request(req);
      const teile = (res.body as { responses?: { status: number }[] } | null)?.responses;
      if (res.status === 429 || res.status === 503 || res.notSent || teile?.some((x) => x.status === 429 || x.status === 503)) gedrosselt = true;
      return res;
    },
  };
  const ende = Date.now() + fristMs;
  let offen = 0;
  let grund: "gedrosselt" | "frist" | "abbruch" | undefined;
  const pulls = await pullOnlineRoots(wache, roots, async (name, fn) => {
    // ein neuer Durchgang beginnt: nicht weiterfragen, der liest diese Ablagen selbst
    if (abgebrochen() || gedrosselt || Date.now() >= ende) {
      offen += 1;
      grund ??= abgebrochen() ? "abbruch" : gedrosselt ? "gedrosselt" : "frist";
      return undefined;
    }
    // derselbe Bereichsname wie im Abgleich (`files:<Ablage>`): dieselben Pausen
    // unterbrochen: diese Ablage lief beim Abbruch noch (fertig gelesene davor bleiben gültig)
    let unterbrochen = false;
    const out = await guard(name, () => deadline(fn().catch((e: unknown) => (e instanceof NachleseAbgebrochen ? ((unterbrochen = true), undefined as never) : Promise.reject(e))), Math.max(1, ende - Date.now()), name));
    // während dieser Ablage abgebrochen bzw. gedrosselt: Teilstand nicht übernehmen (fehlende Ordner sähen aus wie
    // gelöschte Dateien)
    if (unterbrochen) {
      offen += 1;
      grund ??= "abbruch";
      return undefined;
    }
    if (gedrosselt) {
      offen += 1;
      grund ??= "gedrosselt";
      return undefined;
    }
    if (out === undefined) {
      offen += 1;
      grund ??= Date.now() >= ende ? "frist" : undefined;
    } else fertig?.(out as unknown as FilesPull);
    return out;
  }, ctx.zuerst, ctx.vorrang);
  // Abbruch schreibt graph/sync.ts (erst dort steht fest, was übernommen ist)
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (offen && grund !== "abbruch") logInfo("abgleich", `Nachlese: ${offen} Ablagen im nächsten Takt${grund ? ` (${grund === "gedrosselt" ? "gedrosselt" : "Frist"})` : ""}`);
  return { pulls, offen, grund };
}

/** Einträge unter `rootId` (null = alle), als Kopien (jede Ablage bekommt eigene Objekte) */
function subtree(items: GDriveItem[], rootId: string | null): GDriveItem[] {
  if (rootId === null) return items.map((i) => ({ ...i }));
  const kids = new Map<string, GDriveItem[]>();
  for (const i of items) {
    const p = i.parentReference?.id ?? "";
    kids.set(p, [...(kids.get(p) ?? []), i]);
  }
  const out: GDriveItem[] = [];
  const queue = [rootId];
  while (queue.length) for (const i of kids.get(queue.shift()!) ?? []) (out.push({ ...i }), i.folder && queue.push(i.id));
  return out;
}

function parseProposals(body: unknown): { proposals?: Record<string, Omit<SetupProposal, "itemId">> } | null {
  try {
    return (typeof body === "string" ? JSON.parse(body) : body) as { proposals?: Record<string, Omit<SetupProposal, "itemId">> } | null;
  } catch {
    return null;
  }
}

/** Offene Vorschläge (graph/setup-join.ts schreibt sie); hier, damit der Abgleich das Beitreten nicht mitlädt */
export async function pullProposals(t: GraphTransport, st: StorageLocation): Promise<SetupProposal[] | undefined> {
  if (!st.driveId || !st.itemId) return undefined;
  // kodierung-ok: eigene JSON-Datei der App (Vorschläge, immer UTF-8)
  const res = await t.request<string>({ method: "GET", path: `/drives/${st.driveId}/items/${st.itemId}:/.bergwork/vorschlaege.json:/content`, responseType: "text" });
  if (res.status === 404) return [];
  if (res.status !== 200) return undefined;
  const doc = parseProposals(res.body);
  if (!doc?.proposals) return [];
  return Object.entries(doc.proposals).map(([itemId, p]) => ({ ...p, itemId }));
}
