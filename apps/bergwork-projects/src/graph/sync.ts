// Einhängepunkt im Renderer: `startGraphSync(storeApi, options)`.
// - Liest regelmäßig aus Microsoft 365 (pull.ts → map.ts, über `applyExternal`, ohne Undo).
// - Hört auf lokale Änderungen (`onStateChange`), rechnet sie mit `diffToOps` in Operationen um und
//   überträgt sie über die Warteschlange (queue.ts → exec.ts).
// - Anmeldung über einen austauschbaren Anbieter (Tauri/Rust bzw. Mock), Fähigkeiten je Konto.

import { einstellungenUmziehen, offeneEinstellungen, zurueckgehalten } from "../domain/kennung-umzug";
import { faellig, msId, msPruefung, ohnePostfach } from "../domain/ms-pruefung";
import type { CalendarEvent, ID, SetupRoster, State } from "../domain/types";
import { ensureProjectFolder, archiveIncoming, mailWindowDays } from "../domain/mail";
import { platform } from "../platform";
import { followRename } from "../domain/naming";
import { ALL_WORK, capabilitiesOf, isPersonal, probeCapabilities, type Capabilities } from "./capabilities";
import { WORK_SCOPES, revokedScopes } from "./scopes";

/** Fehlt etwas aus der einen Liste (graph/scopes.ts), wartet das Konto noch auf die eine Freigabe der IT */
const missingAdmin = (a: GraphAccountInfo) => WORK_SCOPES.some((x) => !a.scopes.some((y) => y.toLowerCase() === x.toLowerCase()));
/** Fehlen Admin-Rechte, so oft still nachsehen (Befund 12) */
const SCOPE_CHECK_MS = 15 * 60_000;
/** Meldet die Webview „offline“, trotzdem so oft einen Versuch senden (falls die Meldung nicht stimmt) */
const OFFLINE_TRY_MS = 5 * 60_000;
import { modulesFromCaps } from "../domain/modules";
import { createGraphHttp } from "./http";
import { setAnfragenPhase, setDataDrive, setProjectsDrive } from "./anfragen";
import { applyChannelsById, applyNotesRead, applyOnlineFiles, applyPlannerTasks, applyProjectCheck, applySnapshot, emptyState } from "./map";
import { projectToDoc, setupToDoc } from "./docs";
import { prepareSetupMove, setupMoveReason } from "./setup-move";
import { rosterPath, rosterWrite } from "./setup-roster";
import { joinedToRecord } from "./setup-remember";

/** Abstand der Suche über SharePoint-Seiten, solange keine Einrichtung gefunden ist */
export const SITE_SEARCH_MS = 10 * 60_000;
import { canManageCompany, hasRight, updatePersonalSetup } from "../domain/onboarding";
import { migratedIntakeRefs } from "../domain/intake";
import { companyOffer, missingInAblagen } from "../domain/ablagen";
import { clearMarks, sweepChat } from "./rebuild";
import { meldeAuftrag, hinweiseTrennen, hinweiseGebunden, hinweiseNachStart, hinweiseNeuBewerten, mehrfachNachpruefen, projektordnerAbgleichen, projektordnerAnbinden } from "./auftrag-hinweis";
import { projektordnerPruefen } from "./projektordner-pruefen";
import { ablageFertig, ablagenOffen, ablagenStand, leseAblage, leseFehler, lesestandLeeren } from "../store/lesestand";
import { projektvorschau } from "./projektvorschau";
import { ladenBeginnt, ladenEndet } from "../store/laden";
import { dateiOk, docLabel, meldeUngueltig, restoreLastValid, type DocWhere } from "./doc-file";
import { behoben } from "../platform/hinweise";
import { meldeFehler } from "../platform/hinweis-melden";
import "../i18n/hinweise";
import { tokenFuer } from "./auth";
import { accountKey, limitedAreas, parkedFor, removeParked, sameAccount } from "./account";
import { finishRestore, offerRestore, parkQueue } from "./sicherungen";
import type { AccountNotice } from "../domain/types";
import "../i18n/anmeldung";
import "../i18n/aussen";
import { ohneGastfreigabe, NACHGEREIHT, diffToOps, geisterOps, heldFileDeletes, isCancel, markEmptyFolderDeletes, verbindeErsetzen, privateMarkOp, stripCopies, timeDocOp, type CancelOp, type DiffContext, type GraphOp } from "./ops";
import { outsideRecipients, withoutAppLinksText } from "../domain/app-links-aussen";
import { ausnahmeZurueck, gastStandWiederherstellen, handlungUndEingabe, handlungZurueck, schonInOutlook, terminAntwort, terminVorgemerkt, type OffenePatches } from "./terminfragen";
import { hoursBackfill, hoursOffOps, hoursOps } from "./hours-share";
import { NOTICE_DIR_NAME, noticeClearOps, noticeDirs, noticeTidyOps } from "./notice-share";
import { deckt, EVENT_NOTIFY_FIELDS, eventRecipients, gastStand, hatOffeneFreigabe, vergissAussenFreigaben, nimmAussenFreigaben, type AussenFrage, type AussenEmpfaenger, type AussenWirkung } from "../domain/aussen";
import { attachmentRepairOps } from "./task-attachments";
import { m365HealOp, m365Heals } from "./m365-heal";
import { planLinkRepairs } from "../domain/event-links";
import { MIGRATED_AT, type PrefFile, type PrefStore } from "../domain/account-prefs";
import { PREF_FILES, applyChatViewpoints, applyPrefPull, changedChatReads } from "./prefs-sync";
import { timeSyncOf } from "./timecal";
import { FAST_TASKS_MAX, MSG_SELECT, clearAreaPause, clearAreaPauses, createPullMemo, joinMarkPath, keepMailLinks, pullAll, pullAllNotes, pullNewOnlineRoots, pullPlannerTasks, pullProjectNotes, type FilesPull, rememberIndexes, type NotebookPull, type PullContext } from "./pull";
import { sperrenFuer, throttledFor } from "./throttle";
import { showThrottle } from "./throttle-show";
import { OpQueue, type QueuedOp, type RunSummary } from "./queue";
import type { GraphAccountInfo, GraphAuthProvider, GraphResponse, GraphTransport, KeyValueStore } from "./types";
import { t } from "../i18n";
import "../i18n/einrichtung";
import { shareCatchUpPlan, syncSharedMails } from "../domain/mail-share";
import { applyMailLinks, planMailLinks, planMailLinkRepairs, privateMarks, replyGaps } from "../domain/mail-links";
import { createKopfLeser } from "./kopf-nachlesen";
import { dropSimulatedLocal, dropSimulatedShared, findSimulatedReplies, simulatedCount, type SimulatedPlan } from "../domain/mail-actions";
import { appLog, errorText, heapMb, kurz, logInfo } from "../platform/applog";
import { groessenProtokoll, meldeGroesse } from "../platform/groessen";
import { netzFetch } from "../platform/netz";
import { setSyncProgress } from "./progress";
import { startActivity, touchActivity, type ActivityHandle } from "../platform/activity";
import { onWake } from "../platform/wake";
import { companyTeamId, noTeamChosen } from "../domain/einrichtung";
import { publishOutbox } from "../store/outbox";
import { toast } from "../store/ui";
import { parkedOn } from "./object-sync";
import { projectTitle } from "../domain/selectors";
import type { ChannelPull } from "./teams";
import { EXPAND_MAIL_PROPS, GraphError, resetDeltas } from "./util";
import { OUTLOOK_CONCURRENCY, createMailboxGate } from "./mailbox-gate";
import { NUR_NEU_SCHALTER, createDatenbibliothek } from "./datenbibliothek";
import { geraeteBerichte, type GeraeteBerichtSpeicher } from "./geraete-berichte";
import type { PullMemo as PullLogMemo } from "./teamlog-state";
import { deviceKey, personenTick } from "./personen-sync";
import { geraeteTick } from "./geraete-sync";
import type { BerichtInhalt } from "../domain/geraete-bericht";
import "../i18n/voraussetzungen";
import "../i18n/aufgaben-team";
import { currentAppVersion } from "../domain/doc-format";
import { findPerson } from "../domain/person-ref";
import { clearCloudVersions } from "../domain/cloud-version";
import { nachDemZiehen, ziehenLaeuft } from "../platform/hinausziehen-vorrang";

/** Nachträge in die Projektdaten nach einem Abruf (domain/event-links.ts `planLinkRepairs`) als Operationen */
function linkRepairOps(s: State, snap: { me: { mail?: string | null; userPrincipalName?: string }; calendars: { ownerEmail: string; from: string; to: string }[] }, pending: Set<ID>, at: number): GraphOp[] {
  if (!s.eventLinks) return [];
  const own = (snap.me.mail ?? snap.me.userPrincipalName ?? "").toLowerCase();
  const cal = snap.calendars.find((c) => c.ownerEmail.toLowerCase() === own);
  const list = planLinkRepairs(s, { pending, now: at, window: cal ? { from: cal.from, to: cal.to } : undefined });
  return list.map((r) => {
    if (r.why === "restore") return { key: `eventLink.set:restore:${r.projectId}`, kind: "eventLink.set", ref: `restore:${r.projectId}`, fields: { projectId: r.projectId }, base: { projectId: r.projectId }, data: { restore: r.projectId } };
    if (r.why === "gone") return { key: `eventLink.set:gone:${r.projectId}:${r.key}`, kind: "eventLink.set", ref: `gone:${r.projectId}:${r.key}`, fields: { projectId: null }, base: { projectId: r.projectId }, data: { key: r.key, gone: true, verify: true } };
    // Markierung der eigenen Outlook-Kopie auf den geltenden Stand (schreibt nur die Eigenschaft, eventBody)
    if (r.why === "clear") return { key: `event.patch:${r.ref}`, kind: "event.patch", ref: r.ref, fields: { projectId: null }, base: { projectId: r.projectId } };
    if (r.why === "refresh") return { key: `eventLink.set:${r.ref}:${r.projectId}`, kind: "eventLink.set", ref: r.ref, fields: { projectId: r.projectId }, base: { projectId: r.projectId }, data: { key: r.key, refresh: true } };
    return { key: `eventLink.set:${r.ref}`, kind: "eventLink.set", ref: r.ref, fields: { projectId: r.projectId }, base: { projectId: null }, data: { key: r.key, heal: true } };
  });
}

/** Geteilte Projektmails mit vollständigem Text (die .eml muss nicht noch einmal gelesen werden) */
function sharedKnown(s: State): Set<string> {
  const folders = new Map(s.projects.map((p) => [p.id, p.graph?.extra?.folderId]));
  const out = new Set<string>();
  for (const m of s.mails) if (m.shared?.file && !m.graph?.extra?.preview) out.add(`${folders.get(m.shared.projectId)}|${m.shared.file}`);
  return out;
}

type ChangeSource = "mutate" | "undo" | "redo" | "external" | "reset" | "remote";

/** Gesendete Mails gehen erst nach dieser Zeit raus – solange bricht „Rückgängig“ das Senden wirklich ab (Mail #5) */
export const SEND_DELAY_MS = 10_000;

/** Kalender (und Zeitkalender) werden ab 60 Tagen zurück gelesen und abgeglichen */
const CALENDAR_BACK = 60 * 86_400_000;

/** Was der Abgleich vom Store braucht (src/store/store.ts erfüllt das) */
export interface StoreApi {
  getState(): State;
  /**
   * Stand vor einem Neubeginn sichern (Desktop: backups/vorher-…), bevor ein anderes Konto übernimmt bzw. beim
   * Abmelden; `account` = Konto, dem der Stand gehört (`accountKey`), damit er ihm später wieder angeboten werden kann
   */
  keepBeforeReset?(reason: string, account?: string): Promise<string | void>;
  sessions?(account: string): Promise<string[]>;
  readSession?(account: string, name: string): Promise<State>;
  releaseSession?(account: string, name: string): Promise<void>;
  /** Abmelden mit „Daten löschen“: Sicherungen und abgelegte Anhänge dieses Kontos auf dem Gerät entfernen */
  forgetAccount?(account: string): Promise<void>;
  /**
   * Zustand jetzt auf die Platte bringen, mit Ergebnis: `true` erst, wenn er dort steht (Desktop/Android: Rust-Journal
   * mit `sync_data`, store/store.ts `persistDurably`). Nur mitgeben, wo der Speicher das zusagt – fehlt es, gilt ein
   * fehlender Merker „Sendeaufruf abgesetzt“ nach einem Neustart nicht als „nie gesendet“ (graph/exec.ts `mail.send`)
   */
  persistDurably?(): Promise<boolean>;
  onStateChange(listener: (prev: State, next: State, source: ChangeSource) => void): () => void;
  /** Änderung von außen, ohne Undo und ohne erneuten Abgleich */
  applyExternal(fn: (draft: State) => void): void;
  /** Echten Modus mit leerem Zustand beginnen (nach der ersten Anmeldung) */
  startReal?(state: State): void;
  getMode?(): "demo" | "real";
  /**
   * Änderung wie aus der Oberfläche, aber ohne Undo (`mutate(label, fn, { undoable: false })`): Regeln der App
   * (Antwort in den Projektordner, Anhang ablegen) – so schreibt auch der Dateiabgleich die Ordner/Dateien.
   */
  mutate?(label: string, fn: (draft: State) => void, options?: { undoable?: boolean }): void;
}

export interface GraphSyncOptions {
  auth: GraphAuthProvider;
  kv: KeyValueStore;
  /** eigener fetch (Tests: Mock ohne Netz; Tauri: ggf. plugin-http) */
  fetch?: typeof fetch;
  /** Senden und Online-Löschen so lange zurückhalten (abbrechbar), Standard 10 s */
  sendDelayMs?: number;
  /** Abrufintervall, Standard 60 s */
  intervalMs?: number;
  /** Minutentakt setzt aus, wenn der letzte Abgleich jünger ist (Standard 30 s) */
  taktPauseMs?: number;
  /** Minutentakt auch mit `manual` (Tests zum Takt, #318) */
  taktImTest?: boolean;
  /** Inhalt hochgeladener Dateien (IndexedDB) als Base64 */
  /** `laden`: liegt die Datei hier nur als Platzhalter, darf OneDrive sie dafür holen */
  blob?: (key: string, laden?: boolean) => Promise<string | null>;
  /** Mails wie 0.1.41 als Klartext senden (Schalter in der Mailansicht, je Gerät) */
  plainMail?: () => boolean;
  /** Anhang-Inhalt ablegen (IndexedDB), liefert den Schlüssel für `content: { type: "blob" }` */
  storeBlob?: (base64: string, mime: string) => Promise<string>;
  /** Ablage-Wurzeln, deren Dateien direkt über Graph laufen (mobil; Desktop nutzt den Sync-Ordner) */
  onlineRoots?: (s: State) => Set<ID>;
  openProject?: () => ID | null;
  /**
   * Ablagen, die der OneDrive-Client dieses Geräts synchronisiert (platform/filesync.ts `syncedHere`): Ordner neuer
   * Projekte legt dort die Platte an, Microsoft 365 übernimmt sie nach dem Hochladen. `null` = noch nicht zugeordnet
   */
  localSync?: (s: State) => Set<ID> | null;
  /** Tage Mail rückwärts (Standard 120) */
  mailWindowDays?: number;
  /** erster Abgleich eines Postfachs nur so viele Tage, der Rest beim nächsten (Standard 30; 0 = gleich alles) */
  firstMailWindowDays?: number;
  /** Fähigkeiten vorgeben (Tests); sonst aus Konto + Probe */
  capabilities?: Capabilities;
  now?: () => number;
  /** Timer abschalten (Tests rufen syncNow/flush selbst) */
  manual?: boolean;
  onStatus?: (status: GraphSyncStatus) => void;
  /** Gesamtfrist der Nachlese neuer Online-Ablagen (Standard graph/pull.ts `NACHLESE_FRIST_MS`, #318) */
  nachleseFristMs?: number;
  /**
   * Kontowechsel (ABLAUF.md Grundsatz 6): angemeldet ist ein anderes Konto als das, dem der Stand gehört (z. B. die
   * IT/der Admin am PC des Chefs). Die Oberfläche fragt: „stay“ = beim bisherigen Konto bleiben (neue Anmeldung wird
   * verworfen, Stand und Warteschlange bleiben), „switch“ = mit dem neuen Konto neu beginnen (Stand gesichert,
   * Warteschlange geparkt, nie verworfen). Ohne Rückfrage (Tests): wechseln.
   */
  decideSwitch?: (info: { from: string; to: string; pending: number }) => Promise<"stay" | "switch">;
  /**
   * Dasselbe Konto meldet sich wieder an und hat beiseitegelegte, nicht übertragene Änderungen samt gesichertem Stand
   * (nach Abmelden bzw. Kontowechsel): wiederherstellen oder neu beginnen. Ohne Rückfrage oder geschlossen (`later`): neu
   * beginnen, Geparktes bleibt und wird wieder angeboten.
   */
  decideRestore?: (info: { email: string; at: string; pending: number }) => Promise<"restore" | "fresh" | "later">;
  restoreWarning?: (message: string) => void;
  /**
   * Außenwirkung (domain/aussen.ts): Aufträge, die Teilnehmern Einladung, Aktualisierung oder Absage schicken würden,
   * ohne dass der Nutzer gerade ausdrücklich gesendet hat – wie Outlook fragen. „send“ = so senden; „skip“ = nichts
   * verschicken (Neuanlage bleibt Entwurf, Änderung wird zurückgenommen). Schließen oder keine Antwort behält die Eingabe lokal.
   */
  decideAussen?: (info: AussenFrage) => Promise<"send" | "skip" | "later">;
  /** Adressen der auf diesem Gerät synchronisierten Bibliotheken (Einrichtung der Firma finden) */
  syncedLibraries?: () => string[];
  /** Einstellungen, die dem Konto folgen (domain/account-prefs.ts → ansichten.json, chat.json) */
  prefs?: PrefStore;
  /** Handy: im Hintergrund nicht im Takt abfragen (Betriebssystem hält die App ohnehin an) */
  foregroundOnly?: boolean;
  /** Teams (Chats, Nachrichten) im vollen Abgleich höchstens so oft (ms), Standard 5 min (#216); Tests 0 */
  teamsFullMs?: number;
  /** Notizen: so lange gilt der zuletzt gelesene Stand beim erneuten Öffnen (ms), Standard 3 min (#307) */
  notesFreshMs?: number;
  /**
   * Puls (alle 3 s: Posteingang, Gesendet, Kalender, Ablage; Planner alle 15 s) nur, solange ein Fenster der App sichtbar
   * ist (platform/app-visible.ts); verborgen reicht der Minutentakt. Fehlt = immer (Tests ohne Fenster)
   */
  visible?: () => Promise<boolean>;
  /** Ein Fenster der App wieder sichtbar: gleich einmal pulsen (Aufgabe ist beim Hinschauen da) */
  onShown?: (listener: () => void | Promise<void>) => () => void;
  /**
   * Dieses Gerät für `.bergwork/personen.json` (graph/personen-sync.ts): Kennung (sonst zufällig, im Schlüsselspeicher),
   * Name, App-Fassung; `localFiles` false = Hauptablage kann hier nicht synchronisiert sein (Handy, Browser)
   */
  device?: () => { id?: string; name?: string; version?: string; localFiles?: boolean };
  /**
   * Inhalt des eigenen Geräteberichts fürs Team (#340, domain/geraete-bericht.ts): Zustand der Ablagen dieses Geräts
   * ohne Pfade und Namen; null = keiner (Web, Handy ohne Ablagen). Fehlt = dieses Gerät schreibt keinen Bericht.
   */
  geraeteBericht?: (geraet: string) => Promise<BerichtInhalt | null>;
  /** Speicher der Geräteberichte (#340) statt der Bibliothek „berg:work-Daten“ (#344) – Tests (graph/geraete-speicher.ts) */
  geraeteSpeicher?: GeraeteBerichtSpeicher;
  /** Datenbibliothek „berg:work-Daten“ suchen und nutzen (#344); `false` = wie eine Fassung davor (Tests: altes Gerät) */
  datenbibliothek?: boolean;
  /** Phase 2 der Datenbibliothek erlauben (Standard: `NUR_NEU_SCHALTER`, aus) – nur Tests */
  datenNurNeu?: boolean;
}

/** Gebündelt schreiben: so lange nach der letzten Änderung einer Einstellung (beim Verlassen der App sofort) */
const PREFS_DELAY_MS = 3000;
/** Kanal eines Projekts gezielt prüfen höchstens so oft (graph/sync.ts `checkProject`) */
const CHANNEL_CHECK_MS = 20_000;
/** Zurück in der App (Fenster wieder sichtbar/im Vordergrund): abgleichen, wenn der letzte Abgleich so alt ist */
const RETURN_SYNC_MS = 30_000;

/** Ergebnis von `readNotes`: gelesen, Zwischenstand jung genug, OneNote pausiert, gescheitert, kein OneNote, noch nicht bereit */
export type NotesRead = "ok" | "cached" | "paused" | "failed" | "none" | "pending";

export interface GraphSyncStatus {
  account: GraphAccountInfo | null;
  capabilities: Capabilities | null;
  syncing: boolean;
  pending: number;
  lastSync?: string;
  error?: string;
  /** Bereiche ohne Berechtigung/Lizenz */
  limited: string[];
  /** Ausstehendes wartet (keine Verbindung / Anmeldung nötig) */
  paused?: "offline" | "auth";
}

/** Stand der Datenbibliothek „berg:work-Daten“ (#344) für Ansichten und Tests */
export type DatenbibliothekStand = ReturnType<import("./datenbibliothek").Datenbibliothek["stand"]> & { nurNeu?: boolean };

export interface GraphSync {
  login(): Promise<GraphAccountInfo>;
  /** Wartenden Browser-Schritt der Anmeldung abbrechen */
  cancelLogin(): Promise<void>;
  /** Anmeldung ohne Browser übernehmen (Freigabe der IT kam später, stille Prüfung) */
  adopt(account: GraphAccountInfo): Promise<GraphAccountInfo>;
  /** Still nachholen, was die IT inzwischen freigegeben hat (Berechtigungen neu lesen, Fähigkeiten neu prüfen, kein Browser) */
  refreshAccess(): Promise<GraphAccountInfo | null>;
  /**
   * Abmelden. `wipe`: Daten dieses Kontos auf dem Gerät löschen (Geparktes, Sicherungen, Zwischenstände) – sonst wird
   * Ausstehendes samt Stand beiseitegelegt und beim nächsten Anmelden desselben Kontos wieder angeboten.
   */
  logout(options?: { wipe?: boolean }): Promise<void>;
  /** einmal lesen + Warteschlange abarbeiten */
  syncNow(): Promise<void>;
  /**
   * Projektreiter ohne bekannten Kanal bzw. bekanntes Notizbuch: Kanäle des Firmenteams und die Verweise aus projekt.json
   * gleich lesen (gedrosselt), bevor die Oberfläche „Kanal anlegen“/„Notizbuch anlegen“ anbietet (Rückmeldung 24.11.2026)
   */
  checkProject(projectId: ID): Promise<void>;
  /** Projekt geöffnet: projekt.json frisch prüfen, bei Änderung abgleichen (true = abgeglichen) */
  refreshProject(projectId: ID): Promise<boolean>;
  /** nur die Warteschlange abarbeiten */
  flush(): Promise<RunSummary | null>;
  /** Ort einer Ablage in Microsoft 365 mit Web-Adresse und SharePoint-Kennungen (#334, Link zum Synchronisieren) */
  ablageOrt?(rootId: ID): Promise<import("./ablage-ort").AblageOrt | import("./ablage-ort").Gedrosselt | null>;
  /** Oberste Ebenen einer Ablage in Microsoft 365 (#334, Vergleich lokal ↔ online); eine Anfrage, gedrosselt nie gesendet */
  ablageKopf?(rootId: ID): Promise<(import("../platform/ablage-sicher").Kopf & { webUrl?: string }) | import("./ablage-ort").Gedrosselt | null>;
  /** Projektordner online: Name und Einträge darin (#381, Rückfall beim Umbenennen); gedrosselt nie gesendet */
  projektordnerOnline?(rootId: ID): Promise<{ name: string; kinder: string[] } | import("./ablage-ort").Gedrosselt | null>;
  /**
   * „Neu aus Microsoft 365 laden“: Zwischengespeichertes (Mails, Termine, Aufgaben, Kontakte, Chat, Notizseiten) verwerfen
   * und neu lesen (graph/rebuild.ts). Wartende Aufträge und ihre Einträge, nicht Übertragenes und Gerätesachen bleiben.
   */
  rebuild(): Promise<"done" | "offline">;
  /**
   * Unlesbare Bergwork-Datei (graph/doc-file.ts): jüngste gültige Fassung aus dem Versionsverlauf wiederherstellen,
   * dann gleich neu lesen und Wartendes senden. `null` = keine gültige frühere Fassung.
   */
  restoreDoc(where: DocWhere): Promise<{ at?: string } | null>;
  /** Bergwork-Datei von Hand geändert (Editor, „… öffnen“): gleich neu lesen und Wartendes erneut versuchen */
  recheckDocs(): Promise<void>;
  /** Antwort-Kopfzeilen: ein gedrosselter Schritt des Hintergrund-Lesers (#371b; läuft sonst im Puls-Takt; nur Hauptfenster) */
  kopfNachlesen?(): Promise<import("./kopf-nachlesen").KopfSchritt>;
  /**
   * Abgelegte Mailanhänge ohne Inhalt gleich laden (nach „Anhang ablegen“ bzw. beim Öffnen), nicht erst am Ende des
   * nächsten Abgleichs – der dauerte im Büro mit stockender Leitung über drei Minuten, Öffnen zeigte solange ins Leere
   */
  fillAttachmentsNow?(): Promise<void>;
  /** Ausgelassenen Bereich beim nächsten Abgleich wieder lesen („Neu prüfen“ eines Kollegenkalenders, #219) */
  resumeArea?(name: string): void;
  /** Ausgelassene Bereiche des Abgleichs mit Grund und bis wann (Übersicht Microsoft 365, features/m365, #329) */
  areaPauses?(): { name: string; until: number; status: number; code?: string; fails: number }[];
  /** Wartet auf ein laufendes Nachfüllen der Anhänge im Hintergrund (startet keins); Tests und Abläufe danach */
  attachmentsSettled?(): Promise<void>;
  /** Wartet auf die Nachlese neuer Online-Ablagen nach einem Durchgang (#318; startet keine) */
  nachleseFertig?(): Promise<void>;
  /** Gerätebericht über die Datenbibliothek (#340, #344): ohne Bibliothek schreibt er nichts und liest nichts */
  geraeteBerichte?(): GeraeteBerichtSpeicher;
  /** Transport ohne Umleitung der Datenbibliothek (Pflege, Tests) */
  datenbibliothekRoh?(): GraphTransport | undefined;
  /** Stand der Datenbibliothek (#344): unbekannt, fehlt, da */
  datenbibliothek?(): DatenbibliothekStand;
  /** jetzt erneut suchen (Ablagen › berg:work-Daten, nach „In SharePoint öffnen“) */
  pruefeDatenbibliothek?(): Promise<DatenbibliothekStand>;
  /** Änderung des Stands melden (Ansicht) */
  datenbibliothekAbo?(listener: () => void): () => void;
  /** Ein Takt des Pulses samt Planner (sonst alle 3 s im Takt; Tests laufen ohne Takt) */
  pulseNow?(): Promise<void>;
  /**
   * Offener Chat bzw. Kanal (lokale ID, `null` = keiner): wird jetzt gelesen, beim Sichtbarwerden eines Fensters und nach
   * dem eigenen Senden – Teams bei Bedarf statt im Takt (#216)
   */
  openConversation?(id: ID | null): Promise<void>;
  /**
   * Notizen geöffnet (#307): OneNote nur jetzt lesen, nie im Abgleich – im Projekt nur dessen Notizbuch bzw. Abschnitt
   * (`projectId`), sonst alle Notizbücher. Jüngerer Stand als `notesFreshMs` gilt weiter (außer `force`, „Neu laden“).
   */
  notesProblem?(projectId: ID | null): string | undefined;
  readNotes?(projectId: ID | null, force?: boolean): Promise<NotesRead>;
  /** „Neu aus Microsoft 365 laden“: offene Notizenansichten lesen neu (#307) */
  onNotesReset?(fn: () => void): () => void;
  status(): GraphSyncStatus;
  transport: GraphTransport;
  queue: OpQueue;
  stop(): void;
}

