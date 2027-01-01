// Abbildung Graph → Bergwork-Zustand. `applySnapshot(draft, snapshot)` arbeitet auf einem `mutate`-Entwurf:
// Einträge werden über `graph.id` (bzw. die Bergwork-ID in Outlook-Eigenschaften) gefunden und aktualisiert,
// Bergwork-eigene Felder (Verlauf, Kommentare, Erinnerungen …) bleiben erhalten. Lokal angelegte Einträge
// ohne `graph` (noch in der Warteschlange) werden nie entfernt.

import { beginnFesthalten } from "../domain/beginn";
import { occurrenceId } from "../domain/recurrence";
import { mailText } from "../domain/mail-text";
import { setMsPruefung } from "../domain/ms-pruefung";
import { applyOrganizationName } from "../domain/company-name";
import { storageAtHome } from "./setup-home";
import { libraryUrlChanged, mainPathChanged, rebaseStorages, samePath } from "../domain/hauptablage-ort";
import { dropMissingGone } from "../domain/files-missing";
import { applyAblagen } from "../domain/ablagen";
import { deriveCompanyStorage } from "../domain/company-storage";
import type {
  FreeBusyItem,
  ContactCard,
  AttendeeResponse,
  ExtraAttendee,
  Attachment,
  Bucket,
  DuplicatePlan,
  CalendarEvent,
  ChatChannel,
  ChatMessage,
  Contact,
  EventLinkCache,
  FileNode,
  GraphRef,
  ID,
  MailFolder,
  MailFolderKind,
  MailMessage,
  Mailbox,
  NotePage,
  OutlookPreset,
  NoteSection,
  Notebook,
  Person,
  Project,
  State,
  Task,
  TaskAttachment,
  WorkingHours,
  StorageLocation,
} from "../domain/types";
import { dayKey } from "../domain/dates";
import { mergeLinkDoc, resolveEventLinks, type EventLinkDoc } from "../domain/event-links";
import { applyTeamDoc, type TeamDoc } from "./docs";
import { asLinkDoc, teamProjectOf, type MailLinkDoc } from "../domain/mail-links";
import { splitExtras } from "../domain/attendees";
import { fromOutlookColor } from "../domain/calendar-colors";
import { initials, projectTitle } from "../domain/selectors";
import { nameFor } from "../domain/naming";
import { childStorage, defaultSetup, oneDriveStorage, setRootStorage, setStorageOf } from "../domain/workspace";
import { COMPANY_ROOT } from "../domain/files";
import { bucketKey } from "../domain/bucket-dups";
import { adoptMainFolder, dropAsleepElsewhere, existingChild, folderBack, folderIndex, folderVanished, looksUnreachable } from "../domain/folder-projects";
import { applyGroups, type DepthSplit } from "../domain/project-depth";
import { rawItems } from "../domain/draft";
import { ziehUm } from "../domain/kennung-umzug";
import { deletedByColleague, detachProjects, detachReleased, dropOwnDeleted, isReleased, itemKey, placeKey } from "../domain/release-project";
import { projectFolderId } from "../domain/mail";
import {
  SHOW_AS_FROM,
  REACTION_TO_EMOJI,
  addressOf,
  colorFromCategories,
  kontaktFelder,
  eventTimesFromGraph,
  expectedDays,
  fromGraphTime,
  priorityFromGraph,
  recurrenceFromGraph,
  originalDay,
  responseFromGraph,
  sameMail,
} from "./convert";
import { applyPersonalDoc, applySetupDoc, applyTimeDoc, personalToDoc, projectFromDoc, projectToDoc, setupToDoc, teamToDoc, timeToDoc, type PersonalDoc, type ProjectDoc, type SetupDoc, type TimeDoc } from "./docs";
import { checkDoc } from "../domain/doc-read";
import type { CalendarPull, GChatMessage, GEvent, ProjectsDrivePull, GMessage, GraphSnapshot, GTask, GTaskDetails, GWorkingHours, MailboxPull, NotebookPull, PlanPull, TodoPull } from "./pull";
import { createdByMe } from "./pull";
import { keepLocalLinks } from "../domain/app-links-aussen";
import { type Gelesen, enthaeltEigenen, neuerStand, zusammenfuehren } from "./entwurf";
import { PROP_EVENT_META, PROP_EXTRA_ATTENDEES, PROP_IN_REPLY_TO, PROP_ITEM, PROP_LOCAL_ID, PROP_PROJECT, PROP_REFERENCES, guidFrom, htmlToText, localId, oneNoteBase, oneNoteHtmlToBlocks, propOf } from "./util";
import { applyTimeCalendar } from "./timecal";
import { readChatContent, systemOf } from "./chat-content";
import { withImageExtension } from "../domain/file-ext";
import { channelByName } from "../domain/chat";
import type { ChannelPull } from "./teams";
import { m365ReadOf } from "./m365-heal";
import { teamsJoinUrl } from "../domain/mail-html";
import { mimeFor } from "../domain/files";
import { applyMailIndexes } from "./mailshare";
import { docAttachments, docOnlyMails, docOutdated, mergeAttachments, nameFromUrl, plannerRemote, tasksHome, type RemoteAttachment } from "./task-attachments";
import { DIRECTORY_ROLE_SET, rolesFromWids } from "./account";
import { assignDef, companyWorkflow, flagOf, guessStatus, normalizeDefault, statusForTodo } from "../domain/status";
import { plannerColleague, projectsFolder, t as tr } from "../i18n";
import { appLog, kurz, logInfo } from "../platform/applog";
import { applyProjectHours, type HoursPull } from "./hours-share";
import { applyNoticePulls, type NoticePull } from "./notice-share";
import { normScopeUrl } from "../domain/sync-scope";
import { newerDoc, type DocFile } from "../domain/doc-format";
import { mailAliases, mailPersonId, remapPersonIds } from "./person-ids";
import "../i18n/einrichtung";

/** Leerer Zustand für ein frisch angemeldetes Konto (echter Modus, keine Beispieldaten) */
export function emptyState(): State {
  const s: State = {
    version: 3,
    me: "",
    signedIn: true,
    company: { id: "co", name: "", domain: "", sharedMailboxId: "", teamName: "" },
    people: [],
    projects: [],
    buckets: [],
    tasks: [],
    fileRoots: [],
    files: [],
    mailboxes: [],
    mailFolders: [],
    mails: [],
    conversations: {},
    channels: [],
    chat: [],
    events: [],
    work: [],
    activities: [],
    timerMemory: null,
    contacts: [],
    notebooks: [],
    sections: [],
    pages: [],
    templates: [],
    sync: [],
    graph: { pending: 0 },
  };
  return s;
}

export interface ApplyResult {
  /** Anzahl neuer/geänderter/entfernter Einträge je Sammlung */
  changes: Record<string, number>;
  /** Konversationen mit neuen eingehenden Mails im Posteingang (für Projektregeln) */
  newInbox: ID[];
  /** geteilte Projektmails, deren Erledigt ein Kollege geändert hat (eigenes Original nachziehen) */
  sharedDone?: ID[];
  /** Bezeichnung von außen geändert (Ordner im Explorer umbenannt): bisherige Bezeichnung je Projekt */
  renamed?: { projectId: ID; from: string }[];
  /** eigene Rollen, die laut Microsoft 365 entfallen sind (Hinweis an die Person) */
  lostRoles?: Person["msRoles"];
  /** nicht mehr Mitglied des gemeinsamen Teams (Name, "" = unbekannt) */
  teamLeft?: string;
  /** von Hand ungültig geänderte Angaben in Bergwork-Dateien (bekannter Wert gilt; Hinweis über graph/doc-file.ts) */
  invalidDocs?: { file: string; name?: string; driveId?: string; itemId?: string; webUrl?: string; invalid: string[] }[];
  /** jemand hat die Einrichtung übernommen, die ich verwaltet habe (Name) */
  takenOverBy?: string;
  /**
   * projekt.json führt Aufgaben-Anhänge, die Planner/To Do nicht mehr haben (dort entfernt) bzw. unter anderer ID
   * (nachgetragener Altbestand): Projekt und gelesener Stand der Aufgaben (Basis zum Zusammenführen je Eintrag;
   * fehlt = in diesem Abgleich nicht gelesen, dann der eigene Stand vor dem Abgleich)
   */
  attachmentDocs?: { projectId: ID; tasks?: unknown }[];
  /** gesendete Mails, zu denen noch eigene Entwürfe mit derselben Bergwork-ID in Outlook liegen (#283, `mail.orphans`) */
  orphanDrafts?: ID[];
  /** Mailordner (Graph-ID), in denen Geändertes oder Gelöschtes wegen einer eigenen wartenden Änderung liegen blieb */
  heldMail?: { address: string; folder: string }[];
}

const teamRole = (r: string) => r === "team-owner" || r === "team-member";

/** Lokale ID einer Person aus ihrer Entra-Objekt-ID – auf allen Geräten gleich */
export const personId = (aadId: string) => localId("u", aadId);
const PERSON_PREFIX = personId("").slice(0, 2);

export interface ApplyOptions {
  /** lokale IDs mit noch nicht übertragenen Änderungen: bleiben unverändert (die Warteschlange gewinnt) */
  pending?: Set<ID>;
  /** persönliches Microsoft-Konto: Ablage im eigenen OneDrive, Aufgaben in To Do */
  personal?: boolean;
  /** Verzeichnisrollen des Kontos (`wids`); fehlt = unbekannt, eigene Admin-Rollen bleiben wie sie sind */
  directoryRoles?: string[];
  /**
   * Online geführte Ablagen dieses Geräts (#339): Knoten anderer Ablagen (lokal geführt) übernimmt das Lesen einer
   * Online-Ablage nie über ihre Graph-ID. Fehlt = wie bisher (jeder Knoten mit der ID)
   */
  onlineRoots?: Set<ID>;
}

let pending = new Set<ID>();
/** Anhänge, wie Planner/To Do sie in diesem Übernehmen lieferten (je Aufgabe; fehlt = nicht gelesen) */
const remoteAtts = new Map<ID, RemoteAttachment[]>();
/** Anhänge der Aufgaben aus projekt.json, die Planner/To Do mitbringen (nur angeheftete Mails und Älteres) */
const docAtts = new Map<ID, TaskAttachment[]>();
/** gelesener Stand `tasks` aus projekt.json je Projekt (Basis für das Bereinigen) */
const docTasks = new Map<ID, unknown>();
/** in diesem Übernehmen umgeschlüsselte Personen: Adress-ID → gemeinsame ID (`adoptAad`) */
const rekeyed = new Map<ID, ID>();
/** Eintrag darf von Microsoft 365 überschrieben/entfernt werden */
const free = (x: { id: ID } | undefined) => !x || !pending.has(x.id);

// ---------------------------------------------------------------- Von Hand geänderte Dateien (domain/doc-read.ts)

type DocItem = { id: string; webUrl?: string; parentReference?: { driveId?: string } } | null | undefined;

/**
 * Gelesene Bergwork-Datei je Feld prüfen: gültige Änderungen gelten je Eintrag, ein Feld mit falschem Typ bzw. ein
 * fehlendes Pflichtfeld behält den bekannten Wert (`known` = der eigene Stand in Dateiform), Hinweis mit den Feldern
 */
/** in diesem Übernehmen gefundene ungültige Angaben (graph/sync.ts meldet sie, graph/doc-file.ts `meldeUngueltig`) */
let invalidDocs: NonNullable<ApplyResult["invalidDocs"]> = [];

function checked<T>(file: string, json: unknown, known: unknown, item: DocItem, name?: string): T {
  const c = checkDoc(file, json as Record<string, unknown>, (known ?? null) as Record<string, unknown> | null);
  if (c.invalid.length) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "datei", `${file} ${item?.id ?? ""}: nicht übernommen (ungültig) ${c.invalid.join(", ")}`);
    invalidDocs.push({ file, name, driveId: item?.parentReference?.driveId, itemId: item?.id, webUrl: item?.webUrl, invalid: c.invalid });
  }
  return c.doc as T;
}

/**
 * Schonfrist für von hier Angelegtes, das noch kein Lesen bestätigt hat (`GraphRef.createdHere`): Planner und To Do
 * listen neue Aufgaben und Buckets verzögert. Im Büro dauerte ein Abgleich 35–230 s und sie folgten lückenlos – eine
 * eben angelegte Aufgabe fehlte in der nächsten Liste und galt als „in Planner gelöscht“ (Protokolle 23.11.2026).
 * Großzügig: mindestens zwei Abgleiche im großen Mandanten.
 */
export const UNCONFIRMED_GRACE_MS = 10 * 60_000;
/** Zeitpunkt des Lesens (`snap.at`), gegen den die Schonfrist zählt */
let pullAt = 0;
/** Fehlt nur, weil Microsoft 365 es noch nicht auflistet: hier angelegt, noch nie gelesen, innerhalb der Schonfrist */
const unconfirmed = (x: { graph?: GraphRef }) => {
  const at = x.graph?.createdHere ? Date.parse(x.graph.createdHere) : NaN;
  return Number.isFinite(at) && pullAt - at < UNCONFIRMED_GRACE_MS;
};
/** je Plan bzw. To-Do-Liste: als gelöscht markiert bzw. unbestätigt behalten (Protokoll am Ende des Übernehmens) */
const goneLog = new Map<string, { tasks: number; buckets: number; keptTasks: number; keptBuckets: number }>();
const noteGone = (where: string, k: "tasks" | "buckets" | "keptTasks" | "keptBuckets") => {
  const x = goneLog.get(where) ?? { tasks: 0, buckets: 0, keptTasks: 0, keptBuckets: 0 };
  x[k] += 1;
  goneLog.set(where, x);
};

// ---------------------------------------------------------------- Dateien neuerer App-Fassungen (domain/doc-format.ts)

/** Je Sitzung einmal je Datei melden (sonst käme der Hinweis nach „Verstanden“ mit jedem Abgleich wieder) */
const newerShown = new Set<string>();

/**
 * Gelesene Bergwork-Datei von einer neueren App-Fassung? Hinweis „… nutzt eine neuere Version – Aktualisieren“ (einmal
 * je Datei und Sitzung); `true` = Bauart unbekannt, Inhalt nicht übernehmen (der bekannte Stand bleibt).
 */
function checkNewer(s: State, doc: unknown, file: DocFile, label: string, key: string, by?: { user?: { displayName?: string; email?: string } }): boolean {
  const newer = newerDoc(doc, file);
  if (!newer) return false;
  const shownKey = `${key}:${newer.minApp ?? ""}:${(doc as { format?: unknown }).format}`;
  if (!newerShown.has(shownKey)) {
    newerShown.add(shownKey);
    const name = by?.user?.displayName || by?.user?.email || undefined;
    const list = s.graph?.notices ?? [];
    const before = list.find((n) => n.kind === "newer");
    const items = [...(before?.items ?? []).filter((x) => x !== label), label];
    s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, notices: [...list.filter((n) => n.kind !== "newer"), { id: `newer-${Date.now().toString(36)}`, kind: "newer", at: new Date().toISOString(), items, ...(name ?? before?.by ? { by: name ?? before?.by } : {}) }] };
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "abgleich", `${file} von neuerer App-Fassung (${newer.minApp ? `ab ${newer.minApp}` : "neuere Bauart"}) – ${newer.unreadable ? "nicht übernommen" : "nur gelesen"}`);
  }
  return !!newer.unreadable;
}