/** Element aus dem Delta der Hauptablage (Ablage-Puls) */
interface PulseItem {
  id: string;
  name?: string;
  file?: unknown;
  folder?: unknown;
  root?: unknown;
  deleted?: unknown;
  size?: number;
  webUrl?: string;
  lastModifiedDateTime?: string;
  fileSystemInfo?: { lastModifiedDateTime?: string };
  lastModifiedBy?: { user?: { displayName?: string } };
  parentReference?: { id?: string; driveId?: string; path?: string };
  eTag?: string;
}

export function startGraphSync(store: StoreApi, options: GraphSyncOptions): GraphSync {
  const now = options.now ?? Date.now;
  // letzte Protokollzeile des Mail-Nachzugs und schon angekündigte Unterhaltungen (domain/mail-share.ts shareCatchUpPlan)
  let lastCatchUp = "";
  const announced = new Set<ID>();
  let lastLocking = 0;
  let lastZurueck = 0;
  let config = { graphBaseUrl: "https://graph.microsoft.com/v1.0" };
  // Outlook-Ampel (graph/mailbox-gate.ts): höchstens vier gleichzeitige Anfragen je Postfach über alle Wege dieses
  // Fensters (voller Abgleich, Puls, Warteschlange), auch über eine Neuanmeldung hinweg
  const gate = createMailboxGate(OUTLOOK_CONCURRENCY, now);
  // Datenbibliothek „berg:work-Daten“ (#344, graph/datenbibliothek.ts): Umleitung der `.bergwork`-Zugriffe, sobald gefunden
  const daten = createDatenbibliothek();
  /** Geräteberichte (#340) in der Datenbibliothek; eine Instanz (kennt die ETags der gelesenen Berichte) */
  let berichtSpeicher = geraeteBerichte(daten);
  const mitDaten = options.datenbibliothek !== false;
  /** aktive Geräte ohne Datenbibliothek laut personen.json (null = noch nicht geprüft: nachziehen) */
  let datenAlte: number | null = null;
  let sitzung = 0;
  let trotzOfflineErreichbar = false;
  const http = (baseUrl: string, account?: GraphAccountInfo) => {
    const start = sitzung;
    const getToken = async (force: boolean) => {
      if (start !== sitzung) throw new Error("no_account");
      const token = await tokenFuer(options.auth, account, force);
      if (start !== sitzung) throw new Error("no_account");
      return token;
    };
    const t = createGraphHttp({ baseUrl, getToken, fetch: netzFetch(options.fetch, baseUrl), gate, konto: account && accountKey(account), self: () => account?.email,
      onRequest: (_, res) => {
        if (stopped || start !== sitzung) return;
        if (!res.status) trotzOfflineErreichbar = false;
        if (res.status < 200 || res.status >= 300) return;
        trotzOfflineErreichbar = typeof navigator !== "undefined" && navigator.onLine === false;
        if (status.paused === "offline") {
          setStatus({ paused: undefined });
          writeInfo();
        }
      },
    });
    return mitDaten ? daten.wrap(t) : t;
  };
  let transport: GraphTransport = http(config.graphBaseUrl);
  const texte = ["title", "description", "location", "room", "start", "end"] as const;
  // jede Änderung der Warteschlange auch an die Ansichten: Objekte zeigen selbst „wird übertragen“/„wartet“ (store/outbox.ts)
  const queue: OpQueue = new OpQueue(
    options.kv,
    (pending) => {
      setStatus({ pending });
      publishOutbox(queue.ops);
    },
    options.sendDelayMs ?? SEND_DELAY_MS,
    (o) => {
      if (o.data?.stand && texte.some((k) => k in (o.fields ?? {}))) eingabeSichern(o.data.stand);
    },
  );

  // Eine spätere, noch offene Eingabe hat keinen Platz im schon bestätigten
  // Auftrag. Wie beim Outlook-Konflikt bleibt ihr Text am Kontohinweis lesbar.
  function eingabeSichern(stand: Partial<CalendarEvent>) {
    const titel = stand.title || t("common.event");
    const detail = [titel, stand.start, stand.end, stand.location, stand.room, stand.description].filter(Boolean).join("\n");
    const alt = store.getState().graph?.notices?.find((n) => n.kind === "eventHeld");
    if (alt?.detail?.endsWith(detail)) return;
    notice({ id: `eventHeld-${now()}`, at: new Date(now()).toISOString(), kind: "eventHeld",
      items: [...new Set([...(alt?.items ?? []), titel])], detail: [alt?.detail, detail].filter(Boolean).join("\n\n") });
  }

  // Was während eines Abrufs in die Warteschlange kommt oder schon drin ist, kann während des Lesens übertragen werden;
  // der Abruf kennt es dann nicht. Er darf es weder überschreiben noch als „dort gelöscht“ behandeln (Rückmeldung
  // 23.11.2026: neue Aufgabe + Play während des Abgleichs → Aufgabe kurz weg, Projekt unter „Erledigt“)
  let touchedDuringPull: Set<ID> | null = null;
  /** dasselbe für das gezielte Lesen einzelner Planner-Aufgaben (Schnellweg #199, `plannerPulse`) */
  let touchedDuringFast: Set<ID> | null = null;
  const enqueueOps = queue.enqueue.bind(queue);
  queue.enqueue = ((ops: Parameters<OpQueue["enqueue"]>[0], at: number) => {
    for (const o of ops) if ("ref" in o) for (const set of [touchedDuringPull, touchedDuringFast]) set?.add(o.ref);
    return enqueueOps(ops, at);
  }) as OpQueue["enqueue"];
  /**
   * Vom Schnellweg übernommene Aufgaben, während ein voller Abgleich liest (lokale IDs): dessen Stand kann älter sein –
   * das Übernehmen lässt sie dann unverändert (wie eigene Änderungen), statt eine eben zugewiesene Aufgabe zurückzunehmen
   */
  let fastDuringPull: Set<ID> | null = null;
  /** Zähler der übernommenen vollen Abgleiche: hat einer während des Schnellwegs übernommen, gilt dessen Stand */
  let pullApplies = 0;
  /** vom Schnellweg schon gelesener Stand (ID → ETag) seit dem letzten vollen Übernehmen: nicht erneut lesen */
  const fastSeen = new Map<string, string>();
  let status: GraphSyncStatus = { account: null, capabilities: null, syncing: false, pending: 0, limited: [] };
  let caps: Capabilities | null = null;
  let active = false;
  let stopped = false;
  // Team-Protokoll (graph/teamlog-state.ts): Sitzung, Module/Schalter mit Quelle, Projektgruppen, doppelte Buckets
  // nachgeladen (Protokoll-Diagnose, nicht im Abgleich-Chunk – scripts/bundle-budget.mjs)
  let offTeamLog: () => void = () => undefined;
  void import("./teamlog-state")
    .then((m) => {
      if (!stopped) offTeamLog = m.startTeamWatch(store);
    })
    // i18n-ignore (Protokoll, nicht für Nutzer) – ohne Modul (Netz weg beim Nachladen) fehlt nur die Team-Beobachtung
    .catch((error) => appLog("warn", "datei", `Team-Protokoll nicht geladen: ${errorText(error).split("\n")[0]}`));
  // Drosselung durch Microsoft 365 in den Aktivitäten zeigen (graph/throttle-show.ts)
  const offThrottle = showThrottle();
  const pullLog: PullLogMemo = { docs: new Map(), tasks: new Map(), first: true };
  // „Erneut versuchen“ der Aktivitäten (#331): einmal hier angelegt. Ein Pfeil mitten im Abgleich teilte sich in V8 den
  // Kontext mit dessen Lese-Stand (Mails, Termine, Ordner aller Bereiche) – jede gescheiterte Aktivität hielt so einen
  // ganzen Stand fest (Rückmeldung 15.–17.12.: je Fehlschlag von projects:main ~13 MB mehr JS-Heap)
  const retrySync = () => void syncNow();
  const retryFlush = () => void flush();

  function setStatus(patch: Partial<GraphSyncStatus>) {
    status = { ...status, ...patch };
    options.onStatus?.(status);
    // als Mikroaufgabe: die Warteschlange meldet schon beim Laden aus dem Speicher (noch im Aufbau dieser Funktion)
    if ("pending" in patch || "paused" in patch) queueMicrotask(queueActivity);
  }

  // Warteschlange als sichtbare Arbeit: nach einem Neustart steht sofort da, was noch offen ist (sie ist gespeichert)
  let queueJob: ActivityHandle | null = null;
  let queuePeak = 0;
  // Termin-/Mailzuordnungen (.bergwork/termine.json, mails.json; beim ersten Abruf auch der Altbestand) und der Umzug
  // der Einrichtung in die Hauptablage laufen über die Warteschlange und stehen zusätzlich als eigene Arbeit da
  let linksJob: ActivityHandle | null = null;
  let linksPeak = 0;
  let setupJob: ActivityHandle | null = null;
  let setupMoving = false;
  function queuePart() {
    const links = queue.ops.filter((o) => o.kind === "eventLink.set" || o.kind === "mailLink.set").length;
    if (!links) {
      linksJob?.done();
      linksJob = null;
      linksPeak = 0;
    } else {
      linksJob ??= startActivity({ key: "links", kind: "links", showAfter: 3000, stallMs: 10 * 60_000, logArea: "abgleich", retry: retryFlush });
      if (links > linksPeak) linksPeak = links;
      linksJob.progress(linksPeak - links, linksPeak);
    }
    const setup = setupMoving && queue.ops.some((o) => o.kind === "doc.setup");
    if (!setup) {
      setupMoving = false;
      setupJob?.done();
      setupJob = null;
    } else {
      // i18n-ignore (Protokollbereich)
      setupJob ??= startActivity({ key: "setup-move", kind: "setup", showAfter: 1500, stallMs: 10 * 60_000, logArea: "einrichtung", retry: retryFlush });
    }
    for (const job of [linksJob, setupJob]) job?.wait(status.paused === "offline" ? t("activity.waitOffline") : status.paused === "auth" ? t("activity.waitSignIn") : undefined);
  }
  function queueActivity() {
    queuePart();
    // Geparktes (wartet auf Aufnahme ins Team bzw. auf eine Freigabe) steht als Hinweis da, nicht als hängende Arbeit
    // auch was auf das Firmenteam wartet bzw. auf einen Plan, der darauf wartet (Rückmeldung 24.11.2026: 12 von 33 · 36 %
    // stand endlos da, obwohl nichts mehr lief)
    const cur = store.getState();
    const parked = queue.ops.filter((o) => parkedOn(o, queue.ops, cur));
    const pending = status.pending - parked.length;
    if (pending <= 0) {
      queueJob?.done();
      queueJob = null;
      queuePeak = 0;
      return;
    }
    // Senden mit Rückgängig-Frist (10 s) blinkt nicht auf; ohne Fortschritt über 10 min gilt sie als hängend
    queueJob ??= startActivity({ key: "queue", kind: "queue", showAfter: 3000, stallMs: 10 * 60_000, retry: retryFlush });
    if (pending > queuePeak) queuePeak = pending;
    queueJob.progress(queuePeak - pending, queuePeak);
    // alles Offene wartet auf das Firmenteam: kein Hängen, der Grund steht als eigene Zeile darüber (Voraussetzungen)
    const team = parked.length > 0 && parked.every((o) => parkedOn(o, queue.ops, cur) !== "denied") && queue.ops.every((o) => parked.includes(o));
    queueJob.wait(status.paused === "offline" ? t("activity.waitOffline") : status.paused === "auth" ? t("activity.waitSignIn") : team ? t(parked.some((o) => parkedOn(o, queue.ops, cur) === "member") ? "team.sync.waitMember" : "vor.sync.waitTeam") : undefined);
    const failing = queue.ops.find((o) => o.error && o.attempts > 0);
    queueJob.note(failing?.error ? t("activity.lastAttempt", { attempts: failing.attempts, error: failing.error.split("\n")[0]!.slice(0, 160) }) : undefined);
  }

  // ------------------------------------------------------------ lokale Änderungen → Operationen
  let base: State = store.getState();
  let dirty = false;
  let diffTimer: ReturnType<typeof setTimeout> | undefined;
  const onlineRoots = (s: State) => options.onlineRoots?.(s) ?? new Set<ID>();
  /** Vergleichskontext: online geführte Ablagen, Zeitkalender (gleiches Zeitfenster wie beim Lesen) */
  /** Neuanlagen von Dateien bzw. Ordnern, die gerade laufen (#370: Umbenennen danach nachziehen) */
  const laufend = () => new Set<ID>(queue.ops.filter((o) => o.started && (o.kind === "file.create" || o.kind === "file.upload")).map((o) => o.ref));
  const diffCtx = (s: State): DiffContext => ({ onlineRoots: onlineRoots(s), timeSync: timeSyncOf(s, caps, new Date(now() - CALENDAR_BACK).toISOString()), laufend: laufend() });

  let suppress = false;

  function flushDiff(target: State) {
    clearTimeout(diffTimer);
    if (dirty && active) {
      const from = base;
      const { copies } = stripCopies(from, target);
      if (Object.keys(copies).length) {
        // Kopien tragen die Graph-ID des Originals: im Zustand lösen (sonst träfen spätere Änderungen das Original)
        suppress = true;
        store.applyExternal((d) => {
          for (const [key, ids] of Object.entries(copies)) for (const x of d[key as keyof typeof copies] as { id: ID; graph?: unknown }[]) if (ids!.includes(x.id)) delete x.graph;
        });
        suppress = false;
        target = store.getState();
      }
      let ops = markEmptyFolderDeletes(diffToOps(from, target, diffCtx(target)), from, target);
      const held = heldFileDeletes(ops, from);
      if (held.size) {
        appLog("warn", "ablage", `Löschen in Microsoft 365 ohne Rückfrage zurückgehalten: ${held.size} Einträge`); // i18n-ignore
        // derselbe Hinweis wie auf der Platte (filesync.ts `holdDeletes`, #408): gezählt samt Inhalt der Ordner
        toast(t("platform.deleteHeld", { count: mitInhalt(from, held) }));
        ops = ops.filter((o) => !("ref" in o && o.kind === "file.delete" && held.has(o.ref)));
        suppress = true;
        store.applyExternal((d) => {
          for (const id of held) {
            const f = d.files.find((x) => x.id === id);
            if (f?.trashedAt) f.trashedAt = undefined;
          }
        });
        suppress = false;
        target = store.getState();
      }
      ops = holdAussen(verbindeErsetzen(ops, target, from), from);
      if (ops.length) {
        queue.enqueue(ops, now());
        scheduleRun();
      }
      // Ein Termin ohne Graph-ID wird im Auftrag für die Neuanlage weiterbearbeitet, dafür gibt es keinen eigenen
      const wieder = from.events !== target.events && queue.wiederFragen((o) => {
        if (o.kind !== "event.create" && o.kind !== "event.detach") return undefined;
        const [alt, e] = [from, target].map((s) => s.events.find((x) => x.id === o.ref));
        return alt && e && !e.graph && JSON.stringify(gastStand(alt)) !== JSON.stringify(gastStand(e)) ? gastStand(e) : undefined;
      });
      if (wieder) scheduleRun();
    }
    dirty = false;
    base = target;
  }

  /** Einträge samt allem darunter (wie die Platte zählt: Knoten und mitgelöschter Inhalt) */
  function mitInhalt(s: State, ids: ReadonlySet<ID>): number {
    const kids = new Map<ID, ID[]>();
    for (const f of s.files) if (f.parentId) kids.set(f.parentId, [...(kids.get(f.parentId) ?? []), f.id]);
    const seen = new Set<ID>();
    const walk = (id: ID) => {
      if (seen.has(id)) return;
      seen.add(id);
      for (const k of kids.get(id) ?? []) walk(k);
    };
    for (const id of ids) walk(id);
    return seen.size;
  }

  /**
   * Außenwirkung (domain/aussen.ts, Rückmeldung 24.11.2026): Aufträge, die anderen Post schicken, gehen nur mit Freigabe
   * des Nutzers raus (Knopf „Einladung senden“ bzw. Rückfrage); alle anderen werden zurückgehalten und erfragt.
   */
  let aussenFrage: Promise<unknown> = Promise.resolve();
  let eingabeFrage = aussenFrage;
  const offenePatches: OffenePatches = new Map();
  function fragen(held: GraphOp[], from: State, uebernehmen?: () => boolean, bisher?: GraphOp) {
    for (const o of held) if (o.kind === "event.patch") offenePatches.set(o, {});
    if (!uebernehmen) queue.vorlegen(held, now());
    const alle = held;
    const konto = status.account;
    const beginn = sitzung;
    const gueltig = () => beginn === sitzung && !stopped && active && !!konto && !!status.account && sameAccount(konto, status.account);
    aussenFrage = aussenFrage.then(async () => {
      const an = new Map<string, AussenEmpfaenger>();
      for (const o of held) for (const x of (o.data!.aussen as AussenWirkung).an) an.set(`${x.art}:${x.email.toLowerCase()}`, x);
      const neu = held.every((o) => o.kind === "event.create");
      if (!gueltig()) return;
      const op = held[0]!;
      const info: AussenFrage = { an: [...an.values()], neu };
      if (op.kind.startsWith("event.")) {
        info.weitere = (op.data!.aussen as AussenWirkung).frei;
        const termin: Partial<CalendarEvent> = { ...op.data?.stand };
        if (op.kind === "event.respond") termin.response = op.fields?.response as CalendarEvent["response"];
        const to = [...info.an, ...(info.weitere ?? [])];
        if (termin.description && outsideRecipients(from, { to, cc: [] }).length) termin.description = withoutAppLinksText(termin.description);
        info.termin = termin;
      }
      const choice = await options.decideAussen?.(info);
      if (!gueltig()) return;
      if (!uebernehmen) held = held.filter((o) => queue.vorgelegt(o));
      if (!held.length) return;
      if (!choice || choice === "later") {
        if (geschlossen(held, from, uebernehmen)) return;
        if (!uebernehmen && neu) store.applyExternal((d) => {
          const e = d.events.find((x) => x.id === op.ref);
          if (e && !e.graph) e.draft = true;
        });
        else if (!uebernehmen) queue.vormerken(held, now());
        else queue.zurueckstellen(held);
        return;
      }
      // Auch die letzte Eingabe vor der Antwort gehört bereits zur nächsten Frage.
      if (dirty) flushDiff(store.getState());
      if (uebernehmen && !uebernehmen()) return;
      if (choice === "skip" && bisher) {
        store.applyExternal((d) => gastStandWiederherstellen(d, bisher, held[0]!.data!.stand));
        queue.enqueue([bisher], now());
        scheduleRun();
        return;
      }
      if (choice === "send" && uebernehmen) store.applyExternal((d) => {
        for (const o of held) {
          const beiFrage = from.events.find((e) => e.id === o.ref);
          if (beiFrage) gastStandWiederherstellen(d, o, gastStand(beiFrage));
        }
      });
      const aktuell = store.getState();
      const offen = held.filter((o) => {
        if (o.kind === "event.delete") return !aktuell.events.some((e) => e.id === o.ref);
        if (o.kind === "event.cancelOccurrence") return aktuell.events.find((e) => e.id === o.ref)?.recurrence?.exceptions?.includes(o.data?.day);
        return true;
      });
      if (offen.length) antworte(offen, from, !!uebernehmen, choice, an.size);
      if (uebernehmen && (!offen.length || choice === "skip")) queue.enqueue([]);
    }).finally(() => {
      for (const o of alle) offenePatches.delete(o);
      if (gueltig()) queue.beantwortet(alle);
    })
      // i18n-ignore (Protokoll)
      .catch((error) => appLog("warn", "aussen", `Rückfrage fehlgeschlagen: ${String(error)}`));
    if (!uebernehmen) eingabeFrage = aussenFrage;
  }

  /** Rückfrage geschlossen: Handlungen zurücknehmen, Getipptes bleibt offen. `false` = es war nur Getipptes. */
  function geschlossen(held: GraphOp[], from: State, uebernehmen?: () => boolean): boolean {
    const teile = held.map((o) => handlungUndEingabe(store.getState(), o));
    if (!teile.some((x) => x.handlung)) return false;
    if (dirty) flushDiff(store.getState());
    if (uebernehmen && !uebernehmen()) return true;
    for (const [i, { handlung }] of teile.entries()) if (handlung?.kind === "event.patch") {
      // der Teil tritt an die Stelle der offenen Frage, samt inzwischen gelesenen Werten
      offenePatches.set(handlung, offenePatches.get(held[i]!) ?? {});
      if (handlung !== held[i]) offenePatches.delete(held[i]!);
    }
    const eigene = (o: GraphOp) => o.kind === "event.respond" || o.kind === "event.detach";
    const uebrige = teile.flatMap(({ handlung }) => (handlung && !eigene(handlung) ? [handlung] : []));
    if (uebrige.length) antworte(uebrige, from, !!uebernehmen, "skip", 0);
    store.applyExternal((d) => {
      for (const { handlung, eingabe } of teile) if (handlung && eigene(handlung)) handlungZurueck(d, handlung, !!eingabe);
    });
    for (const { handlung } of teile) if (handlung) offenePatches.delete(handlung);
    toast(t("aussen.reverted"));
    const offen = teile.flatMap(({ eingabe }) => {
      const e = eingabe && store.getState().events.find((x) => x.id === eingabe.ref);
      return e ? [ohneGastfreigabe({ ...eingabe, data: { ...eingabe.data, stand: gastStand(e) } })] : [];
    });
    // z. B. nur die Erinnerung: betrifft keinen Gast, geht wie immer
    const still = (o: GraphOp) => o.kind === "event.patch" && !Object.keys(o.fields ?? {}).some((k) => EVENT_NOTIFY_FIELDS.has(k));
    queue.enqueue(offen.filter(still), now());
    const warten = offen.filter((o) => !still(o));
    if (warten.length) queue.vormerken(warten, now());
    scheduleRun();
    return true;
  }

  function holdAussen(ops: (GraphOp | CancelOp)[], from: State): (GraphOp | CancelOp)[] {
    const out: (GraphOp | CancelOp)[] = [];
    const held: GraphOp[] = [];
    // einmalig (#356): dieser Abgleich nimmt alle offenen Freigaben; jede deckt nur ihren Eintrag, ihre Art und Personen
    const frei = nimmAussenFreigaben();
    for (const o of ops) {
      if (!isCancel(o) && o.kind === "event.respond" && queue.antwortZurueck(o)) continue;
      const w = !isCancel(o) ? (o.data?.aussen as AussenWirkung | undefined) : undefined;
      if (isCancel(o) || !w) {
        out.push(o);
        continue;
      }
      const refs = [o.ref, o.data?.masterId as ID | undefined].filter((x): x is ID => !!x);
      // je Empfänger (#356b): ausdrücklich gewählte (a) und ungefragte (b) können im selben Auftrag stehen (Sammelfenster)
      const gedeckt = w.ok ? w.an : w.an.filter((x) => deckt(frei, refs, x));
      if (gedeckt.length === w.an.length) out.push({ ...o, data: { ...o.data, aussen: { ...w, ok: true } } });
      else held.push({ ...o, data: { ...o.data, aussen: { an: w.an.filter((x) => !gedeckt.includes(x)), ...(gedeckt.length ? { frei: gedeckt } : {}) } satisfies AussenWirkung } });
    }
    if (held.length) {
      appLog("info", "aussen", `${held.length} Aufträge mit Außenwirkung warten auf Rückfrage (${held.map((o) => `${o.kind} #${kurz(o.ref)}`).join(", ")})`); // i18n-ignore
      // Jeder Termin zeigt genau seinen Inhalt mit genau seinen Empfängern.
      for (const o of held) if (o.kind.startsWith("event.")) fragen([o], from);
      const rest = held.filter((o) => !o.kind.startsWith("event."));
      if (rest.length) fragen(rest, from);
    }
    return out;
  }

  /**
   * Gelöstes Vorkommen, beim Ausführen erfragt und nicht gesendet (#417): abgelehnte Einladungen und Absagen zurücknehmen, der
   * Rest geht wie freigegeben. Betrifft es die Aktualisierung selbst, fällt das Vorkommen in die Serie zurück
   */
  function vorkommenNichtGesendet(d: State, o: GraphOp, rest: GraphOp[]) {
    const e = d.events.find((x) => x.id === o.ref);
    if (!e || e.graph) return;
    const w = o.data!.aussen as AussenWirkung;
    const leute = o.data!.leute as Pick<CalendarEvent, "attendeeIds" | "external"> | undefined;
    if (!leute || w.an.some((a) => a.art === "update")) {
      ausnahmeZurueck(d, o);
      return;
    }
    const art = new Map(w.an.map((a) => [a.email.trim().toLowerCase(), a.art]));
    const von = (email: string | undefined) => art.get((email ?? "").trim().toLowerCase());
    const mail = (id: ID) => d.people.find((p) => p.id === id)?.email;
    e.attendeeIds = [...e.attendeeIds.filter((id) => von(mail(id)) !== "invite"), ...leute.attendeeIds.filter((id) => von(mail(id)) === "cancel" && !e.attendeeIds.includes(id))];
    e.external = [...(e.external ?? []).filter((a) => von(a.email) !== "invite"), ...structuredClone(leute.external ?? []).filter((a) => von(a.email) === "cancel" && !e.external?.some((y) => y.email.toLowerCase() === a.email.toLowerCase()))];
    const alt = o.data!.aussenVorher as AussenWirkung | undefined;
    rest.push({ ...o, data: { ...o.data, stand: gastStand(e), aussen: alt ?? { an: w.frei ?? [], ok: true } } });
  }

  /** `ausWarteschlange`: Auftrag kam erst beim Ausführen zur Rückfrage (lokaler Stand ist schon der neue) */
  function antworte(held: GraphOp[], from: State, ausWarteschlange: boolean, choice: "send" | "skip", anzahl: number) {
    const patches = held.filter((o) => o.kind === "event.patch");
    if (patches.length) store.applyExternal((d) => {
      for (const o of patches) terminAntwort(d, o, choice === "send", offenePatches, ausWarteschlange ? from.events.find((e) => e.id === o.ref) : undefined);
    });
    // Empfänger, die der Nutzer im selben Auftrag schon ausdrücklich gewählt hat (#356b): nicht erfragt, gehen in jedem Fall
    const freiVon = (o: GraphOp) => (o.data!.aussen as AussenWirkung).frei ?? [];
    if (choice === "send") {
      // i18n-ignore (Protokoll)
      appLog("info", "aussen", `gesendet nach Rückfrage: ${held.length} Aufträge an ${anzahl} Empfänger`);
      queue.enqueue(held.map((o) => ({ ...o, data: { ...o.data, aussen: { an: [...freiVon(o), ...(o.data!.aussen as AussenWirkung).an], ok: true } } })), now());
      scheduleRun();
      return;
    }
    const behalten = held.reduce((n, o) => n + freiVon(o).length, 0);
    appLog("info", "aussen", `nicht gesendet: ${held.length} Aufträge, Neuanlagen bleiben Entwurf, Änderungen zurückgenommen${behalten ? ` (außer ${behalten} ausdrücklich gewählten Empfängern)` : ""}`); // i18n-ignore
    // Antwort als Gast: zusagen/absagen bleibt, nur ohne Mail an den Organisator (Graph `sendResponse: false`)
    const rest: GraphOp[] = [];
    const strip = (o: GraphOp, extra: Record<string, unknown> = {}): GraphOp => {
      const { aussen: _a, ...data } = o.data ?? {};
      void _a;
      return { ...o, data: { ...data, ...extra } };
    };
    for (const o of held) if (o.kind === "event.respond") rest.push(strip(o, { sendResponse: false }));
    // Planner: Aufgabe/Änderung geht, nur ohne die neu Zuständigen (sonst mailt Planner ihnen)
    const tasksHeld = held.filter((o) => o.kind === "task.create" || o.kind === "task.patch");
    store.applyExternal((d) => {
      for (const o of tasksHeld) {
        const t = d.tasks.find((x) => x.id === o.ref);
        if (!t) continue;
        // nur die erfragten (nicht gewählten) Zuständigen heraus; ausdrücklich gewählte und alle übrigen Felder bleiben
        const drop = new Set((o.data!.aussen as AussenWirkung).an.map((a) => a.ref).filter(Boolean));
        t.assigneeIds = t.assigneeIds.filter((id) => !drop.has(id));
        const frei = freiVon(o);
        const next = frei.length ? { ...o, data: { ...o.data, aussen: { an: frei, ok: true } satisfies AussenWirkung } } : strip(o, {});
        rest.push(o.kind === "task.patch" ? { ...next, fields: { ...(o.fields ?? {}), assigneeIds: [...t.assigneeIds] } } : next);
      }
      for (const o of held) if (o.kind === "event.create") {
        const e = d.events.find((x) => x.id === o.ref);
        if (e && !e.graph) e.draft = true;
      }
      for (const o of held) {
        if (o.kind === "event.detach" && ausWarteschlange) vorkommenNichtGesendet(d, o, rest);
        else if (o.kind === "event.detach" || o.kind === "event.cancelOccurrence") ausnahmeZurueck(d, o);
        else if (o.kind === "event.delete" && !d.events.some((x) => x.id === o.ref)) {
          const old = from.events.find((x) => x.id === o.ref);
          if (old) d.events.push(structuredClone(old));
        }
      }
    });
    if (rest.length) {
      queue.enqueue(rest, now());
      scheduleRun();
    }
  }

  const unsubscribe = store.onStateChange((prev, next, source) => {
    if (suppress) return;
    if (store.getMode?.() === "demo") {
      // Änderungen an Beispieldaten erzeugen keine Operationen für Microsoft 365
      dirty = false;
      base = next;
      return;
    }
    if (source === "external" || source === "reset" || source === "remote") {
      // Ausstehende eigene Änderungen vorher erfassen, dann die Basis nachziehen
      if (dirty) flushDiff(prev);
      base = next;
      return;
    }
    dirty = true;
    if (source === "undo" && (prev.events !== next.events || prev.chat !== next.chat)) return flushDiff(next);
    // „Einladung senden“ bestätigt nur den Stand dieses Schritts. Spätere Änderungen dürfen
    // auch innerhalb der 250 ms nicht unter dieselbe Freigabe fallen.
    if (prev.events !== next.events && hatOffeneFreigabe()) return flushDiff(next);
    clearTimeout(diffTimer);
    // Papierkorb sofort sichern. Sonst kann Schließen während der Tipp-Pause den Auftrag oder sein Rückgängig verlieren.
    if (prev.files !== next.files && next.files.some((f, i) => f.trashedAt !== prev.files[i]?.trashedAt)) return flushDiff(next);
    diffTimer = setTimeout(() => flushDiff(store.getState()), 250);
  });

  /** Regel-Änderungen der App selbst (z. B. neue Antwort in den Projektordner): ohne Undo, aber übertragen */
  function localChange(label: string, fn: (d: State) => void) {
    if (store.mutate) {
      store.mutate(label, fn, { undoable: false });
      return;
    }
    if (dirty) flushDiff(store.getState());
    const prev = store.getState();
    store.applyExternal(fn);
    const ops = diffToOps(prev, store.getState(), diffCtx(store.getState()));
    if (ops.length) queue.enqueue(ops, now());
  }

  /**
   * Projekt geöffnet: projekt.json frisch prüfen (nur der ETag; geändert → Abgleich), höchstens alle 10 s je Projekt –
   * sonst sähe man eine Änderung der Kollegen erst nach bis zu einer Minute (Projektleitung, Rückmeldung 23.11.2026)
   */
  const opened = new Map<ID, number>();
  /** gezielte Kanalprüfung je Projekt: Zeitpunkt der letzten (Drossel) bzw. laufende Prüfung */
  const channelChecks = new Map<ID, { at: number; run?: Promise<void> }>();
  function checkProject(projectId: ID): Promise<void> {
    const known = channelChecks.get(projectId);
    if (known?.run) return known.run;
    if (!active || !caps || store.getMode?.() === "demo" || now() - (known?.at ?? 0) < CHANNEL_CHECK_MS) return Promise.resolve();
    const s = store.getState();
    const p = s.projects.find((x) => x.id === projectId);
    if (!p) return Promise.resolve();
    const teamId = caps.teams ? companyTeamId(s) : undefined;
    const driveId = p.graph?.extra?.driveId;
    const folderId = p.graph?.extra?.folderId;
    // über die gemeinsame Aktivitäten-Stelle (platform/activity.ts): sichtbar, falls es dauert
    const job = startActivity({ key: `check:${projectId}`, kind: "sync", scope: projectTitle(p, s), logArea: "abgleich" });
    const run = (async () => {
      try {
        const [list, doc] = await Promise.all([
          teamId ? transport.request<{ value?: Omit<ChannelPull, "teamId">[] }>({ method: "GET", path: `/teams/${teamId}/channels` }) : null,
          // kodierung-ok: eigene JSON-Datei der App (nur Verweise in m365)
          driveId && folderId && (!p.graph?.extra?.channelId || !(p.graph.extra.notebookId || p.graph.extra.sectionId)) ? transport.request<string>({ method: "GET", path: `/drives/${driveId}/items/${folderId}:/.bergwork/projekt.json:/content`, responseType: "text" }) : null,
        ]);
        const channels: ChannelPull[] | undefined = list && list.status === 200 && list.body?.value ? list.body.value.map((c) => ({ id: c.id, displayName: c.displayName, description: c.description, membershipType: c.membershipType, webUrl: c.webUrl, teamId: teamId! })) : undefined;
        const m365: Record<string, string> = {};
        if (doc?.status === 200) {
          try {
            // kodierung-ok: eigene JSON-Datei der App
            const m = (JSON.parse(typeof doc.body === "string" ? doc.body : JSON.stringify(doc.body)) as { m365?: Record<string, unknown> }).m365 ?? {};
            for (const k of ["channelId", "notebookId", "sectionId"]) if (typeof m[k] === "string" && m[k]) m365[k] = m[k] as string;
          } catch {
            /* nicht lesbar: der volle Abgleich meldet es */
          }
        }
        // projekt.json nennt einen Kanal, den die Liste (noch) nicht zeigt: über die ID holen (BT10)
        const ref = m365.channelId ?? p.graph?.extra?.channelId;
        if (teamId && channels && ref && ref !== "none" && !channels.some((c) => c.id === ref)) {
          const one = await channelById(teamId, ref);
          if (one && one !== "gone") channels.push(one);
        }
        if (channels || Object.keys(m365).length) store.applyExternal((d) => applyProjectCheck(d, { projectId, teamId, channels, m365 }));
        job.done();
      } catch (error) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "abgleich", `Kanal von ${kurz(projectId)} prüfen: ${errorText(error).split("\n")[0]}`);
        job.done();
      } finally {
        channelChecks.set(projectId, { at: now() });
      }
    })();
    channelChecks.set(projectId, { at: now(), run });
    return run;
  }

  /** Kanal über die ID: gefunden, weg (404) oder unklar (null) */
  async function channelById(teamId: string, id: string): Promise<ChannelPull | "gone" | null> {
    const res = await transport.request<Omit<ChannelPull, "teamId">>({ method: "GET", path: `/teams/${teamId}/channels/${encodeURIComponent(id)}` }).catch(() => null);
    if (res?.status === 404) return "gone";
    if (!res || res.status !== 200 || !res.body?.id) return null;
    const c = res.body;
    return { id: c.id, displayName: c.displayName, description: c.description, membershipType: c.membershipType, webUrl: c.webUrl, teamId };
  }
  /** je Sitzung nicht erneut fragen (weg oder nicht lesbar, z. B. Kanal eines anderen Teams) */
  const channelProbeSkip = new Set<string>();
  /**
   * Kanäle, die eine projekt.json nennt, die Kanalliste des Firmenteams aber nicht zeigt: Teams listet neue Kanäle
   * verzögert (Büro-Tag BT10). Über die ID gelesen erscheint der Kanal des Kollegen gleich am Projekt; „Kanal anlegen“
   * bliebe sonst angeboten und scheiterte am vergebenen Namen.
   */
  async function confirmChannels(listed: Set<string> | null) {
    const s = store.getState();
    const teamId = caps?.teams ? companyTeamId(s) : undefined;
    if (!teamId || !listed) return;
    const ids = [...new Set(s.projects.map((p) => p.graph?.extra?.channelId).filter((id): id is string => !!id && id !== "none" && !listed.has(id) && !channelProbeSkip.has(id)))].slice(0, 10);
    if (!ids.length) return;
    const found: ChannelPull[] = [];
    const gone: string[] = [];
    for (const id of ids) {
      const r = await channelById(teamId, id);
      if (r === "gone") gone.push(id);
      else if (r) found.push(r);
      if (r !== null && r !== "gone") continue;
      channelProbeSkip.add(id);
    }
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("abgleich", `Kanäle aus projekt.json, von Teams noch nicht gelistet: ${found.length} über die ID gelesen, ${gone.length} nicht mehr da`);
    store.applyExternal((d) => applyChannelsById(d, teamId, found, gone));
  }

  async function refreshProject(projectId: ID): Promise<boolean> {
    if (!active || store.getMode?.() === "demo") return false;
    const p = store.getState().projects.find((x) => x.id === projectId);
    const driveId = p?.graph?.extra?.driveId;
    const folderId = p?.graph?.extra?.folderId;
    if (!p?.graph?.id || !driveId || !folderId || now() - (opened.get(projectId) ?? 0) < 10_000) return false;
    opened.set(projectId, now());
    try {
      const res = await transport.request<{ eTag?: string }>({ method: "GET", path: `/drives/${driveId}/items/${folderId}:/.bergwork/projekt.json?$select=id,eTag` });
      if (res.status !== 200 || res.body?.eTag === store.getState().projects.find((x) => x.id === projectId)?.graph?.etag) return false;
      await syncNow();
      return true;
    } catch {
      return false;
    }
  }

  /** zuletzt protokollierte Lücken der Mail-Zuordnung (#371): nur bei Änderung eine Zeile */
  let lastGapLine = "";
  /** je Postfach die Mailordner (Graph-IDs), deren Delta ohne Eigenschaften liest (#371b) */
  const kopfOhne = new Map<string, string[]>();
  const kopfLeser = createKopfLeser({
    transport: () => (status.account ? transport : null),
    state: () => store.getState(),
    apply: (fn) => store.applyExternal(fn),
    now: () => now(),
    ohne: () => new Set([...kopfOhne.values()].flat()),
    angewendet: () => teamMailLinks(store.getState()),
  });
  /**
   * Mail-Zuordnungen fürs Team (domain/mail-links.ts, gleiche Bauart wie die Terminzuordnung): erst Eigenes in die
   * Projektdaten (Altbestand, in Outlook verschoben, verschwundene Datei), dann die Projektdaten auf die eigenen Kopien
   */
  function teamMailLinks(before: State) {
    const cur = store.getState();
    if (!cur.mailLinks || caps?.account === "personal") return;
    const pending = new Set([...queue.pendingRefs()].filter((r) => cur.conversations[r] !== undefined || before.conversations[r] !== undefined));
    const moved = new Map<ID, ID | undefined>();
    if (before.conversations !== cur.conversations && before.graph?.lastSync)
      for (const c of new Set([...Object.keys(before.conversations), ...Object.keys(cur.conversations)])) if (cur.conversations[c] !== before.conversations[c]) moved.set(c, before.conversations[c]);
    const repairs = planMailLinkRepairs(cur, { pending, moved, now: now() });
    if (repairs.length) {
      const ops: GraphOp[] = [];
      // Nachträge je Projekt zusammen (erster Start mit 0.1.20: Tausende Unterhaltungen → je Projekt ein Lesen, ein Schreiben)
      const heal = new Map<ID, ID[]>();
      for (const r of repairs) {
        if (r.why === "heal" && r.projectId) heal.set(r.projectId, [...(heal.get(r.projectId) ?? []), r.conversationId]);
        else if (r.why === "restore") ops.push({ key: `mailLink.set:${r.conversationId}`, kind: "mailLink.set", ref: r.conversationId, fields: { projectId: r.projectId }, base: { projectId: r.projectId }, data: { restore: r.projectId } });
        else ops.push({ key: `mailLink.set:${r.conversationId}`, kind: "mailLink.set", ref: r.conversationId, fields: { projectId: r.projectId }, base: { projectId: r.from ?? null }, data: {} });
      }
      for (const [projectId, convs] of heal) ops.push({ key: `mailLink.set:heal:${projectId}`, kind: "mailLink.set", ref: `heal:${projectId}`, fields: { projectId }, base: { projectId: null }, data: { heal: true, convs } });
      if (queue.enqueue(ops, now())) scheduleRun();
    }
    const busy = new Set([...pending, ...repairs.map((r) => r.conversationId), ...queue.ops.flatMap((o) => (Array.isArray(o.data?.convs) ? (o.data!.convs as ID[]) : []))]);
    if (planMailLinks(store.getState(), busy).length) localChange(t("sync.teamMailLinks"), (d) => void applyMailLinks(d, busy));
    // Spur (#371): Antworten, die über ihre Kopfzeilen ins Projekt gehörten, und wie viele Mails Kopfzeilen tragen – bei Änderung
    const gaps = replyGaps(store.getState());
    const gapLine = `${gaps.verwaist}/${gaps.mitKopf}/${gaps.mails}`;
    if (gapLine !== lastGapLine) {
      lastGapLine = gapLine;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      logInfo("abgleich", `Mail-Zuordnung: ${gaps.verwaist} Antworten ohne Projekt, deren Vorgänger im Projekt ist; ${gaps.mitKopf} von ${gaps.mails} Mails mit Antwort-Kopfzeilen`);
    }
  }

  // ------------------------------------------------------------ Warteschlange
  let runTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleRun(delay = 400) {
    if (options.manual || stopped) return;
    clearTimeout(runTimer);
    // Lange Fristen bleiben in nextAt erhalten. Zu große Timer würden sofort wieder auslösen.
    runTimer = setTimeout(() => void flush(), Math.min(delay, 2_147_483_647));
  }

  function hinweiseAnbinden() {
    const s = store.getState();
    if (!status.account || !s.graph?.account || accountKey(status.account) !== accountKey(s.graph.account)) return;
    hinweiseNachStart(s, queue);
    projektordnerAnbinden({ queue, apply: (fn) => store.applyExternal(fn), state: () => store.getState() });
    projektordnerAbgleichen(s);
  }

  async function flush(): Promise<RunSummary | null> {
    // Beispieldaten: nie an den echten Mandanten senden
    if (!active || !caps || store.getMode?.() === "demo") return null;
    if (dirty) flushDiff(store.getState());
    // Tests (ohne Timer): erst die Rückfrage zur Außenwirkung abwarten; die App sendet den Rest derweil weiter
    if (options.manual) {
      await eingabeFrage;
      if (!active || stopped) return null;
    }
    // Senden erst, wenn online (Befund 1): sonst wartet alles, ohne Versuche zu verbrauchen. Meldet die Webview
    // fälschlich „offline“ (WebKitGTK ohne Netzwerkdienst), geht trotzdem alle 5 min ein Versuch raus
    if (offlineNow()) {
      offlineSince ||= now();
      if (now() - offlineSince < OFFLINE_TRY_MS) {
        if (queue.size) setStatus({ paused: "offline" });
        writeInfo();
        return null;
      }
      offlineSince = now();
    } else offlineSince = 0;
    // Auch bei mehreren aktiven Abgleichen gehören die Hinweise zum Konto der ausführenden Warteschlange.
    if (queue.size && !hinweiseGebunden(queue)) hinweiseAnbinden();
    const recentBefore = new Set(queue.recent);
    const sum = await queue.run({
      context: () => ({
        t: lebendig(transport, () => touchActivity("sync")),
        daten: daten.driveId() && daten.roh() ? { driveId: daten.driveId()!, roh: daten.roh()! } : undefined,
        state: store.getState(),
        jetzt: () => store.getState(),
        caps: caps!,
        blob: options.blob,
        plainMail: options.plainMail,
        prefs: options.prefs,
        now,
        ...(options.localSync ? { localSync: () => options.localSync!(store.getState()) } : {}),
        // Außenwirkung ohne Freigabe beim Ausführen (z. B. alter Auftrag aus der Warteschlange): Rückfrage wie Outlook
        terminVorgemerkt: (id, feld, wert) => terminVorgemerkt(offenePatches, id, feld, wert),
        frageAussen: (op, w, bisher, uebernehmen) => {
          const vorher = op.kind === "event.detach" && op.data?.aussen?.ok ? op.data.aussen : undefined;
          fragen([{ ...op, data: { ...op.data, aussen: w, aussenVorher: vorher } }], store.getState(), uebernehmen, bisher);
        },
      }),
      apply: (fn) => store.applyExternal(fn),
      ...(store.persistDurably ? { dauerhaft: () => store.persistDurably!() } : {}),
      now,
    });
    // wartet etwas auf eine äußere Voraussetzung (Firmenteam)? In den Zustand, die Aktivitätsanzeige nennt es
    // (domain/voraussetzungen.ts) und verschwindet von selbst, sobald nichts mehr wartet
    const waits = queue.waits();
    if (JSON.stringify(store.getState().graph?.waits ?? {}) !== JSON.stringify(waits))
      store.applyExternal((d) => {
        d.graph = { pending: d.graph?.pending ?? 0, ...d.graph };
        if (Object.keys(waits).length) d.graph.waits = waits;
        else delete d.graph.waits;
      });
    // Die Wiederholfrist einzelner Aufträge sagt nach einer erfolgreichen Anfrage nichts mehr über das Netz.
    const paused = queue.ops.some((o) => o.paused === "auth") ? "auth"
      : queue.size && (sum.offline !== undefined || status.paused === "offline") ? "offline" : undefined;
    if (sum.auth) setStatus({ error: signinText(sum.auth), paused: "auth" });
    else {
      if (sum.conflicts || sum.failed) setStatus({ error: undefined });
      setStatus({ paused });
    }
    writeInfo();
    const next = queue.nextDue();
    if (next !== null && !options.manual && !stopped) scheduleRun(Math.max(500, next - now()));
    // eben selbst in Teams geschrieben (#216): im offenen Chat/Kanal nachlesen, den Empfängern im Team klingeln
    const cur = store.getState();
    const postedIn = new Set(queue.recent.filter((r) => r.result === "done" && !recentBefore.has(r) && r.op.kind === "message.post" && "ref" in r.op).map((r) => cur.chat.find((m) => m.id === (r.op as { ref: ID }).ref)?.channelId).filter((x): x is ID => !!x));
    if (openConv && postedIn.has(openConv)) void readConversation(openConv, "send");
    if (postedIn.size) void bellApi().then((b) => b.ring([...postedIn])).catch(() => undefined);
    return sum;
  }

  // ------------------------------------------------------------ Lesen
  let syncing: Promise<void> | null = null;
  /** Teams im vollen Abgleich: zuletzt voll gelesen; nächster Abgleich liest Teams auf jeden Fall (Klingel, unbekannter Chat) */
  let teamsFullAt = 0;
  let teamsForce = false;
  // Notizen (#307): zuletzt gelesen je Projekt („“ = alle Notizbücher); offene Notizenansichten (Neu laden)
  const notesReadAt = new Map<string, { at: number; problem?: string }>();
  const notesReset = new Set<() => void>();
  /**
   * Nächster Durchgang liest vollständig („Neu aus Microsoft 365 laden“, #291): ohne Delta, ohne Reihum, alle Details, das
   * ganze Mailfenster. OneNote nicht (#307): das liest das nächste Öffnen der Notizen neu (`notesReadAt` geleert, eine
   * offene Notizenansicht liest gleich). Bleibt gesetzt, bis ein solcher Durchgang übernommen ist.
   */
  let fullPass = false;
  /** übernommene vollständige Durchgänge (rebuild prüft, ob seiner durchkam) */
  let fullApplied = 0;
  /** erster Durchgang dieser Sitzung noch nicht übernommen (Ladeanzeige der Bereiche, store/laden.ts) */
  let sessionFirst = true;
  let vorschau: ReturnType<typeof projektvorschau>;
  /** Hauptablage („driveId/itemId“, dort liegt `.bergwork`) für die Klingel (graph/klingel.ts) – dasselbe Laufwerk, dessen Delta der Puls liest */
  const bellAnchorOf = (s: State) => {
    const st = s.setup?.projectsStorage;
    if (st?.driveId && st.itemId) return `${st.driveId}/${st.itemId}`;
    return mainDrive ? `${mainDrive.driveId}/${mainDrive.folderId}` : undefined;
  };
  /** Hauptablage, wie der letzte volle Abgleich sie aufgelöst hat (Einrichtung nennt oft nur Bibliothek und Pfad) */
  let mainDrive: { driveId: string; folderId: string } | undefined;
  const teamsFullMs = options.teamsFullMs ?? 5 * 60_000;
  /** Gedächtnis der Abrufe (Details reihum, Delta der Projektordner; graph/pull.ts) – je Sitzung */
  let pullState = createPullMemo();
  // Anfrage-Rekorder (graph/anfragen.ts): Dateianfragen der Hauptablage eigens zählen, Leseweg „Abgleich“ bzw. „Puls“
  setProjectsDrive(() => mainDrive?.driveId ?? store.getState().setup?.projectsStorage?.driveId);
  setDataDrive(() => daten.driveId());
  setAnfragenPhase(() => (status.syncing ? "a" : "p"));
  /** Projekte, deren fehlende eigene Stundendatei in dieser Sitzung schon nachgetragen wurde (graph/hours-share.ts) */
  const hoursBackfilled = new Set<ID>();
  /** in dieser Sitzung eingereihte Aufräum-Aufträge der Hinweis-Dateien (Empfänger je Eintrag, Absender je Projekt) */
  const noticesCleared = new Set<ID>();
  const noticesTidied = new Set<ID>();
  // Umzug der Einrichtung: je Grund und Ort einmal je Start; Wegweiser-Probe einmal je Start (graph/setup-move.ts)
  const movesTried = new Set<string>();
  /** gesendete Mails, deren verwaiste Entwürfe in dieser Sitzung schon geprüft wurden (#283) */
  const orphansTried = new Set<ID>();
  /** in diesem Start schon versucht: Team festhalten (`team:<id>`), Mitarbeiterliste abgelehnt (`roster`) */
  const rosterTried = new Set<string>();
  let rivalChecked = false;
  let signChecked = false;
  // noch keine Einrichtung: SharePoint-Seiten/Microsoft Search höchstens alle 10 min (Suchindex hinkt nach, Rückmeldung 23.11.)
  let lastSiteSearch = 0;
  /**
   * Beitrittsmarke (Rückmeldung 23.11.: das andere Konto ist noch nicht verbunden): wer die Einrichtung liest, legt seine eigene Datei
   * `.bergwork/verbunden/<Entra-ID>.json` an – nur Format und Zeitpunkt, nichts Persönliches; nie fremde, nie löschen.
   * Fehlende Rechte: einmal je Start versuchen; Drosselung/kein Netz: beim nächsten Abgleich wieder.
   */
  let joinMarked = false;
  /** Mitarbeiterliste schreiben; 403/404/423 = in diesem Start nicht mehr versuchen, sonst beim nächsten Abgleich */
  async function writeRoster(anchor: string, roster: SetupRoster) {
    const res = await transport.request<{ eTag?: string }>({ method: "PUT", path: `${rosterPath(anchor)}:/content`, bodyText: JSON.stringify(roster), contentType: "application/json" }).catch(() => ({ status: 0, body: undefined }));
    const done = res.status >= 200 && res.status < 300;
    if ([403, 404, 423].includes(res.status)) rosterTried.add("roster");
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog(done ? "info" : "warn", "einrichtung", done ? `Mitarbeiterliste der Einrichtung geschrieben (${roster.members.length} Mitglieder des gemeinsamen Teams)` : `Mitarbeiterliste nicht geschrieben: HTTP ${res.status}`);
    const etag = typeof res.body === "object" ? res.body?.eTag : undefined;
    if (done) store.applyExternal((d) => void (d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, roster: { ...roster, ...(etag ? { etag } : {}) } }));
  }

  async function markJoined(snap: Awaited<ReturnType<typeof pullAll>>) {
    if (joinMarked || !snap.joined || caps?.account !== "work" || !snap.me.id || snap.joined.ids.includes(snap.me.id)) return;
    const res = await transport.request({ method: "PUT", path: `${joinMarkPath(snap.joined.anchor, snap.me.id)}:/content`, bodyText: JSON.stringify({ format: 1, at: new Date(now()).toISOString() }), contentType: "application/json" }).catch(() => ({ status: 0 }));
    const done = res.status >= 200 && res.status < 300;
    if (done || [403, 404, 409, 423].includes(res.status)) joinMarked = true;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog(done ? "info" : "warn", "einrichtung", done ? "Beitrittsmarke geschrieben (Kollegenliste zeigt mich als verbunden)" : `Beitrittsmarke nicht geschrieben: HTTP ${res.status}${joinMarked ? "" : " – nächster Abgleich versucht es wieder"}`);
    if (done) store.applyExternal((d) => void (d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, joined: { ids: [...(d.graph?.joined?.ids ?? []), snap.me.id], at: d.graph?.joined?.at ?? snap.at } }));
  }

  /** Gerätekennung (wie in personen.json, graph/personen-sync.ts `deviceKey`), sobald bekannt */
  let geraetKey: string | undefined;
  async function geraetBericht() {
    // ohne Bibliothek „berg:work-Daten“ keine Berichte (weder schreiben noch lesen); Tests geben einen Speicher
    const speicher = options.geraeteSpeicher ?? (options.datenbibliothek !== false && daten.stand().art === "da" ? berichtSpeicher : undefined);
    if (!speicher) return;
    try {
      geraetKey ??= await deviceKey(options.kv, options.device?.().id);
      const inhalt = (await options.geraeteBericht?.(geraetKey)) ?? null;
      await geraeteTick({ speicher, kv: options.kv, getState: store.getState, apply: (fn) => store.applyExternal(fn), now }, geraetKey, inhalt);
    } catch (error) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "datei", `Gerätebericht: ${errorText(error).split("\n")[0]}`);
    }
  }
  let personenSoon: ReturnType<typeof setTimeout> | undefined;
  async function personen(anchor: string | undefined) {
    try {
      const info = options.device?.() ?? {};
      const s = store.getState();
      const storage = s.setup?.projectsStorage;
      const norm = (u: string) => decodeURIComponent(u).toLowerCase().replace(/\/+$/, "");
      const libs = (options.syncedLibraries?.() ?? []).map(norm).filter(Boolean);
      const synced = info.localFiles === false || !storage?.url || storage.kind === "network" ? undefined : libs.some((l) => norm(storage.url) === l || norm(storage.url).startsWith(`${l}/`) || l.startsWith(`${norm(storage.url)}/`));
      const device = { id: await deviceKey(options.kv, info.id), ...(info.name ? { name: info.name } : {}), app: info.version || currentAppVersion() || undefined, synced, ...(mitDaten ? { daten: true } : {}) };
      const res = await personenTick({ t: transport, getState: store.getState, apply: (fn) => store.applyExternal(fn), now }, device, anchor);
      // als erledigt markiert, Teams kennt die Aufnahme aber noch nicht: bald noch einmal nachsehen
      if (res.doneButWaiting && !options.manual && !stopped) {
        clearTimeout(personenSoon);
        personenSoon = setTimeout(() => syncBald("Teams-Aufnahme"), 20_000);
      }
    } catch (error) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "datei", `personen.json: ${errorText(error).split("\n")[0]}`);
    }
  }
  /** Datenbibliothek für den Durchgang (graph/pull.ts `PullDaten`) */
  const pullDaten = (): PullContext["daten"] => {
    const driveId = daten.driveId();
    if (!driveId) return undefined;
    return {
      driveId,
      ankerVon: daten.ankerVon,
      merkeOrdner: daten.merkeOrdner,
      alte: () => datenAlte !== 0,
      nachziehen: async (tt, drive, items) => (await import("./datenbibliothek-pflege")).nachziehen(tt, driveId, drive, items as Parameters<typeof import("./datenbibliothek-pflege").nachziehen>[3]),
    };
  };
  /** Datenbibliothek suchen: beim Start, dann alle 30 min (bzw. sofort aus „Ablagen“ › berg:work-Daten) */
  const DATEN_SUCHE_MS = 30 * 60_000;
  let datenSucheAt = 0;
  /** Hauptablage laut letztem Abgleich (`<driveId>/<itemId>`) */
  let datenAnker: string | undefined;
  /** zuletzt versucht anzulegen (nach neu erteiltem Sites.Manage.All gleich, sonst mit der Suche alle 30 min) */
  let datenAnlegenAt = 0;
  /** Zustimmung für die Datenbibliothek still nachsehen, solange sie fehlt (eigener Takt, erst 15 min nach dem Start) */
  /** letzte Pflege (Übernahme, Phase 2), Anzahl Projektordner damals, Übernahme noch offen */
  let datenPflegeAt = 0;
  let datenOrdner = -1;
  let datenOffen = true;
  async function datenSuchen(): Promise<boolean> {
    const start = sitzung;
    const raw = daten.roh();
    if (!raw || !mitDaten || caps?.account !== "work") return false;
    const pflege = await import("./datenbibliothek-pflege");
    const drives = [datenAnker?.split("/")[0], mainDrive?.driveId, store.getState().setup?.projectsStorage?.driveId].filter((x): x is string => !!x);
    datenSucheAt = now();
    const before = daten.stand();
    let found = await pflege.findeDatenbibliothek(raw, drives, now());
    if (start !== sitzung || found.art === "unbekannt") return false;
    // fehlt: mit Sites.Manage.All legt ein Verwalter-Gerät sie an (versteckt; Wettlauf 409 → vorhandene); gewöhnliche
    // Nutzer bzw. ohne Rechte auf der Site: nichts anlegen, warten (Rückgriff: von Hand, Ablagen › berg:work-Daten)
    const s0 = store.getState();
    if (found.art === "fehlt" && found.siteId && caps?.dataLibraryCreate && status.account && canManageCompany(s0.people.find((p) => p.id === s0.me), s0)) {
      datenAnlegenAt = now();
      const made = await pflege.legeDatenbibliothekAn(raw, found.siteId, status.account.scopes, now());
      if (start !== sitzung) return false;
      if (made) found = made;
    }
    const { siteId: _site, ...stand } = found;
    daten.setze(stand);
    if (before.art !== stand.art || (stand.art === "da" && before.art === "da" && before.driveId !== stand.driveId)) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      logInfo("einrichtung", stand.art === "da" ? `Datenbibliothek gefunden (${kurz(stand.driveId)}) – Zustand ab jetzt dort, .bergwork als Spiegel` : "Datenbibliothek fehlt auf der Site der Hauptablage – Zustand weiter in .bergwork");
    }
    for (const l of datenHoerer) l();
    return true;
  }
  const datenHoerer = new Set<() => void>();
  /**
   * Datenbibliothek (#344) nach dem Abgleich: suchen (Site der Hauptablage; Verwalter sehen den Schritt „Bibliothek
   * anlegen“ unter Ablagen), danach einmal-Übernahme und Prüfung für Phase 2
   */
  async function datenbibliothek(setupAnchor: string | undefined) {
    try {
      datenAnker = setupAnchor?.includes("/") && !setupAnchor.includes(":") ? setupAnchor : mainDrive ? `${mainDrive.driveId}/${mainDrive.folderId}` : undefined;
      const st = daten.stand();
      // Sites.Manage.All inzwischen erteilt und noch nicht versucht: gleich suchen und anlegen
      const s1 = store.getState();
      const anlegen = st.art === "fehlt" && !!caps?.dataLibraryCreate && datenAnlegenAt < datenSucheAt && canManageCompany(s1.people.find((p) => p.id === s1.me), s1);
      if (st.art === "unbekannt" || anlegen || now() - datenSucheAt >= DATEN_SUCHE_MS) await datenSuchen();
      if (daten.stand().art !== "da") return;
      // Übernahme noch offen bzw. neue Projektordner: gleich; sonst Phase-2-Prüfung alle 30 min (zwei Lesungen)
      const folders = [...pullState.drives.values()].flatMap((m) => m.pull.folders.filter((f) => m.pull.metas[f.id]).map((f) => ({ driveId: m.pull.driveId, itemId: f.id })));
      if (!datenOffen && folders.length === datenOrdner && now() - datenPflegeAt < DATEN_SUCHE_MS) return;
      datenPflegeAt = now();
      datenOrdner = folders.length;
      const pflege = await import("./datenbibliothek-pflege");
      const r = await pflege.pflege(daten, { kv: options.kv, now: now(), anchor: datenAnker, ordner: folders, schalter: options.datenNurNeu ?? NUR_NEU_SCHALTER });
      datenOffen = r.offen > 0;
      if (r.alte !== null) datenAlte = r.alte;
    } catch (error) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "einrichtung", `Datenbibliothek: ${errorText(error).split("\n")[0]}`);
    }
  }
  /** Abrufe in Folge gescheitert (Hinweis ab dem zweiten) */
  let pullFailures = 0;
  /** schon eingereihte Heilungen (Projekt + Verweise): je Sitzung einmal, auch wenn die Datei sie nicht annimmt */
  const healsTried = new Set<string>();

  /** Ende des letzten Abgleichs: der Minutentakt fällt aus, wenn eben erst (z. B. vom Ablage-Puls) abgeglichen wurde */
  let lastSyncEnd = 0;
  /**
   * Der letzte volle Abgleich las Planner nicht, weil kein Firmenteam festgelegt ist (pull.ts `plannerRead: "noTeam"`).
   * Dann stößt der Planner-Puls keinen vollen Abgleich an – der läse die Pläne ebenso wenig (#367: nach dem Einlesen der
   * Hauptablage ohne Team begann so wenige Sekunden später ein zweiter voller Abgleich samt Projektordnern, für nichts).
   */
  let plannerOhneTeam = false;
  // Nur Lesefehler dieses Kontos am Ort anzeigen, keine Fehler der Schreibwarteschlange.
  function leseproblem(name: string, limited: string[]) {
    const pause = pullState.pauses?.get(name);
    const grund = offlineNow() ? t("errors.offline")
      : pause?.fail.status === 404 ? t("errors.notFound")
      : limited.includes(name) ? t("errors.denied")
      : t("loading.failed");
    return { grund, erneut: () => { clearAreaPause(pullState, name); retrySync(); } };
  }

  function bereicheGelesen(limited: string[]) {
    const fehler = new Map<string, ReturnType<typeof leseproblem>>();
    if (caps) {
      // Bei fehlender Freigabe wurde der Abruf gar nicht erst versucht. Rechte erneut abfragen.
      const erneut = () => void refreshAccess().then(retrySync).catch((error) => appLog("warn", "konto", errorText(error)));
      const denied = { grund: t("errors.denied"), erneut };
      if (!caps.onedrive) {
        fehler.set("projectsDrive", denied);
        fehler.set("files", denied);
      }
      for (const key of ["mail", "calendar", "contacts"] as const) if (!caps[key]) fehler.set(key, denied);
      if (!caps.tasks) fehler.set("planner", denied);
    }
    for (const name of ["projectsDrive", "mail", "sharedMailbox", "calendar", "planner", "todo", "contacts", "sharedContacts", "channels", "chats", "time"]) {
      if (limited.includes(name) || limited.includes(t("sync.temporary", { name }))) fehler.set(name === "todo" ? "planner" : name, leseproblem(name, limited));
    }
    for (const name of limited) {
      if (name.startsWith("projectFolder:")) fehler.set("projectsDrive", leseproblem(name, limited));
    }
    leseFehler(fehler);
  }

  /** Online-Ablagen, die der eben beendete Durchgang angelegt, aber nicht gelesen hat (#318) */
  let nachleseOffen: PullContext["onlineRoots"] = [];
  /** laufende Nachlese (Tests und Abläufe danach: `nachleseFertig`) */
  let nachlese: Promise<void> | null = null;
  /** Abbruch der laufenden Nachlese (ein neuer Durchgang beginnt und liest die Ablagen selbst) */
  let nachleseStop: { ab: boolean; durchgang: boolean; roots: number; uebernommen: number } | null = null;
  /** so lange wartet ein neuer Durchgang höchstens auf die abbrechende Nachlese (hängende Anfrage), dann startet er */
  const NACHLESE_WARTEN_MS = 2000;
  /** Übernahme des letzten Durchgangs (Protokoll: wie lange danach die Nachlese beginnt) */
  let uebernommenAt = 0;
  /** ein Abgleich von selbst (Takt, Puls, wieder sichtbar) wartet auf das Ende der Nachlese: sein Anlass */
  let nachDerNachlese: string | null = null;
  /** ein Abgleich von selbst wartet auf das Ende des Hinausziehens (#323): sein Anlass */
  let nachDemZug: string | null = null;

  /**
   * Online-Ablagen, deren Dateien seit dem Anlegen noch nicht gelesen sind (Nachlese offen, Schlüssel `nachleseOffen`):
   * Neuladen oder Beenden mitten in der Nachlese verliert sie nicht, der nächste Start liest sie gleich zu Beginn nach
   * (Windows-Abnahme 0.1.73: sie kamen erst mit dem nächsten vollen Abgleich). Raus, sobald übernommen bzw. ein
   * Durchgang sie gelesen hat.
   */
  const NACHLESE_KV = "nachleseOffen";
  const gemerkt = new Set<ID>();
  let gemerktGeladen = false;
  let merkKette: Promise<void> = Promise.resolve();
  function merkeNachlese(dazu: Iterable<ID>, weg: Iterable<ID>): void {
    const vorher = gemerkt.size;
    let geaendert = false;
    for (const id of dazu) if (!gemerkt.has(id)) ((geaendert = true), gemerkt.add(id));
    for (const id of weg) geaendert = gemerkt.delete(id) || geaendert;
    if (!geaendert && vorher === gemerkt.size) return;
    const wert = [...gemerkt];
    merkKette = merkKette.then(() => options.kv.set(NACHLESE_KV, wert)).catch(() => undefined);
  }
  async function gemerkteLaden(): Promise<void> {
    if (gemerktGeladen) return;
    gemerktGeladen = true;
    const alt = await options.kv.get<ID[]>(NACHLESE_KV).catch(() => null);
    if (Array.isArray(alt)) for (const id of alt) gemerkt.add(id);
  }

  /** Am Ende eines Durchgangs: welche Online-Ablagen hat er angelegt, aber nicht gelesen? */
  function neueOnlineAblagen(ctx: PullContext, auchGelesen: Iterable<ID> = []): PullContext["onlineRoots"] {
    if (!caps?.onedrive) return [];
    const gelesen = new Set([...ctx.onlineRoots.map((r) => r.rootId), ...auchGelesen]);
    const jetzt = store.getState();
    const online = options.onlineRoots?.(jetzt) ?? new Set<ID>();
    return jetzt.fileRoots.filter((r) => online.has(r.id) && r.storage && !gelesen.has(r.id)).map((r) => ({ rootId: r.id, storage: r.storage! }));
  }

  /**
   * Nur die Dateien neu entstandener Online-Ablagen nachlesen (erste Anmeldung, Neubeginn, neues Projekt) – erst
   * **nach** dem Durchgang (`syncing` ist aus), damit Mails, Termine und Aufgaben nicht auf die Dateien warten; sonst
   * stand der Projektordner bis zum nächsten Takt leer (1,5–3 min, #318). Kein zweiter voller Durchgang (doppelte
   * Anfragen, Drosselung). Gedrosselt bzw. nach der Frist: Rest im nächsten Takt (graph/pull.ts `pullNewOnlineRoots`).
   */
  function nachleseStarten(grund: string): void {
    // läuft noch eine: die Ablagen warten, bis sie steht (`finally` unten), statt still bis zum nächsten Takt
    if (!nachleseOffen.length || nachlese) return;
    const roots = nachleseOffen;
    ablagenOffen(roots);
    const limited: string[] = [];
    nachleseOffen = [];
    merkeNachlese(roots.map((r) => r.rootId), []);
    const stop = (nachleseStop = { ab: false, durchgang: false, roots: roots.length, uebernommen: 0 });
    // eigene Aktivität (Windows-Abnahme 0.1.73): sie meldete ihren Fortschritt in den Abgleich; nach ihrem Ende maß die
    // Wache dort ab ihrem letzten Schritt und zeigte Rot, obwohl die Schreibaufträge daneben liefen. Jede Antwort ist
    // ein Lebenszeichen; hängt eine Anfrage wirklich, meldet die Wache diese Aktivität.
    const job = startActivity({ key: "nachlese", kind: "sync", scope: t("common.files"), total: roots.length, logArea: "abgleich" });
    // jede fertig gelesene Ablage gleich übernehmen (nicht erst am Ende): beim Abbruch geht nichts Fertiges verloren
    job.progress(0, roots.length);
    const uebernehmen = (pull: FilesPull) => {
      if (stop.durchgang) return;
      store.applyExternal((d) => applyOnlineFiles(d, [pull], undefined, options.onlineRoots ? onlineRoots(d) : undefined));
      ablageFertig(pull.rootId);
      stop.uebernommen += 1;
      merkeNachlese([], [pull.rootId]);
      job.progress(stop.uebernommen, roots.length);
    };
    // Projekte zuerst, in denen ich arbeite (wie „Meine“ in der Projektleiste), dann die übrigen, zuletzt Haupt- und
    // persönliche Ablagen: endet die Nachlese an der Frist, fehlen eher die selten gebrauchten Ordner
    const s0 = store.getState();
    const nachlesen = async () => {
      const { concernsMe } = await import("../domain/folder-projects");
      const rang = (r: (typeof roots)[number]): number => {
        const root = s0.fileRoots.find((x) => x.id === r.rootId);
        const p = root?.kind === "project" && root.projectId ? s0.projects.find((x) => x.id === root.projectId) : undefined;
        return !p ? 3 : concernsMe(s0, p) ? 0 : p.archived ? 2 : 1;
      };
      const nachProjekt = new Map(s0.fileRoots.filter((r) => r.projectId && !r.linked).map((r) => [r.projectId, r.id]));
      const vorrang = () => nachProjekt.get(options.openProject?.() ?? "");
      return pullNewOnlineRoots(lebendig(transport, () => job.progress()), roots, { memo: pullState, now, limited, vorrang, zuerst: rang, melde: (name) => job.step(name) }, options.nachleseFristMs, () => stop.ab, uebernehmen);
    };
    // i18n-ignore (Protokoll)
    logInfo("abgleich", `${roots.length} Online-Ablagen neu: nur ihre Dateien nachlesen (${uebernommenAt ? `${now() - uebernommenAt} ms nach der Übernahme, ` : ""}${grund})`);
    nachlese = nachlesen()
      .then(() => undefined)
      // i18n-ignore (Protokoll)
      .catch((e: unknown) => appLog("warn", "abgleich", `Nachlese: ${errorText(e)}`))
      .finally(() => {
        if (!stop.ab && !stopped && active) {
          ablagenStand(roots.filter((r) => leseAblage(r.rootId) === "pending"), (id) => leseproblem(`files:${id}`, limited));
        }
        job.done();
        nachlese = null;
        nachleseStop = null;
        // sonst bliebe „Dateien …“ stehen, solange kein Durchgang läuft
        if (!syncing) setSyncProgress(null);
        if (stopped) return;
        // ein Abgleich hat gewartet: jetzt bzw. nach dem laufenden Durchgang (der liest auch, was noch offen ist)
        if (nachDerNachlese) {
          const anlass = nachDerNachlese;
          // i18n-ignore (Protokoll)
          if (!ziehenLaeuft()) logInfo("abgleich", `Nachlese fertig: Abgleich (${anlass}) beginnt`);
          nachDerNachlese = null;
          // zieht gerade jemand Mails hinaus, wartet er auch darauf (#323, `syncBald`)
          void (syncing ?? Promise.resolve()).catch(() => undefined).then(() => syncBald(anlass));
        // i18n-ignore (Protokoll)
        } else if (!syncing) nachleseStarten("nach der vorigen Nachlese");
      });
  }

  /**
   * Abgleich von selbst (Minutentakt, Pulse, wieder sichtbar, Teams-Aufnahme): läuft die Nachlese, wartet er auf ihr
   * Ende (höchstens ihre Frist) statt sie abzubrechen (#318, Windows-Abnahme 0.1.73: der Takt brach sie nach knapp
   * 1 min ab, 1 von 12 Ablagen gelesen). Was jemand ausdrücklich anstößt (`syncNow`: Abgleichen, Neu laden,
   * Einrichtung, Anmeldung, wieder online, aufgewacht, unbekannter Chat klingelt), bricht sie weiterhin ab.
   */
  function syncBald(anlass: string): void {
    // Mails werden gerade hinausgezogen (#323, Windows-Abnahme 0.1.73): das Vorbereiten der Originale muss fertig sein,
    // solange die Maus gedrückt ist – ein Abgleich, der jetzt von selbst beginnt, wartet auf das Ende des Ziehens
    if (ziehenLaeuft()) {
      if (nachDemZug) return;
      nachDemZug = anlass;
      // i18n-ignore (Protokoll)
      logInfo("abgleich", `Abgleich (${anlass}) wartet auf das Ziehen`);
      nachDemZiehen(() => {
        const wartend = nachDemZug;
        nachDemZug = null;
        if (wartend && !stopped) syncBald(wartend);
      });
      return;
    }
    if (!nachlese) return void syncNow();
    if (nachDerNachlese) return;
    nachDerNachlese = anlass;
    // i18n-ignore (Protokoll)
    logInfo("abgleich", `Abgleich (${anlass}) wartet auf die Nachlese`);
  }

  /** bis kein Abgleich mehr läuft (auch keiner, der währenddessen startet) */
  async function syncIdle(): Promise<void> {
    while (syncing) await syncing.catch(() => undefined);
  }

  function syncNow(): Promise<void> {
    // laufende Nachlese zuerst beenden (bricht vor der nächsten Ablage ab): nie zwei, die dieselben Ordner listen
    syncing ??= (async () => {
      // dieser Durchgang liest alles; ein wartender Abgleich ist damit erledigt
      nachDerNachlese = null;
      nachDemZug = null;
      nachleseOffen = [];
      if (nachlese && nachleseStop) {
        const stop = nachleseStop;
        stop.ab = true;
        // höchstens kurz warten: eine hängende Anfrage der Nachlese hält den Durchgang nicht auf
        let warten: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([nachlese, new Promise<void>((r) => (warten = setTimeout(r, NACHLESE_WARTEN_MS)))]);
        clearTimeout(warten);
        stop.durchgang = true;
        // i18n-ignore (Protokoll)
        logInfo("abgleich", `Nachlese abgebrochen: ${stop.uebernommen} Ablagen übernommen, ${stop.roots - stop.uebernommen} im nächsten Takt`);
      }
      await doSync();
    })().finally(() => {
      syncing = null;
      lastSyncEnd = now();
      // Ablagen, die erst die Schreibaufträge nach der Übernahme angelegt haben
      // i18n-ignore (Protokoll)
      nachleseStarten("nach den Schreibaufträgen des Durchgangs");
    });
    return syncing;
  }

  async function doSync() {
    // Beispieldaten: echte Daten nicht hineinmischen (Abgleich ruht außerhalb des echten Modus)
    if (!active || !caps || store.getMode?.() === "demo") return;
    setStatus({ syncing: true });
    // erster Durchgang der Sitzung: Bereiche zeigen, dass ihr Stand gerade gelesen wird (Neuladen meldet `rebuild` selbst)
    const firstOfSession = sessionFirst;
    if (firstOfSession) ladenBeginnt("start");
    // sichtbar, wenn er länger dauert (platform/activity.ts); meldet sich in jedem Fall ab (finally)
    const job = startActivity({ key: "sync", kind: "sync", logArea: "abgleich", retry: retrySync });
    /** Lese-Aktivitäten, die erst mit dem übernommenen Stand fertig sind (pull.ts `readingProjects`) */
    const applied: (() => void)[] = [];
    /** liest die wieder aufgenommene Nachlese: dieser Durchgang listet sie nicht noch einmal */
    const ausgelassen = new Set<ID>();
    let uebernommen = false;
    try {
      // beim letzten Beenden offene Nachlese gleich wieder aufnehmen, neben den liegengebliebenen Schreibaufträgen
      if (firstOfSession) {
        await gemerkteLaden();
        if (gemerkt.size) {
          const s0 = store.getState();
          const online = caps.onedrive ? (options.onlineRoots?.(s0) ?? new Set<ID>()) : new Set<ID>();
          const wieder = s0.fileRoots.filter((r) => gemerkt.has(r.id) && online.has(r.id) && r.storage).map((r) => ({ rootId: r.id, storage: r.storage! }));
          merkeNachlese([], [...gemerkt].filter((id) => !wieder.some((r) => r.rootId === id)));
          if (wieder.length) {
            for (const r of wieder) ausgelassen.add(r.rootId);
            nachleseOffen = wieder;
            // i18n-ignore (Protokoll)
            nachleseStarten("beim letzten Beenden offen");
          }
        }
      }
      // Konto still nachsehen: Rechte zurückgenommen, Rolle/Adresse geändert (Rust erneuert mit .default, Befund 2)
      await checkAccount();
      if (!active) return;
      // Fehlt etwas aus der Liste, alle 15 min still nachsehen, ob die IT inzwischen freigegeben hat (Befund 12)
      if (status.account && !isPersonal(status.account) && missingAdmin(status.account) && now() - lastScopeCheck > SCOPE_CHECK_MS) {
        lastScopeCheck = now();
        // still: refreshAccess protokolliert selbst; nächster Versuch in 15 min. Pausen bleiben (#372)
        await refreshAccess({ still: true }).catch(() => undefined);
      }
      // Erst eigene Änderungen übertragen (sonst überschreibt Microsoft 365 sie beim Lesen)
      await flush();
      const s = store.getState();
      if (!active) return;
      const first = !s.graph?.lastSync;
      const started = now();
      const prefs = options.prefs;
      const touched = (touchedDuringPull = queue.pendingRefs());
      const fastApplied = (fastDuringPull = new Set());
      // Teams (Chats, Nachrichten) nur beim Start und alle `teamsFullMs` (Standard 5 min) bzw. wenn eine Klingel einen
      // unbekannten Chat meldet; sonst nur die Kanalliste (#216)
      const teamsNow = teamsForce || now() - teamsFullAt >= teamsFullMs;
      // vollständiger Durchgang (Neuladen): nichts als „schon bekannt“ überspringen
      const full = fullPass;
      const alle = pullContext(s, caps, options);
      const base: PullContext = ausgelassen.size ? { ...alle, onlineRoots: alle.onlineRoots.filter((r) => !ausgelassen.has(r.rootId)) } : alle;
      const ctx: PullContext = full ? { ...base, firstMailWindowDays: 0, known: { ...base.known, task: () => undefined, plan: () => false, pageModified: () => undefined } } : base;
      // OneNote nie im Abgleich (#307): Notizen liest erst der Klick auf „Notizen“ (readNotes)
      vorschau = projektvorschau(s);
      const snap = await pullAll(transport, { ...ctx, vorschau, teamsMessages: teamsNow, notes: false, memo: pullState, now, onApplied: applied, retry: retrySync, checkSign: !signChecked && canManageCompany(s.people.find((p) => p.id === s.me), s), checkRival: !rivalChecked, readProposals: canManageCompany(s.people.find((p) => p.id === s.me), s), searchSites: !s.graph?.docs?.setup && (!lastSiteSearch || now() - lastSiteSearch >= SITE_SEARCH_MS), prefEtags: prefs ? Object.fromEntries(PREF_FILES.map((f) => [f, prefs.etag(f)])) : undefined, ...(pullDaten() ? { daten: pullDaten() } : {}) }, options.kv);
      if (!active) return;
      for (const b of snap.mailboxes) kopfOhne.set(b.address.toLowerCase(), b.ohneEigenschaften ?? []);
      if (dirty) flushDiff(store.getState());
      setSyncProgress("apply");
      const applyStart = now();
      let newInbox: ID[] = [];
      let sharedDone: ID[] = [];
      let renamed: { projectId: ID; from: string }[] = [];
      let timeChanges = 0;
      let attachmentDocs: { projectId: ID; tasks?: unknown }[] = [];
      let invalidDocs: NonNullable<ReturnType<typeof applySnapshot>["invalidDocs"]> = [];
      let orphanDrafts: ID[] = [];
      let heldMail: NonNullable<ReturnType<typeof applySnapshot>["heldMail"]> = [];
      const before = store.getState();
      let roleNotices: AccountNotice[] = [];
      let fullSwept = { chat: 0, marks: 0 };
      store.applyExternal((d) => {
        const pending = new Set([...queue.pendingRefs(), ...touched, ...fastApplied]);
        // Knoten lokal geführter Ablagen nie über ihre Graph-ID in eine Online-Ablage ziehen (#339)
        const r = applySnapshot(d, snap, { pending, personal: caps!.account === "personal", directoryRoles: status.account?.directoryRoles, ...(options.onlineRoots ? { onlineRoots: onlineRoots(d) } : {}) });
        // vollständig gelesen: im selben Schritt Geister im gelesenen Chatbereich und alte Marken weg (graph/rebuild.ts)
        if (full) fullSwept = { chat: sweepChat(d, snap, pending), marks: clearMarks(d, pending) };
        newInbox = r.newInbox;
        sharedDone = r.sharedDone ?? [];
        renamed = r.renamed ?? [];
        timeChanges = r.changes.timeSegments ?? 0;
        attachmentDocs = r.attachmentDocs ?? [];
        invalidDocs = r.invalidDocs ?? [];
        orphanDrafts = r.orphanDrafts ?? [];
        heldMail = r.heldMail ?? [];
        if (r.lostRoles?.length) roleNotices.push({ id: `role-${now()}`, kind: "role", items: r.lostRoles, at: new Date(now()).toISOString() });
        if (r.teamLeft !== undefined) roleNotices.push({ id: `team-${now()}`, kind: "team", items: r.teamLeft ? [r.teamLeft] : [], at: new Date(now()).toISOString() });
        if (r.takenOverBy !== undefined) roleNotices.push({ id: `takeover-${now()}`, kind: "takeover", items: [], by: r.takenOverBy, at: new Date(now()).toISOString() });
        // Hauptablage weg: nur wer sie neu wählen darf, bekommt den Hinweis
        if (snap.setupLost === "folder" && d.setup?.origin && canManageCompany(d.people.find((p) => p.id === d.me), d)) roleNotices.push({ id: `setupGone-${now()}`, kind: "setupGone", items: [], at: new Date(now()).toISOString() });
      });
      vorschau?.uebernehmen(store.getState());
      schonInOutlook(before, store.getState(), offenePatches);
      // Bis .106 fehlte für die erste offene Frage jeder Auftrag. Gleiche Outlook-Fassung,
      // anderer lokaler Text: nur zum Kopieren aufheben. Keine Freigabe daraus ableiten.
      if (sessionFirst && before.events !== store.getState().events) {
        const gelesen = new Map(store.getState().events.map((e) => [e.id, e]));
        for (const e of before.events) {
          const neu = gelesen.get(e.id);
          if (!neu || e === neu || e.ownerId !== before.me || !e.graph?.etag || neu.graph?.id !== e.graph.id || neu.graph.etag !== e.graph.etag) continue;
          const abweichend = texte.some((k) => k === "start" || k === "end"
            ? Date.parse(e[k]) !== Date.parse(neu[k])
            : e[k]?.trim() && e[k]?.trim() !== neu[k]?.trim());
          if (abweichend && eventRecipients(before, e).length) eingabeSichern(e);
        }
      }
      // voller Stand übernommen: der Schnellweg vergleicht ab jetzt wieder gegen ihn (`fastSeen`)
      pullApplies += 1;
      if (full) {
        fullPass = false;
        fullApplied += 1;
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `Neu laden: vollständig gelesen und in einem Schritt übernommen, ${fullSwept.chat} Chatnachrichten nicht mehr in Teams, ${fullSwept.marks} Marken „älterer Stand“ gelöscht`);
      }
      if (snap.projectsDrive?.driveId && snap.projectsDrive.folderId) mainDrive = { driveId: snap.projectsDrive.driveId, folderId: snap.projectsDrive.folderId };
      if (snap.teamsRead) {
        teamsFullAt = now();
        teamsForce = false;
      }
      // i18n-ignore (Protokoll, nicht für Nutzer)
      logInfo("abgleich", snap.teamsRead ? "Teams voll gelesen (Chats, Nachrichten)" : `Teams-Nachrichten diesmal nicht gelesen, zuletzt voll vor ${teamsFullAt ? `${Math.round((now() - teamsFullAt) / 1000)} s` : "– (noch nie)"}`);
      fastSeen.clear();
      if (heldMail.length) {
        const n = await keepMailLinks(options.kv, snap.mailboxes, heldMail);
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `Mails mit eigener wartender Änderung: ${heldMail.length} Ordner unvollständig übernommen, ${n} lesen beim nächsten Abgleich dieselben Änderungen noch einmal`);
      }
      // eigene verwaiste Entwürfe gesendeter Mails (#283): einmal je Sitzung und Mail prüfen und aufräumen
      const orphanOps = orphanDrafts.filter((id) => !orphansTried.has(id)).map((id) => (orphansTried.add(id), { key: `mail.orphans:${id}`, kind: "mail.orphans" as const, ref: id }));
      if (orphanOps.length) {
        queue.enqueue(orphanOps, now());
        scheduleRun();
      }
      // Mail-Listen erst jetzt als bekannt merken (übernommen); nicht, wenn das Übernehmen etwas auslassen konnte (eigene
      // Änderung an geteilten Mails unterwegs oder während des Lesens geändert) – dann liest der nächste Durchgang sie neu
      if (!touched.size && !queue.ops.some((o) => o.kind.startsWith("mailShare."))) rememberIndexes(pullState, snap.projectsDrive?.indexSeen, now());
      // von Hand ungültig geänderte Angaben: Hinweis je Datei (der bekannte Wert gilt, graph/doc-file.ts)
      for (const x of invalidDocs) meldeUngueltig({ file: x.file, label: docLabel(x.file, x.name), driveId: x.driveId, itemId: x.itemId, webUrl: x.webUrl }, x.invalid);
      // nur die Datei fehlt (Ordner „.bergwork“ gelöscht): der Verwalter legt sie still neu an
      const cur = store.getState();
      if (snap.setupLost === "file" && cur.setup?.origin && cur.graph?.docs?.setup?.etag && canManageCompany(cur.people.find((p) => p.id === cur.me), cur) && caps!.account === "work") {
        const full = setupToDoc(cur);
        if (full) {
          queue.enqueue([{ key: "doc.setup:setup", kind: "doc.setup", ref: "setup", fields: { ...full }, base: {} }], now());
          scheduleRun();
        }
      }
      // alte Einrichtung (App-Ordner, Team-Ablage, ohne Wegweiser) dorthin bringen, wo Kollegen sie finden (graph/setup-move.ts)
      const reason = setupMoveReason(store.getState(), snap, caps!.account === "personal" ? "personal" : "work");
      const moveKey = `${reason}:${snap.setupAnchor}`;
      if (reason && !movesTried.has(moveKey) && !queue.pendingRefs().has("setup")) {
        movesTried.add(moveKey);
        let ready = false;
        store.applyExternal((d) => void (ready = prepareSetupMove(d, snap)));
        const full = ready ? setupToDoc(store.getState()) : null;
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog(full ? "info" : "warn", "einrichtung", full ? (reason === "sign" ? "Wegweiser an der Bibliothekswurzel fehlt – wird neu geschrieben, damit Kollegen die Einrichtung finden" : `Einrichtung lag ${reason === "approot" ? "im eigenen App-Ordner" : "in der Team-Ablage"} – wird in die Hauptablage gebracht (mit Wegweiser, alter Ort leitet weiter), damit Kollegen sie finden`) : "Einrichtung sollte in die Hauptablage, deren Ort ist aber nicht lesbar – bleibt vorerst, wo sie ist");
        if (full) {
          queue.enqueue([{ key: "doc.setup:setup", kind: "doc.setup", ref: "setup", fields: { ...full }, base: {} }], now());
          setupMoving = true;
          queueActivity();
          scheduleRun();
        }
      }
      // Team in die Einrichtung, Mitarbeiterliste daneben (nur verwaltende Geräte, nur bei Änderung; graph/setup-roster.ts)
      const roster = rosterWrite(store.getState(), snap, caps!.account === "personal" ? "personal" : "work");
      if (roster?.teamId && !rosterTried.has(`team:${roster.teamId}`) && !queue.pendingRefs().has("setup")) {
        rosterTried.add(`team:${roster.teamId}`);
        store.applyExternal((d) => {
          if (!d.setup) return;
          d.setup.teamId = roster.teamId;
          // „ohne Team“ von ≤ 0.1.21 (ohne Zeitpunkt): das bisher genutzte Team gilt, jetzt mit Zeitpunkt festgehalten
          if (d.setup.teamSource === "none") d.setup.teamSource = (d.graph?.docs?.team?.extra?.source as "storage" | "chosen" | undefined) === "chosen" ? "chosen" : "storage";
          d.setup.teamSource ??= "storage";
          d.setup.teamAt ??= new Date(now()).toISOString();
          if (roster.teamName) d.company.teamName = roster.teamName;
        });
        const full = setupToDoc(store.getState());
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("einrichtung", "gemeinsames Team in der Einrichtung festgehalten (alle Geräte lesen dasselbe Team)");
        if (full) {
          queue.enqueue([{ key: "doc.setup:setup", kind: "doc.setup", ref: "setup", fields: { ...full }, base: {} }], now());
          scheduleRun();
        }
      }
      if (roster?.roster && !rosterTried.has("roster") && !snap.roster?.unreadable) await writeRoster(snap.setupAnchor!, roster.roster);
      // Unternehmensablage und weitere Projektordner fürs Team (domain/ablagen.ts): Übergang nur mit gelesener Datei und
      // ohne wartende eigene Änderung – Projektordner dieses Geräts eintragen, eigene Unternehmensablage nur vorschlagen
      if (snap.ablagen && !snap.ablagen.broken && !queue.pendingRefs().has("ablagen") && caps!.account === "work") {
        const cur3 = store.getState();
        const doc = cur3.graph?.ablagen?.doc ?? null;
        // noch nie gelesen (z. B. höhere Bauart): nichts eintragen
        const missing = cur3.graph?.ablagen ? missingInAblagen(cur3, doc) : {};
        const keys = Object.keys(missing);
        if (keys.length) {
          // i18n-ignore (Protokoll, nicht für Nutzer)
          logInfo("einrichtung", `weitere Projektordner dieses Geräts in ablagen.json eingetragen (${keys.length}) – gelten jetzt für das Team`);
          store.applyExternal((d) => {
            for (const r of d.fileRoots) if (r.linked && !r.team && keys.some((k) => k.startsWith(`p:${r.projectId}:`))) r.team = "shared";
          });
          queue.enqueue([{ key: "doc.ablagen:ablagen", kind: "doc.ablagen", ref: "ablagen", fields: { ...missing }, base: {} }], now());
          scheduleRun();
        }
        const offer = canManageCompany(cur3.people.find((p) => p.id === cur3.me), cur3) ? companyOffer(cur3, doc) : null;
        if (offer && !cur3.graph?.notices?.some((n) => n.kind === "companyStorage")) {
          store.applyExternal((d) => void (d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, notices: [...(d.graph?.notices ?? []), { id: `companyStorage-${now()}`, kind: "companyStorage", items: [offer], at: new Date(now()).toISOString() }] }));
        }
      }
      // „Einzusortieren“-Ordner: alte Knoten-IDs, die dieses Gerät auflöst, in Pfade umschreiben (domain/intake.ts) – nur
      // nachdem die Datei gelesen ist und keine eigene Änderung daran wartet; ohne Änderung wird nichts geschrieben
      for (const level of ["company", "personal"] as const) {
        const cur2 = store.getState();
        const read = level === "company" ? !!cur2.graph?.docs?.setup?.etag && !queue.pendingRefs().has("setup") && hasRight(cur2, "editTemplates") : !!snap.docs.personal && !queue.pendingRefs().has("personal");
        if (!read) continue;
        const next = migratedIntakeRefs(cur2, level);
        if (!next) continue;
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("einrichtung", `„Einzusortieren“ (${level === "company" ? "Unternehmen" : "persönlich"}): Ordner-IDs dieses Geräts in Pfade umgeschrieben (gelten jetzt auf allen Geräten)`);
        localChange(t("intake.migrated"), (d) => {
          if (level === "company") {
            if (d.setup) d.setup.intakeFolders = next;
          } else updatePersonalSetup(d, { intakeFolders: next });
        });
      }
      // mit welcher Einrichtung diese Person verbunden ist, in die persönlichen Einstellungen (graph/setup-remember.ts)
      const joinedSetup = !queue.pendingRefs().has("personal") ? joinedToRecord(store.getState(), snap) : null;
      if (joinedSetup) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("einrichtung", "verbundene Einrichtung in den persönlichen Einstellungen gemerkt (alle Geräte nehmen zuerst diese)");
        localChange(t("einr.joined.remember"), (d) => updatePersonalSetup(d, { joinedSetup }));
      }
      if (snap.signProbed) signChecked = true;
      if (snap.rivalSetup !== undefined) rivalChecked = true;
      // Bei gesperrtem Laufwerk die Pflege auf den nächsten Takt verschieben.
      if (!throttledFor("/drives/")) {
        await markJoined(snap);
        if (caps.account === "work") {
          await personen(snap.setupAnchor);
          if (mitDaten) await datenbibliothek(snap.setupAnchor);
          await geraetBericht();
        }
      }
      if (snap.sitesSearched) lastSiteSearch = now();
      // Terminzuordnungen nachtragen/auffrischen (Altbestand beim ersten Abruf, umbenannt/verschoben, in Outlook gelöscht)
      const repairs = linkRepairOps(store.getState(), snap, queue.pendingRefs(), now());
      if (repairs.length && queue.enqueue(repairs, now())) scheduleRun();
      // Verweise, die nur dieses Gerät kennt (Kanal, Notizbuch, Abschnitt, Outlook-Ordner; bis 0.1.20 nie in projekt.json
      // geschrieben): nachtragen, je Eintrag und nur wo die Datei keinen hat (graph/m365-heal.ts, Rückmeldung 24.11.2026)
      // Kanäle, die eine projekt.json nennt, Teams aber noch nicht listet: über die ID holen (vor der Heilung, BT10)
      await confirmChannels(snap.channels ? new Set(snap.channels.map((c) => c.id)) : null);
      // je Dateistand (ETag) einmal: schreibt ein älteres Gerät die Datei ohne die Verweise zurück, greift es erneut (BT12)
      const healKey = (h: { projectId: ID; heal: Record<string, string> }) => `${h.projectId}:${store.getState().projects.find((p) => p.id === h.projectId)?.graph?.etag ?? ""}:${JSON.stringify(h.heal)}`;
      const heals = m365Heals(store.getState(), queue.pendingRefs(), snap.plans ? new Set(snap.plans.map((x) => x.plan.id)) : undefined).filter((h) => !healsTried.has(healKey(h)));
      if (heals.length) {
        for (const h of heals) healsTried.add(healKey(h));
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `projekt.json: Verweise nachtragen in ${heals.length} Projekten (${[...new Set(heals.flatMap((h) => Object.keys(h.heal).map((k) => k.split(":")[0])))].join(", ")})`);
        if (queue.enqueue(heals.map((h) => m365HealOp(h.projectId, h.heal)), now())) scheduleRun();
      }
      // Aufgaben-Anhänge, die nur in projekt.json stehen (älterer Stand, ältere App): nach Planner/To Do nachtragen
      const attachRepairs = attachmentRepairOps(store.getState(), queue.pendingRefs());
      if (attachRepairs.length) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `Aufgaben-Anhänge nachgetragen: ${attachRepairs.length} Aufgaben`);
        if (queue.enqueue(attachRepairs, now())) scheduleRun();
      }
      // in Planner/To Do entfernte bzw. nachgetragene Anhänge: projekt.json nachziehen (je Eintrag zusammengeführt, ETag;
      // Basis = gelesener Stand, angeheftete Mails und Fremdes bleiben). Sonst brächte ein frisches Gerät sie zurück.
      if (attachmentDocs.length) {
        const docOps = attachmentDocs.flatMap((x) => {
          const p = before.projects.find((y) => y.id === x.projectId);
          if (!p?.graph?.id) return [];
          return [{ key: `project.doc:${x.projectId}`, kind: "project.doc" as const, ref: x.projectId, fields: { tasks: null }, base: { tasks: x.tasks ?? projectToDoc(before, p).tasks ?? {} } }];
        });
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `projekt.json: Aufgaben-Anhänge nach Planner/To Do bereinigt in ${docOps.length} Projekten`);
        if (docOps.length && queue.enqueue(docOps, now())) scheduleRun();
      }
      for (const n of roleNotices) notice(n);
      // Einstellungen anderer Geräte übernehmen (je Feld, neuere gewinnt), Chat-Gelesen-Stand aus Teams
      if (prefs) {
        for (const f of PREF_FILES) applyPrefPull(prefs, f, snap.docs.prefs?.[f]);
        if (snap.chats) applyChatViewpoints(prefs, store.getState(), snap.chats);
        chatReads = { ...prefs.group("chat.read.") };
      }
      const after = store.getState();
      try {
        // Team-Protokoll: gelesene geteilte Dateien (ETag alt→neu, übernommene Schlüssel), Mitgliedschaft, Aufgaben je Projekt
        const pending = queue.pendingRefs();
        await import("./teamlog-state").then((m) => m.logPullFacts(pullLog, snap, before, after, pending));
      } catch (error) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "datei", `Protokoll des Abgleichs gescheitert: ${errorText(error).split("\n")[0]}`);
      }
      const heap = heapMb();
      // i18n-ignore (Protokoll, nicht für Nutzer)
      logInfo("abgleich", `${first ? "erster Abgleich" : "Abgleich"} übernommen in ${now() - applyStart} ms (gesamt ${now() - started} ms): ${after.mails.length} Mails, ${after.events.length} Termine, ${after.people.length} Personen, ${after.projects.length} Projekte, ${after.tasks.length} Aufgaben, ${after.contacts.length} Kontakte${heap ? `, JS-Heap ${heap} MB` : ""}`);
      // höchstens stündlich: Größen der Merklisten und des Zustands (#331, Heap wuchs im Büro je Abgleich um ~5 MB)
      groessenProtokoll(Date.now(), { "zustand.mails": after.mails.length, "zustand.termine": after.events.length, "zustand.aufgaben": after.tasks.length, "zustand.dateien": after.files.length, "zustand.chat": after.chat.length, "zustand.zeiten": after.work.length + after.activities.length, "zustand.gespraeche": Object.keys(after.conversations).length, "zustand.sync": after.sync.length });
      setSyncProgress("save");
      uebernommen = true;
      bereicheGelesen(snap.limited);
      const gelesen = new Set(snap.files?.map((f) => f.rootId));
      ablagenStand(ctx.onlineRoots, (id) => gelesen.has(id) ? "gelesen" : leseproblem(`files:${id}`, snap.limited));
      for (const f of applied.splice(0)) f();
      // Segmente in Outlook geändert: zeiten.json nachziehen (andere Geräte lesen sie zuerst)
      const timeOp = timeChanges ? timeDocOp(before, store.getState()) : null;
      if (timeOp) queue.enqueue([timeOp], now());
      // … und die Stundendateien der Projekte (graph/hours-share.ts); eigene fehlt in einem eben gelesenen Ordner
      // (Segmente von vor dieser Fassung): einmal je Sitzung ganz schreiben
      const readHourFolders = new Set([snap.projectsDrive, ...(snap.personalDrives ?? [])].flatMap((d) => Object.keys(d?.hours ?? {})));
      const hourOps = [...(timeChanges ? hoursOps(before, store.getState()) : []), ...hoursBackfill(store.getState(), readHourFolders, store.getState().graph?.account?.userId ?? snap.me.id, hoursBackfilled)];
      if (hourOps.length) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `Stundendateien zu schreiben: ${hourOps.length} (${hourOps.filter((o) => !o.fields).length} fehlten, ${hourOps.filter((o) => o.fields).length} in Outlook geändert)`);
        queue.enqueue(hourOps, now());
      }
      // „Benachrichtigen“ (#174): Empfänger trägt Gesehenes/Erledigtes/Gelöschtes/Altes aus der Datei des Absenders aus,
      // Absender räumt seine eigenen Dateien einmal je Sitzung auf (graph/notice-share.ts)
      // (Auflösung der Verweise erst hier geladen, nicht im Chunk des Abgleichs)
      const toClear = store.getState().notices?.some((n) => n.file) ? (await import("../domain/notices")).noticesToClear(store.getState(), options.prefs?.group("seen.") ?? {}, now()) : [];
      const noticeOpsNow = [...noticeClearOps(store.getState(), toClear, noticesCleared), ...noticeTidyOps(store.getState(), store.getState().graph?.account?.userId, noticesTidied)];
      if (noticeOpsNow.length) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `Hinweis-Dateien aufräumen: ${noticeOpsNow.filter((o) => o.kind === "notice.clear").length} eigene Einträge austragen, ${noticeOpsNow.filter((o) => o.kind === "notice.put").length} eigene Dateien prüfen`);
        queue.enqueue(noticeOpsNow, now());
      }
      // „Stunden im Projekt“ wieder ausgeschaltet (#218): eigene Stundendateien einmal je Wechsel entfernen
      const offOps = hoursOffOps(store.getState(), store.getState().graph?.account?.userId, now());
      if (offOps.length) queue.enqueue(offOps, now());
      // Projektordner im Explorer umbenannt (Bezeichnung = Ordnername): eigene Outlook-Ordner ziehen mit, Plan-/Listentitel
      // folgen (Rename ohne Namensfeld benennt den Ordner nicht noch einmal um)
      if (renamed.length) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `${renamed.length} Projektordner von außen umbenannt`);
        localChange(t("bez.renamedInExplorer"), (d) => {
          for (const x of renamed) followRename(d, x.projectId, x.from);
        });
        const titled = renamed.filter((x) => {
          const extra = store.getState().projects.find((p) => p.id === x.projectId)?.graph?.extra;
          return !!(extra?.planId || extra?.todoListId);
        });
        if (titled.length) queue.enqueue(titled.map((x) => ({ key: `project.rename:${x.projectId}`, kind: "project.rename" as const, ref: x.projectId })), now());
      }
      // Unterhaltung mit neuer Kennung: „nur für mich“ gilt weiter, vor allem, was mit dem Team teilt
      if (offeneEinstellungen(store.getState())) localChange(t("sync.teamMailLinks"), einstellungenUmziehen);
      const zurueck = zurueckgehalten(store.getState());
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (zurueck !== lastZurueck) logInfo("teilen", `im Zweifel nicht geteilt: ${(lastZurueck = zurueck)} selbst begonnene Unterhaltungen – eine Wahl „nur für mich“ von einem anderen Gerät hat ihre neue Kennung noch nicht`);
      // Mail-Zuordnungen fürs Team (domain/mail-links.ts): Eigenes in die Projektdaten, dann die der Kollegen auf
      // die eigenen Kopien derselben Mails
      teamMailLinks(before);
      // Neue Antworten in Konversationen, die einem Projekt zugeordnet sind → Projektordner (wie Outlook-Regel). Nach dem
      // vollständigen Neulesen nur Mails, die seit dem letzten Abgleich eingegangen sind: was vorher schon im Posteingang
      // lag (z. B. bewusst zurückgelegt), ist keine neue Antwort und wird nicht nach Outlook verschoben (#291)
      const routed = full ? arrivedSince(store.getState(), newInbox, before) : newInbox;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (routed.length < newInbox.length) logInfo("abgleich", `Neu laden: ${newInbox.length - routed.length} Konversationen ohne neue Mail seit dem letzten Abgleich nicht in den Projektordner verschoben`);
      const bound = routed.filter((c) => store.getState().conversations[c]);
      if (bound.length) localChange(t("sync.fileProjectEmail"), (d) => routeToProjects(d, new Set(bound)));
      // Geteilte Projektmails: Erledigt zwischen Kopie und eigenem Original, neue eigene Nachrichten mitteilen
      // „nur für mich“ bei Firmenpostfach-Unterhaltungen fürs Team vermerken (auch frühere Wahl, erster Start mit 0.1.65),
      // bevor dieses Gerät etwas nachzieht (FUND 91)
      const marks = privateMarks(store.getState());
      if (marks.length && queue.enqueue(marks.map((m) => privateMarkOp(m)), now())) scheduleRun();
      // Größenordnung fürs Diagnose-ZIP, nur Zahl
      const locking = marks.filter((m) => m.private).length;
      if (locking && locking !== lastLocking) logInfo("teilen", `nur-für-mich nachgetragen: ${(lastLocking = locking)} Unterhaltungen (Firmenpostfach)`); // i18n-ignore
      // Projekte, deren Vermerk noch nicht geschrieben ist: dort noch nichts nachziehen
      const marking = new Set(queue.ops.filter((o) => o.kind === "mailLink.set" && o.ref.startsWith("private:")).map((o) => o.fields?.projectId as ID));
      // Nachzug: erst im Protokoll angekündigt, geschrieben frühestens im nächsten Abgleich
      const st = store.getState();
      const plan = shareCatchUpPlan(st);
      // schon geteilte Unterhaltungen: neue Mails (nach der jüngsten Kopie) gehen wie bis 0.1.64 gleich mit, übriger
      // Altbestand wie überall erst nach der Ankündigung
      const withCopies = new Set(st.mails.filter((m) => m.shared).map((m) => m.conversationId));
      const open = (c: ID) => !marking.has(st.conversations[c]!);
      const ready = new Set(plan.conversations.filter((c) => announced.has(c) && open(c)));
      const live = new Set(plan.conversations.filter((c) => !announced.has(c) && withCopies.has(c) && open(c)));
      const fresh = plan.conversations.filter((c) => !announced.has(c));
      for (const c of fresh) announced.add(c);
      const skips = plan.off ? "Teilen im Unternehmen aus" : `ausgeschlossen: ${Object.entries(plan.skipped).map(([why, n]) => `${why} ${n}`).join(", ")}`; // i18n-ignore
      const planLine = `Nachzug geplant: ${plan.conversations.length} Unterhaltungen, ${plan.messages} Nachrichten (${skips})`; // i18n-ignore
      if (fresh.length || planLine !== lastCatchUp) logInfo("teilen", (lastCatchUp = planLine));
      localChange(t("sync.sharedProjectMails"), (d) => syncSharedMails(d, new Set(sharedDone), new Date(), ready, live));
      setStatus({ lastSync: snap.at, error: undefined, limited: snap.limited });
      // gespeicherte Hinweise gegen den neuen Stand prüfen (Ursache behoben, Eintrag weg; graph/auftrag-hinweis.ts)
      if (hinweiseGebunden(queue)) hinweiseNeuBewerten(store.getState(), queue, { gelesen: true, neuGeladen: full });
      // Projektordner in Microsoft 365 gelöscht bzw. wieder da (#357): verschwundene Ordner prüfen, Hinweis, wartende Aufträge
      await projektordnerPruefen(transport, store.getState(), (fn) => store.applyExternal(fn)).catch((e) => appLog("warn", "ablage", `Projektordner prüfen: ${String(e).slice(0, 120)}`)); // i18n-ignore
      if (hinweiseGebunden(queue)) projektordnerAbgleichen(store.getState());
      // Anhänge (auch .eml geteilter Projektmails) im Hintergrund nachfüllen: hält weder den Abgleich noch die
      // Einrichtung auf (Büro-Tag 24.11.: Einrichtung schloss nicht mehr in der Zeit); `fillAttachmentsNow` wartet darauf
      void fillSoon().catch((e) => appLog("warn", "anhang", `Anhänge nachfüllen: ${String(e).slice(0, 120)}`)); // i18n-ignore
      pullFailures = 0;
      behoben("abgleich");
      await noticeLimited(snap.limited);
      // Nachlese gleich nach der Übernahme, neben den Schreibaufträgen unten (Windows-Abnahme 0.1.73: sie wartete
      // 146 s auf 14 Schreibaufträge – Verweise, Einrichtung an neuen Ort, Einstellungen – ohne sie zu brauchen)
      uebernommenAt = now();
      // was dieser Durchgang gelesen hat, ist nicht mehr offen
      merkeNachlese([], gelesen);
      nachleseOffen = neueOnlineAblagen(ctx, ausgelassen);
      const frueh = new Set(nachleseOffen.map((r) => r.rootId));
      // i18n-ignore (Protokoll)
      nachleseStarten(queue.size ? `${queue.size} Schreibaufträge laufen daneben` : "keine Schreibaufträge");
      plannerOhneTeam = snap.plannerRead === "noTeam";
      // Planner wieder lesbar (z. B. ins Firmenteam aufgenommen): auf Aufnahme Wartendes gleich nachholen
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (snap.plannerRead === "ok" && queue.wakeMember(now())) logInfo("abgleich", "Planner lesbar: Wartendes wird nachgeholt");
      await flush();
      // „in Outlook mehrfach vorhanden“: in Outlook aufgeräumt? Still nachsehen (höchstens alle paar Minuten je Hinweis)
      if (hinweiseGebunden(queue)) await mehrfachNachpruefen(queue, now());
      nachleseOffen = neueOnlineAblagen(ctx, ausgelassen).filter((r) => !frueh.has(r.rootId));
    } catch (error) {
      const text = String((error as Error)?.message ?? error);
      appLog("error", "abgleich", `abgebrochen: ${errorText(error)}`);
      // ohne Verbindung ist das kein Fehler, nur eine Pause (Ausstehendes wartet)
      const offline = offlineNow() || /network|Failed to fetch|NetworkError|nicht erreichbar|not reachable/i.test(text);
      if (offline) {
        setStatus({ paused: queue.size ? "offline" : undefined });
        job.cancelled();
      }
      // Anmeldung abgelaufen/gesperrt: Hinweis mit „Neu anmelden“ oben im Fenster, auch wenn nichts wartet
      else if (/401|Anmeld|interaction|no_account|signin|AADSTS/i.test(text)) {
        setStatus({ error: signinText(text), paused: "auth" });
        job.fail(signinText(text));
      } else {
        setStatus({ error: text });
        job.fail(error);
        // kehrt der Fehler wieder, ein Hinweis mit Auswegen (erneut, neu aus Microsoft 365 laden, an Verwalter senden)
        pullFailures += 1;
        if (pullFailures >= 2) meldeFehler(error, { key: "abgleich", bereich: "abgleich", was: t("hw.sync.failed"), erneut: () => void syncNow(), aktionen: [{ id: "neuLaden" }] });
      }
      const grund = offline ? t("errors.offline") : status.paused === "auth" ? signinText(text) : t("loading.failed");
      if (!uebernommen && active && !stopped) leseFehler(new Map([["*", { grund, erneut: status.paused === "auth" ? erneutAnmelden : retrySync }]]));
    } finally {
      vorschau?.verwerfen();
      vorschau = undefined;
      // abgebrochen nach dem Lesen: die Lese-Aktivitäten nicht offen stehen lassen
      for (const f of applied.splice(0)) f();
      touchedDuringPull = null;
      fastDuringPull = null;
      job.done();
      setSyncProgress(null);
      setStatus({ syncing: false });
      writeInfo();
      if (firstOfSession) {
        sessionFirst = false;
        ladenEndet("start");
      }
    }
  }

  /**
   * Abgelegte Mailanhänge ohne Inhalt (Ablage nach der Anhangsregel): Inhalt aus Outlook holen. Erst danach schreibt
   * die Ablage die Datei (platform/localfs `materialize`, graph/ops `file.upload`) – nie eine leere Datei. Dazu
   * Reparatur 0.1.14: bis 0.1.13 lokal mit 0 Byte geschriebene Anhänge (Name + Quell-Mail passen) bekommen den Inhalt
   * und werden überschrieben; was nicht passt, steht nur im Protokoll.
   */
  let filling: Promise<void> | null = null;
  /** ein Lauf zugleich (Abgleich und „gleich laden“ teilen ihn) */
  const fillSoon = (): Promise<void> => (filling ??= fillAttachments().finally(() => (filling = null)));

  async function fillAttachments(limit = 20) {
    const storeBlob = options.storeBlob;
    if (!storeBlob) return;
    // erst bei Bedarf geladen (graph/anhaenge-fuellen.ts; hält den Abgleich-Chunk im Budget, scripts/bundle-budget.mjs)
    await (await import("./anhaenge-fuellen")).fillAttachments({ t: transport, state: () => store.getState(), storeBlob, change: (fn) => localChange(t("sync.fileAttachments"), fn) }, limit);
  }

  /** Stand der Anbindung im Zustand (für die Oberfläche), nur bei Änderung */
  function writeInfo() {
    const s = store.getState();
    const info = {
      account: status.account ? { name: status.account.name, email: status.account.email, tenantId: status.account.tenantId, ...(status.account.userId ? { userId: status.account.userId } : {}) } : undefined,
      lastSync: status.lastSync ?? s.graph?.lastSync,
      pending: queue.size,
      error: status.error,
      paused: queue.size || status.paused === "auth" ? status.paused : undefined,
      // Vorschlag für die Module des Unternehmens (Lizenz/Berechtigungen)
      available: caps ? modulesFromCaps(caps) : s.graph?.available,
      // Teams/Chats: was Konto und Freigaben hergeben (leere Chat-Ansicht nennt die Ursache)
      chatAccess: caps ? { teams: caps.teams, chats: caps.chats, channelMessages: caps.channelMessages, limited: status.limited.filter((x) => x === "channelMessages" || x === "channels" || x === "chats" || x === "team").filter((x, i, a) => a.indexOf(x) === i) } : s.graph?.chatAccess,
    };
    const cur = s.graph;
    if (cur && JSON.stringify({ account: cur.account, lastSync: cur.lastSync, pending: cur.pending, error: cur.error, paused: cur.paused, available: cur.available, chatAccess: cur.chatAccess }) === JSON.stringify(info)) return;
    store.applyExternal((d) => (d.graph = { ...(d.graph ?? { pending: 0 }), ...info }));
  }

  // ------------------------------------------------------------ Anmeldung
  // Ein alter Auftrag darf auch nach einer Wartezeit kein Token des neuen Kontos bekommen.
  async function sitzungAnhalten() {
    vorschau?.verwerfen();
    if (dirty && active) flushDiff(store.getState());
    active = false;
    sitzung++;
    trotzOfflineErreichbar = false;
    eingabeFrage = aussenFrage = Promise.resolve();
    offenePatches.clear();
    queue.fragenBeenden();
    vergissAussenFreigaben();
    clearTimeout(personenSoon);
    if (nachleseStop) nachleseStop.ab = true;
    try {
      await Promise.all([syncIdle(), queue.idle()]);
    } catch (error) {
      if (status.account) {
        transport = http(config.graphBaseUrl, status.account);
        active = true;
      }
      setStatus({ error: t("hw.save.failed") });
      throw error;
    }
  }

  function abrufeZuruecksetzen() {
    lesestandLeeren();
    // setze leert auch die Datei- und Ordnerkennungen und die Basis für den Spiegel.
    // i18n-ignore (Fachwert)
    daten.setze({ art: "unbekannt" });
    daten.setzeNurNeu(false);
    berichtSpeicher = geraeteBerichte(daten);
    datenAnker = undefined;
    mainDrive = undefined;
    datenSucheAt = datenAnlegenAt = datenPflegeAt = 0;
    datenOrdner = -1;
    datenOffen = true;
    datenAlte = null;
    pullState = createPullMemo();
    clearCloudVersions();
    for (const map of [fastSeen, notesReadAt, opened, channelChecks, channelProbeSkip, pulsePaths, pulseFolders, convLast, kopfOhne,
      hoursBackfilled, noticesCleared, noticesTidied, movesTried, orphansTried, rosterTried, healsTried, announced]) map.clear();
    for (const src of SOURCES) {
      pulseReset(src);
      delete pulseNoExpand[src];
    }
    pulseAddress = pulseDrive = pulseDaten = undefined;
    plannerList = undefined;
    openConv = null;
    bell = null;
    teamsFullAt = lastSiteSearch = 0;
    rivalChecked = signChecked = joinMarked = plannerOhneTeam = false;
    sessionFirst = true;
    setStatus({ lastSync: undefined, limited: [], paused: undefined });
    for (const l of datenHoerer) l();
  }

  async function login() {
    // dasselbe Konto erneut (abgelaufen, MFA): Adresse vorgeben (Befund 14)
    const hint = status.account?.email ?? store.getState().graph?.account?.email;
    const account = await options.auth.login(hint);
    const active = await activate(account);
    await noticeConsent(active);
    return active;
  }

  function erneutAnmelden() {
    void login().catch((error) => appLog("warn", "konto", errorText(error)));
  }

  async function activate(account: GraphAccountInfo): Promise<GraphAccountInfo> {
    ladenBeginnt("start");
    try {
      return await bindAccount(account);
    } finally {
      // Bei erfolgreicher Anmeldung übernimmt doSync die Anzeige. Auch Abbruch und Fehler schließen sie.
      if (!syncing || !sessionFirst) ladenEndet("start");
    }
  }

  async function bindAccount(account: GraphAccountInfo): Promise<GraphAccountInfo> {
    // Anderes Konto angemeldet (z. B. der Admin für die Freigabe): nichts lesen oder senden, bis entschieden ist –
    // das Token gehört schon dem neuen Konto, Ausstehendes des bisherigen ginge sonst unter dessen Namen raus
    if (status.account && !sameAccount(status.account, account)) await sitzungAnhalten();
    const cfg = await options.auth.getConfig();
    config = { graphBaseUrl: cfg.graphBaseUrl };
    transport = http(cfg.graphBaseUrl, account);
    caps = options.capabilities ?? (await probeCapabilities(transport, capabilitiesOf(account)));
    const vorher = store.getState().graph?.account;
    const alt = vorher && accountKey(vorher);
    if (!active) queue.binden(alt ?? "ungebunden");
    await queue.load();
    // Der Zustand gehört genau einem Konto (Mandant + Adresse). Anderes Konto (z. B. zwischendurch der Admin für die
    // Freigabe), Demo, lokaler Modus oder ein Stand ohne Konto: sichern und sauber neu beginnen – die Warteschlange des
    // alten Zustands wird nie mit dem neuen Konto abgearbeitet, die Verbindungsseite bleibt bis zum ersten Abgleich
    const s = store.getState();
    const reason = bindingProblem(s, store.getMode?.(), account);
    await options.prefs?.ready;
    const bindPrefs = () => {
      const previous = s.graph?.account;
      // Nach Abmeldung in einer älteren Fassung fehlt der Inhaber. Diesen Altbestand keinem neuen Konto zuschreiben.
      const old = previous ? accountKey(previous) : reason === "aus-demo" ? "ungebunden" : undefined;
      options.prefs?.switchAccount(accountKey(account), old);
      chatReads = { ...options.prefs?.group("chat.read.") };
    };
    const conflicts: QueuedOp[] = [];
    if (reason) {
      const bound = s.graph?.account;
      const from = bound?.email;
      // Anderes Konto am selben Stand: nie still wechseln – fragen; Warteschlange nie verwerfen
      if (from && (reason === "anderes-konto" || reason === "anderer-mandant")) {
        const pending = queue.size;
        const choice = options.decideSwitch ? await options.decideSwitch({ from, to: account.email, pending }) : "switch";
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("konto", `anderes Konto angemeldet (${reason}), ${pending} ausstehende Änderungen – Entscheidung: ${choice === "stay" ? "beim bisherigen Konto bleiben" : "wechseln"}`);
        if (choice === "stay") {
          active = false;
          // Refresh-Token liegen je Konto: das bisherige Konto ist wieder angemeldet, nur die neue Anmeldung fällt weg
          // (Befund 4 – vorher meldete „bleiben“ beide ab)
          const back = options.auth.decideSwitch
            ? await options.auth.decideSwitch(false).catch((error) => {
                // i18n-ignore (Protokoll, nicht für Nutzer)
                appLog("warn", "konto", `zum bisherigen Konto zurück: ${errorText(error)}`);
                return null;
              })
            : // i18n-ignore (Protokoll, nicht für Nutzer)
              (await options.auth.logout().catch((error) => appLog("warn", "konto", `neue Anmeldung verwerfen: ${errorText(error)}`)), null);
          if (back && !bindingProblem(store.getState(), store.getMode?.(), back)) {
            // i18n-ignore (Protokoll, nicht für Nutzer)
            logInfo("konto", "beim bisherigen Konto geblieben, es ist weiter angemeldet");
            return activate(back);
          }
          setStatus({ account: null, capabilities: null, error: t("einr.switch.stayed", { email: from }) });
          throw new AccountSwitchDeclined(from);
        }
        try {
          await parkQueue(store, options.kv, queue, bound!, reason, now());
        } catch (error) {
          const back = await options.auth.decideSwitch?.(false);
          if (back && sameAccount(bound!, back)) await activate(back);
          else setStatus({ account: null, capabilities: null, error: t("hw.save.failed") });
          throw error;
        }
        // still: Rückmeldung an die Anmeldung; die Entscheidung gilt trotzdem
        await options.auth.decideSwitch?.(true).catch(() => null);
      } else {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        await store.keepBeforeReset?.(reason, bound ? accountKey(bound) : undefined).catch((error) => appLog("warn", "konto", `Sichern vor Neubeginn: ${errorText(error)}`));
      }
      logInfo("konto", `Neubeginn: ${reason}`);
      hinweiseTrennen(alt);
      if (alt) await queue.clear();
      queue.binden(accountKey(account));
      await queue.load();
      abrufeZuruecksetzen();
      bindPrefs();
      // alle Delta-Stände (eigenes Postfach, Firmenpostfach, Zeitkalender) – der neue Stand liest alles von vorn
      await resetDeltas(options.kv, [`delta:${account.email.toLowerCase()}`, `mailWindow:${account.email.toLowerCase()}`]);
      // Dasselbe Konto war schon einmal hier und hat Ausstehendes hinterlassen: wieder anbieten (Befund 5)
      const restored = await offerRestore(store, options, queue, account, now(), conflicts);
      if (!restored) store.startReal?.(emptyState());
    // i18n-ignore (Protokoll, nicht für Nutzer)
    } else logInfo("konto", `angemeldet, Zustand passt (${s.graph?.lastSync ? "schon abgeglichen" : "erster Abgleich noch offen"}), ${queue.size} ausstehende Änderungen`);
    if (!reason) {
      bindPrefs();
      if (alt !== accountKey(account)) queue.binden(accountKey(account));
      await finishRestore(store, options.kv, queue, account, now());
    }
    const purge = purgeSimulated();
    base = store.getState();
    active = true;
    queue.wake("auth", now());
    setStatus({ account, capabilities: caps, error: undefined, paused: status.paused === "auth" ? undefined : status.paused });
    // Stand gleich an dieses Konto binden (nicht erst nach dem ersten Lauf) – ein schneller zweiter Wechsel sieht es sonst nicht
    writeInfo();
    hinweiseAnbinden();
    for (const op of conflicts) meldeAuftrag(base, op, "conflict", t("hw.warum.clash"), queue);
    // Bei einer zweiten Frage stand nur der Vorgänger in der alten Warteschlange.
    for (const o of queue.ops) {
      const { fields, base: vorher } = o;
      if (o.kind !== "event.patch" || o.data?.stand || !fields || !vorher) continue;
      const e = base.events.find((x) => x.id === o.ref);
      if (!e || e.ownerId !== base.me || !eventRecipients(base, e).length) continue;
      if (texte.some((k) => k in fields && e[k] && e[k] !== fields[k] && e[k] !== vorher[k])) eingabeSichern(e);
    }
    // schon als .eml im Projektordner abgelegte Kopien erfundener Antworten: über den Abgleich dort entfernen
    if (purge?.sharedUploaded.length) localChange(t("sync.sharedProjectMails"), (d) => dropSimulatedShared(d, purge));
    // Nach Neustart: noch nicht übertragene Neuanlagen wieder einreihen (Schlüssel verhindern Doppelte)
    const pendingCreates = diffToOps(emptyState(), store.getState(), diffCtx(store.getState()))
      // `templateFolders`: Vorlagenordner bestehender Projekte einmal prüfen (graph/exec.ts, Rückmeldung 26.11.2026)
      .filter((o) => "kind" in o && /\.(create|folder|templateFolders|plan|draft|send|post|upload)$/.test(o.kind))
      // Segmente kann ein anderes Gerät schon angelegt haben: vor dem Anlegen nach der Bergwork-ID suchen
      .map((o) => ("kind" in o && /^(segment|workSegment)\.create$/.test(o.kind) ? { ...o, data: { ...o.data, check: true } } : o))
      // Der Zustand kann älter sein als das schon Ausgeführte (hartes Ende vor dem Speichern, Sicherung wiederhergestellt,
      // #401): was andere erreicht, sieht vorher bei Microsoft 365 nach
      .map((o) => ("kind" in o ? { ...o, data: { ...o.data, [NACHGEREIHT]: true } } : o));
    // Vorhandene Aufträge behalten ihren Inhalt und werden erst nach dem Abgleich mit Outlook erfragt.
    const wartet = new Set(queue.ops.map((o) => o.key));
    const checkedCreates = holdAussen(pendingCreates.filter((o) => !("kind" in o) || !wartet.has(o.key)), store.getState());
    if (checkedCreates.length) queue.enqueue(checkedCreates, now());
    // online angelegt, Umbenennung bis 0.1.92 nie angekommen (Geisterordner, #370): einmal nachsehen
    const geister = geisterOps(store.getState(), onlineRoots(store.getState()), queue.ops);
    if (geister.length) queue.enqueue(geister, now());
    // Einstellungen, die vor der Anmeldung bzw. offline geändert (oder aus den alten Helfern übernommen) wurden
    if (options.prefs?.dirty().length) queuePrefs(options.prefs.dirty(), 0);
    void syncNow();
    return account;
  }

  /** Konto still nachsehen (ohne Netz): Rechte zurückgenommen, Adresse oder Verzeichnisrollen geändert */
  async function checkAccount() {
    const before = status.account;
    if (!before) return;
    // still: Konto nicht lesbar: Prüfung beim nächsten Abgleich
    const current = await options.auth.account().catch(() => null);
    if (!current || !sameAccount(current, before)) return;
    const removed = revokedScopes(before.scopes, current.scopes);
    const changed = removed.length || current.email !== before.email || JSON.stringify(current.directoryRoles ?? null) !== JSON.stringify(before.directoryRoles ?? null) || current.scopes.length !== before.scopes.length;
    if (!changed) return;
    if (removed.length) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      logInfo("konto", `Berechtigungen zurückgenommen: ${removed.join(", ")}`);
      caps = options.capabilities ?? (await probeCapabilities(transport, capabilitiesOf(current)));
      notice({ id: `revoked-${now()}`, kind: "revoked", items: removed, at: new Date(now()).toISOString() });
    }
    setStatus({ account: current, capabilities: caps });
  }

  /**
   * Microsoft 365 verweigert Bereiche (403/404): der Bereich bleibt still aus, oben steht einmal „Kein Zugriff auf … –
   * IT fragen“. Erneut nur bei neuen Bereichen; ein Abgleich ganz ohne Einschränkung setzt es zurück.
   */
  async function noticeLimited(limited: string[]) {
    const areas = limitedAreas(limited);
    const last = (await options.kv.get<string[]>("limitedNoticed")) ?? [];
    if (!limited.length) {
      if (last.length) await options.kv.set("limitedNoticed", []);
      return;
    }
    if (!areas.length || areas.every((a) => last.includes(a))) return;
    await options.kv.set("limitedNoticed", areas);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("abgleich", `kein Zugriff (403/404): ${limited.filter((x) => !x.includes(" ")).join(", ")}`);
    notice({ id: `limited-${now()}`, kind: "limited", items: areas, at: new Date(now()).toISOString() });
  }

  /** Hinweis an die Person (Banner, bis „Verstanden“); gleiche Art ersetzt die ältere */
  /**
   * Teil-Freigabe (Büro mit der Zustimmung von vor 0.1.93 ohne TeamMember.ReadWrite.All/Channel.Delete.All, oder die IT
   * hat bewusst etwas ausgelassen): alles läuft weiter, und einmal je Konto und fehlender Menge sagt ein Hinweis, dass
   * ein Schritt fehlt – mit dem einen Link für die IT. Volle Freigabe: kein Hinweis (und die Merke wird frei).
   */
  async function noticeConsent(a: GraphAccountInfo) {
    if (isPersonal(a)) return;
    const missing = WORK_SCOPES.filter((x) => !a.scopes.some((y) => y.toLowerCase() === x.toLowerCase()));
    const last = await options.kv.get<string>("consentNoticed");
    if (!missing.length) {
      if (last) await options.kv.set("consentNoticed", null);
      return;
    }
    const key = `${accountKey(a)}|${[...missing].sort().join(" ")}`;
    if (last === key) return;
    await options.kv.set("consentNoticed", key);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("konto", `Freigabe unvollständig, Hinweis mit dem Link für die IT: fehlt ${missing.join(", ")}`);
    notice({ id: `consent-${now()}`, kind: "consent", items: missing, at: new Date(now()).toISOString() });
  }

  function notice(n: AccountNotice) {
    store.applyExternal((d) => {
      const list = (d.graph?.notices ?? []).filter((x) => x.kind !== n.kind);
      d.graph = { ...(d.graph ?? { pending: 0 }), notices: [...list, n] };
    });
  }

  const offlineNow = () => !trotzOfflineErreichbar && typeof navigator !== "undefined" && navigator.onLine === false;
  let offlineSince = 0;
  // Verbindung wieder da: Wartendes sofort senden
  const onOnline = () => {
    trotzOfflineErreichbar = false;
    for (const o of queue.ops) if (o.paused === "offline") o.nextAt = now();
    void syncNow();
  };
  if (typeof window !== "undefined" && !options.manual) window.addEventListener("online", onOnline);
  // Aufgewacht (#268): offene Anfragen setzt der Transport neu an (graph/http.ts). Ein Abgleich von vor dem Schlaf hat
  // zur Hälfte alte Stände gelesen – danach gleich noch einmal abgleichen; Wartendes sofort senden
  const offWake = options.manual
    ? undefined
    : onWake(() => {
        if (!active || stopped) return;
        for (const o of queue.ops) if (o.paused === "offline") o.nextAt = now();
        const again = () => void syncNow();
        if (syncing) void syncing.then(again, again);
        else void syncNow();
      });
  let lastScopeCheck = now();

  // ------------------------------------------------------------ Einstellungen, die dem Konto folgen
  let chatReads: Record<string, unknown> = { ...(options.prefs?.group("chat.read.") ?? {}) };
  /** geänderte Dateien einreihen (gleicher Schlüssel = eine Operation); Chat-Gelesen-Stand zusätzlich an Teams */
  function queuePrefs(files: PrefFile[], delay = PREFS_DELAY_MS) {
    const prefs = options.prefs;
    if (!prefs || !active || store.getMode?.() === "demo") return;
    const ops: GraphOp[] = files.map((f) => ({ key: `doc.prefs:${f}`, kind: "doc.prefs", ref: f }));
    if (files.includes("chat")) {
      const next = { ...prefs.group("chat.read.") };
      for (const c of changedChatReads(store.getState(), chatReads, next)) {
        // aus den alten lokalen Werten übernommen: kein Handeln der Person, nie an Teams (könnte dort zurückdrehen)
        if (prefs.fields().all?.[`chat.read.${c.id}`]?.at === MIGRATED_AT) continue;
        ops.push({ key: `chat.read:${c.id}`, kind: "chat.read", ref: c.id, data: { at: c.at, all: c.all } });
      }
      chatReads = next;
    }
    queue.enqueue(ops, now());
    scheduleRun(delay);
  }
  const offPrefs = options.prefs?.onDirty((f) => queuePrefs([f]));

  // Zurück in der App: abgleichen (Handy: Betriebssystem hält die App im Hintergrund an); beim Verlassen Ausstehendes
  // sofort schreiben, damit das andere Gerät es gleich hat
  let lastReturn = 0;
  const onVisible = () => {
    if (typeof document === "undefined" || !active) return;
    if (document.visibilityState === "hidden") {
      if (queue.size) void flush();
      return;
    }
    if (now() - lastReturn < RETURN_SYNC_MS || now() - Date.parse(status.lastSync ?? "1970") < RETURN_SYNC_MS) return;
    lastReturn = now();
    // i18n-ignore (Protokoll)
    syncBald("wieder sichtbar");
  };
  if (typeof window !== "undefined" && !options.manual) {
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
  }

  /**
   * 0.1.8 erfand im echten Betrieb nach dem Senden an Externe eine Kundenantwort (Demo-Simulation ohne Modusprüfung).
   * Solche Mails haben nie Microsoft 365 erreicht: lokal entfernen, ohne etwas zu übertragen, und ihre wartenden
   * Projektkopien aus der Warteschlange nehmen. Protokoll nur mit Anzahlen.
   */
  function purgeSimulated(): SimulatedPlan | null {
    if (store.getMode?.() === "demo") return null;
    const plan = findSimulatedReplies(store.getState());
    if (!simulatedCount(plan)) return null;
    let logLines = 0;
    store.applyExternal((d) => void (logLines = dropSimulatedLocal(d, plan)));
    const cancels = [...plan.local.flatMap((id) => [`mail.draft:${id}`, `mail.send:${id}`, `mail.patch:${id}`, `mail.move:${id}`]), ...plan.sharedLocal.flatMap((id) => [`mailShare.put:${id}`, `mailShare.patch:${id}`])];
    queue.enqueue(cancels.map((cancel) => ({ cancel })), now());
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("mail", `erfundene Demo-Antworten entfernt: ${plan.local.length} Mails, ${plan.sharedLocal.length} wartende und ${plan.sharedUploaded.length} abgelegte Projektkopien, ${logLines} Protokollzeilen`);
    return plan;
  }

  // Ablage im Puls (Rückmeldung 25.11.: die Projektdatei öfter als jede Minute lesen): das Delta der
  // Hauptablage – eine kleine SharePoint-Anfrage, eigenes Delta-Zeichen (das des Abgleichs bleibt unberührt). Hat ein Kollege in berg:work etwas geändert (projekt.json), gleich abgleichen statt bis zur Minute zu
  // warten; der Abgleich liest dann genau dieses Projekt und dessen Plan (graph/pull.ts `hotPlans`).
  // Geänderte Dateien in Projektordnern (#198, Rückmeldung 25.11.: die neue Fassung einer PDF kam beim anderen Gerät
  // erst sehr spät an): Änderungszeit, Größe, von wem festhalten (domain/cloud-version.ts) – „Öffnen“ sagt dann, wenn die Datei
  // auf diesem PC älter ist, und bietet die Online-Fassung an. Das Delta nennt keinen Pfad (Graph), nur den Elternordner:
  // dessen Pfad aus Ordnern im selben Delta bzw. einmal gelesen (gemerkt).
  /** Ordner der Hauptablage: Item-ID → Pfad in der Bibliothek bzw. „Name|Elternordner“ (Umbenennen leert das Gedächtnis) */
  const pulsePaths = new Map<string, string>();
  const pulseFolders = new Map<string, string>();
  // Gemeinsamer Puls (#210, Rückmeldung 26.11.: ein gemeinsamer Takt von höchstens 3 Sekunden wäre gut, wenn er den
  // Dienst nicht überlastet): alle 3 s, nur bei sichtbarem Fenster, EINE `POST /$batch` mit den Deltas von Posteingang
  // und Gesendeten Elementen (eigene Delta-Zeichen, die des vollen Abgleichs bleiben unberührt), eigenem Kalender
  // (`/me/calendarView/delta`, wie Outlook-Clients) und Hauptablage (ersetzt den 15-s-Ablage-Puls). Planner jeder
  // 5. Takt (drosselt früh). Übernommen wird gezielt (graph/puls-lesen.ts → map.ts `applyMailChanges`/`applyEventChanges`): angelegt und
  // aktualisiert, entfernt nur bei `@removed`; eigene wartende Änderungen gewinnen. Kein Takt während eines vollen
  // Abgleichs oder solange der letzte läuft; 429/503 einer Teilantwort pausiert nur diese Quelle (Retry-After).
  // Der erste Takt je Quelle holt nur das Delta-Zeichen (den Stand hat eben der volle Abgleich gelesen).
  // Grenzen (learn.microsoft.com/graph/throttling-limits#outlook-service-limits): Outlook je App und Postfach 10.000
  // Anfragen in 10 min und höchstens vier gleichzeitige; Teilanfragen eines $batch zählen einzeln
  // (learn.microsoft.com/graph/json-batching#batch-size-limitations). Darum laufen die Teilanfragen eines Takts
  // nacheinander (`dependsOn`: Graph gibt Outlook dann eine nach der anderen), Folge-Lesungen einzeln nacheinander, und
  // der Takt ruht, solange hier der volle Abgleich oder die Warteschlange Microsoft 365 anfragt. Ein Gerät belegt so
  // höchstens eine gleichzeitige Outlook-Anfrage; 3 Outlook-Teilanfragen je 3 s = 600 je 10 min und Gerät.
  // Hauptablage: SharePoint-Grenzen je App und Mandant (Delta mit Zeichen = 1 Ressourceneinheit).
  const TICK_MS = 3_000;
  // Datenbibliothek (#344): eigenes Delta im selben Takt – nur Zustand, keine CAD-Speicherstände
  type PulseSource = "inbox" | "sent" | "calendar" | "drive" | "daten";
  const SOURCES: PulseSource[] = ["inbox", "sent", "calendar", "drive", "daten"];
  const SOURCE_LABEL: Record<PulseSource | "planner" | "teams", string> = { inbox: "Posteingang", sent: "Gesendet", calendar: "Kalender", drive: "Ablage", daten: "Datenbibliothek", planner: "Planner", teams: "Teams" }; // i18n-ignore (Protokoll)
  /** nächster Link je Quelle: Delta-Link oder (beim Einrichten bzw. vielen Änderungen) nextLink */
  const pulseLinks: Partial<Record<PulseSource, string>> = {};
  /** Quelle hat ihr erstes Delta-Zeichen (bis dahin wird nur geblättert, nichts übernommen) */
  const pulseReady: Partial<Record<PulseSource, boolean>> = {};
  /** Postfach lehnt $expand im Delta ab (400): ohne Bergwork-Eigenschaften lesen (wie pull.ts) */
  const pulseNoExpand: Partial<Record<PulseSource, boolean>> = {};
  /** Kalender-Delta: Zeitfenster, für das das Zeichen gilt */
  let pulseCalFrom = 0;
  let pulseDrive: string | undefined;
  let pulseDaten: string | undefined;
  let pulseAddress: string | undefined;
  let tickBusy = false;
  let tickCount = 0;
  /** Sammelzeile fürs Protokoll (je Minute statt je Takt) */
  const tickLog = { since: now(), quietSince: now(), ticks: 0, teamsReads: 0, bellsSent: 0, bellsGot: 0, changes: {} as Record<string, number>, throttled: {} as Record<string, number>, pauses: [] as string[], errors: 0 };
  /** Pfade wie in $batch verlangt (relativ, ohne /v1.0) */
  const rel = (link: string) => link.replace(/^https?:\/\/[^/]+\/v1\.0/, "");
  const pulseReset = (src: PulseSource) => {
    delete pulseLinks[src];
    delete pulseReady[src];
  };
  const pulsePause = (src: PulseSource, status: number, path: string) => {
    const key = `${SOURCE_LABEL[src]} ${status}`;
    tickLog.throttled[key] = (tickLog.throttled[key] ?? 0) + 1;
    const ms = throttledFor(path);
    tickLog.pauses.push(`${SOURCE_LABEL[src]} ${Math.round(ms / 1000)} s`);
  };
  const noteTickChanges = (src: PulseSource | "planner" | "teams", n: number) => {
    if (n) tickLog.changes[SOURCE_LABEL[src]] = (tickLog.changes[SOURCE_LABEL[src]] ?? 0) + n;
  };
  const flushTickLog = (force = false) => {
    const t0 = now();
    if (!force && t0 - tickLog.since < 60_000) return;
    const changes = Object.entries(tickLog.changes).map(([k, v]) => `${k} ${v}`);
    const throttled = Object.entries(tickLog.throttled).map(([k, v]) => `${k}×${v}`);
    const eventful = changes.length || tickLog.pauses.length || tickLog.errors || throttled.length || tickLog.teamsReads || tickLog.bellsSent || tickLog.bellsGot;
    // ruhige Minuten: höchstens alle 10 min eine Zeile, damit das Protokoll nicht vollläuft
    if ((tickLog.ticks || tickLog.teamsReads || tickLog.bellsSent) && (eventful || t0 - tickLog.quietSince >= 600_000)) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      logInfo("abgleich", `Puls: ${tickLog.ticks} Takte in ${Math.round((t0 - tickLog.since) / 1000)} s, Änderungen ${changes.length ? changes.join(", ") : "keine"}${tickLog.teamsReads ? `, Teams bei Bedarf: ${tickLog.teamsReads} Lesungen` : ""}${tickLog.bellsSent || tickLog.bellsGot ? `, Klingel: ${tickLog.bellsSent} gesendet, ${tickLog.bellsGot} empfangen` : ""}${throttled.length ? `, gedrosselt ${throttled.join(", ")}` : ""}${tickLog.pauses.length ? `, Pausen ${tickLog.pauses.join(", ")}` : ""}${tickLog.errors ? `, ${tickLog.errors} Teilantworten mit Fehler` : ""}`);
      tickLog.quietSince = t0;
    }
    Object.assign(tickLog, { since: t0, ticks: 0, teamsReads: 0, bellsSent: 0, bellsGot: 0, changes: {}, throttled: {}, pauses: [], errors: 0 });
  };
  /** erster Pfad je Quelle (ohne Delta-Zeichen) */
  const pulseStart = (src: PulseSource, s: State): string | undefined => {
    if (src === "drive") return pulseDrive ? `/drives/${pulseDrive}/root/delta?token=latest` : undefined;
    if (src === "daten") return pulseDaten ? `/drives/${pulseDaten}/root/delta?token=latest` : undefined;
    if (src === "calendar") {
      if (!caps?.calendar) return undefined;
      const from = new Date(now() - CALENDAR_BACK).toISOString();
      pulseCalFrom = now();
      const q = new URLSearchParams({ startDateTime: from, endDateTime: new Date(now() + 366 * 86_400_000).toISOString() });
      return `/me/calendarView/delta?${q.toString()}`;
    }
    if (!caps?.mail || !pulseAddress) return undefined;
    const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me);
    if (!box || !s.mailFolders.some((f) => f.mailboxId === box.id && f.kind === (src === "inbox" ? "inbox" : "sent") && f.graph?.id)) return undefined;
    // nur neu Eingehendes bzw. eben Gesendetes (seit kurz vor dem Start des Pulses): erstes Zeichen in einer Seite
    const since = new Date(now() - 10 * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
    const folder = src === "inbox" ? "inbox" : "sentitems";
    return `/me/mailFolders/${folder}/messages/delta?$select=${MSG_SELECT}&$filter=receivedDateTime+ge+${since}${pulseNoExpand[src] ? "" : `&$expand=${EXPAND_MAIL_PROPS}`}`;
  };
  const tick = async (withPlanner = false) => {
    if (tickBusy || stopped || !active || !status.account || store.getMode?.() === "demo") return;
    if (options.foregroundOnly && typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (options.visible && !(await options.visible())) return;
    tickBusy = true;
    try {
      tickCount += 1;
      // während eines vollen Abgleichs keine Deltas (der liest dieselben Bereiche); Planner-Schnellweg schon (#199: eben
      // zugewiesene Aufgabe sofort, der ältere Stand des Abgleichs nimmt sie nicht zurück)
      // volle Abgleiche bzw. Warteschlange fragen gerade Outlook an: höchstens vier gleichzeitig je Postfach
      if (!syncing && !queue.busy) {
        tickLog.ticks += 1;
        await pulseBatch();
        // Antwort-Kopfzeilen gedrosselt nachlesen (#371b): je Takt höchstens ein kleines Paket, Budget je Minute
        await kopfLeser.schritt();
      }
      if (withPlanner || tickCount % 5 === 1) await plannerPulse();
    } catch (error) {
      tickLog.errors += 1;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "abgleich", `Puls: ${errorText(error).split("\n")[0]}`);
    } finally {
      tickBusy = false;
      flushTickLog();
    }
  };
  async function pulseBatch() {
    const s = store.getState();
    const address = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)?.address;
    if (address !== pulseAddress) {
      pulseAddress = address;
      pulseReset("inbox");
      pulseReset("sent");
      pulseReset("calendar");
    }
    const driveId = s.setup?.projectsStorage?.driveId ?? mainDrive?.driveId;
    if (driveId !== pulseDrive) {
      pulseDrive = driveId;
      pulseReset("drive");
      pulsePaths.clear();
      pulseFolders.clear();
    }
    if (daten.driveId() !== pulseDaten) {
      pulseDaten = daten.driveId();
      pulseReset("daten");
    }
    // Kalenderfenster weit gewandert: neues Zeichen
    if (pulseLinks.calendar && now() - pulseCalFrom > 7 * 86_400_000) pulseReset("calendar");
    const requests: { id: PulseSource; method: "GET"; url: string; headers?: Record<string, string>; dependsOn?: string[] }[] = [];
    for (const src of SOURCES) {
      const url = pulseLinks[src] ? rel(pulseLinks[src]!) : pulseStart(src, s);
      if (!url || throttledFor(url) > 0) continue;
      const headers = src === "calendar" ? { prefer: 'outlook.timezone="UTC", odata.maxpagesize=100' } : src === "drive" || src === "daten" ? undefined : { prefer: "odata.maxpagesize=50" };
      // nacheinander (Graph: „Batch should be either fully sequential or fully parallel“): eine Outlook-Anfrage zur Zeit
      const before = requests.at(-1)?.id;
      requests.push({ id: src, method: "GET", url, ...(headers ? { headers } : {}), ...(before ? { dependsOn: [before] } : {}) });
    }
    if (!requests.length) return;
    const res = await transport.request<{ responses?: { id: string; status: number; body?: { value?: unknown[]; "@odata.deltaLink"?: string; "@odata.nextLink"?: string }; headers?: Record<string, string> }[] }>({ method: "POST", path: "/$batch", body: { requests }, maxWaitMs: 0 }).catch(() => null);
    if (!res) return;
    if (res.status === 429 || res.status === 503) {
      // Die Hülle hat der HTTP-Transport bereits je Dienst und Postfach gesperrt (#425).
      if (!res.notSent) for (const r of requests) pulsePause(r.id, res.status, r.url);
      return;
    }
    if (res.status !== 200 || !res.body?.responses) return;
    const applies = pullApplies;
    const touched = (touchedDuringFast = new Set());
    try {
      for (const r of res.body.responses) {
        const src = r.id as PulseSource;
        if (r.status === 429 || r.status === 503) {
          pulsePause(src, r.status, requests.find((q) => q.id === src)?.url ?? "");
          continue;
        }
        // Vorgänger in der Kette gescheitert: nächster Takt (eine gedrosselte Quelle fehlt dann in der Kette)
        if (r.status === 424) continue;
        if (r.status === 410 || (r.status === 400 && /syncState|resyncRequired|delta/i.test(JSON.stringify(r.body ?? "")))) {
          pulseReset(src);
          continue;
        }
        if (r.status === 400 && (src === "inbox" || src === "sent") && !pulseNoExpand[src]) {
          pulseNoExpand[src] = true;
          // Spur (#371: bis 0.1.93 still – ohne Zeile war nicht zu sehen, dass der Puls ohne Antwort-Kopfzeilen las)
          // i18n-ignore (Protokoll, nicht für Nutzer)
          appLog("info", "abgleich", `Puls ${SOURCE_LABEL[src]}: HTTP 400 mit $expand, lese ohne (Antwort-Kopfzeilen liest der Hintergrund-Leser nach)`);
          pulseReset(src);
          continue;
        }
        if (r.status !== 200 || !r.body) {
          tickLog.errors += 1;
          continue;
        }
        const ready = pulseReady[src];
        const deltaLink = r.body["@odata.deltaLink"];
        pulseLinks[src] = deltaLink ?? r.body["@odata.nextLink"] ?? pulseLinks[src];
        if (deltaLink) pulseReady[src] = true;
        if (!ready) continue;
        const items = (r.body.value ?? []) as { id: string; "@removed"?: unknown }[];
        if (!items.length) continue;
        if (src === "drive") await pulseDrive_(driveId!, items as PulseItem[]);
        else if (src === "daten") await pulseDaten_(pulseDaten!, items as PulseItem[]);
        else if (src === "calendar") await (await import("./puls-lesen")).pulseCalendar(pulseHost, items, applies, touched);
        else await (await import("./puls-lesen")).pulseMail(pulseHost, src, items, applies, touched);
      }
    } finally {
      touchedDuringFast = null;
    }
  }
  /** Ordner `.bergwork/hinweise` der Projekte (je Fassung der Hinweis-Dateien einmal) */
  let noticeDirMemo: { of: State["noticeFiles"]; dirs: Set<string> } | undefined;
  const pulseNoticeDirs = () => {
    const of = store.getState().noticeFiles;
    if (!noticeDirMemo || noticeDirMemo.of !== of) noticeDirMemo = { of, dirs: new Set(noticeDirs(store.getState()).keys()) };
    return noticeDirMemo.dirs;
  };
  async function pulseDrive_(driveId: string, items: PulseItem[]) {
    const myAad = status.account?.userId;
    const bells = items.filter((x) => !x.deleted && !x.folder && /^(von|kanal)-[^/]*\.json$/.test(x.name ?? "")).map((x) => x.name!);
    if (myAad && bells.length) await (await bellApi()).heard(bells, myAad);
    // „Benachrichtigen“ (#174): Hinweis-Datei eines Kollegen gezielt nachlesen (graph/notice-pulse.ts, erst bei Bedarf)
    if (items.some((x) => x.name === NOTICE_DIR_NAME || (!x.folder && x.parentReference?.id && pulseNoticeDirs().has(x.parentReference.id)) || (x.deleted && Object.values(store.getState().noticeFiles ?? {}).some((f) => !!f[x.id])))) {
      const got = await (await import("./notice-pulse")).pulseNotices({ t: transport, state: () => store.getState(), apply: (fn) => store.applyExternal(fn), me: () => myAad, syncNow: () => syncBald("Puls Hinweise"), log: (text) => logInfo("abgleich", text) }, driveId, items).catch((e) => (appLog("warn", "abgleich", `Puls: Hinweis-Datei nicht gelesen: ${errorText(e).split("\n")[0]}`), 0)); // i18n-ignore
      if (got) noteTickChanges("drive", got);
    }
    // mit Datenbibliothek meldet deren Delta die Änderungen der Kollegen; `.bergwork/projekt.json` ist dann ein Spiegel
    // bzw. die Schreibung eines alten Geräts (nur nachziehen, solange es alte Geräte gibt)
    if (items.some((x) => x.name === "projekt.json") && (!daten.driveId() || datenAlte !== 0)) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      logInfo("abgleich", "Puls: projekt.json geändert – gleich abgleichen");
      noteTickChanges("drive", 1);
      syncBald("Puls projekt.json");
    }
    // geänderte Dateien in Projektordnern (#198; graph/puls-lesen.ts, erst bei Bedarf geladen)
    // auch reine Ordner-Änderungen: Umbenennen leert das Pfad-Gedächtnis
    if (items.length) await (await import("./puls-lesen")).noteChangedFiles({ t: transport, state: () => store.getState(), now, paths: pulsePaths, folders: pulseFolders }, driveId, items).catch((e) => appLog("warn", "abgleich", `Puls: geänderte Dateien nicht zugeordnet: ${errorText(e).split("\n")[0]}`)); // i18n-ignore
  }
  /** Delta der Datenbibliothek (#344): Klingel (nur Phase 2, sonst über den Spiegel), Hinweise, projekt.json */
  async function pulseDaten_(driveId: string, items: PulseItem[]) {
    const files = items.filter((x) => !x.folder);
    if (!files.length) return;
    const myAad = status.account?.userId;
    const bells = files.filter((x) => !x.deleted && /^(von|kanal)-[^/]*\.json$/.test(x.name ?? "")).map((x) => x.name!);
    if (myAad && bells.length && daten.nurNeu()) await (await bellApi()).heard(bells, myAad);
    if (files.some((x) => (x.parentReference?.id && pulseNoticeDirs().has(x.parentReference.id)) || (x.deleted && Object.values(store.getState().noticeFiles ?? {}).some((f) => !!f[x.id])))) {
      const got = await (await import("./notice-pulse")).pulseNotices({ t: transport, state: () => store.getState(), apply: (fn) => store.applyExternal(fn), me: () => myAad, syncNow: () => syncBald("Puls Hinweise"), log: (text) => logInfo("abgleich", text) }, driveId, files).catch((e) => (appLog("warn", "abgleich", `Puls: Hinweis-Datei nicht gelesen: ${errorText(e).split("\n")[0]}`), 0)); // i18n-ignore
      if (got) noteTickChanges("daten", got);
    }
    if (files.some((x) => x.name === "projekt.json")) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      logInfo("abgleich", "Puls: projekt.json in der Datenbibliothek geändert – gleich abgleichen");
      noteTickChanges("daten", 1);
      syncBald("Puls Datenbibliothek");
    }
  }
  /**
   * Folge-Lesungen des Pulses einzeln nacheinander (eine gleichzeitige Outlook-Anfrage, s. o.); höchstens 20 (puls-lesen.ts),
   * mehr Änderungen liest der volle Abgleich. Drosselung pausiert die Quelle. Nicht gelesen = null.
   */
  async function readSeq<T>(src: PulseSource, paths: string[], headers?: Record<string, string>): Promise<(T | null)[]> {
    const out: (T | null)[] = [];
    for (const path of paths) {
      if (throttledFor(path) > 0 || stopped) {
        out.push(null);
        continue;
      }
      const r = await transport.request<T>({ method: "GET", path, ...(headers ? { headers } : {}), maxWaitMs: 0 }).catch(() => null);
      if (r && (r.status === 429 || r.status === 503)) pulsePause(src, r.status, path);
      out.push(r && r.status === 200 ? r.body : null);
    }
    return out;
  }
  // Übernehmen nach dem Lesen (graph/puls-lesen.ts, erst bei der ersten Änderung geladen): eigene wartende Änderungen und
  // während des Lesens Angefasstes gewinnen
  const pulseHost: import("./puls-lesen").PulseReadHost = {
    state: () => store.getState(),
    stale: (applies) => stopped || pullApplies !== applies,
    flush: () => void (dirty && flushDiff(store.getState())),
    apply: (fn) => {
      const vor = store.getState();
      store.applyExternal(fn);
      schonInOutlook(vor, store.getState(), offenePatches);
    },
    pending: (touched) => new Set([...queue.pendingRefs(), ...touched, ...(touchedDuringPull ?? [])]),
    fast: (ids) => void (fastDuringPull && ids.forEach((id) => fastDuringPull!.add(id))),
    changes: (src, n) => noteTickChanges(src, n),
    // i18n-ignore (Protokoll)
    syncNow: () => syncBald("Puls Dateien"),
    readSeq: (src, paths, headers) => readSeq(src, paths, headers),
    address: () => pulseAddress ?? "",
    route: (bound) => localChange(t("sync.fileProjectEmail"), (d) => routeToProjects(d, new Set(bound))),
    fill: () => void fillSoon().catch((e) => appLog("warn", "anhang", `Anhänge nachfüllen: ${String(e).slice(0, 120)}`)), // i18n-ignore
  };
  // Planner-Puls (Rückmeldung 25.11.2026: eine zugewiesene Aufgabe erschien beim Empfänger erst sehr spät; #199 Rückmeldung: eine Minute Wartezeit ist zu lang): alle 15 s „mir zugewiesene Aufgaben“
  // (`/me/planner/tasks`, eine Anfrage, nur ID, Plan und ETag). Neu zugewiesen, geändert oder mir abgenommen → nur diese
  // Aufgaben gezielt lesen (graph/pull.ts `pullPlannerTasks`) und übernehmen (graph/map.ts `applyPlannerTasks`, dieselbe
  // Abbildung wie das volle Lesen). Der Schnellweg legt nur an und aktualisiert: nie löschen, nichts Ungelesenes als weg;
  // eigene wartende Änderungen gewinnen (wie im vollen Abgleich), Schreiben bleibt mit If-Match. In Planner gelöscht,
  // neuer Bucket, zweiter Plan, sehr viele Änderungen → voller Abgleich (der Plan zuerst). Gedrosselt: Pause wie verlangt.
  /** zuletzt gelistete mir zugewiesene Aufgaben (ID → ETag); fehlt eine später, wurde sie mir abgenommen oder gelöscht */
  let plannerList: Map<string, string> | undefined;
  let plannerBusy = false;
  const plannerPause = () => {
    const ms = throttledFor("/planner/tasks");
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("abgleich", `Puls: Planner drosselt – Pause ${Math.round(ms / 1000)} s`);
  };
  const plannerPulse = async (): Promise<void> => {
    if (plannerBusy || stopped || !active || caps?.tasks !== "planner" || !status.account || store.getMode?.() === "demo") return;
    if (options.foregroundOnly && typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (throttledFor("/planner/tasks") > 0) return;
    if (options.visible && !(await options.visible())) return;
    plannerBusy = true;
    try {
      await fastLane();
    } finally {
      plannerBusy = false;
    }
  };
  /** was der Schnellweg nicht entscheidet: voller Abgleich – außer ohne Firmenteam, dann liest auch der keine Pläne (#367) */
  function plannerVoll(was: string): void {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (plannerOhneTeam) return void logInfo("abgleich", `Puls: ${was} – ohne Firmenteam liest auch der volle Abgleich keine Pläne`);
    syncBald("Puls Planner");
  }
  async function fastLane() {
    const started = now();
    const list = new Map<string, string>();
    const plans = new Map<string, string | undefined>();
    let path: string | undefined = "/me/planner/tasks?$select=id,planId";
    for (let page = 0; path; page += 1) {
      // sehr viele zugewiesene Aufgaben (mehrere Seiten): Liste unvollständig – voller Abgleich wie bisher
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (page >= 5) return plannerVoll("mehr als 5 Seiten mir zugewiesener Aufgaben");
      const res: GraphResponse<{ value?: { id: string; planId?: string; "@odata.etag"?: string }[]; "@odata.nextLink"?: string }> | null = await transport.request<{ value?: { id: string; planId?: string; "@odata.etag"?: string }[]; "@odata.nextLink"?: string }>({ method: "GET", path, maxWaitMs: 0 }).catch(() => null);
      if (!res) return;
      if (res.status === 429 || res.status === 503) return plannerPause();
      if (res.status !== 200 || !res.body?.value) return;
      for (const x of res.body.value) {
        list.set(x.id, x["@odata.etag"] ?? "");
        plans.set(x.id, x.planId);
      }
      path = res.body["@odata.nextLink"];
    }
    const before = plannerList;
    plannerList = list;
    const s = store.getState();
    const known = new Map(s.tasks.flatMap((t) => (t.graph?.id && t.graph.extra?.planId ? [[t.graph.id, t] as const] : [])));
    const ownPlans = new Set([...s.projects.map((p) => p.graph?.extra?.planId), ...Object.values(s.graph?.duplicatePlans ?? {}).flatMap((l) => l.map((d) => d.id))].filter(Boolean));
    // geändert: anderer ETag als im Zustand und als zuletzt gelesen; nicht im Zustand nur aus Plänen der Projekte
    const changed = [...list].filter(([id, etag]) => fastSeen.get(id) !== etag && known.get(id)?.graph?.etag !== etag && (known.has(id) || !plans.get(id) || ownPlans.has(plans.get(id)))).map(([id]) => id);
    // mir abgenommen (oder gelöscht): nicht mehr gelistet, im Zustand noch da
    const dropped = before ? [...before.keys()].filter((id) => !list.has(id) && known.has(id) && !known.get(id)!.deleted && fastSeen.get(id) !== "-") : [];
    const ids = [...new Set([...changed, ...dropped])];
    if (!ids.length) return;
    if (ids.length > FAST_TASKS_MAX) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (!plannerOhneTeam) logInfo("abgleich", `Puls: ${ids.length} Planner-Aufgaben geändert – voller Abgleich`);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      return plannerVoll(`${ids.length} Planner-Aufgaben geändert`);
    }
    if (dirty) flushDiff(store.getState());
    const applies = pullApplies;
    const touched = (touchedDuringFast = new Set());
    let read: Awaited<ReturnType<typeof pullPlannerTasks>>;
    try {
      read = await pullPlannerTasks(transport, ids);
    } catch {
      return;
    } finally {
      touchedDuringFast = null;
    }
    if (read.throttled) return plannerPause();
    // inzwischen voll übernommen: dessen Stand gilt, der nächste Puls vergleicht neu
    if (stopped || pullApplies !== applies) return;
    if (dirty) flushDiff(store.getState());
    let r: ReturnType<typeof applyPlannerTasks> | undefined;
    store.applyExternal((d) => void (r = applyPlannerTasks(d, read, { pending: new Set([...queue.pendingRefs(), ...touched, ...(touchedDuringPull ?? [])]) })));
    for (const g of read.tasks) fastSeen.set(g.id, list.get(g.id) ?? g["@odata.etag"] ?? "");
    for (const id of [...read.gone, ...read.failed]) fastSeen.set(id, list.get(id) ?? "-");
    // läuft gerade ein voller Abgleich: dessen (womöglich älterer) Stand lässt das eben Übernommene stehen
    if (fastDuringPull) for (const g of r!.applied) {
      const t = store.getState().tasks.find((x) => x.graph?.id === g);
      if (t) fastDuringPull.add(t.id);
    }
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("abgleich", `Puls: ${ids.length} Planner-Aufgaben gezielt gelesen, ${r!.applied.length} übernommen${r!.kept.length ? `, ${r!.kept.length} mit eigener Änderung unverändert` : ""}${read.gone.length ? `, ${read.gone.length} nicht mehr in Planner` : ""} (${now() - started} ms)`);
    // was der Schnellweg nicht entscheidet (gelöscht, neuer Bucket, zweiter Plan, nicht lesbar): voller Abgleich, Plan zuerst
    const open = [...r!.unresolved, ...read.gone, ...read.failed];
    if (open.length) {
      for (const id of open) {
        const plan = plans.get(id) ?? (known.get(id)?.graph?.extra?.planId as string | undefined) ?? read.tasks.find((x) => x.id === id)?.planId;
        if (plan) (pullState.hotPlans ??= new Set()).add(plan);
      }
      // i18n-ignore (Protokoll, nicht für Nutzer)
      plannerVoll(`${open.length} Planner-Aufgaben offen`);
    }
  }
  // Teams bei Bedarf (#216, Rückmeldung 26.11.: auch Teams-Nachrichten brauchen lange). Microsoft erlaubt Teams nicht
  // im Takt abzufragen („If your app polls to see whether a resource has changed, you can only do that once per day“;
  // erlaubt ist ein GET „every time the user visits/refreshes“, ausdrücklich nicht „in a loop every 30 seconds to refresh
  // that web page“ – learn.microsoft.com/graph/api/resources/teams-api-overview#polling-requirements). Delta für Chats
  // bzw. alle Kanalnachrichten gibt es nur mit App-Berechtigung. Darum: der EINE offene Chat bzw. Kanal wird gelesen, wenn
  // er geöffnet wird, wenn ein Fenster sichtbar wird und nach dem eigenen Senden – kein Takt, keine ungeöffneten Chats.
  // Grenzen (throttling-limits#microsoft-teams-service-limits): Nachrichten eines Chats/Kanals 1 Anfrage je Sekunde je
  // Chat → höchstens eine Lesung je Chat und 2 s. 429/503 pausiert nur Teams (Retry-After).
  let openConv: ID | null = null;
  const convBusy = new Set<ID>();
  const convLast = new Map<ID, number>();
  const pauseTeams = (st: number) => {
    const ms = throttledFor("/me/joinedTeams");
    tickLog.throttled[`Teams ${st}`] = (tickLog.throttled[`Teams ${st}`] ?? 0) + 1;
    tickLog.pauses.push(`Teams ${Math.round(ms / 1000)} s`);
  };
  const convHost: import("./puls-lesen").ConversationHost = {
    t: () => transport,
    state: () => store.getState(),
    stale: (applies) => stopped || pullApplies !== applies,
    flush: () => void (dirty && flushDiff(store.getState())),
    apply: (fn) => store.applyExternal(fn),
    pending: (touched) => new Set([...queue.pendingRefs(), ...touched, ...(touchedDuringPull ?? [])]),
    teamsPaused: () => throttledFor("/me/joinedTeams") > 0,
    pauseTeams,
    noteRead: (n) => {
      tickLog.teamsReads += 1;
      noteTickChanges("teams", n);
    },
  };
  /** `reason` nur zur Lesbarkeit der Aufrufer (Öffnen, Sichtbarwerden, eigenes Senden, Klingel) */
  async function readConversation(id: ID | null, _reason: "open" | "shown" | "send" | "bell"): Promise<void> {
    if (!id || stopped || !active || !caps || !status.account || store.getMode?.() === "demo" || throttledFor("/me/joinedTeams") > 0) return;
    if (convBusy.has(id) || now() - (convLast.get(id) ?? -Infinity) < 1_000) return;
    if (options.foregroundOnly && typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (options.visible && !(await options.visible())) return;
    const ch = store.getState().channels.find((c) => c.id === id);
    if (!ch?.graph?.id) return;
    convBusy.add(id);
    convLast.set(id, now());
    const own = !touchedDuringFast;
    const touched = (touchedDuringFast ??= new Set());
    try {
      await (await import("./puls-lesen")).readConversationMessages(convHost, ch, { chats: !!caps.chats, channelMessages: !!caps.channelMessages }, pullApplies, touched);
    } finally {
      convBusy.delete(id);
      if (own && touchedDuringFast === touched) touchedDuringFast = null;
      flushTickLog();
    }
  }
  // Klingel (graph/klingel.ts, erst bei Bedarf geladen): Senden aus berg:work legt eine winzige Datei in der Hauptablage
  // ab, der Puls der Kollegen liest auf diesen Anlass nach. Nur für Nachrichten aus berg:work.
  let bell: Promise<import("./klingel").Bell> | null = null;
  const bellApi = () =>
    (bell ??= import("./klingel").then((m) =>
      m.createBell({
        t: () => transport,
        state: () => store.getState(),
        now,
        me: () => status.account?.userId,
        anchor: () => bellAnchorOf(store.getState()),
        ready: () => caps?.account === "work" && store.getMode?.() !== "demo",
        chats: () => !!caps?.chats,
        teamsPaused: () => throttledFor("/me/joinedTeams") > 0,
        pauseTeams,
        read: (id) => readConversation(id, "bell"),
        open: () => openConv,
        fullTeams: () => {
          teamsForce = true;
          void syncNow();
        },
        note: (k, n = 1) => {
          tickLog[k] += n;
          if (k === "bellsSent") flushTickLog();
        },
      }),
    ));
  const pulseTimer = options.manual ? undefined : setInterval(() => void tick(), TICK_MS);
  // wieder sichtbar (Fenster aus Infobereich/Taskleiste, Projektfenster): gleich ein Takt (mit Planner)
  const offShown = options.onShown?.(() => Promise.all([tick(true), readConversation(openConv, "shown")]).then(() => undefined));

  let interval: ReturnType<typeof setInterval> | undefined;
  const taktPauseMs = options.taktPauseMs ?? 30_000;
  /** Minutentakt: voller Abgleich, außer eben erst abgeglichen */
  const takt = () => {
    if (options.foregroundOnly && typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (now() - lastSyncEnd < taktPauseMs) return;
    syncBald("Takt");
  };
  if (!options.manual || options.taktImTest) interval = setInterval(takt, options.intervalMs ?? 60_000);

  // Schon angemeldet (Token im Schlüsselbund)?
  void options.auth
    .account()
    .then(async (a) => {
      if (!a || stopped || store.getMode?.() === "demo") {
        if (!stopped && !active && !a && store.getMode?.() === "real" && store.getState().graph?.account) {
          leseFehler(new Map([["*", { grund: t("loading.signIn"), erneut: erneutAnmelden }]]));
          ladenEndet("start");
        }
        return;
      }
      await activate(a);
      // Hat die IT nach der Anmeldung freigegeben (Zustimmungslink), kommt das sonst nie an: einmal je Start still nachsehen
      if (!stopped && !isPersonal(a) && missingAdmin(a)) {
        lastScopeCheck = now();
        await refreshAccess({ still: true });
      }
      if (!stopped && status.account) await noticeConsent(status.account);
    })
    .catch((error) => {
      if (!active && !stopped) {
        leseFehler(new Map([["*", { grund: offlineNow() ? t("errors.offline") : t("loading.signIn"), erneut: erneutAnmelden }]]));
        ladenEndet("start");
      }
      // i18n-ignore (Protokoll)
      appLog("warn", "konto", `Start: ${errorText(error)}`);
    });

  /**
   * Rechte neu lesen. Von Hand („Neu prüfen“): ausgelassene Bereiche (pull.ts `areaPauses`) gleich wieder lesen. Still
   * (alle 15 min, solange die IT-Freigabe unvollständig ist): Pausen nur aufheben, wenn ein Recht dazukam – vorher (#372,
   * Rückmeldung 21.12.2026) hob jedes stille Nachsehen auch die Pause eines verweigerten Kollegenkalenders auf (403 alle 15 min)
   */
  async function refreshAccess(opts: { still?: boolean } = {}): Promise<GraphAccountInfo | null> {
    if (!opts.still) clearAreaPauses(pullState);
    if (!options.auth.refreshScopes) return status.account;
    const beginn = sitzung;
    const before = status.account?.scopes ?? [];
    let account: GraphAccountInfo | null;
    try {
      account = await options.auth.refreshScopes();
    } catch (error) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "konto", `Berechtigungen still neu lesen gescheitert: ${errorText(error)}`);
      throw error;
    }
    if (!account || beginn !== sitzung || stopped) return null;
    if (!active) {
      if (opts.still) return null;
      await activate(account);
      return account;
    }
    const added = account.scopes.filter((x) => !before.includes(x));
    if (opts.still && added.length) clearAreaPauses(pullState);
    const removed = revokedScopes(before, account.scopes);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("konto", `Berechtigungen neu gelesen: ${before.length} → ${account.scopes.length}${added.length ? `, neu: ${added.join(", ")}` : ""}${removed.length ? `, zurückgenommen: ${removed.join(", ")}` : ""}`);
    const nextCaps = options.capabilities ?? (await probeCapabilities(transport, capabilitiesOf(account)));
    if (beginn !== sitzung || stopped) return null;
    caps = nextCaps;
    if (removed.length) notice({ id: `revoked-${now()}`, kind: "revoked", items: removed, at: new Date(now()).toISOString() });
    setStatus({ account, capabilities: caps, error: undefined });
    // Freigabe vielleicht da: auf Zugriff Geparktes gleich wieder versuchen (sonst spätestens nach 30 min)
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (queue.wake("denied", now())) logInfo("abgleich", "Rechte neu gelesen: auf Zugriff Wartendes wird wieder versucht");
    if (added.length) void syncNow();
    else void flush();
    return account;
  }

  // Größen im Protokoll (platform/groessen.ts, #331): Merklisten des Abgleichs, abgemeldet mit `stop`
  const offGroessen = [
    meldeGroesse("abgleich.merker", () => announced.size + fastSeen.size + opened.size + channelChecks.size + channelProbeSkip.size + notesReadAt.size + notesReset.size + hoursBackfilled.size + noticesCleared.size + noticesTidied.size + movesTried.size + orphansTried.size + rosterTried.size + healsTried.size + gemerkt.size),
    meldeGroesse("abgleich.protokollMemo", () => pullLog.docs.size + pullLog.tasks.size),
    meldeGroesse("abgleich.lesestand", () => pullState.detailsAt.size + (pullState.plansAt?.size ?? 0) + (pullState.detailsEtag?.size ?? 0) + pullState.drives.size + (pullState.pauses?.size ?? 0) + (pullState.indexEtags?.size ?? 0)),
    meldeGroesse("abgleich.puls", () => pulsePaths.size + pulseFolders.size),
    meldeGroesse("abgleich.warteschlange", () => queue.ops.length + queue.recent.length),
  ];

  return {
    login,
    async cancelLogin() {
      await options.auth.cancel?.();
    },
    adopt: (account) => activate(account),
    refreshAccess: () => refreshAccess(),
    resumeArea: (name) => clearAreaPause(pullState, name),
    areaPauses: () => [...(pullState.pauses ?? new Map())].map(([name, p]) => ({ name, until: p.until, status: p.fail.status, ...(p.fail.code ? { code: p.fail.code } : {}), fails: p.fails })),
    // läuft schon ein Durchgang (Abgleich im Hintergrund), kennt der die eben abgelegte Datei nicht: danach noch einer (#168)
    fillAttachmentsNow: () => (!active ? Promise.resolve() : filling ? filling.then(() => fillSoon()) : fillSoon()),
    attachmentsSettled: () => filling ?? Promise.resolve(),
    nachleseFertig: () => nachlese ?? Promise.resolve(),
    geraeteBerichte: () => berichtSpeicher,
    datenbibliothekRoh: () => daten.roh(),
    datenbibliothek: () => ({ ...daten.stand(), nurNeu: daten.nurNeu() }),
    pruefeDatenbibliothek: async () => {
      // nach dem Zustimmungslink: Berechtigungen still neu lesen, dann suchen bzw. anlegen
      if (daten.stand().art !== "da" && status.account && missingAdmin(status.account)) await refreshAccess({ still: true }).catch(() => null);
      await datenSuchen().catch(() => false);
      return { ...daten.stand(), nurNeu: daten.nurNeu() };
    },
    datenbibliothekAbo: (l: () => void) => {
      datenHoerer.add(l);
      return () => void datenHoerer.delete(l);
    },
    async logout(opts = {}) {
      await sitzungAnhalten();
      const s = store.getState();
      const owner = status.account ?? s.graph?.account;
      // Rückfrage in der Oberfläche (shell/sign-out.ts): behalten = beiseitelegen + Stand sichern; löschen = alles weg
      if (owner && !opts.wipe && store.getMode?.() !== "demo") {
        try {
          await parkQueue(store, options.kv, queue, owner, "abmelden", now());
        } catch (error) {
          if (status.account) {
            transport = http(config.graphBaseUrl, status.account);
            active = true;
          }
          setStatus({ error: t("hw.save.failed") });
          throw error;
        }
      }
      abrufeZuruecksetzen();
      if (owner && opts.wipe) {
        await removeParked(options.kv, await parkedFor(options.kv, owner));
        await resetDeltas(options.kv, [`delta:${owner.email.toLowerCase()}`, `mailWindow:${owner.email.toLowerCase()}`]);
        // i18n-ignore (Protokoll, nicht für Nutzer)
        await store.forgetAccount?.(accountKey(owner)).catch((error) => appLog("warn", "konto", `Daten löschen: ${errorText(error)}`));
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("konto", "abgemeldet, Daten dieses Kontos auf dem Gerät gelöscht");
      }
      await options.auth.logout();
      await options.prefs?.ready;
      options.prefs?.switchAccount(null, owner && accountKey(owner), opts.wipe);
      chatReads = {};
      hinweiseTrennen(owner && accountKey(owner), opts.wipe);
      await queue.clear();
      queue.binden();
      sperrenFuer("");
      setStatus({ account: null, capabilities: null, error: undefined, paused: undefined });
    },
    syncNow,
    refreshProject,
    checkProject,
    flush,
    async ablageOrt(rootId: ID) {
      if (!active || !caps?.onedrive || store.getMode?.() === "demo") return null;
      return (await import("./ablage-ort")).ablageOrtLesen(transport, store.getState(), rootId);
    },
    async ablageKopf(rootId: ID) {
      if (!active || !caps?.onedrive || store.getMode?.() === "demo") return null;
      return (await import("./ablage-ort")).ablageKopfLesen(transport, store.getState(), rootId);
    },
    async projektordnerOnline(rootId: ID) {
      if (!active || !caps?.onedrive || store.getMode?.() === "demo") return null;
      return (await import("./ablage-ort")).projektordnerOnlineLesen(transport, store.getState(), rootId);
    },
    async rebuild() {
      if (!active || store.getMode?.() !== "real" || offlineNow()) return "offline";
      // Bisheriger Stand bleibt sichtbar, bis der neue vollständig gelesen ist; dann in einem Schritt getauscht (#291)
      ladenBeginnt("rebuild");
      try {
        // erst senden, was wartet; was dann noch wartet, behält seinen Eintrag (Übernehmen lässt ihn aus)
        await flush().catch(() => null);
        // ein laufender Abgleich liest mit Delta und reihum: abwarten, dann ein eigener, vollständiger Durchgang
        await syncIdle();
        const owner = status.account ?? store.getState().graph?.account;
        // i18n-ignore (Protokoll, nicht für Nutzer)
        await store.keepBeforeReset?.("neu-laden", owner ? accountKey(owner) : undefined).catch((error) => appLog("warn", "abgleich", `Sichern vor Neu laden: ${errorText(error)}`));
        // Delta von vorn (das Mailfenster bleibt so groß wie bisher), Gedächtnis der Abrufe vergessen: alle Pläne,
        // alle Details, alle Projektordner, ausgelassene Bereiche wieder versuchen, Teams ganz
        await resetDeltas(options.kv, owner?.email ? [`delta:${owner.email.toLowerCase()}`] : []);
        pullState.detailsAt.clear();
        pullState.plansAt?.clear();
        pullState.detailsEtag?.clear();
        pullState.hotPlans?.clear();
        pullState.drives.clear();
        pullState.indexEtags?.clear();
        clearAreaPauses(pullState);
        teamsForce = true;
        fullPass = true;
        // Notizen (#307): nächstes Öffnen liest neu, eine offene Notizenansicht gleich
        notesReadAt.clear();
        for (const fn of [...notesReset]) fn();
        const applies = fullApplied;
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("abgleich", `Neu aus Microsoft 365 laden: vollständiger Durchgang, bisheriger Stand bleibt bis zur Übernahme sichtbar (${store.getState().tasks.length} Aufgaben, ${store.getState().mails.length} Mails), ${queue.size} Aufträge warten`);
        await syncIdle();
        await syncNow();
        // Abruf abgebrochen (offline, Anmeldung, Fehler): der bisherige Stand bleibt; Oberfläche meldet „nicht neu geladen“
        // i18n-ignore (Protokoll, nicht für Nutzer)
        if (fullApplied === applies) throw new Error(status.error || "Neu laden: vollständiger Durchgang nicht übernommen");
        return "done";
      } finally {
        ladenEndet("rebuild");
      }
    },
    async restoreDoc(where) {
      if (!where.driveId || !where.itemId) return null;
      const r = await restoreLastValid(transport, where.driveId, where.itemId);
      if (r) {
        dateiOk(where);
        for (const o of queue.ops) o.nextAt = 0;
        await syncNow();
      }
      return r;
    },
    kopfNachlesen: () => kopfLeser.schritt(),
    async recheckDocs() {
      for (const o of queue.ops) o.nextAt = 0;
      queue.wiederFragen();
      await syncNow();
    },
    async pulseNow() {
      await tick(true);
    },
    onNotesReset(fn) {
      notesReset.add(fn);
      return () => void notesReset.delete(fn);
    },
    notesProblem: (projectId) => notesReadAt.get(projectId ?? "")?.problem,
    async readNotes(projectId, force = false) {
      const key = projectId ?? "";
      // Fähigkeiten noch unbekannt (gleich nach der Anmeldung, erster Abgleich läuft): gleich noch einmal fragen
      if (!caps) return "pending";
      if (!caps.onenote) return "none";
      if (!force && now() - (notesReadAt.get(key)?.at ?? 0) < (options.notesFreshMs ?? 3 * 60_000)) return "cached";
      if (throttledFor("/me/onenote/notebooks")) return "paused";
      const s = store.getState();
      const teamId = noTeamChosen(s) ? undefined : (s.setup?.teamId ?? s.graph?.docs?.team?.id);
      try {
        let list: NotebookPull[] = [];
        let partial = false;
        if (projectId) {
          const p = s.projects.find((x) => x.id === projectId);
          if (!p) return "none";
          const x = p.graph?.extra ?? {};
          const nb = s.notebooks.find((n) => n.id === p.notebookId);
          const sec = s.sections.find((n) => n.id === p.noteSectionId);
          const known = (sec ?? nb)?.graph?.extra?.owner;
          // auf diesem Gerät noch unbekannt: Team und eigenes OneNote fragen, wie früher der Abgleich – sonst legte man
          // ein zweites Notizbuch an, obwohl es unter „me“ längst liegt
          const owners = known ? [known] : [...new Set([teamId, "me"].filter((o): o is string => !!o))];
          let pulled: NotebookPull | null = null;
          let lastError: unknown;
          for (const owner of owners) {
            try {
              pulled = await pullProjectNotes(transport, { owner, sectionId: sec?.graph?.id ?? x.sectionId, notebookId: nb?.graph?.id ?? x.notebookId, name: x.notebookId || x.sectionId ? undefined : projectTitle(p, s) });
            } catch (error) {
              // gedrosselt: alle OneNote-Anfragen pausieren, auch „me“ nicht fragen; sonst (403/404 beim Team …) weiter
              if (throttledFor("/me/onenote/notebooks") || (error instanceof GraphError && error.status === 429)) throw error;
              lastError = error;
              continue;
            }
            if (pulled) break;
          }
          if (!pulled && lastError) throw lastError;
          list = pulled ? [pulled] : [];
          partial = true;
        } else list = await pullAllNotes(transport, teamId, pullContext(s, caps, options));
        notesReadAt.set(key, { at: now() });
        if (list.length) store.applyExternal((d) => applyNotesRead(d, list, partial));
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("notizen", `gelesen (${projectId ? `Projekt ${kurz(projectId)}` : "alle"}): ${list.length} Notizbücher, ${list.reduce((n, x) => n + x.sections.length, 0)} Abschnitte, ${list.reduce((n, x) => n + x.sections.reduce((m, y) => m + y.pages.length, 0), 0)} Seiten`);
        return "ok";
      } catch (error) {
        // gescheitert (z. B. bleibend 400): nicht bei jedem Öffnen neu fragen, nach `notesFreshMs` wieder („Erneut laden“ sofort)
        const problem = offlineNow() ? t("errors.offline") : error instanceof GraphError && error.status === 403 ? t("errors.denied") : t("loading.failed");
        notesReadAt.set(key, { at: now(), problem });
        return throttledFor("/me/onenote/notebooks") ? "paused" : (appLog("warn", "notizen", `nicht gelesen: ${errorText(error).split("\n")[0]}`), "failed"); // i18n-ignore (Protokoll, nicht für Nutzer)
      }
    },
    openConversation(id) {
      openConv = id;
      return readConversation(id, "open");
    },
    status: () => status,
    get transport() {
      return transport;
    },
    queue,
    stop() {
      vorschau?.verwerfen();
      stopped = true;
      queue.stop();
      active = false;
      lesestandLeeren();
      offTeamLog();
      offThrottle();
      // keine ewigen „läuft“-Einträge nach Abmelden/Kontowechsel
      queueJob?.cancelled();
      queueJob = null;
      clearInterval(interval);
      clearInterval(pulseTimer);
      offShown?.();
      offWake?.();
      clearTimeout(runTimer);
      clearTimeout(diffTimer);
      unsubscribe();
      for (const off of offGroessen) off();
      offPrefs?.();
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onOnline);
        window.removeEventListener("focus", onVisible);
        document.removeEventListener("visibilitychange", onVisible);
      }
    },
  };
}