export function applySnapshot(s: State, snap: GraphSnapshot, options: ApplyOptions = {}): ApplyResult {
  pending = options.pending ?? new Set();
  remoteAtts.clear();
  docAtts.clear();
  docTasks.clear();
  rekeyed.clear();
  goneLog.clear();
  pullAt = Date.parse(snap.at) || Date.now();
  const conflicts = collectConflicts(s);
  const result: ApplyResult = { changes: {}, newInbox: [] };
  invalidDocs = [];
  const count = (key: string, n = 1) => (result.changes[key] = (result.changes[key] ?? 0) + n);
  const ownAddress = snap.me.mail ?? snap.me.userPrincipalName ?? "";

  // ------------------------------------------------------------ Ich, Unternehmen, Personen
  // f{ich.telefon}: Geschäftsnummer zuerst (wie in Outlook-Signaturen üblich), sonst Mobil
  const me = upsertPerson(s, { id: snap.me.id, name: snap.me.displayName, email: ownAddress, title: snap.me.jobTitle ?? "", phone: snap.me.businessPhones?.[0] || snap.me.mobilePhone || undefined });
  s.me = me.id;
  s.signedIn = true;
  const rolesBefore = [...(me.msRoles ?? [])];
  if (snap.organization) {
    // Platzhalter „Mein Unternehmen“ → Name aus Microsoft 365 (domain/company-name.ts)
    applyOrganizationName(s, snap.organization.displayName);
    s.company.domain ||= snap.organization.verifiedDomains?.find((d) => d.isDefault)?.name ?? ownAddress.split("@")[1] ?? "";
    // Firmenadresse (Microsoft 365 Admin Center › Organisationsprofil): Bundesland für Feiertage (domain/holidays.ts)
    const o = snap.organization;
    const address = { street: o.street || undefined, postalCode: o.postalCode || undefined, city: o.city || undefined, state: o.state || undefined, country: o.countryLetterCode || undefined };
    if (Object.values(address).some(Boolean)) s.company.address = address;
  }
  // Gastkonto (B2B): Anmeldename „…#EXT#@…“ – die Einrichtung lehnt das klar ab statt eine fremde Firma anzulegen
  const guest = /#ext#/i.test(snap.me.userPrincipalName ?? "");
  if (guest || s.graph?.guest) s.graph = { pending: s.graph?.pending ?? 0, ...(s.graph ?? {}), guest: guest || undefined };
  if (snap.joinedTeams) s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, joinedTeams: snap.joinedTeams.map((x) => ({ id: x.id, name: x.displayName, driveUrl: x.driveUrl, driveName: x.driveName, driveId: x.driveId, rootId: x.rootId })) };
  if (snap.team) {
    s.company.teamName = snap.team.displayName;
    const docs = { ...(s.graph?.docs ?? {}) };
    docs.team = { id: snap.team.id, webUrl: snap.team.webUrl, ...(snap.team.source ? { extra: { source: snap.team.source } } : {}) };
    s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, docs };
  }
  // Nicht mehr im Team (ausgetreten): Teamrolle weg – die Person bleibt für alte Aufgaben/Chats erhalten, gilt aber
  // nicht mehr als Mitglied und steht nicht mehr unter „Mitarbeiter“ (Audit Personen P3)
  if (snap.members?.length) {
    const current = new Set(snap.members.map((m) => m.userId).filter(Boolean));
    for (const p of s.people)
      if (p.graph?.id && !current.has(p.graph.id) && p.msRoles?.some((r) => r === "team-owner" || r === "team-member")) p.msRoles = p.msRoles.filter((r) => r !== "team-owner" && r !== "team-member");
  }
  for (const m of snap.members ?? []) {
    if (!m.userId) continue;
    const p = upsertPerson(s, { id: m.userId, name: m.displayName ?? m.email ?? "", email: m.email ?? "" });
    const roles: NonNullable<Person["msRoles"]> = (p.msRoles ?? []).filter((r) => r !== "team-owner" && r !== "team-member");
    roles.push(m.roles?.includes("owner") ? "team-owner" : "team-member");
    p.msRoles = roles;
  }
  // Teamrollen nicht lesbar (Admin-Freigabe fehlt): eigene Besitzer-Rolle aus den eigenen Gruppen (/me/ownedObjects)
  if (snap.team && snap.ownedGroups) {
    const roles = (me.msRoles ?? []).filter((r) => r !== "team-owner");
    me.msRoles = snap.ownedGroups.includes(snap.team.id) ? [...roles, "team-owner"] : roles;
  }
  // Teammitglieder vollständig gelesen: wer fehlt, ist nicht mehr im Team – Rolle zurücknehmen (Prüfung 20.11., Befund 7)
  if (snap.team && snap.members?.length) {
    const ids = new Set(snap.members.map((m) => m.userId).filter(Boolean));
    for (const p of s.people) if (p.msRoles?.some(teamRole) && !(p.graph?.id && ids.has(p.graph.id))) p.msRoles = p.msRoles.filter((r) => !teamRole(r));
    s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, teamRolesAt: snap.at };
  }
  // Mitarbeiterliste der Einrichtung (graph/setup-roster.ts): wer die Teammitglieder selbst nicht lesen kann (keine
  // IT-Freigabe, nicht im Team, gestört), nimmt die Liste des Verwalter-Geräts – in derselben Einrichtung sehen alle
  // dieselben Kollegen (Rückmeldung 23.11.). Nur zum Team der Einrichtung; die eigene Rolle bleibt Sache des eigenen Kontos
  if (snap.roster) {
    s.graph = { pending: s.graph?.pending ?? 0, ...s.graph };
    if (snap.roster.roster === null) delete s.graph.roster;
    else if (snap.roster.roster) s.graph.roster = { ...snap.roster.roster, etag: snap.roster.etag };
  }
  // Gelöschte Projekte (domain/project-delete.ts): Zwischenspeicher der Teamdatei für Hinweis und Abgleich
  if (snap.deletions) {
    s.graph = { pending: s.graph?.pending ?? 0, ...s.graph };
    if (snap.deletions.entries === null) delete s.graph.deletions;
    else if (snap.deletions.entries) s.graph.deletions = { etag: snap.deletions.etag, entries: snap.deletions.entries };
  }
  const roster = s.graph?.roster;
  const setupTeam = (snap.docs.setup?.json as SetupDoc | null | undefined)?.setup?.teamId ?? s.setup?.teamId;
  const fromRoster = !snap.members?.length && !options.personal && !!roster?.members.length && roster.source === "team" && roster.teamId === setupTeam;
  // Einrichtung ohne Team: die Kollegen des Verwalter-Geräts kennen (gleiche IDs; die Liste filtert `employees`)
  if (!options.personal && roster?.source === "colleagues" && !setupTeam)
    for (const m of roster.members) {
      if (m.aad) {
        if (m.aad !== snap.me.id) upsertPerson(s, { id: m.aad, name: m.name || m.email, email: m.email });
      } else if (m.email && !s.people.some((p) => sameMail(p.email, m.email))) s.people.push({ id: mailPersonId(m.email), name: m.name || m.email, initials: initials(m.name || m.email), email: m.email, title: "" });
    }
  if (fromRoster) {
    const ids = new Set(roster!.members.map((m) => m.aad));
    for (const m of roster!.members) {
      if (m.aad === snap.me.id) continue;
      const p = upsertPerson(s, { id: m.aad, name: m.name || m.email, email: m.email });
      p.msRoles = [...(p.msRoles ?? []).filter((r) => !teamRole(r)), m.role === "owner" ? "team-owner" : "team-member"];
    }
    for (const p of s.people) if (p.id !== me.id && p.msRoles?.some(teamRole) && !(p.graph?.id && ids.has(p.graph.id))) p.msRoles = p.msRoles.filter((r) => !teamRole(r));
    s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, teamRolesAt: roster!.at || snap.at };
  }
  // Gemeinsames Team nicht mehr unter den eigenen Teams (ausgetreten, entfernt, gelöscht): eigene Teamrolle zurücknehmen
  let teamLeft: string | undefined;
  if (snap.teamMissing) {
    if (me.msRoles?.some(teamRole)) teamLeft = snap.teamMissing.name ?? "";
    me.msRoles = (me.msRoles ?? []).filter((r) => !teamRole(r));
  }
  // Zweite Einrichtung (pull.ts `findRival`): gesucht → merken bzw. vergessen; nicht gesucht → bleibt
  if (snap.rivalSetup !== undefined) {
    s.graph = { pending: s.graph?.pending ?? 0, ...s.graph };
    if (snap.rivalSetup) s.graph.rivalSetup = snap.rivalSetup;
    else delete s.graph.rivalSetup;
  }
  // Vorschläge der Kollegen (nur Verwalter-Gerät)
  if (snap.proposals) s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, proposals: snap.proposals };
  // Verwalter-Konto geprüft (pull.ts): gelöscht merken, wieder da (bzw. anderer Verwalter) vergessen
  if (snap.stewardChecked) s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, stewardDeleted: snap.stewardDeleted };
  // Admin-Rollen aus dem ID-Token (`wids`, Befund 8) – nur wenn der Claim kommt; sonst bleibt, was da ist
  const directory = rolesFromWids(options.directoryRoles);
  if (directory) me.msRoles = [...(me.msRoles ?? []).filter((r) => !DIRECTORY_ROLE_SET.has(r)), ...directory];
  const lostRoles = rolesBefore.filter((r) => !(me.msRoles ?? []).includes(r) && !(teamLeft !== undefined && teamRole(r)));
  if (lostRoles.length) result.lostRoles = lostRoles;
  if (teamLeft !== undefined) result.teamLeft = teamLeft;
  // Ohne Teammitglieder (Admin-Freigabe TeamMember.Read.All fehlt oder noch kein gemeinsames Team) stünde unter
  // „Mitarbeiter“ nur man selbst: Kollegen mit Firmendomäne aus Teams-Chats, Terminen und Mails übernehmen
  if (!snap.members?.length && !fromRoster && !options.personal && snap.organization) {
    const added = addColleagues(s, snap, ownAddress);
    if (added) count("people", added);
  }

  // ------------------------------------------------------------ Mail
  for (const box of snap.mailboxes) applyMailbox(s, box, me.id, result, count);
  // Mail nicht gelesen (Bereich eingeschränkt/gestört, keine Lizenz): eigenes Postfach trotzdem anlegen (leer) – die
  // Oberfläche rechnet überall mit ihm; dieselbe ID wie beim späteren Lesen (applyMailbox sucht nach der Adresse)
  if (ownAddress && !s.mailboxes.some((m) => m.kind === "personal" && m.ownerId === me.id)) {
    const existing = s.mailboxes.find((m) => sameMail(m.address, ownAddress));
    if (existing) existing.ownerId = me.id;
    else s.mailboxes.push({ id: localId("mb", ownAddress.toLowerCase()), kind: "personal", name: snap.me.displayName || ownAddress, address: ownAddress, ownerId: me.id });
  }

  // ------------------------------------------------------------ Teams, Planner, OneNote (vor den Projekten, die darauf verweisen)
  if (snap.channels) applyChannels(s, snap, count);
  if (snap.chats) applyChats(s, snap, count);
  if (snap.notebooks) applyNotebooks(s, snap.notebooks, me.id, count);

  // ------------------------------------------------------------ Bergwork-Dateien und Projekte
  // Eigene Einrichtungs-Änderung wartet noch (z. B. „übernehmen“ während des Abrufs geklickt): nicht überschreiben und den
  // gemerkten Stand (ETag) behalten – das Schreiben führt dann mit der neuen Fassung zusammen (graph/exec.ts)
  const setupWaits = pending.has("setup");
  const stewardBefore = s.setup?.steward;
  const setupUnreadable = !!snap.docs.setup?.json && checkNewer(s, snap.docs.setup.json, "einrichtung.json", tr("stand.file.setup"), "setup", snap.docs.setup.item.lastModifiedBy); // i18n-ignore (Dateiname)
  if (snap.docs.setup?.json && !setupWaits && !setupUnreadable) {
    // i18n-ignore (Dateiname)
    applySetupDoc(s, checked<SetupDoc>("einrichtung.json", snap.docs.setup.json, setupToDoc(s), snap.docs.setup.item));
    count("setup");
  }
  const stewardAfter = s.setup?.steward;
  const mine = (x: { id: string; email: string } | undefined) => !!x && (x.id === me.id || (!!x.email && !!me.email && x.email.toLowerCase() === me.email.toLowerCase()));
  if (mine(stewardBefore) && stewardAfter && !mine(stewardAfter) && stewardAfter.via === "takeover") result.takenOverBy = stewardAfter.name || stewardAfter.email;
  if (snap.docs.setup && !setupWaits) {
    setDoc(s, "setup", snap.docs.setup.item);
    // wo sie gelesen wurde: schreibt jemand an einen neuen Ort (Hauptablage gewählt), gilt der gemerkte Stand nicht
    if (snap.setupAnchor) s.graph!.docs!.setup!.extra = { ...(s.graph!.docs!.setup!.extra ?? {}), anchor: snap.setupAnchor };
  }
  // Hauptablage = Fundort der Einrichtung (graph/setup-home.ts); eigene Änderung (Ablagewechsel) wartet → der eigene Ort
  if (snap.setupHome && s.setup && !setupWaits && !options.personal) {
    const cur = s.setup.projectsStorage;
    const next = storageAtHome(cur, snap.setupHome);
    if (next) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "hauptablage", `Ort aus dem Fundort der Einrichtung übernommen (${cur.itemId ? "verschoben/umbenannt" : "feste IDs nachgetragen"})`);
      mainMoved(s, cur, next);
      s.setup.projectsStorage = next;
    } else if (cur.kind !== "network" && cur.itemId && cur.itemId !== snap.setupHome.itemId) {
      // anderer Ordner als in der Datei (Kopie der Einrichtung?): nie still umziehen, aber im Protokoll sichtbar
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "hauptablage", `Einrichtung in einem anderen Ordner gefunden (${kurz(snap.setupHome.itemId)}) als dem gemerkten (${kurz(cur.itemId)}) – gemerkter Ort bleibt`);
    }
  }
  // Beitrittsmarken: nur vollständig gelesen übernehmen (nicht lesbar = letzter Stand bleibt)
  if (snap.joined) s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, joined: { ids: snap.joined.ids, at: snap.at } };
  s.setup ??= defaultSetup(s);
  // Persönliches Konto: keine SharePoint-Site → Projektordner im eigenen OneDrive unter „Projekte“
  if (options.personal && s.setup.projectsStorage.kind !== "onedrive") {
    const own = oneDriveStorage(s, me.id);
    s.setup.projectsStorage = { ...own, path: projectsFolder() };
  }
  // Projekt-Überordner: Firmen-Hauptablage und persönliche (domain/project-bases.ts) – dieselbe Logik
  if (snap.projectsDrive) {
    // Hauptablage bzw. Ordner darüber umbenannt/verschoben (#333): auch wenn die Einrichtung nicht darin liegt
    if (!setupWaits && !options.personal) followMain(s, s.setup!.projectsStorage, snap.projectsDrive, (next) => (s.setup!.projectsStorage = next));
    applyProjects(s, snap.projectsDrive, s.setup!.projectsStorage, undefined, count, (result.renamed ??= []));
    // Hauptablage gelesen: Nummernvorschläge kennen jetzt alle Ordner (domain/numbering.ts numbersKnown)
    s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, docs: { ...(s.graph?.docs ?? {}), storageRead: { id: snap.projectsDrive.folderId, etag: snap.at } } };
  }
  for (const d of snap.personalDrives ?? []) {
    const folder = s.personalSetup?.[s.me]?.projectFolders?.find((f) => f.id === d.baseId);
    if (folder) followMain(s, folder.storage, d, (next) => (folder.storage = next));
    if (folder) applyProjects(s, d, folder.storage, d.baseId, count, (result.renamed ??= []));
    if (d.sharedWith) s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, baseShares: { ...(s.graph?.baseShares ?? {}), [d.baseId]: d.sharedWith } };
  }
  // Microsoft 365 meldet Elemente als gelöscht (Delta der Projektordner): gemerkte lokale Einträge mit dieser ID kommen nicht wieder (#333)
  const gone = [snap.projectsDrive, ...(snap.personalDrives ?? [])].flatMap((d) => d?.gone ?? []);
  const dropped = gone.length ? dropMissingGone(s, gone) : 0;
  // i18n-ignore (Protokoll, ohne Namen)
  if (dropped) appLog("info", "ablage", `${dropped} gemerkte fehlende Einträge auch in Microsoft 365 gelöscht – entfernt`);
  linkProjects(s);
  applyStatusDocs(s, snap, "local");
  if (snap.plans) applyPlans(s, snap.plans, count, new Set(snap.plansListed ?? snap.plans.map((x) => x.plan.id)));
  applyPlannerRead(s, snap);
  if (snap.todo) for (const list of snap.todo) applyTodo(s, list, count);
  applyStatusDocs(s, snap, "planner");
  applyTaskExtras(s, snap);
  const outdated = applyRemoteAttachments(s, count);
  if (outdated.length) result.attachmentDocs = outdated.map((projectId) => ({ projectId, tasks: docTasks.get(projectId) }));
  // Geteilte Projektmails (.bergwork/mails/) der Projekte – nur geänderte Indexe (ETag)
  const projectOfFolder = new Map<string, Project>();
  for (const p of rawItems(s.projects)) {
    const folderId = p.graph?.extra?.folderId;
    if (folderId && !projectOfFolder.has(folderId)) projectOfFolder.set(folderId, p);
  }
  const mailPulls = Object.entries(snap.projectsDrive?.mails ?? {}).flatMap(([folderId, pull]) => {
    const project = pull.index.json && projectOfFolder.get(folderId);
    return project ? [{ projectId: project.id, doc: pull.index.json!, emls: pull.emls }] : [];
  });
  if (mailPulls.length) {
    result.sharedDone = applyMailIndexes(s, mailPulls, (m) => free(m));
    count("sharedMails", mailPulls.length);
  }
  // Projektordner in Outlook nachträglich zuordnen (Projekte sind jetzt bekannt)
  for (const box of snap.mailboxes) bindProjectFolders(s, box);

  // ------------------------------------------------------------ Kalender, Kontakte
  for (const cal of snap.calendars) applyCalendar(s, cal, ownAddress, count);
  applyCalendarAccess(s, snap, ownAddress);
  // Prüfstelle (domain/ms-pruefung.ts): Ergebnis der Kalender/Postfach-Abrufe mit Zeitpunkt und Microsoft-Code
  for (const [id, r] of Object.entries(snap.checks ?? {})) setMsPruefung(s, id, { ...r, at: snap.at });
  // Projektzuordnung der Termine fürs ganze Team (.bergwork/termine.json, domain/event-links.ts)
  applyEventLinks(s, snap);
  count("events", resolveEventLinks(s, (e) => free(e)));
  // Mail-Zuordnungen (.bergwork/mails.json): angewendet nach dem Abruf in graph/sync.ts (verschiebt im Postfach)
  applyEventLinks(s, snap, "mailLinks");
  applyTeamDocs(s, snap, options.pending);
  // Stunden der Kollegen je Projekt (.bergwork/zeiten/*.json, graph/hours-share.ts): nur lesen
  applyHours(s, snap, projectOfFolder);
  applyNotices(s, snap, projectOfFolder);
  const contactAliases = new Map<ID, ID>();
  for (const c of snap.contacts) applyContacts(s, c.mailbox, c.items, me.id, count, contactAliases);
  resolveContactRefs(s, contactAliases);
  placeProjectContacts(s);

  // ------------------------------------------------------------ Persönliche Dateien
  // eigene Änderung wartet noch: diesmal nicht übernehmen (sonst ginge sie verloren); das Schreiben führt je Feld
  // zusammen, der nächste Abgleich liest die zusammengeführte Fassung
  const personalWaits = !!options.pending?.has("personal");
  const personalUnreadable = !!snap.docs.personal?.json && checkNewer(s, snap.docs.personal.json, "einstellungen.json", tr("stand.file.personal"), "personal", snap.docs.personal.item.lastModifiedBy); // i18n-ignore (Dateiname)
  if (snap.docs.personal?.json && !personalWaits && !personalUnreadable) {
    // i18n-ignore (Dateiname)
    applyPersonalDoc(s, checked<PersonalDoc>("einstellungen.json", snap.docs.personal.json, personalToDoc(s), snap.docs.personal.item));
    // „Nicht mehr als Projekt führen“ von einem anderen eigenen Gerät: gleich hier lösen (nur lokal)
    if (detachReleased(s)) count("projects");
  }
  if (snap.docs.personal && !personalWaits) setDoc(s, "personal", snap.docs.personal.item);
  // Beginn mit berg:work einmal festhalten (Mails davor gelten auf Wunsch als erledigt; wandert nicht mit, wenn die
  // Einrichtung erneut abgeschlossen wird) – nur wenn der persönliche Stand gelesen werden konnte (sonst würde ein
  // früherer Beginn von einem anderen Gerät überschrieben)
  // Nur wer wirklich mit berg:work begonnen hat (Einrichtung abgeschlossen bzw. erster Start durchlaufen): eine still
  // angelegte Einrichtung (Downloads, Einzusortieren … vor dem ersten Start) ist kein Beginn – sonst gälten alle
  // älteren Mails plötzlich als erledigt
  // (domain/beginn.ts, auch beim Beginn der Einrichtung)
  const personalRead = !snap.limited?.some((x) => x.includes("personal"));
  if (personalRead) beginnFesthalten(s, snap.at);
  if (snap.docs.time?.json && !checkNewer(s, snap.docs.time.json, "zeiten.json", tr("stand.file.time"), "time", snap.docs.time.item.lastModifiedBy)) {
    const { held } = applyTimeDoc(s, checked<TimeDoc>("zeiten.json", snap.docs.time.json, timeToDoc(s), snap.docs.time.item), (id) => !pending.has(id), pending.has("time"));
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (held) appLog("info", "abgleich", `zeiten.json: ${held} Segmente nur in der Datei, eigenes Schreiben wartet – nicht zurückgeholt`);
  }
  if (snap.docs.time) setDoc(s, "time", snap.docs.time.item);
  // Zeitkalender nach zeiten.json: Outlook-Änderungen an Segmenten gewinnen über den Dateistand
  if (snap.timeCalendar) count("timeSegments", applyTimeCalendar(s, snap.timeCalendar, pending));

  // ------------------------------------------------------------ Dateien online (mobil/ohne Sync)
  for (const f of snap.files ?? []) applyFiles(s, f, count, snap.at, options.onlineRoots);
  deriveCompanyStorage(s);

  // Persönliche OneDrive-Wurzel
  if (!s.fileRoots.some((r) => r.kind === "personal" && r.ownerId === me.id)) {
    const id = `root:personal:${me.id}`;
    s.fileRoots.push({ id, kind: "personal", ownerId: me.id, label: me.name });
    setRootStorage(s, id, oneDriveStorage(s, me.id));
  }

  // Unternehmensablage (Firmenordner außerhalb der Projekte): gab es bisher nur in den Beispieldaten – im echten
  // Betrieb fehlte „Unternehmen › Dateien“ ganz (Audit Projekte P2). Ordner wählt jede Person je Gerät (Dateien-Ansicht).
  if (!options.personal && !s.fileRoots.some((r) => r.kind === "company")) s.fileRoots.push({ id: COMPANY_ROOT, kind: "company", label: s.company.name || tr("common.company") });

  // Unternehmensablage und weitere Projektordner fürs Team (`.bergwork/ablagen.json`, domain/ablagen.ts): eigene
  // Änderung wartet → nicht zurückholen; nicht lesbar → letzter Stand bleibt
  if (snap.ablagen && !snap.ablagen.broken && !options.personal) {
    const read = snap.ablagen.doc !== undefined ? { etag: snap.ablagen.etag, doc: snap.ablagen.doc } : s.graph?.ablagen;
    // höhere Bauart: nicht übernehmen (und nicht merken – der Übergang in graph/sync.ts schriebe sonst dagegen)
    const unreadable = !!read?.doc && !!newerDoc(read.doc, "ablagen.json")?.unreadable;
    if (read && !unreadable) s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, ablagen: read };
    if (read?.doc && !unreadable && !pending.has("ablagen") && applyAblagen(s, read.doc)) {
      deriveCompanyStorage(s);
      count("files");
    }
  }

  // Personen umgeschlüsselt: alle Verweise mitnehmen; Projektdateien anderer Geräte mit Adress-IDs auflösen
  if (rekeyed.size) {
    remapPersonIds(s, rekeyed);
    count("people", rekeyed.size);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "abgleich", `${rekeyed.size} Personen auf ihre gemeinsame ID umgestellt (Entra-ID jetzt bekannt)`);
  }
  remapPersonIds(s, mailAliases(s), ["projects", "tasks"]);
  repairInheritedIds(s);
  restoreConflicts(s, conflicts);
  // je Plan/Liste: was dieser Abgleich als in Microsoft 365 gelöscht markiert bzw. als noch nicht gelistet behalten hat
  for (const [where, x] of goneLog)
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog(x.tasks || x.buckets ? "warn" : "info", "abgleich", `${where}: ${x.tasks} Aufgaben, ${x.buckets} Buckets als gelöscht markiert; ${x.keptTasks} Aufgaben, ${x.keptBuckets} Buckets angelegt, aber noch nicht gelistet (behalten)`);
  s.graph = { ...(s.graph ?? { pending: 0 }), lastSync: snap.at, error: undefined, ...(personalRead && !s.graph?.personalFirstRead ? { personalFirstRead: snap.at } : {}) };
  if (invalidDocs.length) result.invalidDocs = invalidDocs;
  return result;
}

type WithGraph = { id: ID; graph?: GraphRef };
const GRAPH_COLLECTIONS = ["projects", "buckets", "tasks", "mailFolders", "mails", "events", "contacts", "channels", "chat", "notebooks", "sections", "pages", "files"] as const;

/** Konfliktmarken bleiben stehen, bis eine spätere Änderung des Eintrags übertragen wurde */
function collectConflicts(s: State): Map<string, NonNullable<GraphRef["conflict"]>> {
  const out = new Map<string, NonNullable<GraphRef["conflict"]>>();
  for (const key of GRAPH_COLLECTIONS) for (const x of s[key] as WithGraph[]) if (x.graph?.conflict) out.set(`${key}:${x.id}`, x.graph.conflict);
  return out;
}

function restoreConflicts(s: State, conflicts: Map<string, NonNullable<GraphRef["conflict"]>>) {
  if (!conflicts.size) return;
  for (const key of GRAPH_COLLECTIONS)
    for (const x of s[key] as WithGraph[]) {
      const c = conflicts.get(`${key}:${x.id}`);
      if (c && x.graph) x.graph.conflict = c;
    }
}

function setDoc(s: State, key: string, item: { id: string; eTag?: string; webUrl?: string; parentReference?: { driveId?: string } }) {
  s.graph = s.graph ?? { pending: 0 };
  s.graph.docs = { ...(s.graph.docs ?? {}), [key]: { id: item.id, etag: item.eTag, webUrl: item.webUrl, extra: item.parentReference?.driveId ? { driveId: item.parentReference.driveId } : undefined } };
}

// ---------------------------------------------------------------- Personen

function upsertPerson(s: State, p: { id: string; name: string; email: string; title?: string; phone?: string }): Person {
  let person = s.people.find((x) => x.graph?.id === p.id) ?? s.people.find((x) => !x.graph && sameMail(x.email, p.email));
  if (!person) {
    person = { id: personId(p.id), name: p.name, initials: initials(p.name), email: p.email, title: p.title ?? "" };
    s.people.push(person);
  }
  adoptAad(s, person, p.id);
  person.name = p.name || person.name;
  person.initials = initials(person.name);
  person.email = p.email || person.email;
  if (p.title) person.title = p.title;
  if (p.phone) person.phone = p.phone;
  return person;
}

/**
 * Entra-ID einer Person bekannt: gemeinsame ID `personId(…)` statt der Adress-ID (graph/person-ids.ts). Die Verweise
 * im Zustand ziehen am Ende des Übernehmens mit (`rekeyed`).
 */
function adoptAad(s: State, person: Person, aadId: string) {
  person.graph = { id: aadId };
  const id = personId(aadId);
  if (person.id === id || s.people.some((x) => x.id === id)) return;
  rekeyed.set(person.id, id);
  if (s.me === person.id) s.me = id;
  person.id = id;
}

const NOT_A_PERSON = /^(no-?reply|do-?not-?reply|donotreply|postmaster|mailer-daemon|microsoft|msonlineservicesteam|sharepoint|teams)@/i;

/**
 * Kollegen ohne zusätzliche Berechtigung: Adressen mit einer Domäne der Firma (`/organization` → verifiedDomains,
 * sonst die eigene) aus Teams-Chats (mit Entra-ID), Terminteilnehmern und Mail-Absendern/-Empfängern. Firmenpostfach,
 * Räume und Systemadressen nicht. Kommen später die Teammitglieder, werden die Einträge über die Adresse zusammengeführt.
 */
function addColleagues(s: State, snap: GraphSnapshot, ownAddress: string): number {
  const domains = new Set<string>([...(snap.organization?.verifiedDomains ?? []).map((d) => d.name.toLowerCase()), (ownAddress.split("@")[1] ?? "").toLowerCase(), (s.company.domain ?? "").toLowerCase()].filter(Boolean));
  if (!domains.size) return 0;
  const shared = s.mailboxes.filter((m) => m.kind === "shared").map((m) => m.address);
  const seen = new Map<string, { name: string; aadId?: string }>();
  const consider = (address?: string | null, name?: string | null, aadId?: string | null) => {
    const email = address?.trim().toLowerCase();
    if (!email || !email.includes("@") || NOT_A_PERSON.test(email) || sameMail(email, ownAddress) || shared.some((x) => sameMail(x, email))) return;
    if (!domains.has(email.split("@")[1]!)) return;
    const prev = seen.get(email);
    seen.set(email, { name: prev?.name && prev.name !== email ? prev.name : name?.trim() || prev?.name || email, aadId: prev?.aadId ?? aadId ?? undefined });
  };
  for (const c of snap.chats ?? []) for (const m of c.members ?? []) consider(m.email, m.displayName, m.userId);
  for (const cal of snap.calendars ?? [])
    for (const e of [...cal.instances, ...cal.masters]) {
      consider(e.organizer?.emailAddress.address, e.organizer?.emailAddress.name);
      for (const a of e.attendees ?? []) if (a.type !== "resource") consider(a.emailAddress.address, a.emailAddress.name);
    }
  for (const box of snap.mailboxes)
    for (const d of Object.values(box.messages))
      for (const m of d.items) for (const x of [m.from, ...(m.toRecipients ?? []), ...(m.ccRecipients ?? [])]) consider(x?.emailAddress.address, x?.emailAddress.name);
  let added = 0;
  for (const [email, c] of seen) {
    const known = s.people.find((p) => sameMail(p.email, email) || (c.aadId && p.graph?.id === c.aadId));
    if (known) {
      if (c.aadId && !known.graph) adoptAad(s, known, c.aadId);
      if (!known.email) known.email = email;
      if ((!known.name || known.name === known.email || !known.email) && c.name !== email) {
        known.name = c.name;
        known.initials = initials(c.name);
      }
      continue;
    }
    s.people.push({ id: c.aadId ? personId(c.aadId) : localId("u", `mail:${email}`), name: c.name, initials: initials(c.name), email, title: "", ...(c.aadId ? { graph: { id: c.aadId } } : {}) });
    added++;
  }
  return added;
}

/** Person zu einer Entra-ID oder E-Mail; Unbekannte (z. B. ausgeschieden) bekommen trotzdem eine stabile ID */
function personOf(s: State, aadId?: string | null, email?: string | null): ID | undefined {
  if (aadId) return s.people.find((p) => p.graph?.id === aadId)?.id ?? personId(aadId);
  if (email) return s.people.find((p) => sameMail(p.email, email))?.id;
  return undefined;
}

// ---------------------------------------------------------------- Mail

const WELL_KNOWN: Record<string, MailFolderKind> = { inbox: "inbox", sentitems: "sent", drafts: "drafts", archive: "archive", deleteditems: "trash" };
const PROJECTS_FOLDER = /^(projekte|projects)$/i;