/** Kontowechsel abgelehnt: angemeldet bleibt das bisherige Konto (Oberfläche zeigt den Text, kein Fehler im Protokoll) */
export class AccountSwitchDeclined extends Error {
  constructor(readonly keep: string) {
    super(t("einr.switch.stayed", { email: keep }));
  }
}

/**
 * Passt der gespeicherte Zustand zu diesem Konto? Sonst der Anlass für einen Neubeginn (fürs Protokoll, ohne Adressen).
 * Gebunden ist er über `graph.account` (Adresse + Mandant); ein Stand ohne Konto stammt aus Demo, lokalem Modus oder
 * einem älteren Programm.
 */
/**
 * Text zu „Anmeldung nötig“ nach Entra-Code: Richtlinie der Firma (Conditional Access, 53xxx), Konto gesperrt (50057,
 * 50053), sonst allgemein. Der Code steht dabei, damit die IT ihn nachschlagen kann.
 */
export function signinText(error: string): string {
  const code = /AADSTS(\d+)/.exec(error)?.[1];
  if (code && /^53\d{3}$|^530\d{3}$/.test(code)) return t("sync.signinBlockedByPolicy", { code: `AADSTS${code}` });
  if (code === "50057" || code === "50053" || code === "50034") return t("sync.signinAccountBlocked", { code: `AADSTS${code}` });
  return t("sync.microsoftSigninRequired");
}