function applyMailbox(s: State, box: MailboxPull, meId: ID, result: ApplyResult, count: (k: string, n?: number) => void) {
  let mailbox: Mailbox | undefined = s.mailboxes.find((m) => sameMail(m.address, box.address));
  if (!mailbox) {
    mailbox = { id: localId("mb", box.address.toLowerCase()), kind: box.kind, name: box.displayName, address: box.address, ownerId: box.kind === "personal" ? meId : undefined };
    s.mailboxes.push(mailbox);
  }
  mailbox.graph = { id: box.userId ?? box.address };
  if (box.categories) mailbox.categories = box.categories.map((c) => ({ displayName: c.displayName, color: (/^preset\d+$/.test(c.color) ? c.color : "none") as OutlookPreset }));
  if (box.workingHours) {
    const wh = workingHoursFromGraph(box.workingHours);
    if (wh) mailbox.workingHours = wh;
    else delete mailbox.workingHours;
  }
  if (box.kind === "shared") s.company.sharedMailboxId = mailbox.id;
  const mb = mailbox.id;

  // Ordner
  const ids = new Set(box.folders.map((f) => f.id));
  const projectsFolder = box.folders.find((f) => !f.wellKnown && PROJECTS_FOLDER.test(f.displayName) && !ids.has(f.parentFolderId ?? ""));
  const localFolder = new Map<string, ID>();
  // Von Hand zugeordnete Ordner (Projektdatei bzw. am Ordner gemerkt) sind Projektordner, egal wo sie in Outlook liegen
  const boundIds = new Set(s.projects.map((p) => p.graph?.extra?.[`outlook:${box.address.toLowerCase()}`]).filter((x): x is string => !!x));
  for (const f of box.folders) {
    if (f.wellKnown && !WELL_KNOWN[f.wellKnown]) continue;
    // Derselbe Outlook-Ordner zweimal im Zustand (vorhandener Ordner gleichen Namens per 409 übernommen, während der
    // Abgleich ihn schon als ungebundenen Ordner kannte): den gebundenen behalten, Mails und Verweise umhängen –
    // sonst lagen Mails im ungebundenen und Zuordnen/Umziehen verschob sie nicht mehr (Team-Geltung 0.1.20)
    const twins = s.mailFolders.filter((x) => x.mailboxId === mb && x.graph?.id === f.id);
    let folder: MailFolder | undefined = twins.find((x) => x.projectId || x.id.includes(":p:")) ?? twins[0];
    if (folder && twins.length > 1) for (const twin of twins) if (twin !== folder) dropTwinFolder(s, twin, folder);
    const bound = boundIds.has(f.id) || !!folder?.projectId;
    const kind: MailFolderKind = f.wellKnown ? WELL_KNOWN[f.wellKnown]! : f === projectsFolder ? "projects" : f.parentFolderId === projectsFolder?.id || bound ? "project" : "custom";
    // Zuordnung gelöst: die Projekt-ID in der Ordner-ID (`<postfach>:p:<projekt>`) wieder durch die eigene ersetzen,
    // sonst landeten Mails „ins alte Projekt verschieben“ in diesem Ordner
    if (folder && !bound && folder.id.includes(":p:")) renameFolder(s, folder, kind === "project" ? `${mb}:pf-${localId("x", f.id).slice(2)}` : `${mb}:${localId("f", f.id)}`);
    if (!folder) {
      const id = kind === "project" ? `${mb}:pf-${localId("x", f.id).slice(2)}` : kind === "custom" ? `${mb}:${localId("f", f.id)}` : `${mb}:${kind}`;
      folder = s.mailFolders.find((x) => x.id === id && !x.graph);
      if (!folder) {
        folder = { id, mailboxId: mb, parentId: null, name: f.displayName, kind };
        s.mailFolders.push(folder);
      }
    }
    folder.graph = { id: f.id };
    folder.name = f.displayName;
    folder.kind = kind;
    localFolder.set(f.id, folder.id);
  }
  for (const f of box.folders) {
    const local = s.mailFolders.find((x) => x.id === localFolder.get(f.id));
    if (local) local.parentId = (f.parentFolderId && localFolder.get(f.parentFolderId)) || null;
  }
  // Ordner, die es in Outlook nicht mehr gibt
  const before = s.mailFolders.length;
  s.mailFolders = s.mailFolders.filter((f) => f.mailboxId !== mb || !f.graph || ids.has(f.graph.id));
  if (s.mailFolders.length !== before) count("mailFolders", before - s.mailFolders.length);

  // Nachrichten: erst alle neuen/geänderten (auch aus anderen Ordnern hierher verschobene), dann Entferntes
  const byGraph = new Map(s.mails.filter((m) => m.mailboxId === mb && m.graph).map((m) => [m.graph!.id, m]));
  const byLocal = new Map(s.mails.map((m) => [m.id, m]));
  const seenIn = new Map<ID, Set<string>>();
  const held = (folder: string) => {
    if (!result.heldMail?.some((h) => h.address === box.address && h.folder === folder)) (result.heldMail ??= []).push({ address: box.address, folder });
  };
  for (const [graphFolder, res] of Object.entries(box.messages)) {
    const folderId = localFolder.get(graphFolder);
    if (!folderId) continue;
    const seen = new Set<string>();
    seenIn.set(folderId, seen);
    const readIds = new Set(res.items.map((x) => x.id));
    for (const g of res.items) {
      seen.add(g.id);
      let existing = byGraph.get(g.id) ?? byLocal.get(propOf(g, PROP_LOCAL_ID) ?? draftOwnId(g) ?? "") ?? (res.full ? sameItemOtherId(s, mb, localFolder.get(g.parentFolderId) ?? folderId, g, byGraph, readIds) : undefined);
      if (existing?.alteEntwuerfe?.some((a) => a.graph.id === g.id && a.graph.entwurf)) continue;
      if (alterEntwurf(existing, mb, g)) existing = undefined;
      if (!free(existing)) {
        held(graphFolder);
        continue;
      }
      // Eigener verwaister Entwurf (#283): Entwurf mit der Bergwork-ID einer Mail, die schon gesendet ist und eine andere
      // Graph-ID hat (ein früherer Versuch verlor die ID). Er macht die Mail nicht wieder zum Entwurf; aufräumen
      // (`mail.orphans`) prüft genauer, ob er gelöscht werden darf
      if (g.isDraft === true && existing && !existing.isDraft && existing.mailboxId === mb && existing.graph && existing.graph.id !== g.id) {
        if (!(result.orphanDrafts ??= []).includes(existing.id)) result.orphanDrafts.push(existing.id);
        continue;
      }
      const local = localFolder.get(g.parentFolderId) ?? folderId;
      const mail = mailFrom(g, existing, mb, box.address, local, sendHint(s, mailbox, local));
      if (!existing) {
        s.mails.push(mail);
        byGraph.set(g.id, mail);
        count("mails");
        if (mail.direction === "in" && local === `${mb}:inbox`) result.newInbox.push(mail.conversationId);
      } else if (JSON.stringify(existing) !== JSON.stringify(mail)) {
        // Neue Mail aus berg:work (lokale Konversation `conv-…`, z. B. im Projekt verfasst): Outlook vergibt beim Senden
        // seine Konversations-ID. Die Projektzuordnung zieht mit – sonst fehlte die gesendete Mail im Projekt unter
        // „Gesendet“ (Rückmeldung 24.11.2026)
        ziehUm(s, existing, mail.conversationId);
        Object.assign(existing, mail);
        byGraph.set(g.id, existing);
        count("mails");
      }
    }
  }
  for (const [graphFolder, res] of Object.entries(box.messages)) {
    const folderId = localFolder.get(graphFolder);
    if (!folderId) continue;
    const seen = seenIn.get(folderId)!;
    const gone = new Set(res.removed);
    s.mails = s.mails.filter((m) => {
      if (m.mailboxId !== mb || !m.graph || m.folderId !== folderId) return true;
      if (!free(m)) {
        if (gone.has(m.graph.id)) held(graphFolder);
        return true;
      }
      if (gone.has(m.graph.id)) return (count("mails"), false);
      if (res.full && !seen.has(m.graph.id) && m.date >= box.windowStart) return (count("mails"), false);
      return true;
    });
  }
}

/**
 * Dieselbe Nachricht unter anderer Graph-ID im selben Ordner (Übergang auf unveränderliche IDs, 30.11.2026: der Puls
 * holte bis 0.1.62 per `$batch` veränderliche IDs, der Abgleich unveränderliche – dieselbe Mail lag doppelt im
 * Bestand). Nur beim vollen Lesen eines Ordners und nur bei genau einem Treffer: gleiche Message-ID, gleiche Richtung,
 * gleicher Ordner, kein Entwurf, keine geteilte Kopie, und seine alte ID kommt im selben Lesen nicht mehr vor. Der Treffer
 * übernimmt die neue ID. Im Puls (Delta) nie – dort lässt sich nicht belegen, dass die alte ID weg ist.
 */
export function sameItemOtherId(s: State, mb: ID, folderId: ID, g: GMessage, byGraph: Map<string, MailMessage>, readIds: Set<string>): MailMessage | undefined {
  if (!g.internetMessageId || g.isDraft) return undefined;
  const box = s.mailboxes.find((b) => b.id === mb);
  const sentFolder = (s.mailFolders.find((f) => f.id === folderId)?.kind ?? folderId.split(":").pop()) === "sent";
  const dir = sentFolder || (!!box?.address && sameMail(g.from?.emailAddress?.address ?? "", box.address)) ? "out" : "in";
  // nur bei vollem Lesen des Ordners: ist die alte ID darin nicht mehr dabei, ist es dieselbe Nachricht (echte zweite
  // Kopie mit eigener ID bliebe dabei und würde nie zusammengelegt – Wache 17:09)
  const hits = s.mails.filter((m) => m.mailboxId === mb && m.folderId === folderId && !m.isDraft && !m.shared && m.graph && m.graph.id !== g.id && !readIds.has(m.graph.id) && m.internetMessageId === g.internetMessageId && m.direction === dir && byGraph.get(m.graph.id) === m);
  if (hits.length !== 1) return undefined;
  const hit = hits[0]!;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "abgleich", `Mail ${kurz(hit.id)} unter neuer ID wiedererkannt (unveränderliche ID), kein zweiter Eintrag`);
  byGraph.delete(hit.graph!.id);
  return hit;
}

// ---------------------------------------------------------------- Puls (#210): gezielt übernehmen

export interface PulseApplied {
  /** übernommen bzw. neu */
  applied: number;
  /** eigene wartende Änderung: unverändert */
  kept: number;
  /** im Delta als gelöscht gemeldet (`@removed`) und entfernt */
  removed: number;
  /** Lokale IDs der übernommenen bzw. entfernten Einträge */
  ids: ID[];
}

/**
 * Termine aus dem Delta des eigenen Kalenders (Puls, graph/sync.ts): nur Einzeltermine anlegen/aktualisieren, nur mit
 * `@removed` gemeldete entfernen – nichts Ungelesenes gilt als weg. Eigene wartende Änderungen gewinnen (`pending`),
 * Serien entscheidet der volle Abgleich. Dieselbe Abbildung wie `applyCalendar` (`eventFrom`).
 */
export function applyEventChanges(s: State, read: { items: GEvent[]; removed: string[] }, ownAddress: string, options: Pick<ApplyOptions, "pending"> = {}): PulseApplied {
  pending = options.pending ?? new Set();
  const out: PulseApplied = { applied: 0, kept: 0, removed: 0, ids: [] };
  const byLocal = new Map(s.events.map((e) => [e.id, e]));
  const gone = new Set(read.removed);
  for (const g of read.items) {
    if (g.isCancelled) {
      gone.add(g.id);
      continue;
    }
    const existing = s.events.find((e) => e.graph?.id === g.id) ?? byLocal.get(propOf(g, PROP_LOCAL_ID) ?? "");
    if (!free(existing)) {
      out.kept += 1;
      continue;
    }
    const ev = eventFrom(s, g, existing, s.me, ownAddress);
    delete ev.readOnly;
    if (!existing) {
      s.events.push(ev);
      out.applied += 1;
      out.ids.push(ev.id);
    } else if (JSON.stringify(existing) !== JSON.stringify(ev)) {
      for (const k of Object.keys(existing) as (keyof CalendarEvent)[]) if (!(k in ev)) delete existing[k];
      Object.assign(existing, ev);
      out.applied += 1;
      out.ids.push(existing.id);
    }
  }
  if (gone.size) {
    s.events = s.events.filter((e) => {
      if (e.ownerId !== s.me || !e.graph || !gone.has(e.graph.id)) return true;
      if (!free(e)) return (out.kept += 1), true;
      out.removed += 1;
      out.ids.push(e.id);
      return false;
    });
  }
  if (out.applied) resolveEventLinks(s, (e) => free(e));
  return out;
}

/**
 * Mails aus dem Delta eines Ordners des eigenen Postfachs (Puls: Posteingang, Gesendete Elemente): neue/geänderte wie
 * `applyMailbox` (`mailFrom`, Anhang-Metadaten, Gesendet-Erkennung), entfernt nur mit `@removed` und nur aus diesem
 * Ordner. Eigene wartende Änderungen gewinnen. `newInbox`: Konversationen neuer eingehender Mails im Posteingang.
 */
export function applyMailChanges(s: State, read: { address: string; folderGraphId: string; items: GMessage[]; removed: string[] }, options: Pick<ApplyOptions, "pending"> = {}): PulseApplied & { newInbox: ID[] } {
  pending = options.pending ?? new Set();
  const out = { applied: 0, kept: 0, removed: 0, ids: [] as ID[], newInbox: [] as ID[] };
  const mailbox = s.mailboxes.find((m) => m.kind === "personal" && sameMail(m.address, read.address));
  if (!mailbox) return out;
  const mb = mailbox.id;
  const localOf = (graphFolder: string | undefined) => (graphFolder ? s.mailFolders.find((f) => f.mailboxId === mb && f.graph?.id === graphFolder)?.id : undefined);
  const folderId = localOf(read.folderGraphId);
  if (!folderId) return out;
  const byGraph = new Map(s.mails.filter((m) => m.mailboxId === mb && m.graph).map((m) => [m.graph!.id, m]));
  const byLocal = new Map(s.mails.map((m) => [m.id, m]));
  for (const g of read.items) {
    let existing = byGraph.get(g.id) ?? byLocal.get(propOf(g, PROP_LOCAL_ID) ?? "");
    if (existing?.alteEntwuerfe?.some((a) => a.graph.id === g.id && a.graph.entwurf)) continue;
    if (alterEntwurf(existing, mb, g)) existing = undefined;
    if (!free(existing)) {
      out.kept += 1;
      continue;
    }
    const local = localOf(g.parentFolderId) ?? folderId;
    const mail = mailFrom(g, existing, mb, mailbox.address, local, sendHint(s, mailbox, local));
    if (!existing) {
      s.mails.push(mail);
      byGraph.set(g.id, mail);
      out.applied += 1;
      out.ids.push(mail.id);
      if (mail.direction === "in" && local === `${mb}:inbox`) out.newInbox.push(mail.conversationId);
    } else if (JSON.stringify(existing) !== JSON.stringify(mail)) {
      ziehUm(s, existing, mail.conversationId);
      Object.assign(existing, mail);
      out.applied += 1;
      out.ids.push(existing.id);
    }
  }
  if (read.removed.length) {
    const gone = new Set(read.removed);
    s.mails = s.mails.filter((m) => {
      if (m.mailboxId !== mb || !m.graph || m.folderId !== folderId || !gone.has(m.graph.id)) return true;
      if (!free(m)) return (out.kept += 1), true;
      out.removed += 1;
      out.ids.push(m.id);
      return false;
    });
  }
  return out;
}

/**
 * Ältere Mails eines Ordners übernehmen (außerhalb des Abgleichsfensters nachgeladen, Mail #7): nur neue anlegen,
 * Projektzuordnung des Ordners an die Konversationen. Der Abgleich entfernt Mails vor dem Fenster nicht.
 */
export function addOlderMails(s: State, mailboxId: ID, folderId: ID, items: GMessage[]): number {
  const box = s.mailboxes.find((m) => m.id === mailboxId);
  const folder = s.mailFolders.find((f) => f.id === folderId);
  if (!box || !folder) return 0;
  const known = new Set(s.mails.map((m) => m.graph?.id).filter(Boolean));
  let added = 0;
  for (const g of items) {
    if (known.has(g.id)) continue;
    const mail = mailFrom(g, undefined, mailboxId, box.address, folderId, sendHint(s, box, folderId));
    s.mails.push(mail);
    added += 1;
    if (folder.projectId && !mail.isDraft && !s.conversations[mail.conversationId]) s.conversations[mail.conversationId] = folder.projectId;
  }
  return added;
}

/**
 * Ältere Mails auf Abruf aus mehreren Ordnern (#409, graph/older.ts): je Mail der Ordner, in dem sie in Outlook liegt.
 * Die Zuordnung zeigt, was schon gilt (Projektordner in Outlook, Projektdaten des Teams), und nur hier: `aufAbruf` hält
 * den Abgleich davon ab, dafür etwas zu verschieben, zu teilen oder einzutragen. Liefert die lokalen IDs der neuen.
 */
export function addOnDemandMails(s: State, mailboxId: ID, items: GMessage[]): ID[] {
  const box = s.mailboxes.find((m) => m.id === mailboxId);
  if (!box) return [];
  const folders = new Map(s.mailFolders.filter((f) => f.mailboxId === mailboxId && f.graph).map((f) => [f.graph!.id, f]));
  const known = new Set(s.mails.flatMap((m) => (m.graph ? [m.graph.id, m.id] : [m.id])));
  const out: ID[] = [];
  for (const g of items) {
    const folder = folders.get(g.parentFolderId);
    // in berg:work gesendet, Outlook-ID noch nicht nachgetragen: dieselbe Mail
    if (!folder || known.has(g.id) || known.has(propOf(g, PROP_LOCAL_ID) ?? "")) continue;
    const mail = mailFrom(g, undefined, mailboxId, box.address, folder.id, sendHint(s, box, folder.id));
    if (known.has(mail.id)) continue;
    // Entwürfe teilt und verschiebt der Abgleich ohnehin nicht; später gesendet sind sie eine neue Mail
    if (!mail.isDraft) mail.aufAbruf = true;
    const conv = mail.conversationId;
    if (!mail.isDraft && !s.conversations[conv]) {
      if (folder.projectId) s.conversations[conv] = folder.projectId;
      else {
        const team = teamProjectOf(s, [mail.internetMessageId, ...(mail.references ?? [])], box.kind === "personal");
        if (team) {
          s.conversations[conv] = team.projectId;
          (s.mailLinkApplied ??= {})[conv] = team.projectId;
          mail.linkedBy = team.by;
        }
      }
    }
    s.mails.push(mail);
    known.add(g.id);
    out.push(mail.id);
  }
  return out;
}

/**
 * Bisheriger Entwurf einer Mail, deren Absender gewechselt wurde (gleiche Bergwork-ID): Er holt sie nicht zurück und macht eine
 * gesendete nicht wieder zum Entwurf. Vor dem Aufräumen (`entwurf`) bleibt er unsichtbar, danach steht er für sich
 */
const alterEntwurf = (existing: MailMessage | undefined, mb: ID, g: GMessage) =>
  !!existing && (!!existing.alteEntwuerfe?.some((a) => a.graph.id === g.id) || (existing.mailboxId !== mb && g.isDraft === true));

/**
 * Eigener MIME-Entwurf (Antwort auf eine geteilte Projektmail), dessen Bergwork-ID noch nicht nachgetragen ist (Antwort
 * auf das Anlegen verloren, #221): Die Message-ID trägt sie (graph/exec.ts `draftMessageId`)
 */
function draftOwnId(g: GMessage): string | undefined {
  if (g.isDraft !== true) return undefined;
  return /^<bw-([A-Za-z0-9._-]+)@[^>]+>$/.exec(g.internetMessageId ?? "")?.[1];
}

/**
 * Einzeln gelesene Nachricht übernehmen (Nachholen der Automationen, features/automations/catchup.ts): bekannte Mail
 * über die Outlook-ID oder – in berg:work gesendet, vom Abgleich noch nicht zugeordnet – über die Bergwork-ID; kennt sie
 * noch keine Anhänge, werden sie nachgetragen. Sonst neu in `folderId` (wie `addOlderMails`). Liefert die lokale ID.
 */
export function adoptFetchedMail(s: State, mailboxId: ID, folderId: ID | undefined, g: GMessage): ID | null {
  const own = propOf(g, PROP_LOCAL_ID);
  const known = s.mails.find((m) => m.mailboxId === mailboxId && m.graph?.id === g.id) ?? (own ? s.mails.find((m) => m.id === own && m.mailboxId === mailboxId && !m.shared) : undefined);
  if (!known) {
    if (!folderId) return null;
    addOlderMails(s, mailboxId, folderId, [g]);
    return s.mails.find((m) => m.graph?.id === g.id)?.id ?? null;
  }
  const box = s.mailboxes.find((b) => b.id === mailboxId);
  if (box && !known.attachments.length && g.attachments?.length) known.attachments = mailFrom({ id: known.graph?.id ?? g.id, attachments: g.attachments } as GMessage, known, mailboxId, box.address, known.folderId).attachments;
  return known.id;
}

/** Vorgänger aus den Antwort-Headern (References, dann In-Reply-To), älteste zuerst; ohne = undefined */
export function referencesOf(g: Pick<GMessage, "singleValueExtendedProperties" | "internetMessageId">): string[] | undefined {
  const ids = `${propOf(g, PROP_REFERENCES) ?? ""} ${propOf(g, PROP_IN_REPLY_TO) ?? ""}`.match(/<[^<>\s]+>/g) ?? [];
  const out = [...new Set(ids)].filter((x) => x !== g.internetMessageId);
  return out.length ? out : undefined;
}

const itemOf = (v: string | undefined): MailMessage["item"] => (v === "own" || v === "merged" ? v : undefined);

/**
 * Gesendet oder empfangen? (Rückmeldung 24.11.2026: Martin zog eine gesendete Mail ins Projekt – Anhang landete im Eingang,
 * im Projekt fehlte sie unter „Gesendet“.) Bisher entschied nur „Absender = Adresse dieses Postfachs“. Schreibt man in
 * Outlook „als info@“ aus dem eigenen Postfach, liegt die Mail in den eigenen „Gesendeten Elementen“ mit Absender
 * info@ – sie galt als eingehend. Jetzt ist ausgehend auch:
 * - was in „Gesendete Elemente“ liegt (Ordner des Postfachs),
 * - was einmal als gesendet erkannt war (in einen Projektordner verschoben, bleibt gesendet),
 * - im persönlichen Postfach außerhalb des Posteingangs: Absender ist ein gemeinsames Postfach (info@) und ich bin nicht
 *   unter den Empfängern (von 0.1.23 und älter schon in einen Projektordner verschobene gesendete Mails). Eine Weiterleitung eines Kollegen aus info@ an mich
 *   bleibt eingehend (ich stehe in An/CC; graph/company-sender.contract.test.ts).
 */
interface SendHint {
  /** Mail liegt im Ordner „Gesendete Elemente“ */
  sent: boolean;
  /** gemeinsame Postfächer, aus denen ich sende (nur im persönlichen Postfach gesetzt) */
  sendAs: string[];
}

function sendHint(s: State, box: Pick<Mailbox, "kind" | "id">, folderId: ID): SendHint {
  const kind = s.mailFolders.find((f) => f.id === folderId)?.kind ?? folderId.split(":").pop();
  // im Posteingang nie per Absender raten (Rundmail von info@ an einen Verteiler, in dem ich stehe, bleibt eingehend)
  const guess = box.kind === "personal" && kind !== "inbox";
  return { sent: kind === "sent", sendAs: guess ? s.mailboxes.filter((b) => b.kind === "shared" && b.address).map((b) => b.address) : [] };
}

function sentByMe(g: GMessage, existing: MailMessage | undefined, from: string, address: string, hint: SendHint): boolean {
  if (hint.sent || existing?.direction === "out") return true;
  if (!hint.sendAs.some((a) => sameMail(a, from))) return false;
  const to = [...(g.toRecipients ?? []), ...(g.ccRecipients ?? []), ...(g.bccRecipients ?? [])].map((r) => addressOf(r).email);
  return !to.some((a) => sameMail(a, address));
}

/**
 * Mail aus Graph, zusammengeführt mit der bekannten: was Graph nicht mitliefert (Teilantwort im Delta), bleibt wie
 * bekannt – nie leer überschrieben (Rückmeldung 23.11.2026: neueste Mail „(ohne Betreff)“, ohne Absender). Fehlende Felder
 * einer neuen Mail lädt pull.ts `fillPartialMessages` vorher nach.
 */
function mailFrom(g: GMessage, existing: MailMessage | undefined, mailboxId: ID, address: string, folderId: ID, hint: SendHint = { sent: false, sendAs: [] }): MailMessage {
  const from = g.from ? addressOf(g.from) : existing?.from ?? addressOf(undefined);
  const out = g.isDraft !== undefined || g.from ? !!g.isDraft || sameMail(from.email, address) || sentByMe(g, existing, from.email, address, hint) : existing ? existing.direction === "out" : sameMail(from.email, address);
  const flag = g.flag?.flagStatus;
  const atts: Attachment[] = (g.attachments ?? existing?.attachments.map((a) => ({ id: a.graph?.id ?? a.id, name: a.name, contentType: a.mime, size: a.size, isInline: !!a.inline })) ?? []).map((a) => {
    const prev = existing?.attachments.find((x) => x.graph?.id === a.id || x.name === a.name || x.name === `${a.name}.eml`);
    // „Als Anlage weitergeleitet“: eingebettete Mail (itemAttachment) ohne Dateityp und Endung – `$value` liefert sie als
    // MIME, also als .eml öffnen/speichern (Rückmeldung 25.11.: in Outlook da, in berg:work nicht zu öffnen)
    const item = (a as { "@odata.type"?: string })["@odata.type"] === "#microsoft.graph.itemAttachment";
    const name = item && !/\.(eml|msg)$/i.test(a.name) ? `${a.name || "Mail"}.eml` : a.name;
    const mime = item ? "message/rfc822" : a.contentType ?? "application/octet-stream";
    // Inline heißt nur bei Bildern „steckt im Text“ (Logo, eingefügter Screenshot). Manche Programme (iPhone u. a.)
    // markieren auch PDFs als inline – Outlook zeigt sie als Anhang, berg:work blendete sie aus (Rückmeldung 25.11.)
    const inline = !!a.isInline && /^image\//i.test(mime);
    const contentId = (a as { contentId?: string | null }).contentId ?? prev?.contentId;
    return { id: prev?.id ?? localId("att", a.id), name, mime, size: a.size, content: prev?.content, ...(inline ? { inline: true } : {}), ...(inline && contentId ? { contentId } : {}), graph: { id: a.id } };
  });
  // Text ohne „[cid:…]“ (eingebettete Bilder kommen mit der HTML-Fassung, domain/mail-text.ts)
  const body = g.body ? mailText(g.body.contentType === "html" ? htmlToText(g.body.content) : g.body.content) : existing?.body ?? "";
  const mail: MailMessage = {
    ...(existing ?? {}),
    id: existing?.id ?? localId("m", g.id),
    mailboxId,
    folderId,
    conversationId: g.conversationId ?? existing?.conversationId,
    direction: out ? "out" : "in",
    from,
    replyTo: g.replyTo?.map(addressOf) ?? existing?.replyTo,
    to: g.toRecipients ? g.toRecipients.map(addressOf) : existing?.to ?? [],
    cc: g.ccRecipients ? g.ccRecipients.map(addressOf) : existing?.cc ?? [],
    bcc: g.bccRecipients?.length ? g.bccRecipients.map(addressOf) : existing?.bcc,
    subject: g.subject ?? existing?.subject ?? "",
    body: body.replace(/\r\n/g, "\n").trim(),
    date: (out ? g.sentDateTime ?? g.receivedDateTime : g.receivedDateTime) ?? existing?.date ?? new Date().toISOString(),
    read: g.isRead ?? existing?.read ?? false,
    done: flag ? flag === "complete" : existing?.done ?? false,
    flagged: flag ? flag === "flagged" : existing?.flagged ?? false,
    flagDue: flag ? (flag === "flagged" && g.flag?.dueDateTime ? dayKey(fromGraphTime(g.flag.dueDateTime)) : undefined) : existing?.flagDue,
    categories: g.categories ? (g.categories.length ? g.categories : undefined) : existing?.categories,
    attachments: atts,
    isDraft: g.isDraft !== undefined ? g.isDraft || undefined : existing?.isDraft,
    internetMessageId: g.internetMessageId ?? existing?.internetMessageId,
    // Zählregel Schritt 5 (Wahl je Nachricht); ohne gelesene Eigenschaften (Delta ohne $expand) bleibt die bekannte Wahl
    item: g.singleValueExtendedProperties ? itemOf(propOf(g, PROP_ITEM)) : existing?.item,
    references: g.singleValueExtendedProperties ? referencesOf(g) : existing?.references,
    graph: { id: g.id, etag: g.changeKey ?? existing?.graph?.etag, webUrl: g.webLink ?? existing?.graph?.webUrl },
  };
  return mail.isDraft && g.body ? entwurfGelesen(mail, existing, g) : mail;
}

/**
 * Entwurf aus dem Abgleich: Eigenes bleibt, wie die App es hat (auch die formatierte Fassung), Fremdes kommt dazu. Haben beide
 * denselben Teil geändert, bleibt der eigene Stand samt dem alten Vergleich – entschieden wird beim Speichern bzw. Senden
 */
function entwurfGelesen(mail: MailMessage, existing: MailMessage | undefined, g: GMessage): MailMessage {
  const alt = existing?.isDraft && existing.graph?.id === g.id ? existing.graph.entwurf : undefined;
  // eingebettete Bilder zählt Outlook nicht als Anhang: ohne Liste und ohne Büroklammer sind nur die übrigen weg
  const anhaenge = g.attachments ?? (g.hasAttachments === false ? (alt?.anhaenge.filter((a) => a.inline).map((a) => ({ ...a, isInline: true })) ?? (existing ? undefined : [])) : undefined);
  const f: Gelesen = { id: g.id, fassung: g.changeKey, betreff: g.subject ?? "", an: (g.toRecipients ?? []).map(addressOf), cc: (g.ccRecipients ?? []).map(addressOf), bcc: (g.bccRecipients ?? []).map(addressOf), text: g.body!.contentType === "html" ? htmlToText(g.body!.content) : g.body!.content, ...(anhaenge ? { anhaenge } : {}) };
  if (!existing || !alt) {
    // von vor diesem Vergleich: formatierte Fassung nur behalten, solange Outlook denselben Text hat
    if (existing?.html !== undefined && existing.graph?.etag !== g.changeKey && !enthaeltEigenen(f, existing)) {
      // ausdrücklich leer: der Aufrufer überträgt Feld für Feld auf die bekannte Mail
      mail.html = undefined;
      mail.quoted = undefined;
    }
    return { ...mail, graph: { ...mail.graph!, entwurf: neuerStand(mail, undefined, f, mail.mailboxId) } };
  }
  const y = { ...mail, subject: existing.subject, to: existing.to, cc: existing.cc, bcc: existing.bcc, body: existing.body, html: existing.html, quoted: existing.quoted, attachments: existing.attachments };
  if (!zusammenfuehren(y, alt, f)) return { ...y, graph: { ...mail.graph!, etag: existing.graph!.etag, entwurf: alt } };
  return { ...y, html: y.html, quoted: y.quoted, graph: { ...mail.graph!, entwurf: neuerStand(y, alt, f, mail.mailboxId) } };
}

/**
 * Outlook-Projektordner ↔ Projekt: gespeicherte Ordner-ID (projekt.json, von der App angelegt oder von Hand zugeordnet),
 * sonst die Zuordnung auf diesem Gerät. Gleicher Name wie die Bezeichnung bindet nicht still, sondern erscheint als
 * Vorschlag zum Bestätigen (domain/mail.ts folderSuggestion). Konversationen binden.
 */
function bindProjectFolders(s: State, box: MailboxPull) {
  const mailbox = s.mailboxes.find((m) => sameMail(m.address, box.address));
  if (!mailbox) return;
  for (const folder of s.mailFolders.filter((f) => f.mailboxId === mailbox.id && f.kind === "project")) {
    // gespeicherte Zuordnung aus der Projektdatei zuerst (auch von Hand gewählt, Mail #10 – gilt dann auf allen Geräten)
    const project =
      s.projects.find((p) => folder.graph && p.graph?.extra?.[`outlook:${box.address.toLowerCase()}`] === folder.graph.id) ??
      s.projects.find((p) => p.id === folder.projectId);
    // Namensgleichheit bindet nicht still – sie ist nur ein Vorschlag zum Bestätigen (domain/mail.ts folderSuggestion)
    if (!project) continue;
    folder.projectId = project.id;
    const wanted = projectFolderId(mailbox.id, project.id);
    // Domänenfunktionen erwarten die ID `<postfach>:p:<projekt>`
    if (folder.id !== wanted && !s.mailFolders.some((f) => f.id === wanted)) renameFolder(s, folder, wanted);
    if (!project.outlookFolderIds.includes(folder.id)) project.outlookFolderIds.push(folder.id);
    for (const m of s.mails) if (m.folderId === folder.id && !m.isDraft) s.conversations[m.conversationId] = project.id;
  }
}

function dropTwinFolder(s: State, twin: MailFolder, keep: MailFolder) {
  for (const f of s.mailFolders) if (f.parentId === twin.id) f.parentId = keep.id;
  for (const m of s.mails) {
    if (m.folderId === twin.id) m.folderId = keep.id;
    if (m.archivedFolderId === twin.id) m.archivedFolderId = keep.id;
  }
  for (const p of s.projects) if (p.outlookFolderIds.includes(twin.id)) p.outlookFolderIds = [...new Set(p.outlookFolderIds.map((x) => (x === twin.id ? keep.id : x)))];
  s.mailFolders = s.mailFolders.filter((f) => f !== twin);
}

function renameFolder(s: State, folder: MailFolder, id: ID) {
  const old = folder.id;
  folder.id = id;
  for (const f of s.mailFolders) if (f.parentId === old) f.parentId = id;
  for (const m of s.mails) {
    if (m.folderId === old) m.folderId = id;
    if (m.archivedFolderId === old) m.archivedFolderId = id;
  }
  for (const p of s.projects) p.outlookFolderIds = p.outlookFolderIds.map((x) => (x === old ? id : x));
}

// ---------------------------------------------------------------- Kalender

function applyCalendar(s: State, cal: CalendarPull, ownAddress: string, count: (k: string, n?: number) => void) {
  const ownerId = sameMail(cal.ownerEmail, ownAddress) ? s.me : personOf(s, cal.ownerUserId, cal.ownerEmail);
  if (!ownerId) return;
  // Farbe des Outlook-Kalenders = Startwert der Personenfarbe (eigene Wahl hat Vorrang, domain/calendar-colors.ts)
  const owner = s.people.find((p) => p.id === ownerId);
  const color = fromOutlookColor(cal.color, cal.hexColor);
  if (owner && owner.calendarColor !== color) {
    if (color) owner.calendarColor = color;
    else delete owner.calendarColor;
  }
  const seen = new Set<string>();
  const byLocal = new Map(s.events.map((e) => [e.id, e]));
  const upsert = (g: GEvent, patch: Partial<CalendarEvent> = {}) => {
    seen.add(g.id);
    // Eine Ausnahme kann die erweiterte Eigenschaft der Serie erben. Sie ist nie der Stammtermin selbst.
    const lokal = byLocal.get(propOf(g, PROP_LOCAL_ID) ?? "");
    const existing = s.events.find((e) => e.graph?.id === g.id) ?? (g.seriesMasterId && lokal?.graph?.id === g.seriesMasterId ? undefined : lokal);
    if (!free(existing)) return existing!;
    const ev = eventFrom(s, g, existing, ownerId, ownAddress);
    // Kalender nur lesend freigegeben: in Bergwork schreibgeschützt (sonst scheitert jede Änderung mit 403)
    if (cal.canEdit === false) ev.readOnly = true;
    else delete ev.readOnly;
    Object.assign(ev, patch);
    if (!existing) {
      s.events.push(ev);
      count("events");
    } else if (JSON.stringify(existing) !== JSON.stringify(ev)) {
      // weggefallene Felder (Schreibschutz aufgehoben, Antworten/Teams-Link entfernt) auch lokal entfernen
      for (const k of Object.keys(existing) as (keyof CalendarEvent)[]) if (!(k in ev)) delete existing[k];
      Object.assign(existing, ev);
      count("events");
    }
    return existing ?? ev;
  };

  const masters = new Map<string, CalendarEvent>();
  for (const g of cal.masters) masters.set(g.id, upsert(g));
  for (const g of cal.instances) {
    const foreignOcc = g.type === "occurrence" && !!g.seriesMasterId && !!masters.get(g.seriesMasterId)?.recurrence?.foreign;
    if ((g.type === "occurrence" && !foreignOcc) || g.type === "seriesMaster") continue;
    const master = g.seriesMasterId ? masters.get(g.seriesMasterId) : undefined;
    // Vorkommen: Schlüssel der Serie + Tag des ursprünglichen Beginns (iCalUId ist je Vorkommen verschieden)
    const day = master ? originalDay(g, !!master.allDay) : "";
    if (master && pending.has(occurrenceId(master.id, day))) continue;
    const linkKey = master?.linkKey ? `${master.linkKey}@${day}` : undefined;
    upsert(g, master ? { seriesId: master.id, recurrence: undefined, ...(linkKey ? { linkKey } : {}) } : {});
  }
  // Ausnahmen: erwartete Tage ohne Vorkommen (gelöscht) oder mit gelöstem Einzeltermin
  for (const [gid, master] of masters) {
    if (!master.recurrence || !free(master) || master.recurrence.foreign) continue;
    const present = new Set(cal.instances.filter((i) => i.seriesMasterId === gid && i.type === "occurrence").map((i) => dayKey(eventTimesFromGraph(i).start)));
    const inWindow = expectedDays(master, cal.from, cal.to);
    const outside = (master.recurrence.exceptions ?? []).filter((d) => !inWindow.includes(d));
    const missing = inWindow.filter((d) => !present.has(d) || pending.has(occurrenceId(master.id, d)));
    master.recurrence = { ...master.recurrence, exceptions: [...new Set([...outside, ...missing])].sort() };
    if (!master.recurrence.exceptions!.length) delete master.recurrence.exceptions;
  }
  // Entfernt: Termine dieses Kalenders im Zeitraum, die Outlook nicht mehr liefert
  const before = s.events.length;
  s.events = s.events.filter((e) => {
    if (e.ownerId !== ownerId || !e.graph || seen.has(e.graph.id) || !free(e)) return true;
    if (e.recurrence) return !(e.start < cal.to && (!e.recurrence.until || e.recurrence.until >= cal.from.slice(0, 10)));
    return !(e.start < cal.to && e.end > cal.from);
  });
  if (s.events.length !== before) count("events", before - s.events.length);
}

/**
 * Gelesene termine.json je Projekt übernehmen. Nicht gelesen (Fehler, Drosselung): der bekannte Stand bleibt.
 * Ordner-Projekte ohne projekt.json haben sicher noch keine Datei (Schreiben legt projekt.json vorher an).
 */
function applyEventLinks(s: State, snap: GraphSnapshot, which: "eventLinks" | "mailLinks" = "eventLinks") {
  const pulls = [snap.projectsDrive, ...(snap.personalDrives ?? [])].filter((d): d is NonNullable<typeof d> => !!d);
  if (!pulls.length) return;
  const links = { ...(s[which] ?? {}) };
  let changed = false;
  // Nur gelesen: Rohwerte statt Entwurf, je Projekt einmal nachgeschlagen (2000 Projekte: sonst Millionen Proxy-Zugriffe)
  const projects = rawItems(s.projects);
  const byFolder = new Map<string, Project>();
  for (const p of projects) {
    const folderId = p.graph?.extra?.folderId;
    if (folderId && !byFolder.has(folderId)) byFolder.set(folderId, p);
  }
  for (const d of pulls)
    for (const [folderId, raw] of Object.entries((which === "eventLinks" ? d.links : d.mailLinks) ?? {})) {
      // Mail-Zuordnungen haben dieselbe Form, nur `mails` statt `events` (domain/mail-links.ts)
      const pull = which === "eventLinks" ? (raw as { item: typeof raw.item; json: EventLinkDoc | null }) : { item: raw.item, json: asLinkDoc(raw.json as MailLinkDoc | null) };
      const p = byFolder.get(folderId);
      if (!p) continue;
      if (raw.json && checkNewer(s, raw.json, which === "eventLinks" ? "termine.json" : "mails.json", tr("stand.file.links", { name: p.name }), `${which}:${folderId}`)) continue;
      const before = links[p.id];
      const modified = (pull.item as { lastModifiedDateTime?: string } | null)?.lastModifiedDateTime;
      if (pull.item && pull.json === null && before?.known && before.etag === pull.item.eTag) {
        // gleicher ETag: dieselbe Fassung – ihr Stand gilt (auch für einen Cache aus 0.1.66 ohne `readModified`, FUND 111)
        if (modified && (!before.readModified || Date.parse(modified) > Date.parse(before.readModified))) {
          links[p.id] = { ...before, readModified: modified };
          changed = true;
        }
        continue;
      }
      // ETag unverändert, Inhalt nicht neu gelesen: bekannter Stand bleibt
      const merged: EventLinkCache = pull.item && pull.json === null && before ? { ...before, etag: pull.item.eTag, itemId: pull.item.id, known: true } : mergeLinkDoc(before, pull.json as EventLinkDoc | null, pull.item);
      // Stand der Fassung, deren Inhalt jetzt hier steht: gelesen bzw. per gleichem ETag bestätigt (FUND 109); ein
      // gescheitertes Lesen kommt hier nicht an (graph/pull.ts readLinks), der alte Wert bleibt
      const { readModified: _stale, ...withoutRead } = merged;
      const next: EventLinkCache = modified ? { ...withoutRead, readModified: modified } : withoutRead;
      if (JSON.stringify(next) !== JSON.stringify(before)) {
        links[p.id] = next;
        changed = true;
      }
    }
  for (const p of projects)
    if (p.folderOnly && !p.graph?.id && p.graph?.extra?.folderId && !links[p.id]) {
      links[p.id] = { entries: {}, known: true };
      changed = true;
    }
  const ids = new Set(projects.map((p) => p.id));
  for (const id of Object.keys(links))
    if (!ids.has(id)) {
      delete links[id];
      changed = true;
    }
  if (changed) s[which] = links;
}

/** Zugriff auf die Kalender der Kollegen (Kalenderleiste: „nicht freigegeben“ / „nur lesen“) */
function applyCalendarAccess(s: State, snap: GraphSnapshot, ownAddress: string) {
  const access: Record<ID, "edit" | "read" | "denied"> = {};
  for (const cal of snap.calendars) {
    if (cal.canEdit === undefined || sameMail(cal.ownerEmail, ownAddress)) continue;
    const id = personOf(s, cal.ownerUserId, cal.ownerEmail);
    if (id) access[id] = cal.canEdit ? "edit" : "read";
  }
  for (const email of snap.calendarsDenied ?? []) {
    const id = personOf(s, undefined, email);
    if (id) access[id] = "denied";
  }
  applyFreeBusy(s, snap, access);
  const graph = s.graph ?? { pending: 0 };
  if (JSON.stringify(graph.calendarAccess ?? {}) === JSON.stringify(access)) return;
  s.graph = { ...graph, calendarAccess: Object.keys(access).length ? access : undefined };
  if (!s.graph.calendarAccess) delete s.graph.calendarAccess;
}

/**
 * Frei/Gebucht der Kollegen mit verweigertem Kalender (#178): gelesene ersetzen, verweigerte entfernen; ohne Aussage
 * (gestört, gedrosselt) bleibt der alte Stand. Wer wieder Details freigibt oder nicht mehr eingebunden ist, fällt weg.
 */
function applyFreeBusy(s: State, snap: GraphSnapshot, access: Record<ID, "edit" | "read" | "denied">) {
  const before = s.graph?.freeBusy;
  const people: Record<ID, FreeBusyItem[]> = {};
  for (const [id, items] of Object.entries(before?.people ?? {})) if (access[id] === "denied") people[id] = items;
  for (const r of snap.freeBusy?.schedules ?? []) {
    const id = personOf(s, undefined, r.email);
    if (!id) continue;
    if (r.busy && access[id] === "denied") people[id] = r.busy.map((x) => ({ start: x.start, end: x.end, showAs: x.showAs, ...(x.subject ? { subject: x.subject } : {}), ...(x.location ? { location: x.location } : {}) }));
    else delete people[id];
  }
  const range = snap.freeBusy ? { from: snap.freeBusy.from, to: snap.freeBusy.to } : before ? { from: before.from, to: before.to } : undefined;
  const next = range && Object.keys(people).length ? { ...range, people } : undefined;
  if (JSON.stringify(next) === JSON.stringify(before)) return;
  const graph = s.graph ?? { pending: 0 };
  s.graph = { ...graph, freeBusy: next };
  if (!next) delete s.graph.freeBusy;
}

/** Teilnehmer ohne Mailadresse: erweiterte Eigenschaft (Bergwork), sonst die Zeile in der Beschreibung (Kopie der Eingeladenen) */
function extraAttendeesOf(g: GEvent, bodyNames: string[]): ExtraAttendee[] {
  const raw = propOf(g, PROP_EXTRA_ATTENDEES);
  if (raw) {
    try {
      const list = JSON.parse(raw) as ExtraAttendee[];
      if (Array.isArray(list)) return list.filter((x) => x && typeof x.name === "string" && x.name.trim()).map((x) => ({ ...(x.contactId ? { contactId: x.contactId } : {}), name: x.name }));
    } catch {
      // kaputte Eigenschaft: wie ohne, die Beschreibung trägt die Namen auch
    }
  }
  return bodyNames.map((name) => ({ name }));
}

/** Abgehakt / aus Mail: erweiterte Eigenschaft (Bergwork); fehlt sie (Kopie anderer, ältere Termine), bleibt der lokale Stand */
function eventMetaOf(g: GEvent, existing: CalendarEvent | undefined): Pick<CalendarEvent, "doneAt" | "doneDays" | "fromConversation"> {
  const raw = propOf(g, PROP_EVENT_META);
  const keep = () => ({ doneAt: existing?.doneAt, doneDays: existing?.doneDays, fromConversation: existing?.fromConversation });
  if (raw === undefined || raw === null) return keep();
  try {
    const m = raw ? (JSON.parse(raw) as { done?: string; days?: Record<string, string>; conversation?: string }) : {};
    // abgehakte Vorkommen einer Serie (Tag → Zeitpunkt), nur gültige Einträge
    const days = m.days && typeof m.days === "object" ? Object.fromEntries(Object.entries(m.days).filter(([d, at]) => /^\d{4}-\d{2}-\d{2}$/.test(d) && typeof at === "string")) : {};
    return { doneAt: typeof m.done === "string" ? m.done : undefined, doneDays: Object.keys(days).length ? days : undefined, fromConversation: typeof m.conversation === "string" ? m.conversation : undefined };
  } catch {
    return keep();
  }
}