export function bindingProblem(s: State, mode: "demo" | "real" | undefined, account: GraphAccountInfo): string | null {
  if (mode === "demo") return "aus-demo";
  const bound = s.graph?.account;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (!bound) return s.me || s.people.length ? "ohne-konto" : "leer";
  if (bound.tenantId && account.tenantId && bound.tenantId.toLowerCase() !== account.tenantId.toLowerCase()) return "anderer-mandant";
  const me = s.people.find((p) => p.id === s.me);
  // Gebunden über die Objekt-ID (Befund 6): eine geänderte Adresse (UPN/Domain) ist dasselbe Konto
  if (bound.userId && account.userId) {
    if (bound.userId.toLowerCase() !== account.userId.toLowerCase()) return "anderes-konto";
    if (s.me && me?.graph?.id && me.graph.id.toLowerCase() !== account.userId.toLowerCase()) return "andere-person";
    return null;
  }
  // Stand ohne Objekt-ID (bis 0.1.11): über die Adresse
  if (bound.email.toLowerCase() !== account.email.toLowerCase()) return "anderes-konto";
  // Person des Zustands ist nicht dieses Konto (alter lokaler Platzhalter u. ä.)
  if (s.me && me?.email && me.email.toLowerCase() !== account.email.toLowerCase()) return "andere-person";
  return null;
}