/** Ort ohne Raum. Mit Raum nennt Outlook im Ort oft beide („Büro; Raum 1“), der Raum steht schon in `room` (#419) */
export function hauptOrt(g: Pick<GEvent, "location" | "locations">): string | undefined {
  const room = g.locations?.find((l) => l.locationType === "conferenceRoom")?.displayName;
  const teile = (g.location?.displayName ?? "").split(/;\s*/).filter(Boolean);
  return room && teile.length > 1 && teile.includes(room) ? teile.filter((t) => t !== room).join("; ") : g.location?.displayName;
}

export function eventFrom(s: State, g: GEvent, existing: CalendarEvent | undefined, ownerId: ID, ownAddress: string): CalendarEvent {
  const attendeeIds: ID[] = [];
  const external: { name: string; email: string }[] = [];
  const resources: { name: string; email: string }[] = [];
  const responses: Record<string, AttendeeResponse> = {};
  const optional: string[] = [];
  const room = g.locations?.find((l) => l.locationType === "conferenceRoom")?.displayName;
  // Wessen Kalender: dessen Adresse ist kein Teilnehmer (eigener Kalender bzw. Kolleg:in)
  const ownerEmail = s.people.find((p) => p.id === ownerId)?.email || ownAddress;
  for (const a of g.attendees ?? []) {
    const email = a.emailAddress?.address;
    if (email && a.type === "resource") resources.push(addressOf(a));
    if (!email || sameMail(email, ownerEmail) || a.type === "resource") continue;
    const response = responseFromGraph(a.status?.response);
    if (response) responses[email.toLowerCase()] = response;
    if (a.type === "optional") optional.push(email.toLowerCase());
    const p = s.people.find((x) => sameMail(x.email, email));
    if (p) attendeeIds.push(p.id);
    else external.push(addressOf(a));
  }
  // Ganztägig: Outlook liefert Datumsgrenzen (Ende exklusiv); lokal Mitternacht bis Mitternacht nach dem letzten Tag
  const { start, end } = eventTimesFromGraph(g);
  const ort = hauptOrt(g);
  const location = ort && ort !== room ? ort : undefined;
  const body = g.body ? splitExtras((g.body.contentType === "html" ? htmlToText(g.body.content) : g.body.content.trim()) || undefined) : undefined;
  const extras = extraAttendeesOf(g, body?.names ?? []);
  const ev: CalendarEvent = {
    ...(existing ?? {}),
    id: existing?.id ?? localId("ev", g.id),
    ownerId,
    title: g.subject ?? "",
    start,
    end,
    allDay: g.isAllDay || undefined,
    location,
    online: g.isOnlineMeeting || undefined,
    attendeeIds,
    external: external.length ? external : undefined,
    projectId: propOf(g, PROP_PROJECT) || existing?.projectId,
    ownProject: propOf(g, PROP_PROJECT) || undefined,
    // Schlüssel über alle Kopien; Vorkommen einer Serie setzt applyCalendar (braucht die Serie)
    linkKey: g.iCalUId || existing?.linkKey,
    private: g.sensitivity === "private" || g.sensitivity === "confidential" || undefined,
    // ohne App-Links nach Outlook gegangen (Teilnehmer außerhalb, #283): lokal bleibt der Text mit Links, solange ihn dort keiner ändert
    description: body ? keepLocalLinks(body.description, existing?.description) : existing?.description,
    response: responseFromGraph(g.responseStatus?.response),
    recurrence: g.type === "seriesMaster" ? recurrenceFromGraph(g.recurrence, start) : undefined,
    reminderMin: g.isReminderOn === false ? undefined : g.reminderMinutesBeforeStart,
    showAs: SHOW_AS_FROM[g.showAs ?? "busy"],
    categories: g.categories?.length ? g.categories : undefined,
    room,
    resources: resources.length ? resources : undefined,
    isOrganizer: typeof g.isOrganizer === "boolean" ? g.isOrganizer : undefined,
    organizer: g.organizer?.emailAddress?.address ? { name: g.organizer.emailAddress.name || g.organizer.emailAddress.address, email: g.organizer.emailAddress.address } : existing?.organizer,
    responses: Object.keys(responses).length ? responses : undefined,
    optional: optional.length ? optional : undefined,
    extraAttendees: extras.length ? extras : undefined,
    // Teams-Link: Outlook-Feld, sonst aus dem rohen Termintext (Einladungen von außen; die Beschreibung oben ist ohne Links)
    joinUrl: g.onlineMeeting?.joinUrl || teamsJoinUrl(g.body?.content) || undefined,
    ...eventMetaOf(g, existing),
    graph: { id: g.id, etag: g.changeKey, webUrl: g.webLink },
  };
  if (g.type === "seriesMaster" && existing?.recurrence?.exceptions && ev.recurrence) ev.recurrence.exceptions = existing.recurrence.exceptions;
  for (const k of Object.keys(ev) as (keyof CalendarEvent)[]) if (ev[k] === undefined) delete ev[k];
  return ev;
}

// ---------------------------------------------------------------- Kontakte

function applyContacts(s: State, mailbox: string, items: GraphSnapshot["contacts"][number]["items"], meId: ID, count: (k: string, n?: number) => void, aliases = new Map<ID, ID>()) {
  const ownerId = mailbox === "me" ? meId : undefined;
  const seen = new Set<string>();
  for (const g of items) {
    seen.add(g.id);
    const existing = s.contacts.find((c) => c.graph?.id === g.id) ?? s.contacts.find((c) => c.id === propOf(g, PROP_LOCAL_ID));
    // Verweise anderer (projekt.json) können die Bergwork-ID oder die aus der Graph-ID tragen (vor 0.1.20 je Gerät verschieden)
    const own = propOf(g, PROP_LOCAL_ID);
    if (existing && own && own !== existing.id) aliases.set(own, existing.id);
    if (existing && localId("c", g.id) !== existing.id) aliases.set(localId("c", g.id), existing.id);
    if (!free(existing)) continue;
    const felder = kontaktFelder(g);
    const c: Contact = {
      ...(existing ?? { status: "confirmed", source: "manual", createdAt: g.createdDateTime ?? new Date().toISOString() }),
      id: existing?.id ?? contactId(s, g),
      ...felder,
      address: felder.address ?? existing?.address,
      status: "confirmed",
      ownerId,
      projectIds: (propOf(g, PROP_PROJECT) ?? "").split(",").filter(Boolean),
      graph: { id: g.id, etag: g.changeKey, extra: mailbox === "me" ? undefined : { mailbox } },
    } as Contact;
    for (const k of Object.keys(c) as (keyof Contact)[]) if (c[k] === undefined) delete c[k];
    if (!existing) {
      s.contacts.push(c);
      count("contacts");
    } else if (JSON.stringify(existing) !== JSON.stringify(c)) {
      Object.assign(existing, c);
      for (const k of Object.keys(existing) as (keyof Contact)[]) if (!(k in c)) delete existing[k];
      count("contacts");
    }
  }
  const before = s.contacts.length;
  s.contacts = s.contacts.filter((c) => !c.graph || !free(c) || c.ownerId !== ownerId || seen.has(c.graph.id) || (c.graph.extra?.mailbox ?? "me") !== mailbox);
  if (s.contacts.length !== before) count("contacts", before - s.contacts.length);
}

/** Gelesene Stundendateien der Projektordner übernehmen (graph/hours-share.ts), Protokoll nur mit Anzahlen */
function applyHours(s: State, snap: GraphSnapshot, projectOfFolder: Map<string, Project>) {
  const byFolder: Record<string, HoursPull[]> = {};
  for (const d of [snap.projectsDrive, ...(snap.personalDrives ?? [])]) if (d?.hours) Object.assign(byFolder, d.hours);
  if (!Object.keys(byFolder).length && !s.projectHours) return;
  const people = new Map(rawItems(s.people).flatMap((p) => (p.graph?.id ? [[p.graph.id, p.id] as const] : [])));
  const r = applyProjectHours(s, byFolder, (folderId) => projectOfFolder.get(folderId)?.id, snap.me.id, (aad) => people.get(aad) ?? personId(aad));
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (r.read || r.removed) appLog("info", "abgleich", `Stunden der Kollegen übernommen: ${r.read} Dateien gelesen, ${r.segments} Segmente, ${r.removed} ersetzt bzw. entfernt (${r.files} Stundendateien bekannt)`);
}

/** Gelesene Hinweis-Dateien („Benachrichtigen“, graph/notice-share.ts) übernehmen, Protokoll nur mit Anzahlen */
function applyNotices(s: State, snap: GraphSnapshot, projectOfFolder: Map<string, Project>) {
  const byFolder: Record<string, NoticePull[]> = {};
  for (const d of [snap.projectsDrive, ...(snap.personalDrives ?? [])]) if (d?.notices) Object.assign(byFolder, d.notices);
  if (!Object.keys(byFolder).length && !s.noticeFiles && !s.notices) return;
  const people = new Map(rawItems(s.people).flatMap((p) => (p.graph?.id ? [[p.graph.id, p.id] as const] : [])));
  const r = applyNoticePulls(s, byFolder, (folderId) => projectOfFolder.get(folderId)?.id, snap.me.id, (aad) => people.get(aad) ?? personId(aad));
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (r.read || r.removed) appLog("info", "abgleich", `Hinweise der Kollegen übernommen: ${r.read} Dateien gelesen, ${r.mine} an mich, ${r.removed} ersetzt bzw. entfernt (${r.files} Hinweis-Dateien bekannt)`);
}

/** `.bergwork/projekt-team.json` je Projekt übernehmen (nicht gelesen: bekannter Stand bleibt), dann Widersprüche prüfen */
function applyTeamDocs(s: State, snap: GraphSnapshot, pending: Set<ID> | undefined) {
  const pulls = [snap.projectsDrive, ...(snap.personalDrives ?? [])].filter((d): d is NonNullable<typeof d> => !!d);
  // Stelle je Ordner-ID einmal aus den Rohwerten (2000 Projekte: sonst je Datei eine Suche über alle im Entwurf); nur
  // die Treffer werden als bearbeitbare Einträge geholt
  const raw = rawItems(s.projects);
  const at = new Map<string, number>();
  raw.forEach((p, i) => {
    const folderId = p.graph?.extra?.folderId;
    if (folderId && !at.has(folderId)) at.set(folderId, i);
  });
  for (const d of pulls)
    for (const [folderId, pull] of Object.entries(d.team ?? {})) {
      const i = at.get(folderId);
      const p = i === undefined ? undefined : s.projects[i];
      if (!p || pending?.has(p.id)) continue;
      // Inhalt unverändert (gleicher ETag, nicht neu gelesen): bekannter Stand bleibt
      if (pull.item && pull.json === null) continue;
      applyTeamDoc(p, pull.json ? checked<TeamDoc>("projekt-team.json", pull.json, teamToDoc(s, p), pull.item, p.name) : null);
      if (p.graph) p.graph.extra = { ...(p.graph.extra ?? {}), ...(pull.item ? { teamItem: pull.item.id, teamEtag: pull.item.eTag ?? "" } : {}) };
      if (!pull.item && p.graph?.extra) {
        delete p.graph.extra.teamItem;
        delete p.graph.extra.teamEtag;
      }
    }
  // ohne Stempel und ohne Widerspruch ändert sich nichts: diese Projekte gar nicht erst als Entwurf anfassen (Rohwerte
  // neu holen – applyTeamDoc hat eben Stempel gesetzt)
  rawItems(s.projects).forEach((p, i) => {
    if (p.stamps || "conflicts" in p) noteFieldConflicts(s, s.projects[i]!);
  });
}

/**
 * Projektleitung von einem älteren App-Stand (≤ 0.1.19, ohne Stempel) überschrieben: der gestempelte Wert gilt nicht
 * mehr – sichtbar als Widerspruch, nie still. Fehlen Schlüssel, die ältere Stände beim Schreiben verlieren (`stamps`,
 * `contacts`), merkt sich das Projekt, dass sie nachzutragen sind (graph/sync.ts).
 */
function noteFieldConflicts(s: State, p: Project) {
  for (const k of ["ownerId"] as const) {
    const others = { ...(p.conflicts?.[k] ?? {}) };
    delete others.overwritten;
    const st = p.stamps?.[k];
    if (st && JSON.stringify(st.value ?? "") !== JSON.stringify(p[k] ?? "")) {
      const had = p.conflicts?.[k]?.overwritten;
      others.overwritten = { ...st, overwritten: true };
      if (!had || JSON.stringify(had.value) !== JSON.stringify(st.value)) {
        const name = (id: unknown) => s.people.find((x) => x.id === id)?.name ?? String(id || "–");
        s.sync.push({ id: `sync-${p.id}-${k}-${st.at}`, at: new Date().toISOString(), direction: "from-teams", text: tr("projects.leadOverwritten", { project: p.name, name: name(st.value), by: st.byName ?? name(st.by), now: name(p[k]) }) });
        if (s.sync.length > 200) s.sync.splice(0, s.sync.length - 200);
      }
    }
    const next = { ...(p.conflicts ?? {}) };
    if (Object.keys(others).length) next[k] = others;
    else delete next[k];
    if (Object.keys(next).length) p.conflicts = next;
    else delete p.conflicts;
  }
}

/**
 * Persönliche Kontakte anderer, die sie einem Projekt gegeben haben (projekt.json `contacts`): als lesbare Kontakte
 * einsetzen, solange dieser Zustand den Kontakt nicht selbst hat; verschwindet die Karte, verschwindet er
 */
function placeProjectContacts(s: State) {
  const want = new Map<ID, { card: ContactCard; projects: ID[] }>();
  for (const p of s.projects)
    for (const [id, card] of Object.entries(p.contactCards ?? {})) {
      const w = want.get(id);
      if (w) w.projects.push(p.id);
      else want.set(id, { card, projects: [p.id] });
    }
  const real = new Set(s.contacts.filter((c) => !c.fromProject).map((c) => c.id));
  s.contacts = s.contacts.filter((c) => !c.fromProject || (want.has(c.id) && !real.has(c.id)));
  for (const [id, { card, projects }] of want) {
    if (real.has(id)) continue;
    const next: Contact = { id, ...card, emails: card.emails ?? [], phones: card.phones ?? [], status: "confirmed", projectIds: projects, source: "manual", createdAt: "", fromProject: projects[0] };
    const i = s.contacts.findIndex((c) => c.id === id);
    if (i < 0) s.contacts.push(next);
    else if (JSON.stringify(s.contacts[i]) !== JSON.stringify(next)) s.contacts[i] = next;
  }
}

/** Projektrollen und Aufgaben, die einen Kontakt unter seiner anderen ID nennen, auf die ID dieses Geräts umstellen */
function resolveContactRefs(s: State, aliases: Map<ID, ID>) {
  if (!aliases.size) return;
  const known = new Set(s.contacts.map((c) => c.id));
  const fix = (ids: ID[]) => (ids.some((id) => !known.has(id) && aliases.has(id)) ? [...new Set(ids.map((id) => (!known.has(id) && aliases.get(id)) || id))] : ids);
  for (const p of s.projects)
    for (const r of p.roles) {
      const next = fix(r.contactIds);
      if (next !== r.contactIds) r.contactIds = next;
    }
  for (const t of s.tasks)
    if (t.externalIds?.length) {
      const next = fix(t.externalIds);
      if (next !== t.externalIds) t.externalIds = next;
    }
}

/**
 * Lokale ID eines Kontakts, den dieser Zustand noch nicht kennt: die Bergwork-ID, mit der er angelegt wurde (gleich bei
 * Kollegen und auf jedem Gerät – Projektrollen in projekt.json verweisen darauf), sonst aus der Graph-ID
 */
function contactId(s: State, g: { id: string; singleValueExtendedProperties?: { id: string; value: string }[] }): ID {
  const own = propOf(g, PROP_LOCAL_ID);
  if (own && /^c[-_]/.test(own) && !s.contacts.some((c) => c.id === own)) return own;
  return localId("c", g.id);
}

// ---------------------------------------------------------------- Teams

function chatMessages(s: State, channelId: ID, list: GChatMessage[], pinned: Set<string> | null, count: (k: string, n?: number) => void) {
  const flat: GChatMessage[] = [];
  for (const m of list) {
    flat.push(m);
    for (const r of m.replies ?? []) flat.push({ ...r, replyToId: r.replyToId ?? m.id });
  }
  for (const g of flat) {
    // Systemereignisse nur, soweit Teams sie im Verlauf zeigt (Besprechung gestartet/beendet)
    const system = g.messageType === "systemEventMessage" ? systemOf(g) : undefined;
    if (g.messageType && g.messageType !== "message" && !system) continue;
    const existing = s.chat.find((c) => c.graph?.id === g.id);
    if (!free(existing)) continue;
    const reactions = new Map<string, ID[]>();
    for (const r of g.reactions ?? []) {
      const emoji = REACTION_TO_EMOJI[r.reactionType] ?? r.reactionType;
      const uid = personOf(s, r.user?.user?.id);
      if (uid) reactions.set(emoji, [...(reactions.get(emoji) ?? []), uid]);
    }
    const parent = g.replyToId ? s.chat.find((c) => c.graph?.id === g.replyToId) : undefined;
    const content = readChatContent(g);
    // schon nachgeladene Inhalte (Bilder, Dateien) behalten – die Nachricht wird bei jedem Abgleich neu aufgebaut
    const loaded = new Map((existing?.attachments ?? []).filter((a) => a.content).map((a) => [a.id, a.content!]));
    // Bildart erst nach dem Laden bekannt (features/chat/content.ts liest sie aus den Bytes) – bis dahin PNG wie Teams
    const typeOf = new Map((existing?.attachments ?? []).filter((a) => a.content).map((a) => [a.id, a.mime]));
    const image = (x: (typeof content.images)[number], i: number) => {
      const id = localId("att", `${g.id}:${x.id}`);
      const mime = typeOf.get(id) ?? "image/png";
      return { id, name: withImageExtension(x.alt && !/^image$/i.test(x.alt) ? x.alt : `${tr("teams.image")} ${i + 1}`, mime), mime, size: 0, inline: true, graph: { id: x.id, extra: { hosted: x.path } } };
    };
    const atts: Attachment[] = [
      ...content.images.map(image),
      ...content.files.map((f) => ({ id: localId("att", f.id), name: f.name || tr("common.file"), mime: mimeFor(f.name), size: 0, graph: { id: f.id, webUrl: f.url, extra: { share: "1" } } })),
    ].map((a) => (loaded.has(a.id) ? { ...a, content: loaded.get(a.id) } : a));
    const msg: ChatMessage = {
      ...(existing ?? {}),
      id: existing?.id ?? localId("msg", g.id),
      channelId,
      authorId: personOf(s, g.from?.user?.id) ?? "",
      text: g.deletedDateTime ? "" : system ? tr(system === "callStarted" ? "teams.callStarted" : "teams.callEnded") : content.text,
      at: g.createdDateTime,
      parentId: g.replyToId ? parent?.id ?? localId("msg", g.replyToId) : undefined,
      reactions: [...reactions].map(([emoji, userIds]) => ({ emoji, userIds })),
      edited: g.lastEditedDateTime ? true : undefined,
      deleted: g.deletedDateTime ? true : undefined,
      attachments: g.deletedDateTime ? undefined : atts.length ? atts : g.attachments?.length ? undefined : existing?.attachments,
      cards: g.deletedDateTime || !content.cards.length ? undefined : content.cards,
      system,
      // Kanäle: Anheften gibt es in Graph nicht → lokal; Chats: Graph ist maßgeblich
      pinned: pinned === null ? existing?.pinned : pinned.has(g.id) ? existing?.pinned ?? { by: s.me, at: g.createdDateTime } : undefined,
      graph: { id: g.id, etag: g.etag, webUrl: g.webUrl,
        ...(g.deletedDateTime && existing?.graph?.extra?.eigeneLoeschung === g.deletedDateTime ? { extra: existing.graph.extra } : {}) },
    };
    for (const k of Object.keys(msg) as (keyof ChatMessage)[]) if (msg[k] === undefined) delete msg[k];
    if (!existing) {
      s.chat.push(msg);
      count("chat");
    } else if (JSON.stringify(existing) !== JSON.stringify(msg)) {
      Object.assign(existing, msg);
      for (const k of Object.keys(existing) as (keyof ChatMessage)[]) if (!(k in msg)) delete existing[k];
      count("chat");
    }
  }
}

/**
 * Nachrichten EINES offenen Chats bzw. Kanals, bei Bedarf gelesen (#216: beim Öffnen, beim Sichtbarwerden des Fensters,
 * nach dem eigenen Senden – graph/sync.ts `readConversation`). Dieselbe Abbildung wie der volle Abgleich: legt an und
 * aktualisiert, entfernt nie (gelöscht nur, wenn Teams die Nachricht als gelöscht meldet), Anheftungen bleiben;
 * eigene wartende Änderungen gewinnen. Liefert die Zahl geänderter Nachrichten.
 */
export function applyConversationMessages(s: State, channelId: ID, list: GChatMessage[], options: Pick<ApplyOptions, "pending"> = {}): number {
  pending = options.pending ?? new Set();
  if (!s.channels.some((c) => c.id === channelId)) return 0;
  let n = 0;
  chatMessages(s, channelId, list, null, (_k, by = 1) => void (n += by));
  return n;
}

function applyChannels(s: State, snap: GraphSnapshot, count: (k: string, n?: number) => void) {
  const members = s.people.filter((p) => p.msRoles?.some((r) => r === "team-owner" || r === "team-member")).map((p) => p.id);
  const companyTeam = snap.team?.id;
  const seen = new Set<string>();
  for (const g of snap.channels!) {
    seen.add(g.id);
    let ch = s.channels.find((c) => c.graph?.id === g.id);
    // Mitglieder kennt Bergwork nur im Firmenteam; in anderen Teams bin ich (sonst sähe ich den Kanal nicht) dabei
    const memberIds = g.teamId === companyTeam && members.length ? members : [s.me];
    if (!ch) {
      ch = { id: localId("ch", g.id), kind: "channel", name: g.displayName, memberIds };
      s.channels.push(ch);
      count("channels");
    }
    ch.name = g.displayName;
    ch.memberIds = g.teamId === companyTeam ? (members.length ? members : ch.memberIds) : memberIds;
    // Beschreibung „Projekt …“ (so legt Bergwork Projektkanäle an): Vorschlag auch nach Umbenennen in Teams (linkProjects)
    ch.graph = { id: g.id, webUrl: g.webUrl, extra: { teamId: g.teamId, ...(g.primary ? { primary: "1" } : {}), ...(g.membershipType && g.membershipType !== "standard" ? { membership: g.membershipType } : {}), ...(g.description ? { desc: g.description } : {}) } };
    if (g.messages) chatMessages(s, ch.id, g.messages, null, count);
  }
  // Fehlender Kanal heißt „gelöscht“ nur in gelesenen Teams (Team kurz nicht lesbar ≠ Kanäle weg) – und in Teams,
  // denen das Konto nicht mehr angehört
  const read = new Set(snap.channelTeams ?? []);
  const joined = new Set((snap.joinedTeams ?? []).map((x) => x.id));
  const keep = (teamId: string | undefined) => !!teamId && !read.has(teamId) && (!snap.joinedTeams || joined.has(teamId));
  const before = s.channels.length;
  // eben hier angelegt und von Teams noch nicht gelistet bzw. eigene Änderung unterwegs: bleibt (Schonfrist wie Planner).
  // Ebenso ein Kanal, den eine projekt.json nennt: Teams listet neue Kanäle verzögert; ob es ihn noch gibt, klärt die
  // Abfrage über die ID nach dem Abgleich (sync.ts `confirmChannels`, `applyChannelsById`)
  const referenced = new Set(s.projects.map((p) => p.graph?.extra?.channelId).filter((x): x is string => !!x && x !== "none"));
  s.channels = s.channels.filter((c) => c.kind !== "channel" || !c.graph || seen.has(c.graph.id) || keep(c.graph.extra?.teamId) || unconfirmed(c) || !free(c) || referenced.has(c.graph.id));
  if (s.channels.length !== before) count("channels", before - s.channels.length);
}

/**
 * Kanäle, die eine projekt.json nennt, über ihre ID gelesen (Teams listet neue Kanäle verzögert, Büro-Tag BT10): gefundene
 * aufnehmen und verknüpfen, nicht mehr vorhandene (404) entfernen
 */
export function applyChannelsById(s: State, teamId: string, found: ChannelPull[], gone: string[]) {
  if (found.length) applyChannels(s, { channels: found, channelTeams: [], team: { id: teamId } } as unknown as GraphSnapshot, () => undefined);
  if (gone.length) s.channels = s.channels.filter((c) => !(c.kind === "channel" && c.graph && gone.includes(c.graph.id) && free(c)));
  linkProjects(s);
}

/**
 * Gezielt geprüft (Chat-Reiter eines Projekts ohne bekannten Kanal, sync.ts `checkProject`): Kanäle des Firmenteams und
 * der Kanal-Verweis aus projekt.json, ohne vollen Abgleich. Löscht keine Kanäle (das bleibt dem vollen Abgleich).
 */
export function applyProjectCheck(s: State, read: { projectId: ID; teamId?: string; channels?: ChannelPull[]; m365?: Record<string, string> }) {
  if (read.channels && read.teamId) applyChannels(s, { channels: read.channels, channelTeams: [], team: { id: read.teamId } } as unknown as GraphSnapshot, () => undefined);
  const p = s.projects.find((x) => x.id === read.projectId);
  // nur fehlende Verweise (der volle Abgleich liest die Datei ganz); Notizbuch/Abschnitt verknüpft linkProjects, sobald bekannt
  const add = Object.fromEntries(Object.entries(read.m365 ?? {}).filter(([k]) => !p?.graph?.extra?.[k]));
  if (p?.graph && Object.keys(add).length) p.graph = { ...p.graph, extra: { ...(p.graph.extra ?? {}), ...add } };
  linkProjects(s);
}

/** Besprechungschats zeigt Teams erst, wenn darin geschrieben wurde – Bergwork genauso */
const shownChat = (g: NonNullable<GraphSnapshot["chats"]>[number]) => g.chatType !== "meeting" || (g.messages ?? []).some((m) => (m.messageType ?? "message") === "message" && !m.deletedDateTime);

/** Lokaler Gruppenchat ohne Graph-Verweis mit diesem Thema und genau diesen Mitgliedern (Graph-Benutzer-IDs) */
function pendingGroupChat(s: State, topic: string, userIds: string[]): ChatChannel | undefined {
  const want = [...userIds].sort().join(",");
  return s.channels.find((c) => {
    if (c.kind !== "chat" || c.graph || c.name !== topic) return false;
    const aad = Array.from(new Set([s.me, ...c.memberIds])).map((id) => s.people.find((p) => p.id === id)?.graph?.id);
    return aad.length > 2 && aad.every(Boolean) && [...(aad as string[])].sort().join(",") === want;
  });
}

function applyChats(s: State, snap: GraphSnapshot, count: (k: string, n?: number) => void) {
  for (const g of snap.chats!) {
    let ch = s.channels.find((c) => c.graph?.id === g.id);
    if (!shownChat(g) && !ch) continue;
    const memberIds = (g.members ?? []).map((m) => personOf(s, m.userId, m.email)).filter((x): x is ID => !!x);
    // Gruppenchat, den Bergwork gerade anlegt (#261: Antwort ging verloren, chat.create wartet bzw. gab auf): gleiches Thema,
    // genau dieselben Mitglieder → derselbe Eintrag, kein zweiter Chat in der App; chat.create endet dann ohne Aufruf
    if (!ch && g.chatType === "group" && g.topic) ch = pendingGroupChat(s, g.topic, (g.members ?? []).map((m) => m.userId ?? ""));
    if (ch && !ch.graph) delete ch.createError;
    if (!ch) {
      ch = { id: localId("chat", g.id), kind: "chat", name: "", memberIds };
      s.channels.push(ch);
      count("channels");
    }
    // Name wie in Teams: Thema, sonst die anderen Teilnehmer – auch solche, die (noch) keine Person in Bergwork sind
    const others = (g.members ?? []).filter((m) => personOf(s, m.userId, m.email) !== s.me).map((m) => s.people.find((p) => p.id === personOf(s, m.userId, m.email))?.name || m.displayName || m.email || "");
    ch.name = g.topic || others.filter(Boolean).join(", ") || "Chat";
    ch.memberIds = memberIds;
    ch.graph = { id: g.id, webUrl: g.webUrl, ...(g.chatType === "meeting" ? { extra: { chatType: "meeting", ...(g.onlineMeetingInfo?.joinWebUrl ? { joinUrl: g.onlineMeetingInfo.joinWebUrl } : {}) } } : {}) };
    // ältere Chats ohne neu gelesene Nachrichten (graph/pull.ts pullChats): nichts anfassen, auch nicht die Anheftungen
    if (g.messages) chatMessages(s, ch.id, g.messages, new Set((g.pinnedMessages ?? []).map((p) => p.message?.id ?? p.id)), count);
  }
}

// ---------------------------------------------------------------- OneNote

function applyNotebooks(s: State, list: NotebookPull[], meId: ID, count: (k: string, n?: number) => void, partial = false) {
  const seenNb = new Set<string>();
  const seenSec = new Set<string>();
  const seenPage = new Set<string>();
  for (const nbp of list) {
    const g = nbp.notebook;
    seenNb.add(g.id);
    let nb: Notebook | undefined = s.notebooks.find((n) => n.graph?.id === g.id);
    if (!nb) {
      nb = { id: localId("nb", g.id), name: g.displayName, scope: nbp.owner === "me" ? "personal" : "company", ownerId: nbp.owner === "me" ? meId : undefined };
      s.notebooks.push(nb);
      count("notebooks");
    }
    nb.name = g.displayName;
    nb.graph = { id: g.id, webUrl: g.links?.oneNoteWebUrl?.href, clientUrl: g.links?.oneNoteClientUrl?.href, extra: { owner: nbp.owner } };
    nbp.sections.forEach((gs, order) => {
      seenSec.add(gs.id);
      let sec: NoteSection | undefined = s.sections.find((x) => x.graph?.id === gs.id);
      if (!sec) {
        sec = { id: localId("sec", gs.id), notebookId: nb!.id, name: gs.displayName, order };
        s.sections.push(sec);
        count("sections");
      }
      Object.assign(sec, { notebookId: nb!.id, name: gs.displayName, order });
      sec.graph = { id: gs.id, webUrl: gs.links?.oneNoteWebUrl?.href, clientUrl: gs.links?.oneNoteClientUrl?.href, extra: { owner: nbp.owner } };
      gs.pages.forEach((gp, i) => {
        seenPage.add(gp.id);
        let page: NotePage | undefined = s.pages.find((x) => x.graph?.id === gp.id);
        if (!page) {
          page = { id: localId("pg", gp.id), sectionId: sec!.id, title: gp.title, blocks: [], createdAt: gp.createdDateTime ?? "", updatedAt: "", updatedBy: meId, order: i };
          s.pages.push(page);
          count("pages");
        }
        Object.assign(page, { sectionId: sec!.id, title: gp.title || tr("common.untitledPage"), order: gp.order ?? i, createdAt: gp.createdDateTime ?? page.createdAt });
        // Stand nur mit geladenem Inhalt übernehmen – sonst hielte der nächste Abgleich die Seite für bekannt und sie
        // bliebe dauerhaft leer (höchstens 60 Inhalte je Abgleich)
        // nur gelistet (Inhalt kommt beim Öffnen, #307): Stand aus der Liste, nie leer (Anzeige „Stand aus OneNote“)
        if (!page.updatedAt) page.updatedAt = gp.lastModifiedDateTime ?? gp.createdDateTime ?? page.updatedAt;
        if (gp.content !== undefined) {
          page.updatedAt = gp.lastModifiedDateTime ?? page.updatedAt;
          page.blocks = oneNoteHtmlToBlocks(gp.content, page.id, oneNoteBase(nbp.owner));
          count("pages");
        }
        page.graph = { id: gp.id, webUrl: gp.links?.oneNoteWebUrl?.href, clientUrl: gp.links?.oneNoteClientUrl?.href, extra: { owner: nbp.owner } };
      });
    });
  }
  const owners = new Set(list.map((n) => n.owner));
  // OneNote listet Neues verzögert: eben hier Angelegtes bleibt (Schonfrist), ebenso Einträge mit eigener Änderung unterwegs
  const keep = (x: { id: ID; graph?: GraphRef }, seen: Set<string>) => !x.graph || seen.has(x.graph.id) || !owners.has(x.graph.extra?.owner ?? "me") || unconfirmed(x) || !free(x);
  if (partial) {
    // nur ein Notizbuch bzw. ein Abschnitt gelesen (#307): Weggefallenes nur innerhalb des Gelesenen, alles andere bleibt
    const readSec = new Set(s.sections.filter((x) => x.graph && seenSec.has(x.graph.id)).map((x) => x.id));
    const wholeNb = new Set(list.filter((n) => !n.partialSections).map((n) => n.notebook.id));
    const wholeLocal = new Set(s.notebooks.filter((n) => n.graph && wholeNb.has(n.graph.id)).map((n) => n.id));
    s.sections = s.sections.filter((x) => !wholeLocal.has(x.notebookId) || keep(x, seenSec));
    s.pages = s.pages.filter((x) => !readSec.has(x.sectionId) || keep(x, seenPage));
    return;
  }
  s.notebooks = s.notebooks.filter((x) => keep(x, seenNb));
  s.sections = s.sections.filter((x) => keep(x, seenSec));
  s.pages = s.pages.filter((x) => keep(x, seenPage));
}

/** Notizen eines Projekts (bzw. alle Notizbücher) nach dem Klick auf „Notizen“ übernehmen (#307) */
export function applyNotesRead(s: State, list: NotebookPull[], partial: boolean) {
  applyNotebooks(s, list, s.me, () => undefined, partial);
  linkProjects(s);
}

// ---------------------------------------------------------------- Projekte (Ordner + .bergwork/projekt.json)

/**
 * Überordner (Hauptablage, persönlicher Projektordner) an neuem Ort (#333): Ablagen darunter mitziehen, eine Zeile ins
 * Protokoll. Der Ordner selbst wird vom Aufrufer gesetzt.
 */
function mainMoved(s: State, from: StorageLocation, to: StorageLocation) {
  if (samePath(from.path, to.path)) return;
  const n = rebaseStorages(s, from, to);
  // i18n-ignore (Protokoll, ohne Pfad)
  appLog("info", "ablage", `Hauptablage umbenannt bzw. verschoben – Pfade neu zugeordnet (${n} Ablagen)`);
}

/** Zuletzt gemeldete abweichende Bibliotheks-Adresse je Überordner (nur bei Änderung ins Protokoll) */
const urlNoted = new Map<string, string>();

/**
 * Ort des Überordners aus dem Abgleich (`mainAt`: Name und Elternpfad, wie Microsoft 365 sie nennt) mit dem gemerkten
 * vergleichen (#333). Das Delta meldet einen umbenannten bzw. verschobenen Überordner oder Ordner darüber nicht; der
 * OneDrive-Client benennt auf der Platte aber sofort um. Gleiche IDs, anderer Pfad → neuer Ort, Ablagen darunter folgen.
 * Eine geänderte Bibliotheks-Adresse (Site umbenannt) nur ins Protokoll: der Sync-Eintrag des OneDrive-Clients trägt
 * dann oft noch die alte (platform/filesync.ts vergleicht die Sync-Einträge).
 */
function followMain(s: State, cur: StorageLocation, drive: ProjectsDrivePull, set: (next: StorageLocation) => void) {
  const at = drive.mainAt;
  if (!at) return;
  if (mainPathChanged(cur, { driveId: drive.driveId, itemId: drive.folderId, path: at.path })) {
    const next = storageAtHome(cur, { driveId: drive.driveId, itemId: drive.folderId, path: at.path });
    if (next) {
      mainMoved(s, cur, next);
      set(next);
    }
  }
  const key = `${drive.driveId}:${drive.folderId}`;
  const changed = libraryUrlChanged(cur, at) ? (at.webUrl ?? "") : "";
  if ((urlNoted.get(key) ?? "") === changed) return;
  urlNoted.set(key, changed);
  // i18n-ignore (Protokoll, ohne Adresse)
  if (changed) appLog("warn", "ablage", "Bibliotheks-Adresse der Hauptablage geändert (Site bzw. Bibliothek umbenannt?) – gemerkte Adresse bleibt, Sync-Einträge prüfen");
}

/**
 * Ein Projekt-Überordner (domain/project-bases.ts): Firmen-Hauptablage (`baseId` fehlt) oder persönlicher Überordner.
 * Gleiche Logik für beide; Aufräumen betrifft nur Projekte und Gruppen DIESES Überordners.
 */
function applyProjects(s: State, drive: ProjectsDrivePull, base: StorageLocation, baseId: ID | undefined, count: (k: string, n?: number) => void, renamed: NonNullable<ApplyResult["renamed"]>) {
  const mineBase = (p: { baseId?: ID }) => (p.baseId ?? undefined) === baseId;
  const candidates = [];
  const seenFolders = new Set<string>();
  // Projekte N Ebenen tiefer: Gruppen aus den gelesenen Ordnern (domain/project-depth.ts); Pfad je Ordner-ID
  const pathOf = new Map<string, string[]>([[drive.folderId, []]]);
  const groupSplit: DepthSplit = { groups: [], projects: [] };
  for (const g of drive.groups ?? []) {
    const parent = g.parentReference?.id ?? drive.folderId;
    const path = [...(pathOf.get(parent) ?? []), g.name];
    pathOf.set(g.id, path);
    groupSplit.groups.push({ node: { id: g.id, name: g.name, webUrl: g.webUrl }, parentId: parent === drive.folderId ? null : parent, path });
  }
  const groupIds = applyGroups(s, base, groupSplit, (id) => !free({ id }), { driveId: drive.driveId }, baseId);
  const unread = new Set(drive.unread ?? []);
  const readParents = new Set([drive.folderId, ...(drive.groups ?? []).map((g) => g.id)].filter((id) => !unread.has(id)));
  // je Ordner ein Griff statt einer Suche über alle Projekte und Wurzeln (2000 Projekte: sonst quadratisch im Entwurf)
  const index = folderIndex(s);
  // Projekte, deren Ordner dieses Gerät lokal angelegt hat und den OneDrive gerade hochlädt (lokal zuerst, graph/exec.ts
  // `project.folder`): über den Pfad zuordnen statt als zweites (Ordner-)Projekt aufzunehmen
  const awaiting = new Map<string, Project>();
  for (const p of s.projects) {
    if (p.folderOnly || p.graph?.extra?.folderId || !mineBase(p)) continue;
    const loc = s.fileRoots.find((r) => r.id === `root:${p.id}` && !r.linked)?.storage;
    if (loc && loc.kind !== "network" && normScopeUrl(loc.url) === normScopeUrl(base.url)) awaiting.set(loc.path.split("/").filter(Boolean).join("/").toLowerCase(), p);
  }
  for (const folder of drive.folders) {
    seenFolders.add(folder.id);
    const parentFolder = folder.parentReference?.id && pathOf.has(folder.parentReference.id) ? folder.parentReference.id : drive.folderId;
    const folderPath = [...(pathOf.get(parentFolder) ?? []), folder.name].join("/");
    // „Nicht mehr als Projekt führen“ (domain/release-project.ts): persönlich gelöst – nicht wieder aufnehmen; kommt der
    // Merker von einem anderen eigenen Gerät, auch hier lösen (nur lokal, nichts in Microsoft 365)
    if (isReleased(s, [itemKey(drive.driveId, folder.id), placeKey(existingChild(base, folderPath))])) {
      const gone = s.projects.filter((p) => p.graph?.extra?.folderId === folder.id).map((p) => p.id);
      if (gone.length && detachProjects(s, gone).projects.length) count("projects");
      index.drop(gone);
      continue;
    }
    const meta = drive.metas[folder.id];
    let project = index.byFolder(folder.id);
    const waiting = !project ? awaiting.get(existingChild(base, folderPath).path.split("/").filter(Boolean).join("/").toLowerCase()) : undefined;
    if (waiting) {
      awaiting.delete(existingChild(base, folderPath).path.split("/").filter(Boolean).join("/").toLowerCase());
      waiting.graph = { id: waiting.graph?.id ?? "", ...waiting.graph, webUrl: folder.webUrl, extra: { ...(waiting.graph?.extra ?? {}), folderId: folder.id, driveId: drive.driveId, parentId: parentFolder, mainId: drive.folderId } };
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "ablage", `Projektordner ${kurz(waiting.id)}: in Microsoft 365 angekommen (Abgleich), übernommen`);
      index.addProject(waiting);
      project = waiting;
      count("projects");
    }
    // Bezeichnung, die dieses Gerät bisher kannte (Outlook-Ordner ziehen nach einer Explorer-Umbenennung mit)
    let known = project?.name;
    // neuere Bauart: wie ein Ordner ohne lesbare Projektdatei behandeln (bekannter Stand bleibt, nichts wird geschrieben)
    if (meta?.json && checkNewer(s, meta.json, "projekt.json", tr("stand.file.project", { name: folder.name }), `project:${folder.id}`, meta.item.lastModifiedBy)) {
      if (project) project.graph = { ...project.graph!, id: meta.item.id, etag: project.graph?.etag, webUrl: folder.webUrl };
      continue;
    }
    if (meta?.json) {
      const raw = meta.json as Partial<ProjectDoc>;
      const before = project ?? (typeof raw.id === "string" ? index.project(raw.id) : undefined);
      const doc = checked<ProjectDoc>("projekt.json", raw, before ? projectToDoc(s, before) : null, meta.item, folder.name);
      // ohne gültige ID (von Hand gelöscht): die bekannte, sonst die des Ordners
      if (!doc.id) doc.id = before?.id ?? localId("pf", folder.id);
      const existing = before;
      known ??= existing?.name;
      let pending = false;
      if (existing && !free(existing)) {
        // eigene Änderung noch unterwegs (z. B. Umbenennen): der lokale Stand gewinnt, nur die Verweise auffrischen
        project = existing;
        pending = true;
      } else {
        // Bezeichnung = Ordnername: kommt aus dem Ordner, nicht aus der (evtl. älteren) Datei
        const next = { ...projectFromDoc(doc, existing), name: folder.name };
        if (!existing) {
          s.projects.push(next);
          count("projects");
        } else if (JSON.stringify(existing) !== JSON.stringify({ ...existing, ...next })) {
          Object.assign(existing, next);
          count("projects");
        }
        project = existing ?? next;
      }
      // projekt.json da: kein schlankes Ordner-Projekt mehr (die Bergwork-Daten gelten)
      delete project.folderOnly;
      // parentId: in welchem gelesenen Ordner das Projekt liegt – nur dort darf sein Fehlen „verschwunden“ heißen
      // mainId: gelesener Hauptordner – auch nach Ändern der Tiefe weiß das Projekt, wo es herkam
      const extra: Record<string, string> = { folderId: folder.id, driveId: drive.driveId, parentId: parentFolder, mainId: drive.folderId };
      for (const [k, v] of Object.entries(doc.m365)) if (typeof v === "string") extra[k] = v;
      for (const [addr, fid] of Object.entries(doc.m365.outlookFolders ?? {})) extra[`outlook:${addr}`] = fid;
      // welche Verweise die Datei selbst nennt (auch „none“): Grundlage der Heilung (graph/m365-heal.ts) – `extra` allein
      // taugt nicht, der Abgleich setzt z. B. den Plan über den Namen wieder ein, auch wenn die Datei ihn verloren hat
      extra.m365Read = m365ReadOf(doc.m365);
      // Eigene Änderung unterwegs: der eigene Plan bleibt, wenn die gelesene Datei keinen oder einen anderen nennt – eine
      // projekt.json von einem Kollegen mit 0.1.19 hängte das Projekt sonst an seinen Plan, und die eigenen, eben
      // angelegten Aufgaben galten als „in Planner gelöscht“. Nach dem Schreiben wird je Eintrag zusammengeführt; ein
      // zweiter Plan bleibt sichtbar und lässt sich zusammenführen (applyPlans)
      // Gleiches für alle eigenen Verweise, die die Datei (noch) nicht nennt (Liste, Kanal …)
      if (pending) for (const [k, v] of Object.entries(project.graph?.extra ?? {})) if (!(k in extra)) extra[k] = v;
      const ownPlan = pending ? project.graph?.extra?.planId : undefined;
      if (ownPlan && extra.planId !== ownPlan) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("info", "abgleich", `projekt.json ${kurz(folder.id)} nennt ${extra.planId ? `Plan ${kurz(extra.planId)}` : "keinen Plan"}, eigene Änderung steht aus – eigener Plan ${kurz(ownPlan)} bleibt`);
        extra.planId = ownPlan;
        const ownEtag = project.graph?.extra?.planEtag;
        if (ownEtag) extra.planEtag = ownEtag;
        else delete extra.planEtag;
      }
      // Mit eigener Änderung unterwegs den alten ETag behalten: sonst schriebe sie mit dem neuen ETag ohne 412 über die
      // fremde Fassung, deren Inhalt hier nicht übernommen wurde (Team-Geltung 0.1.20)
      project.graph = { id: meta.item.id, etag: pending ? project.graph?.etag : meta.item.eTag, webUrl: folder.webUrl, extra };
      index.addProject(project);
    } else if (meta && project) {
      project.graph = { ...project.graph!, id: meta.item.id, etag: meta.item.eTag, webUrl: folder.webUrl };
    } else if (!project) {
      const prev = baseId ? undefined : s.folderCandidates?.find((c) => c.name === folder.name);
      // Rückmeldung 20.11.2026: jeder Ordner der Hauptablage ist ein Projekt (Bezeichnung = Ordnername, ohne Ankreuzen);
      // nur früher ausdrücklich mit „Kein Projekt“ ausgeblendete bleiben Vorschlag
      if (prev?.ignored) {
        candidates.push({
          id: prev.id,
          name: folder.name,
          storage: childStorage(base, folder.name),
          modifiedAt: folder.lastModifiedDateTime ?? "",
          modifiedBy: personOf(s, folder.lastModifiedBy?.user?.id, folder.lastModifiedBy?.user?.email) ?? s.me,
          folders: prev.folders,
          files: prev.files,
          ignored: true,
        });
        continue;
      }
      project = adoptMainFolder(s, base, { projectId: localId("pf", folder.id), name: folder.name, modifiedAt: folder.lastModifiedDateTime, graph: { folderId: folder.id, driveId: drive.driveId, parentId: parentFolder, webUrl: folder.webUrl } }, undefined, index);
      if (baseId) project.baseId = baseId;
      count("projects");
    }
    // Bezeichnung = Ordnername, beide Richtungen (Rückmeldung 20.11.2026): im Explorer umbenannt → hier umbenannt, für
    // jedes Projekt (auch mit projekt.json). Steht eine eigene Umbenennung noch aus, gewinnt sie (`project.rename`
    // benennt den Ordner gleich um).
    if (free(project) && project.name !== folder.name) {
      project.name = folder.name;
      count("projects");
    }
    if (known !== undefined && known !== project.name && free(project)) renamed.push({ projectId: project.id, from: known });
    // Gruppe = Elternordner (im Explorer verschoben → hier verschoben; eigene Verschiebung unterwegs gewinnt)
    if (free(project)) {
      const groupId = groupIds.get(parentFolder);
      if ((project.groupId ?? undefined) !== groupId) {
        if (groupId) project.groupId = groupId;
        else delete project.groupId;
        count("projects");
      }
      if (project.graph?.extra) Object.assign(project.graph.extra, { parentId: parentFolder, mainId: drive.folderId });
    }
    // Projektordner = Ablage-Wurzel (Name 1:1 wie gelesen)
    const rootId = `root:${project.id}`;
    let root = index.root(rootId);
    if (!root) {
      root = { id: rootId, kind: "project", projectId: project.id, label: project.name };
      s.fileRoots.push(root);
      index.addRoot(root);
    }
    if (free(project)) setStorageOf(root, existingChild(base, folderPath));
    root.label = project.name;
    root.graph = { id: folder.id, webUrl: folder.webUrl, extra: { driveId: drive.driveId } };
    // Ordner wieder da (aus dem Papierkorb, zurückverschoben; gleiche Ordner-ID): Projekt wieder aktiv
    if (folderBack(s, project)) count("projects");
  }
  if (!baseId) s.folderCandidates = candidates;
  if (dropAsleepElsewhere(s, (p) => !mineBase(p) || (readParents.has(p.graph?.extra?.parentId ?? "") && p.graph?.extra?.driveId === drive.driveId))) count("projects");
  // Ordner verschwunden (gelöscht/verschoben): Projekt archivieren statt löschen – aber nur, wenn es in genau diesem
  // gelesenen Ordner lag. Projekte in anderen Bibliotheken/tieferen Ordnern oder nach einem Wechsel der Hauptablage
  // fehlen hier nur, weil hier nicht gelesen wird (Audit Projekte D, 20.11.2026)
  // Unberührte Ordner-Projekte verschwinden mit ihrem Ordner (domain/folder-projects.ts folderVanished).
  const here = s.projects.filter((p) => {
    const x = p.graph?.extra;
    return mineBase(p) && !!x?.folderId && !unread.has(x.parentId ?? "") && (readParents.has(x.parentId ?? "") || x.mainId === drive.folderId) && x.driveId === drive.driveId && !p.archived;
  });
  const vanished = here.filter((p) => !seenFolders.has(p.graph!.extra!.folderId!) && free(p));
  // auf einmal viele weg: eher nicht erreichbar (Rechte, Bibliothek getauscht) als gelöscht – nichts archivieren
  if (looksUnreachable(here.length, vanished.length)) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "projektordner", `${vanished.length} von ${here.length} Projektordnern fehlen auf einmal – nicht archiviert`);
    return;
  }
  // #357: nicht still archivieren – archiviert ist nur, was projekt.json sagt bzw. ein Kollege mit „Projekt löschen…“
  // gelöscht hat (Teamdatei geloescht.json); sonst bleibt das Projekt aktiv mit „in Microsoft 365 gelöscht“
  const n = folderVanished(s, vanished.map((p) => p.id), undefined, (p) => !deletedByColleague(s, p));
  if (n) count("projects", n);
  // Löschung durch einen Kollegen erst nach dem Ordner gelesen: jetzt wie dort archivieren (bewusst gelöscht).
  // Ob ein verschwundener Ordner gelöscht ist oder nur woanders liegt, prüft danach graph/projektordner-pruefen.ts
  for (const p of s.projects)
    if (!p.archived && p.vanishedAt && deletedByColleague(s, p)) {
      p.archived = true;
      count("projects");
    }
  // auf einem anderen eigenen Gerät mit „Projekt löschen…“ gelöscht: hier nicht ins Archiv, sondern ebenfalls lösen
  if (dropOwnDeleted(s, detachProjects)) count("projects");
}