/** Lesekontext aus Zustand und Einrichtung */
/** Verwalter, dessen Konto der Abgleich prüft (nicht ich selbst) */
function stewardToCheck(s: State): PullContext["steward"] {
  const st = s.setup?.steward;
  const me = s.people.find((p) => p.id === s.me);
  if (!st || !me || st.id === me.id || (!!st.email && st.email.toLowerCase() === me.email.toLowerCase())) return undefined;
  return { aad: st.aad, email: st.email };
}

export function pullContext(s: State, caps: Capabilities, options: Pick<GraphSyncOptions, "onlineRoots" | "mailWindowDays" | "firstMailWindowDays" | "now" | "syncedLibraries"> = {}): PullContext {
  const now = options.now?.() ?? Date.now();
  const shared = s.mailboxes.find((m) => m.id === s.company.sharedMailboxId);
  // Konten ohne Exchange-Postfach (#203): nur alle MS_RECHECK_MS neu versuchen statt bei jedem Abgleich
  const calendars = (s.personalSetup?.[s.me]?.calendarIds ?? [])
    .map((id) => findPerson(s, id)?.email)
    .filter((e): e is string => !!e)
    .filter((e) => !ohnePostfach(s, e) || faellig(msPruefung(s, msId("kalender", e)), now));
  const online = options.onlineRoots?.(s) ?? new Set<ID>();
  let hourEtags: Map<string, string> | undefined;
  return {
    caps,
    projectsFirst: !s.graph?.lastSync && !s.projects.length,
    teamName: s.company.teamName || undefined,
    // „Ohne Team“ nur, wenn bewusst gewählt bzw. das Gerät keins kennt (domain/einrichtung.ts noTeamChosen)
    teamId: noTeamChosen(s) ? undefined : (s.setup?.teamId ?? s.graph?.docs?.team?.id),
    ...(noTeamChosen(s) ? { noTeam: true } : {}),
    steward: stewardToCheck(s),
    rosterEtag: s.graph?.roster?.etag,
    ablagenEtag: s.graph?.ablagen?.etag,
    deletionsEtag: s.graph?.deletions?.etag,
    joinedSetup: s.personalSetup?.[s.me]?.joinedSetup,
    syncedLibraries: options.syncedLibraries?.(),
    // in der Einrichtung gewähltes Team gilt als „gewählt“, sonst Herkunft aus dem letzten Abgleich
    teamSource: s.setup?.teamId && s.setup.teamId !== s.graph?.docs?.team?.id ? "chosen" : (s.graph?.docs?.team?.extra?.source as PullContext["teamSource"]),
    sharedMailbox: shared?.address,
    projectsStorage: s.setup?.projectsStorage,
    projectDepth: s.setup?.projectDepth,
    personalBases: (s.personalSetup?.[s.me]?.projectFolders ?? []).map((f) => ({ id: f.id, storage: f.storage, depth: f.depth ?? 0 })),
    calendars,
    onlineRoots: s.fileRoots.filter((r) => online.has(r.id) && r.storage).map((r) => ({ rootId: r.id, storage: r.storage! })),
    mailWindowDays: options.mailWindowDays ?? mailWindowDays(platform.caps.mobile),
    firstMailWindowDays: options.firstMailWindowDays,
    calendarFrom: new Date(now - CALENDAR_BACK).toISOString(),
    calendarTo: new Date(now + 366 * 86_400_000).toISOString(),
    timeCalendar: timeCalendarContext(s, caps, new Date(now - CALENDAR_BACK).toISOString()),
    known: {
      pageModified: (gid) => s.pages.find((p) => p.graph?.id === gid)?.updatedAt,
      sharedMail: (folderId, file) => sharedKnown(s).has(`${folderId}|${file}`),
      plan: (() => {
        let plans: Set<string> | undefined;
        return (planId: string) => (plans ??= new Set(s.projects.map((p) => p.graph?.extra?.planId).filter((x): x is string => !!x))).has(planId);
      })(),
      task: (() => {
        let byGraph: Map<string, { etag?: string; details: boolean }> | undefined;
        return (gid: string) => {
          byGraph ??= new Map(s.tasks.filter((x) => x.graph?.id).map((x) => [x.graph!.id, { etag: x.graph!.etag, details: !!x.graph!.detailsEtag }]));
          return byGraph.get(gid);
        };
      })(),
      docEtag: (gid) => {
        // Stundendateien der Projekte (graph/hours-share.ts): Graph-ID → ETag, einmal je Abgleich aufgebaut
        // … und die Hinweis-Dateien (graph/notice-share.ts), gleiche Bauart
        hourEtags ??= new Map([...Object.values(s.projectHours ?? {}), ...Object.values(s.noticeFiles ?? {})].flatMap((files) => Object.entries(files).map(([id, f]) => [id, f.etag] as const)));
        const hour = hourEtags.get(gid);
        if (hour !== undefined) return hour || undefined;
        const all = [...Object.values(s.graph?.docs ?? {}), ...s.projects.map((p) => p.graph).filter(Boolean), ...[...Object.values(s.eventLinks ?? {}), ...Object.values(s.mailLinks ?? {})].map((l) => (l.itemId ? { id: l.itemId, etag: l.etag } : undefined)).filter(Boolean), ...s.projects.map((p) => (p.graph?.extra?.teamItem ? { id: p.graph.extra.teamItem, etag: p.graph.extra.teamEtag } : undefined)).filter(Boolean)] as { id: string; etag?: string; extra?: Record<string, string> }[];
        const ref = all.find((r) => r!.id === gid);
        // nicht gespeicherte eigene Änderung (queue.ts `mark`) oder zuletzt mit fremden Änderungen zusammengeführt
        // geschrieben: Inhalt neu lesen, damit der gespeicherte Stand gilt
        return ref?.extra?.stale || ref?.extra?.merged ? undefined : ref?.etag;
      },
    },
  };
}