/**
 * Darf ein Microsoft-365-Objekt (Outlook-Ordner, Kanal, Notizbuch, Plan, To-Do-Liste) diesem Projekt über den
 * gleichen Namen zugeordnet werden? Nur als Rückfall für Projekte mit projekt.json, deren gespeicherte ID fehlt
 * (z. B. Gerät während des Anlegens beendet). Projekte, die nur aus einem Ordner bestehen, bekommen nie still einen
 * gleichnamigen Plan oder Kanal – sonst hinge an „Marketing“ plötzlich der Plan „Marketing“ des Teams.
 */
const byName = (p: Project) => !p.folderOnly && !!p.graph?.id;


/** Kanal, Notizbuch/Abschnitt, Plan ↔ Projekt über die gespeicherten Graph-IDs bzw. den Namen */
function linkProjects(s: State) {
  for (const p of s.projects) {
    const x = p.graph?.extra ?? {};
    const label = projectTitle(p, s);
    const ch =
      s.channels.find((c) => c.kind === "channel" && x.channelId && c.graph?.id === x.channelId) ??
      // gleicher Name oder Beschreibung „Projekt …“ nur ohne gespeicherte Wahl („none“ = bewusst kein Kanal); sichtbar als
      // „gleicher Name · ändern“, nie gespeichert. Ordner-Projekte nie still (Rückmeldung 20.11.2026, graph/ableitungen.test.ts):
      // dort schlägt der Chat-Reiter den Kanal nur vor (features/chat/ChatView.tsx)
      (byName(p) && !x.channelId && !s.channels.some((c) => c.id === p.teamsChannelId) ? channelByName(s, label) : undefined);
    if (ch) {
      ch.projectId = p.id;
      p.teamsChannelId = ch.id;
    }
    const nb =
      s.notebooks.find((n) => x.notebookId && n.graph?.id === x.notebookId) ??
      (byName(p) && !x.notebookId && !x.sectionId ? s.notebooks.find((n) => n.scope !== "personal" && !n.projectId && n.name === label) : undefined);
    const sec = s.sections.find((n) => x.sectionId && n.graph?.id === x.sectionId);
    if (sec) {
      p.noteSectionId = sec.id;
      p.notebookId = sec.notebookId;
    } else if (nb) {
      nb.scope = "project";
      nb.projectId = p.id;
      p.notebookId = nb.id;
    }
  }
}

// ---------------------------------------------------------------- Planner

/** Pläne des Teams: erst die zugeordneten, dann zweite Pläne desselben Projekts (sichtbar und gemeldet) */
function applyPlans(s: State, plans: PlanPull[], count: (k: string, n?: number) => void, listed: Set<string> = new Set(plans.map((x) => x.plan.id))) {
  const rest = plans.filter((pull) => !applyPlan(s, pull, count));
  const before = s.graph?.duplicatePlans ?? {};
  const found: Record<ID, DuplicatePlan[]> = {};
  // bekannter zweiter Plan, der nur diesmal nicht gelesen wurde (gedrosselt): bleibt, wie er war
  for (const [projectId, list] of Object.entries(before)) for (const d of list) if (listed.has(d.id) && !plans.some((x) => x.plan.id === d.id)) (found[projectId] ??= []).push(d);
  for (const pull of rest) {
    const project = ownerOfSecondPlan(s, pull, plans);
    if (!project) continue;
    applySecondPlan(s, pull, project, count);
    const merging = before[project.id]?.find((x) => x.id === pull.plan.id)?.merging;
    (found[project.id] ??= []).push({ id: pull.plan.id, title: pull.plan.title, etag: pull.plan["@odata.etag"], buckets: pull.buckets.map((b) => ({ id: b.id, name: b.name })), tasks: pull.tasks.length, ...(merging ? { merging } : {}) });
  }
  // bekannter zweiter Plan nicht mehr da (zusammengeführt und gelöscht, auf einem anderen Gerät): seine Aufgaben sind weg
  // bzw. stehen schon als Kopie im Plan des Projekts. Fehlt er nur in einem gestörten Abgleich, holt der nächste sie zurück
  const vanished = new Set(Object.values(before).flatMap((list) => list.filter((d) => !listed.has(d.id)).map((d) => d.id)));
  if (vanished.size)
    for (const t of s.tasks)
      if (t.graph?.extra?.planId && vanished.has(t.graph.extra.planId) && !t.deleted && free(t)) {
        t.deleted = true;
        noteGone(`zweiter Plan ${kurz(t.graph.extra.planId)} (nicht mehr da)`, "tasks"); // i18n-ignore (Protokoll)
        count("tasks");
      }
  if (JSON.stringify(found) === JSON.stringify(before)) return;
  s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, duplicatePlans: Object.keys(found).length ? found : undefined };
  if (!s.graph.duplicatePlans) delete s.graph.duplicatePlans;
}

function applyPlan(s: State, pull: PlanPull, count: (k: string, n?: number) => void): boolean {
  const project =
    s.projects.find((p) => p.graph?.extra?.planId === pull.plan.id) ?? s.projects.find((p) => byName(p) && !p.graph?.extra?.planId && pull.plan.title === projectTitle(p, s));
  if (!project) return false;
  project.graph = { ...(project.graph ?? { id: "" }), extra: { ...(project.graph?.extra ?? {}), planId: pull.plan.id, planEtag: pull.plan["@odata.etag"] ?? "" } };

  const sortedBuckets = [...pull.buckets].sort((a, b) => (a.orderHint < b.orderHint ? -1 : a.orderHint > b.orderHint ? 1 : 0));
  const bucketIds = new Map<string, ID>();
  // Eigene Buckets, die noch nicht in Planner stehen (Neuanlage unterwegs, offline, gescheitert): ein gleichnamiger
  // Planner-Bucket ist derselbe Status (anderes Gerät, Kollege oder früherer Versuch hat ihn angelegt) – verknüpfen statt
  // daneben stellen; die eigene Neuanlage findet ihn dann verknüpft (Rückmeldung 23.11.2026: Buckets doppelt)
  const unlinked = s.buckets.filter((b) => b.projectId === project.id && !b.graph).sort((a, b) => a.order - b.order);
  sortedBuckets.forEach((g, order) => {
    let b: Bucket | undefined = s.buckets.find((x) => x.graph?.id === g.id);
    if (!b) {
      const i = unlinked.findIndex((x) => bucketKey(x.name) === bucketKey(g.name));
      if (i >= 0) {
        b = unlinked.splice(i, 1)[0]!;
        b.graph = { id: g.id, etag: g["@odata.etag"], extra: { orderHint: g.orderHint } };
        if (!free(b)) {
          bucketIds.set(g.id, b.id);
          return;
        }
      }
    }
    if (b && !free(b)) {
      bucketIds.set(g.id, b.id);
      return;
    }
    if (!b) {
      // Bedeutung steht in projekt.json (applyStatusDocs); fehlt sie, nur ein Vorschlag zum Bestätigen
      b = { id: localId("b", g.id), projectId: project.id, name: g.name, ...guessStatus(g.name, order, sortedBuckets.length), order };
      s.buckets.push(b);
      count("buckets");
    }
    Object.assign(b, { projectId: project.id, name: g.name, order });
    b.graph = { id: g.id, etag: g["@odata.etag"], extra: { orderHint: g.orderHint } };
    bucketIds.set(g.id, b.id);
  });
  const seenBuckets = new Set(pull.buckets.map((b) => b.id));
  const where = `Plan ${kurz(pull.plan.id)} (Projekt ${kurz(project.id)})`; // i18n-ignore (Protokoll)
  s.buckets = s.buckets.filter((b) => {
    if (b.projectId !== project.id || !b.graph || seenBuckets.has(b.graph.id) || !free(b)) return true;
    // eben hier angelegt, Planner listet ihn noch nicht: bleibt (Schonfrist)
    noteGone(where, unconfirmed(b) ? "keptBuckets" : "buckets");
    return unconfirmed(b);
  });
  // Zwei lokale Buckets mit derselben Planner-ID (Abgleich las den Bucket, bevor die eigene Neuanlage ihre Antwort
  // eintrug): einer bleibt, Aufgaben wandern lokal hinüber – in Planner ist es ohnehin derselbe Bucket
  const byGraph = new Map<string, Bucket>();
  const twins = new Map<ID, ID>();
  for (const b of s.buckets.filter((x) => x.projectId === project.id && x.graph).sort((a, c) => a.order - c.order)) {
    const first = byGraph.get(b.graph!.id);
    if (!first) byGraph.set(b.graph!.id, b);
    else if (free(b)) twins.set(b.id, first.id);
  }
  if (twins.size) {
    for (const t of s.tasks) if (twins.has(t.bucketId)) t.bucketId = twins.get(t.bucketId)!;
    s.buckets = s.buckets.filter((b) => !twins.has(b.id));
  }
  normalizeDefault(s.buckets.filter((b) => b.projectId === project.id).sort((a, b) => a.order - b.order));

  applyPlanTasks(s, project, pull, (gBucket) => bucketIds.get(gBucket), count);
  return true;
}

/**
 * Aufgaben eines Plans übernehmen; `bucketOf`: lokaler Bucket zu einem Planner-Bucket des Plans. `partial` (Schnellweg,
 * `applyPlannerTasks`): `pull.tasks` sind nur einzelne Aufgaben – nichts als gelöscht markieren, Reihenfolge nicht aus
 * dieser Teilliste
 */
function applyPlanTasks(s: State, project: Project, pull: PlanPull, bucketOf: (gBucket: string) => ID | undefined, count: (k: string, n?: number) => void, partial = false) {
  const byBucket = new Map<string, typeof pull.tasks>();
  for (const t of pull.tasks) byBucket.set(t.bucketId, [...(byBucket.get(t.bucketId) ?? []), t]);
  for (const list of byBucket.values()) list.sort((a, b) => ((a.orderHint ?? "") < (b.orderHint ?? "") ? -1 : 1));
  const seen = new Set<string>();
  for (const [gBucket, list] of byBucket) {
    list.forEach((g, order) => {
      seen.add(g.id);
      const bucketId = bucketOf(gBucket);
      if (!bucketId) return;
      const d = pull.details[g.id];
      const existing = s.tasks.find((x) => x.graph?.id === g.id);
      if (!free(existing)) return;
      // Eigene Neuanlage, deren Antwort verloren ging (504, Verbindung weg, App beendet): Planner hat sie schon, die
      // lokale Aufgabe wartet noch ohne ID in der Warteschlange. Nicht als zweite Aufgabe übernehmen – der nächste
      // Versuch sucht sie (exec.ts `task.create`, Ausgang unklar) und verknüpft sie (Spur L 26.11., Neustart-Vertrag)
      // Nur Aufgaben, die ich selbst angelegt habe: die gleichnamige eines Kollegen kommt sofort (Rückmeldung 26.11.)
      if (!existing && createdByMe(g, s.people.find((p) => p.id === s.me)?.graph?.id) && s.tasks.some((x) => !x.graph && !x.deleted && x.projectId === project.id && x.title === g.title && pending.has(x.id))) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `Planner-Aufgabe ${kurz(g.id)} wartet auf die eigene Neuanlage (Antwort verloren), nicht doppelt übernommen`);
        return;
      }
      const people = Object.keys(g.assignments ?? {}).map((uid) => personOf(s, uid)!);
      // Zuständige, die (noch) nicht unter „Mitarbeiter“ stehen (ohne Teamrollen): Platzhalter statt unsichtbar;
      // Name kommt nach, sobald Chat/Team sie kennt (addColleagues, upsertPerson)
      for (const uid of Object.keys(g.assignments ?? {})) if (!s.people.some((p) => p.graph?.id === uid)) s.people.push({ id: personId(uid), name: plannerColleague(), initials: "?", email: "", title: "", graph: { id: uid } });
      const externals = (existing?.assigneeIds ?? []).filter((id) => !s.people.some((p) => p.id === id));
      const checklist = Object.entries(d?.checklist ?? {})
        .filter((e): e is [string, { title: string; isChecked: boolean; orderHint?: string }] => !!e[1])
        .sort((a, b) => ((a[1].orderHint ?? "") < (b[1].orderHint ?? "") ? 1 : -1))
        .map(([key, item]) => ({ id: existing?.checklist.find((c) => c.id === key || guidFrom(c.id) === key)?.id ?? key, text: item.title, done: item.isChecked }));
      const task: Task = {
        ...(existing ?? { createdAt: g.createdDateTime ?? new Date().toISOString() }),
        id: existing?.id ?? localId("t", g.id),
        projectId: project.id,
        bucketId,
        title: g.title,
        notes: d?.description ?? existing?.notes ?? "",
        // einmal je Person (Audit Aufgaben #13: unbekannte Zuständige standen doppelt da – als Person und als Extern)
        assigneeIds: [...new Set([...people, ...externals])],
        // wer sie angelegt hat, aus Microsoft 365 (zweites Gerät, Kollegen: „selbst angelegt“ ohne lokalen Verlauf)
        createdBy: g.createdBy?.user?.id ? personOf(s, g.createdBy.user.id) : existing?.createdBy,
        due: g.dueDateTime ? dayKey(g.dueDateTime) : undefined,
        color: colorFromCategories(g.appliedCategories, [existing?.color]),
        order: partial ? existing?.order ?? 0 : order,
        checklist: d ? checklist : existing?.checklist ?? [],
        completedAt: g.percentComplete >= 100 ? g.completedDateTime ?? existing?.completedAt ?? new Date().toISOString() : undefined,
        priority: priorityFromGraph(g.priority),
        deleted: undefined,
        graph: { id: g.id, etag: g["@odata.etag"], detailsEtag: d?.["@odata.etag"] ?? existing?.graph?.detailsEtag, extra: { orderHint: g.orderHint ?? "", planId: pull.plan.id } },
      } as Task;
      for (const k of Object.keys(task) as (keyof Task)[]) if (task[k] === undefined) delete task[k];
      // Verweise der Details (Dateien, Links) – zusammengeführt nach projekt.json (applyRemoteAttachments)
      if (d) remoteAtts.set(task.id, plannerRemote(d.references));
      if (!existing) {
        s.tasks.push(task);
        count("tasks");
      } else if (JSON.stringify(existing) !== JSON.stringify(task)) {
        for (const k of Object.keys(existing) as (keyof Task)[]) if (!(k in task)) delete existing[k];
        Object.assign(existing, task);
        count("tasks");
      }
    });
  }
  // Teilliste: Fehlendes ist nur ungelesen, nicht gelöscht (Löschen bleibt beim vollen Lesen des Plans)
  if (partial) return;
  // In Planner gelöscht: als gelöscht markieren (Zeitbuchungen bleiben gültig)
  // nur Aufgaben dieses Plans: die eines zweiten Plans desselben Projekts (0.1.19) liest dessen eigener Durchlauf
  const where = `Plan ${kurz(pull.plan.id)} (Projekt ${kurz(project.id)})`; // i18n-ignore (Protokoll)
  for (const t of s.tasks) if (t.projectId === project.id && t.graph?.extra?.planId === pull.plan.id && !seen.has(t.graph.id) && !t.deleted && free(t)) {
    // eben hier angelegt, Planner listet sie noch nicht: bleibt (Schonfrist, `UNCONFIRMED_GRACE_MS`)
    if (unconfirmed(t)) {
      noteGone(where, "keptTasks");
      continue;
    }
    t.deleted = true;
    noteGone(where, "tasks");
    count("tasks");
  }
}

export interface PlannerTasksRead {
  tasks: GTask[];
  /** Details der gelesenen Aufgaben (fehlt = nicht gelesen: Notizen und Checkliste bleiben) */
  details: Record<string, GTaskDetails>;
}

export interface PlannerTasksResult {
  /** übernommene (neu angelegte oder geänderte) Aufgaben, Planner-IDs */
  applied: string[];
  /** wartende eigene Änderung: unverändert gelassen (die Warteschlange gewinnt, wie im vollen Abgleich) */
  kept: string[];
  /** Projekt bekannt, aber Bucket bzw. Plan nicht zuzuordnen (neuer Bucket, zweiter Plan): braucht das volle Lesen */
  unresolved: string[];
  /** Plan keinem Projekt zugeordnet: wird (wie im vollen Abgleich) nicht angelegt */
  ignored: string[];
}

/**
 * Schnellweg (#199, graph/sync.ts Planner-Puls): einzelne gelesene Planner-Aufgaben übernehmen – über dieselbe
 * Abbildung wie das volle Lesen (`applyPlanTasks`), aber nur anlegen oder aktualisieren. Nie löschen, nichts
 * Ungelesenes als weg behandeln; eigene wartende Änderungen (`pending`) bleiben unverändert, wie in `applySnapshot`.
 * Aufgaben aus Plänen ohne Projekt im Zustand werden nicht angelegt.
 */
export function applyPlannerTasks(s: State, read: PlannerTasksRead, options: Pick<ApplyOptions, "pending"> = {}): PlannerTasksResult {
  pending = options.pending ?? new Set();
  remoteAtts.clear();
  docAtts.clear();
  const conflicts = collectConflicts(s);
  const result: PlannerTasksResult = { applied: [], kept: [], unresolved: [], ignored: [] };
  const second = new Set(Object.values(s.graph?.duplicatePlans ?? {}).flatMap((list) => list.map((d) => d.id)));
  const byPlan = new Map<string, GTask[]>();
  for (const g of read.tasks) byPlan.set(g.planId, [...(byPlan.get(g.planId) ?? []), g]);
  /** lokaler Bucket → Plan, dessen Aufgaben darin neu zu reihen sind */
  const touchedBuckets = new Map<ID, string>();
  let changed = 0;
  const count = () => void (changed += 1);
  for (const [planId, tasks] of byPlan) {
    const project = s.projects.find((p) => p.graph?.extra?.planId === planId);
    if (!project) {
      // zweiter Plan eines Projekts: Zuordnung über die Bucket-Namen braucht den ganzen Plan
      (second.has(planId) ? result.unresolved : result.ignored).push(...tasks.map((g) => g.id));
      continue;
    }
    const bucketOf = (gBucket: string) => s.buckets.find((b) => b.projectId === project.id && b.graph?.id === gBucket)?.id;
    const usable: GTask[] = [];
    for (const g of tasks) {
      const existing = s.tasks.find((x) => x.graph?.id === g.id);
      if (existing && !free(existing)) result.kept.push(g.id);
      else if (!bucketOf(g.bucketId)) result.unresolved.push(g.id);
      else usable.push(g);
    }
    if (!usable.length) continue;
    const before = new Map(usable.map((g) => [g.id, JSON.stringify(s.tasks.find((x) => x.graph?.id === g.id) ?? null)]));
    for (const g of usable) {
      const old = s.tasks.find((x) => x.graph?.id === g.id);
      if (old) touchedBuckets.set(old.bucketId, planId);
    }
    applyPlanTasks(s, project, { plan: { id: planId, title: "" }, buckets: [], tasks: usable, details: read.details }, bucketOf, count, true);
    for (const g of usable) {
      const t = s.tasks.find((x) => x.graph?.id === g.id);
      if (t) touchedBuckets.set(t.bucketId, planId);
      if (t && JSON.stringify(t) !== before.get(g.id)) result.applied.push(g.id);
    }
  }
  // Reihenfolge wie im vollen Lesen: je Bucket nach dem orderHint aus Planner (nur freie Aufgaben bekommen eine neue Stelle)
  for (const [bucketId, planId] of touchedBuckets) {
    const list = s.tasks.filter((t) => t.bucketId === bucketId && !t.deleted && t.graph?.extra?.planId === planId).sort((a, b) => (((a.graph?.extra?.orderHint as string) ?? "") < ((b.graph?.extra?.orderHint as string) ?? "") ? -1 : 1));
    list.forEach((t, order) => {
      if (free(t) && t.order !== order) t.order = order;
    });
  }
  // Anhänge aus den Details (Dateien, Links) wie im vollen Lesen; projekt.json zieht der nächste volle Abgleich nach
  if (remoteAtts.size) applyRemoteAttachments(s, count);
  restoreConflicts(s, conflicts);
  return result;
}

/**
 * Zu welchem Projekt gehört ein Plan, der keinem Projekt zugeordnet ist, aber denselben Titel trägt wie ein Projekt,
 * dessen eigener Plan (aus projekt.json) im selben Team gelesen wurde? Das ist ein zweiter Plan desselben Projekts:
 * 0.1.19 legte ihn auf einem zweiten Gerät an, bevor es den ersten kannte (bestand-martin, Fund 3).
 */
function ownerOfSecondPlan(s: State, pull: PlanPull, all: PlanPull[]): Project | undefined {
  return s.projects.find((p) => {
    const own = p.graph?.extra?.planId;
    return !!own && own !== pull.plan.id && !p.archived && pull.plan.title === projectTitle(p, s) && all.some((x) => x.plan.id === own);
  });
}

/**
 * Zweiter Plan eines Projekts: seine Aufgaben erscheinen im Projekt (Status über den Bucket-Namen auf die Buckets des
 * Projekts abgebildet, sonst Startstatus), damit jedes Gerät sie sieht. Buckets legt er keine an.
 */
function applySecondPlan(s: State, pull: PlanPull, project: Project, count: (k: string, n?: number) => void) {
  const own = s.buckets.filter((b) => b.projectId === project.id).sort((a, b) => a.order - b.order);
  const byKey = new Map<string, ID>();
  for (const b of own) if (!byKey.has(bucketKey(b.name))) byKey.set(bucketKey(b.name), b.id);
  const start = (own.find((b) => b.isDefault) ?? own[0])?.id;
  const names = new Map(pull.buckets.map((b) => [b.id, b.name]));
  applyPlanTasks(s, project, pull, (gBucket) => byKey.get(bucketKey(names.get(gBucket) ?? "")) ?? start, count);
}

// ---------------------------------------------------------------- Dateien online

/** Nachgelesene Dateien neu entstandener Online-Ablagen übernehmen (#318, graph/pull.ts `pullNewOnlineRoots`) */
export function applyOnlineFiles(s: State, pulls: NonNullable<GraphSnapshot["files"]>, at = new Date().toISOString(), onlineRoots?: Set<ID>): void {
  for (const f of pulls) applyFiles(s, f, () => undefined, at, onlineRoots);
  deriveCompanyStorage(s);
}

/**
 * So lange bleibt der bisherige Inhalt eines Ordners, der nicht lesbar ist (403/404 auf seine Teilanfrage), den sein
 * Elternordner aber noch listet (#326): vorübergehend (Freigabe wird geändert, Conditional Access, verschoben) behält
 * IDs, Aufgaben-Anhänge, Favoriten und Herkunft; erst danach gilt fehlende Berechtigung als dauerhaft.
 */
export const UNLESBAR_FRIST_MS = 7 * 24 * 60 * 60_000;

/** So lange nach dem eigenen Löschen gilt ein noch gelisteter Eintrag als Nachlauf von SharePoint (ungemessen) */
const NOCH_GELISTET_MS = 10 * 60_000;

function applyFiles(s: State, pull: NonNullable<GraphSnapshot["files"]>[number], count: (k: string, n?: number) => void, at: string, onlineRoots?: Set<ID>) {
  const root = s.fileRoots.find((r) => r.id === pull.rootId);
  if (!root) return;
  const deferred = new Set(pull.deferred ?? []);
  const unreadable = new Set(pull.unreadable ?? []);
  // seit wann nicht lesbar (Merkmal am Ordner bzw. an der Ablage); wieder lesbar = Merkmal weg
  const since = (old: string | undefined) => (old && Date.parse(old) <= Date.parse(at) ? old : at);
  const fresh = (mark: string) => Date.parse(at) - Date.parse(mark) < UNLESBAR_FRIST_MS;
  const rootExtra: Record<string, string> = { ...(root.graph?.extra ?? {}), driveId: pull.driveId };
  if (unreadable.has(pull.rootItemId)) rootExtra.unlesbarSeit = since(root.graph?.extra?.unlesbarSeit);
  else delete rootExtra.unlesbarSeit;
  root.graph = { ...(root.graph ?? {}), id: pull.rootItemId, extra: rootExtra };
  // Windows-Abnahme 0.1.78 (#339): Die Unternehmensablage wird online gelesen und listet die ganze Bibliothek, auch den
  // Projektordner, den dieses Gerät lokal führt. Ein Ordner, den der Schreibschutz (#334) dort online angelegt hat, trägt
  // eine Graph-ID – bis 0.1.78 zog dieses Lesen ihn über die ID in die Unternehmensablage, seine Anhänge blieben in der
  // Projektablage ohne gültigen Elternordner zurück und wurden weder auf die Platte noch online abgelegt. Knoten einer
  // lokal geführten Ablage gehören ihr: weder übernehmen noch ein zweites Mal anlegen (samt allem darunter)
  const local = (f: FileNode | undefined) => !!f && !!onlineRoots && f.rootId !== pull.rootId && !onlineRoots.has(f.rootId) && s.fileRoots.some((r) => r.id === f.rootId);
  const byGraph = new Map<string, FileNode>();
  for (const f of s.files) if (f.graph?.id && !byGraph.has(f.graph.id)) byGraph.set(f.graph.id, f);
  const fremd = new Set<string>();
  for (const g of pull.items) if (local(byGraph.get(g.id)) || (g.parentReference?.id && fremd.has(g.parentReference.id))) fremd.add(g.id);
  const ids = new Map<string, ID>();
  for (const g of pull.items) ids.set(g.id, byGraph.get(g.id)?.id ?? localId("f", g.id));
  const seen = new Set<string>();
  for (const g of pull.items) {
    seen.add(g.id);
    if (fremd.has(g.id)) continue;
    const existing = byGraph.get(g.id);
    if (!free(existing)) continue;
    const parent = g.parentReference?.id;
    const node: FileNode = {
      ...(existing ?? {}),
      id: ids.get(g.id)!,
      rootId: pull.rootId,
      parentId: parent && parent !== pull.rootItemId ? ids.get(parent) ?? null : null,
      name: g.name,
      kind: g.folder ? "folder" : "file",
      mime: g.file?.mimeType,
      size: g.size,
      createdAt: g.createdDateTime ?? existing?.createdAt ?? "",
      modifiedAt: g.lastModifiedDateTime ?? existing?.modifiedAt ?? "",
      modifiedBy: personOf(s, g.lastModifiedBy?.user?.id, g.lastModifiedBy?.user?.email) ?? existing?.modifiedBy ?? s.me,
      graph: { id: g.id, etag: g.eTag, webUrl: g.webUrl, extra: { driveId: pull.driveId, ...(!g.folder && g.cTag ? { cTag: g.cTag } : {}), ...(deferred.has(g.id) ? { nichtGelesen: "1" } : {}), ...(unreadable.has(g.id) ? { unlesbarSeit: since(existing?.graph?.extra?.unlesbarSeit) } : {}) } },
    };
    // hier gelöscht, online zurückgeholt: wieder da. Kurz nach dem Löschen listet SharePoint es manchmal noch
    if (existing?.onlineGeloescht && (!existing.trashedAt || Date.parse(at) - Date.parse(existing.onlineGeloescht) >= NOCH_GELISTET_MS)) {
      delete node.onlineGeloescht;
      delete node.trashedAt;
    }
    const alt = existing?.graph;
    const geaendert = alt?.extra?.cTag && g.cTag ? alt.extra.cTag !== g.cTag : alt?.etag !== g.eTag;
    if (existing && geaendert && existing.content?.type !== "generated") delete node.content;
    for (const k of Object.keys(node) as (keyof FileNode)[]) if (node[k] === undefined) delete node[k];
    if (!existing) {
      s.files.push(node);
      count("files");
    } else if (JSON.stringify(existing) !== JSON.stringify(node)) {
      for (const k of Object.keys(existing) as (keyof FileNode)[]) if (!(k in node)) delete existing[k];
      Object.assign(existing, node);
      count("files");
    }
  }
  // nicht lesbare Ordner (#326): ihr bisheriger Teilbaum bleibt bis zur Frist, gleiche lokale IDs; listet der
  // Elternordner den Ordner nicht mehr, ist er nicht in `unreadable` und verschwindet samt Inhalt wie bisher
  const kept = new Set<ID>();
  if (unreadable.size) {
    const own = s.files.filter((f) => f.rootId === pull.rootId);
    const queue: (ID | null)[] = [];
    if (unreadable.has(pull.rootItemId) && fresh(rootExtra.unlesbarSeit!)) queue.push(null);
    for (const f of own) if (f.graph && unreadable.has(f.graph.id) && seen.has(f.graph.id) && fresh(f.graph.extra?.unlesbarSeit ?? at)) queue.push(f.id);
    const kids = new Map<ID | null, FileNode[]>();
    for (const f of own) kids.set(f.parentId ?? null, [...(kids.get(f.parentId ?? null) ?? []), f]);
    while (queue.length)
      for (const f of kids.get(queue.shift()!) ?? [])
        if (!kept.has(f.id)) {
          kept.add(f.id);
          if (f.kind === "folder") queue.push(f.id);
        }
  }
  const before = s.files.length;
  s.files = s.files.filter((f) => f.rootId !== pull.rootId || !f.graph || seen.has(f.graph.id) || kept.has(f.id) || !!f.trashedAt || !free(f));
  if (s.files.length !== before) count("files", before - s.files.length);
}

/**
 * Was der Planner-Abruf hergab (Aufgaben › Alle nennt die Lücke statt still weniger zu zeigen): kein Team, nicht
 * Mitglied, gesperrt, vorübergehend; dazu Firmenprojekte, deren Plan (aus projekt.json) nicht in der Liste stand –
 * Plan in einer anderen Gruppe oder für mich nicht freigegeben. Ohne Angabe (älterer Abgleich) bleibt der letzte Stand.
 */
function applyPlannerRead(s: State, snap: GraphSnapshot) {
  if (!snap.plannerRead) {
    if (s.graph?.tasksAccess) s.graph = { ...s.graph, tasksAccess: undefined };
    return;
  }
  const listed = new Set(snap.plansListed ?? (snap.plans ?? []).map((x) => x.plan.id));
  const missing = snap.plannerRead === "ok" ? s.projects.filter((p) => !p.archived && !p.baseId && p.graph?.extra?.planId && !listed.has(p.graph.extra.planId)).map((p) => p.id) : [];
  const team = snap.team?.displayName || s.company.teamName || undefined;
  const access = { read: snap.plannerRead, ...(team ? { team } : {}), ...(missing.length ? { missingPlans: missing } : {}) };
  if (JSON.stringify(s.graph?.tasksAccess) !== JSON.stringify(access)) s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, tasksAccess: access };
}

/** Lokale Projekt-ID eines Graph-Plans/-Kanals (für Tests und Ops) */
export const projectByExtra = (s: State, key: string, graphId: string): Project | undefined => s.projects.find((p) => p.graph?.extra?.[key] === graphId);

// ---------------------------------------------------------------- To Do (persönliche Konten)

/** Gespeicherte Listen-ID (sonst gleichnamige Liste, siehe `byName`) ↔ Projekt; To-Do-Status ↔ Status (Buckets nur in projekt.json) */
function applyTodo(s: State, pull: TodoPull, count: (k: string, n?: number) => void) {
  const project =
    s.projects.find((p) => p.graph?.extra?.todoListId === pull.list.id) ??
    s.projects.find((p) => byName(p) && !p.graph?.extra?.todoListId && pull.list.displayName === projectTitle(p, s));
  if (!project) return;
  project.graph = { ...(project.graph ?? { id: "" }), extra: { ...(project.graph?.extra ?? {}), todoListId: pull.list.id } };
  if (!s.buckets.some((b) => b.projectId === project.id))
    companyWorkflow(s).forEach((b, order) => s.buckets.push({ ...b, id: localId("b", `${pull.list.id}:${order}`), projectId: project.id, order }));
  const buckets = s.buckets.filter((b) => b.projectId === project.id).sort((a, b) => a.order - b.order);
  const bucketFor = (status: string, current?: ID) => (statusForTodo(buckets, status, buckets.find((b) => b.id === current)) ?? buckets[0]!).id;
  const seen = new Set<string>();
  pull.tasks.forEach((g, order) => {
    seen.add(g.id);
    const existing = s.tasks.find((x) => x.graph?.id === g.id);
    if (!free(existing)) return;
    // Eigene Neuanlage, deren Antwort verloren ging (504, Verbindung weg, App beendet): To Do hat sie schon, die lokale
    // Aufgabe wartet noch ohne ID in der Warteschlange – nicht als zweite übernehmen, der nächste Versuch verknüpft sie
    // (exec.ts `task.create`, Ausgang unklar). Die Liste ist die eigene des Projekts: alles darin ist von mir.
    if (!existing && s.tasks.some((x) => !x.graph && !x.deleted && x.projectId === project.id && x.title === g.title && pending.has(x.id))) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      logInfo("abgleich", `To-Do-Aufgabe ${kurz(g.id)} wartet auf die eigene Neuanlage (Antwort verloren), nicht doppelt übernommen`);
      return;
    }
    const task: Task = {
      ...(existing ?? { createdAt: g.createdDateTime ?? new Date().toISOString(), color: "default", assigneeIds: [s.me] }),
      id: existing?.id ?? localId("t", g.id),
      projectId: project.id,
      bucketId: bucketFor(g.status, existing?.bucketId),
      title: g.title,
      notes: g.body?.content?.trim() ?? "",
      due: g.dueDateTime ? dayKey(fromGraphTime(g.dueDateTime)) : undefined,
      order: existing?.order ?? order,
      checklist: (g.checklistItems ?? []).map((c) => ({ id: existing?.checklist.find((x) => x.id === c.id)?.id ?? c.id, text: c.displayName, done: c.isChecked })),
      completedAt: g.status === "completed" ? (g.completedDateTime ? fromGraphTime(g.completedDateTime) : existing?.completedAt ?? new Date().toISOString()) : undefined,
      priority: g.importance === "high" ? "important" : g.importance === "low" ? "low" : undefined,
      reminder: g.isReminderOn && g.reminderDateTime ? fromGraphTime(g.reminderDateTime) : undefined,
      deleted: undefined,
      graph: { id: g.id, etag: g["@odata.etag"], extra: { todoListId: pull.list.id } },
    } as Task;
    for (const k of Object.keys(task) as (keyof Task)[]) if (task[k] === undefined) delete task[k];
    // Dateien und Links der To-Do-Aufgabe (nur wenn beides gelesen ist)
    if (g.attachments && g.linkedResources)
      remoteAtts.set(task.id, [
        ...g.attachments.map((a) => ({ name: a.name ?? "", todo: { id: a.id, kind: "file" as const, ...(a.size !== undefined ? { size: a.size } : {}), ...(a.contentType ? { mime: a.contentType } : {}) } })),
        ...g.linkedResources.filter((l) => l.webUrl).map((l) => ({ name: l.displayName?.trim() || nameFromUrl(l.webUrl!), url: l.webUrl!, todo: { id: l.id, kind: "link" as const } })),
      ]);
    if (!existing) {
      s.tasks.push(task);
      count("tasks");
    } else if (JSON.stringify(existing) !== JSON.stringify(task)) {
      for (const k of Object.keys(existing) as (keyof Task)[]) if (!(k in task)) delete existing[k];
      Object.assign(existing, task);
      count("tasks");
    }
  });
  const where = `To-Do-Liste ${kurz(pull.list.id)} (Projekt ${kurz(project.id)})`; // i18n-ignore (Protokoll)
  for (const t of s.tasks)
    if (t.projectId === project.id && t.graph?.extra?.todoListId && !seen.has(t.graph.id) && !t.deleted && free(t)) {
      // eben hier angelegt, To Do listet sie noch nicht: bleibt (Schonfrist)
      if (unconfirmed(t)) {
        noteGone(where, "keptTasks");
        continue;
      }
      t.deleted = true;
      noteGone(where, "tasks");
      count("tasks");
    }
}

/**
 * Status-Definition aus .bergwork/projekt.json – so sehen alle Geräte und Kollegen dieselbe Bedeutung (kein Raten).
 * `local`: Projekte ohne Planner (To Do) – die Buckets selbst stehen nur in der Datei (vor dem Abgleich der Aufgaben).
 * `planner`: Bedeutung, Symbol, Farbe je Planner-Bucket (Name und Reihenfolge kommen aus Planner).
 */
function applyStatusDocs(s: State, snap: GraphSnapshot, mode: "local" | "planner") {
  for (const meta of Object.values(snap.projectsDrive?.metas ?? {})) {
    const doc = meta.json as ProjectDoc | null;
    const project = doc && s.projects.find((p) => p.id === doc.id);
    if (!project || !doc?.statuses?.length) continue;
    const planner = !!project.graph?.extra?.planId;
    if (mode === "local" && !planner) {
      const list = doc.statuses.filter((x) => x.id);
      if (!list.length) continue;
      const own = s.buckets.filter((b) => b.projectId === project.id);
      if (own.some((b) => !free(b))) continue;
      const keep = new Set(list.map((x) => x.id));
      const fallback = list.find((x) => x.isDefault)?.id ?? list[0]!.id!;
      for (const x of list) {
        let b = own.find((y) => y.id === x.id);
        if (!b) s.buckets.push((b = { id: x.id!, projectId: project.id, name: x.name, kind: x.kind, order: x.order }));
        assignDef(b, x);
        b.order = x.order;
        delete b.unconfirmed;
      }
      // Buckets, die es in der Datei nicht mehr gibt: Aufgaben in den Startstatus
      for (const t of s.tasks) if (t.projectId === project.id && !keep.has(t.bucketId)) t.bucketId = fallback;
      s.buckets = s.buckets.filter((b) => b.projectId !== project.id || keep.has(b.id));
    } else if (mode === "planner" && planner) {
      for (const x of doc.statuses) {
        const b = x.graphId ? s.buckets.find((y) => y.graph?.id === x.graphId) : undefined;
        if (!b || !free(b)) continue;
        assignDef(b, { ...x, name: b.name });
        delete b.unconfirmed;
      }
      normalizeDefault(s.buckets.filter((b) => b.projectId === project.id).sort((a, b) => a.order - b.order));
    }
  }
}


/** Bergwork-eigene Aufgabenfelder (Kommentare, Anlagen, Verlauf …) aus .bergwork/projekt.json */
function applyTaskExtras(s: State, snap: GraphSnapshot) {
  for (const meta of Object.values(snap.projectsDrive?.metas ?? {})) {
    const doc = meta.json as ProjectDoc | null;
    // Angeheftetes im Projektkanal (ganzes Team, nur in projekt.json); wartet eine eigene Änderung, bleibt sie
    const project = doc && s.projects.find((p) => p.id === doc.id);
    if (doc && project && free(project)) {
      const pins = doc.channelPins;
      const channels = new Set(s.channels.filter((c) => c.kind === "channel" && (c.projectId === project.id || c.id === project.teamsChannelId)).map((c) => c.id));
      if (pins && channels.size)
        for (const m of s.chat) {
          if (!m.graph || !channels.has(m.channelId)) continue;
          const pin = pins[m.graph.id];
          if (pin && JSON.stringify(pin) !== JSON.stringify(m.pinned)) m.pinned = pin;
          else if (!pin && m.pinned) delete m.pinned;
        }
    }
    if (doc && project && doc.tasks) docTasks.set(project.id, doc.tasks);
    for (const [gid, extra] of Object.entries(doc?.tasks ?? {})) {
      const t = s.tasks.find((x) => x.graph?.id === gid);
      if (!t || !free(t)) continue;
      for (const k of ["reminder", "repeat", "repeatDay", "comments", "attachments", "history", "assigneeIds"] as const) {
        const v = extra[k];
        if (k === "assigneeIds") {
          // externe Bearbeiter (Kontakte) stehen nur in der Projektdatei
          // Personen-Kennungen (`personId`, „u-…“) sind nie extern: ältere Projektdateien führten unbekannte
          // Planner-Zuständige so – sie standen dann doppelt da bzw. blieben nach dem Entfernen in Planner hängen (#13)
          const ext = ((v as ID[] | undefined) ?? []).filter((id) => !id.startsWith(PERSON_PREFIX));
          t.assigneeIds = [...t.assigneeIds.filter((id) => s.people.some((p) => p.id === id)), ...ext.filter((id) => !t.assigneeIds.includes(id) && !s.people.some((p) => p.id === id))];
        } else if (k === "attachments" && remoteAtts.has(t.id)) docAtts.set(t.id, (v as TaskAttachment[] | undefined) ?? []);
        // Planner/To Do (noch) nicht gelesen: Dateien und Links nie aus projekt.json (dort Entferntes käme sonst zurück),
        // nur angeheftete Mails
        else if (k === "attachments" && v !== undefined && tasksHome(t)) {
          const next = docOnlyMails(t.attachments, v as TaskAttachment[]);
          if (next) t.attachments = next;
          else delete t.attachments;
        } else if (k === "attachments" && v !== undefined) t.attachments = (v as TaskAttachment[]).map((a) => ({ ...t.attachments?.find((x) => x.id === a.id), ...a }));
        else if (v !== undefined && !(k === "reminder" && t.graph?.extra?.todoListId)) (t as unknown as Record<string, unknown>)[k] = v;
      }
    }
  }
}

/**
 * Anhänge der Aufgaben aus Planner/To Do: dort die Quelle (Dateien, Links), dazu angeheftete Mails aus projekt.json
 * und noch nicht Übertragenes (graph/task-attachments.ts `mergeAttachments`; der Nachtrag reiht graph/sync.ts ein)
 */
function applyRemoteAttachments(s: State, count: (k: string, n?: number) => void): ID[] {
  const outdated = new Set<ID>();
  for (const [id, remote] of remoteAtts) {
    const t = s.tasks.find((x) => x.id === id);
    if (!t || t.deleted || !free(t)) continue;
    const next = mergeAttachments(s, t.attachments, remote, docAtts.get(id));
    // projekt.json in diesem Abgleich gelesen: gegen sie, sonst gegen das, was dieses Gerät dort stehen weiß
    if (docOutdated(docAtts.get(id) ?? docAttachments(t.attachments), next)) outdated.add(t.projectId);
    if (JSON.stringify(next) === JSON.stringify(t.attachments)) continue;
    if (next) t.attachments = next;
    else delete t.attachments;
    count("tasks");
  }
  return [...outdated];
}

// ---------------------------------------------------------------- Arbeitszeiten

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** Outlook-Arbeitszeiten → Tage (0 = Sonntag) und „HH:MM“; ohne Tage oder Zeiten: unbekannt */
export function workingHoursFromGraph(g: GWorkingHours): WorkingHours | undefined {
  const days = (g.daysOfWeek ?? []).map((d) => WEEKDAYS.indexOf(d.toLowerCase())).filter((d) => d >= 0).sort();
  const hhmm = (v?: string) => (v && /^\d{2}:\d{2}/.test(v) ? v.slice(0, 5) : undefined);
  const start = hhmm(g.startTime);
  const end = hhmm(g.endTime);
  return days.length && start && end && start < end ? { days, start, end } : undefined;
}

/**
 * Stand bis 0.1.19: Projektordner erbten die feste Item-ID der Hauptablage (`childStorage`), online galt dann die ganze
 * Hauptablage als Projektordner. Trägt eine Wurzel die Item-ID der Hauptablage, aber einen anderen Pfad: ID und die
 * daraus gelesene Graph-Zuordnung verwerfen – der nächste Abgleich löst den Ordner über den Pfad auf.
 */
function repairInheritedIds(s: State) {
  const main = s.setup?.projectsStorage;
  if (!main?.itemId) return;
  const norm = (p: string | undefined) => (p ?? "").replace(/^\/+|\/+$/g, "").toLowerCase();
  for (const r of s.fileRoots) {
    const st = r.storage;
    if (!st || st.itemId !== main.itemId || norm(st.path) === norm(main.path)) continue;
    const { itemId: _itemId, ...rest } = st;
    void _itemId;
    r.storage = rest;
    if (r.graph?.id === main.itemId) delete r.graph;
  }
}