function timeCalendarContext(s: State, caps: Capabilities, from: string): PullContext["timeCalendar"] {
  if (!timeSyncOf(s, caps, from)) return undefined;
  const known = new Set<string>();
  for (const x of [...s.activities, ...s.work]) if (x.userId === s.me && x.graph?.id) known.add(x.graph.id);
  return { calendarId: s.graph?.docs?.timeCalendar?.id, known: (gid) => known.has(gid) };
}

/**
 * Nach dem vollständigen Neulesen: nur Konversationen, in denen eine Mail neu im Posteingang steht, die nach dem vorigen
 * Abgleich einging. Alles andere lag schon vorher so (bekannte Mail, bewusst im Posteingang gelassen) – kein Verschieben.
 */
function arrivedSince(s: State, conversations: ID[], before: State): ID[] {
  const known = new Set(before.mails.map((m) => m.id));
  const since = before.graph?.lastSync;
  const fresh = new Set(s.mails.filter((m) => !known.has(m.id) && m.direction === "in" && m.folderId === `${m.mailboxId}:inbox` && (!since || m.date > since)).map((m) => m.conversationId));
  return conversations.filter((c) => fresh.has(c));
}

/** Neue Mails einer zugeordneten Konversation in den Outlook-Projektordner, Anhänge ablegen */
function routeToProjects(d: State, conversations: Set<ID>) {
  for (const m of d.mails) {
    // geteilte Kopien (`share:<Projekt>`) haben keinen Outlook-Ordner (Rückmeldung 24.11.2026: „Postfach share:pf-… unbekannt“)
    if (!conversations.has(m.conversationId) || m.direction !== "in" || m.shared || m.aufAbruf || m.folderId !== `${m.mailboxId}:inbox`) continue;
    const projectId = d.conversations[m.conversationId]!;
    if (!d.projects.some((p) => p.id === projectId)) continue;
    m.folderId = ensureProjectFolder(d, m.mailboxId, projectId);
    archiveIncoming(d, m);
  }
}

export { ALL_WORK };
// Sicherungen je Konto (Desktop) – über den Abgleich-Chunk, nicht im Startpfad
export { deviceBackups } from "./device-backups";

/**
 * Transport, dessen Antworten (auch Fehler wie 502 vor der Wiederholung) ein Lebenszeichen sind: Schreibaufträge im
 * Abgleich und die Nachlese (#318, Windows-Abnahme 0.1.73: „sync ohne Fortschritt“, obwohl Aufträge erledigt wurden).
 * Eine Anfrage, die nie antwortet, meldet nichts – die Wache (platform/activity.ts) zeigt sie weiter als hängend.
 */
function lebendig(t: GraphTransport, lebt: () => void): GraphTransport {
  return {
    request: (req) => t.request(req).finally(lebt),
    ...(t.uploadChunk ? { uploadChunk: (url: string, bytes: Uint8Array, headers: Record<string, string>, opts?: { timeoutMs?: number; retries?: number }) => t.uploadChunk!(url, bytes, headers, opts).finally(lebt) } : {}),
    ...(t.uploadStatus ? { uploadStatus: t.uploadStatus.bind(t) } : {}),
    ...(t.maxWaitMs !== undefined ? { maxWaitMs: t.maxWaitMs } : {}),
  };
}
