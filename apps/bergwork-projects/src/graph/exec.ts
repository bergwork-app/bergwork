// Ausführen einer Operation gegen Microsoft Graph. Liest den aktuellen Zustand (lokale ID → Graph-ID),
// wartet auf noch nicht angelegte Behälter (`defer`), prüft nach Ausfällen ohne Antwort, ob eine Neuanlage
// schon angekommen ist (Idempotenz), und löst 412 (ETag veraltet) feldweise auf: Hat Microsoft 365 dasselbe Feld
// nicht geändert, wird mit frischem ETag wiederholt, sonst als Konflikt markiert.

import { appLog } from "../platform/applog";
import { dateiLog, dateiOrt, etagKurz, etagWechsel, kurz, schluessel } from "../platform/teamlog";
import { startTransfer, type TransferHandle } from "../platform/transfers";
import { APP_FOLDER_FALLBACK } from "./docs";
import type { PrefStore } from "../domain/account-prefs";
import type { AccountNotice, Attachment, TaskAttachment, EventLinkEntry, ProjectDone, Contact, ID, Project, State, EntwurfStand, MailMessage } from "../domain/types";
import { projectTitle } from "../domain/selectors";
import { sanitizeName } from "../domain/naming";
import { companyTeamId } from "../domain/einrichtung";
import "../i18n/einrichtung";
import "../i18n/vorlage-ordner";
import type { Capabilities } from "./capabilities";
import { CLASH, merge3, overlay } from "./doc-merge";
import { TEAM_FILE, doneOf, laterDone, teamToDoc } from "./docs";
import { HOURS_DIR, HOURS_FORMAT, HOURS_OFF_PAUSE_MS, HOURS_OFF_STATUSES, HOURS_OFF_TRIES, hoursEntries, hoursFile, hoursOffAt, hoursOffGivenUp, ownHourFiles, projectOfHoursRef } from "./hours-share";
import { NOTICE_DIR, NOTICE_FORMAT, clearFromDoc, mergeNoticeDoc, noticeFile, type NoticeEntry } from "./notice-share";
import { projectHoursShared } from "../domain/insights";
import { docLabel, fetchDoc, meldeUngueltig, meldeUnlesbar } from "./doc-file";
import { LINK_FILE, compactLinks, linkStorage, tombstoneSettled } from "../domain/event-links";
import type { GraphOp } from "./ops";
import { m365HealOp, type M365Heal } from "./m365-heal";
import { projectRootId } from "../domain/files";
import "../i18n/aufgaben-anhaenge";
import { setupPath, type GContact, type GTaskDetails } from "./pull";
import type { GraphRequest, GraphResponse, GraphTransport } from "./types";
import { EXPAND_PROPS, GraphError, getAll, PROP_LOCAL_ID, PROP_PROJECT, localId, propOf } from "./util";
import { kontaktFelder } from "./convert";
import type { Gelesen } from "./entwurf";
import type { Antwort, Zuordnung } from "./exec-entwurf";
import { VERSUCHE, anwenden, frischLesen, ifMatch, kennungsSchutz, klein, uebernehmen, unterschied } from "./unterschied";
import { pageCreateBody } from "./note-media";
import { t as tr } from "../i18n";
import { type AussenWirkung } from "../domain/aussen";
import "../i18n/aussen";
import { createsForOthers, retryAfter } from "./http";
import { currentAppVersion, docFileOf, newerDoc } from "../domain/doc-format";
import "../i18n/einrichtung";
import "../i18n/voraussetzungen";

export interface ExecContext {
  t: GraphTransport;
  /** Beim Entfernen einer Projektmail Original und Spiegel getrennt gegen ihren jeweiligen Index prüfen. */
  daten?: { driveId: string; roh: GraphTransport };
  /** Nur im laufenden Durchgang: vor dem Löschen die Details mehrerer Planner-Aufgaben zusammen lesen (#417) */
  plannerLoeschen?: { gruppe: GraphOp[]; details: Map<GraphOp, GTaskDetails | null | "fehlt"> };
  /** Einstellungen, die dem Konto folgen (domain/account-prefs.ts) */
  prefs?: PrefStore;
  /** Zustand zum Zeitpunkt der Ausführung */
  state: State;
  /** Zustand jetzt (nach einem Aufruf): was die Person inzwischen geändert hat, z. B. umbenannt (#370) */
  jetzt?: () => State;
  caps: Capabilities;
  /** Inhalt hochgeladener Dateien (IndexedDB-Schlüssel → Base64) */
  /** `laden`: liegt die Datei hier nur als Platzhalter, darf OneDrive sie dafür holen */
  blob?: (key: string, laden?: boolean) => Promise<string | null>;
  /**
   * Schalter „Mails mit Formatierung und Bildern senden“ auf diesem Gerät aus (features/mail/sendMode.ts): Versand wie
   * 0.1.41 – Klartext mit „> “-Zitat, keine eingebetteten Bilder, kein HTML aus createReply/createForward
   */
  plainMail?: () => boolean;
  /** Papierkorb leeren: Ordner fälliger Nachrichten desselben Postfachs zusammen lesen, nur für diesen Durchgang. */
  papierkorb?: { faellig: GraphOp[]; gelesen: Map<GraphOp, { zeit: number; ordner?: string; papierkorb?: string; wurzel?: string; fehlt: boolean }> };
  /** Der letzte Versuch endete ohne Antwort: vor einer Neuanlage nachsehen, ob sie schon existiert */
  unknown?: boolean;
  /**
   * Auftrag stammt nicht aus dieser Sitzung (#401): aus dem Speicher geladen, nach dem Start nachgereiht oder nach einem
   * Hinweis wieder eingereiht. Speicher und Merker können älter sein als das, was schon ausgeführt ist – bevor etwas nach
   * außen geht, bei Microsoft 365 nachsehen
   */
  wieder?: boolean;
  /** Uhr des Abgleichs (Tests: Fake-Uhr); fehlt = Date.now */
  now?: () => number;
  /** Auftrag lief beim Beenden der App (Neustart): ob er schon gesendet hat, ist unbekannt */
  neustart?: boolean;
  /**
   * Zwischenstand festhalten, bevor ein Aufruf mit Außenwirkung abgesetzt wird: Daten am Auftrag (Warteschlange) und
   * Änderung am Zustand (graph/queue.ts). `true` erst, wenn der Zustand damit auf der Platte steht (`merkerDauerhaft`);
   * sonst `false` – dann überlebt der Merker ein hartes Ende womöglich nicht
   */
  merke?: (p: { data?: Record<string, unknown>; apply?: (s: State) => void; /** nur am Auftrag merken, ohne auf die Platte zu warten (liefert `false`) */ nurAuftrag?: boolean }) => Promise<boolean>;
  /**
   * Dieser Speicher bringt den Zustand nachweislich auf die Platte (Desktop/Android, graph/sync.ts `persistDurably`):
   * Ein Merker, den `merke` mit `true` bestätigt hat, übersteht ein hartes Ende – fehlt er nach dem Neustart, wurde der
   * Aufruf danach nie abgesetzt. Ohne diese Zusage (Web) ist ein fehlender Merker nichts wert
   */
  merkerDauerhaft?: boolean;
  /**
   * Außenwirkung ohne Freigabe (domain/aussen.ts), z. B. ein alter Auftrag aus 0.1.22/0.1.23 in der Warteschlange:
   * Rückfrage stellen (graph/sync.ts); bei „Senden“ wird der Auftrag freigegeben neu eingereiht
   */
  frageAussen?: (op: GraphOp, w: AussenWirkung, bisher?: GraphOp, uebernehmen?: () => boolean) => void;
  /** Eine weitere Gästefrage hält das Feld offen. Den gelesenen Wert für die Rücknahme vormerken. */
  terminVorgemerkt?: (id: ID, feld: string, wert: unknown) => boolean;
  /** Ablagen, die der OneDrive-Client dieses Geräts synchronisiert (lokal zuerst); `null` = noch nicht zugeordnet */
  localSync?: () => Set<ID> | null;
}

/**
 * Gründe mit eigenem Hinweis (graph/auftrag-hinweis.ts): Mail von jemandem woanders hingelegt; mehrere Exemplare, eins
 * davon im Posteingang bzw. bisherigen Ordner wählbar (`mehrdeutig`) oder keins (`mehrdeutigOhneWahl`)
 */
export type AuftragGrund = "verschoben" | "mehrdeutig" | "mehrdeutigOhneWahl";

export type ExecResult =
  | { status: "done"; apply?: (draft: State) => void; log?: string; /** Konfliktmarke aus `apply` stehen lassen */ keepMark?: boolean; /** gleich danach einreihen (z. B. projekt.json nachziehen) */ follow?: GraphOp[]; /** erledigt, aber gescheitert (Mail mit Grund zurück in Entwürfe): Grund fürs Protokoll, nie „done“ (#319) */ gescheitert?: string }
  | { status: "defer"; reason: string; afterMs?: number }
  | { status: "retry"; error: string; unknown?: boolean; afterMs?: number; /** sichtbar machen (Hinweis), Auftrag bleibt */ apply?: (draft: State) => void; /** Projektordner dieses Projekts fehlt nach der Wartefrist (#353): Hinweis „Projektordner fehlt“ statt „wird weiter versucht“ */ ordnerFehlt?: ID }
  /** keine Verbindung (Netz/Anmeldedienst): pausieren ohne Versuchszähler – nie verwerfen */
  | { status: "offline"; error: string; unknown?: boolean }
  | { status: "conflict"; text: string; /** Eigene Eingabe vor dem nächsten Abruf zum Kopieren sichern */ apply?: (draft: State) => void; /** eigener Hinweis statt „gleichzeitig anders geändert“ */ hinweis?: { was: string; warum: string } }
  /**
   * In Microsoft 365 nicht mehr da (404), auch nach dem Neusuchen über die Bergwork-ID (#291, Prüfung zu #288): kein
   * Konflikt – „Neu laden“ und „Erneut versuchen“ ändern daran nichts. `text` sagt der Person, was passiert ist
   */
  | { status: "gone"; text: string }
  | { status: "failed"; text: string; /** erst nach ausdrücklichem „Erneut versuchen“ erneut senden */ nachfragen?: boolean; /** Zustand trotzdem anpassen (Hinweis an die Person) */ apply?: (draft: State) => void; /** eigener Hinweis statt Grund aus dem HTTP-Status (`text` ist dann für die Person) */ grund?: AuftragGrund; /** Link fürs „In Outlook öffnen“ des Hinweises */ webUrl?: string }
  | { status: "auth"; error: string }
  /**
   * Planner lehnt ab (403): meist fehlt die Mitgliedschaft im Firmenteam – warten, nie verwerfen (graph/queue.ts);
   * `noTeam`: die Einrichtung hat kein Firmenteam, ein Plan kann erst nach dessen Wahl entstehen
   */
  | { status: "member"; error: string; noTeam?: boolean }
  /**
   * Microsoft 365 verweigert den Zugriff (403, außer Planner → `member`): nicht verwerfen, sondern parken, bis die
   * Freigabe da ist (Rechte neu gelesen, spätestens alle 30 min ein Versuch); sichtbar mit „Änderung verwerfen“
   */
  | { status: "denied"; error: string };

export class Stop extends Error {
  constructor(readonly result: ExecResult) {
    super("stop");
  }
}

export const GRAPH_URL = "https://graph.microsoft.com/v1.0";

// ---------------------------------------------------------------- Einstieg

export async function executeOp(op: GraphOp, ctx: ExecContext): Promise<ExecResult> {
  const result = await ausfuehren(op, ctx);
  return result.status === "failed" ? await projektordnerGeloescht(op, ctx, result) : result;
}

/** Projekt, in dessen Ordner der Auftrag schrieb: Ordner-ID im Pfad (projekt.json, mails.json, .eml …) bzw. Datei der Projektablage */
function projektDesAuftrags(s: State, op: GraphOp, text: string): Project | undefined {
  const m = /\/items\/([^/:?\s]+)/.exec(text);
  const imPfad = m ? s.projects.find((p) => p.graph?.extra?.folderId === m[1]) : undefined;
  if (imPfad) return imPfad;
  const prefix = op.kind.split(".")[0];
  if (prefix === "project") return s.projects.find((p) => p.id === op.ref);
  if (prefix !== "file") return undefined;
  const f = s.files.find((x) => x.id === op.ref);
  const root = f ? s.fileRoots.find((r) => r.id === f.rootId) : undefined;
  return root?.kind === "project" && !root.linked ? s.projects.find((p) => p.id === root.projectId) : undefined;
}

/**
 * 404 beim Schreiben in einen Projektordner (#357): Ist der Ordner selbst in Microsoft 365 nicht mehr da (in SharePoint
 * gelöscht), wird der Auftrag nicht verworfen („nicht gespeichert – nicht mehr da“), sondern wartet wie bei „Projektordner
 * fehlt“ (#353) – bis jemand wiederherstellt, neu anlegt oder archiviert. Eine Leseanfrage auf den Ordner (seine ID)
 * entscheidet; ist er da, bleibt es beim 404 des Auftrags.
 */
async function projektordnerGeloescht(op: GraphOp, ctx: ExecContext, result: Extract<ExecResult, { status: "failed" }>): Promise<ExecResult> {
  if (!/:\s404\b/.test(result.text)) return result;
  const p = projektDesAuftrags(ctx.state, op, result.text);
  const folderId = p?.graph?.extra?.folderId;
  const driveId = p?.graph?.extra?.driveId;
  if (!p || p.archived || !folderId || !driveId) return result;
  const req: GraphRequest = { method: "GET", path: `/drives/${driveId}/items/${folderId}?$select=id` };
  let res: GraphResponse;
  try {
    res = await ctx.t.request(req);
  } catch (error) {
    return { status: "retry", error: String((error as Error)?.message ?? error) };
  }
  if (res.status >= 200 && res.status < 300) return result;
  // nicht zu klären (offline, gedrosselt, Anmeldung): später erneut, nichts verwerfen
  if (res.status !== 404) return classify(res, req).status === "failed" ? result : classify(res, req);
  const at = new Date(ctx.now?.() ?? Date.now()).toISOString();
  // i18n-ignore (Protokoll, nicht für Nutzer; ohne Namen und Pfade)
  appLog("warn", "ablage", `Projektordner ${kurz(p.id)} in Microsoft 365 gelöscht (404): ${op.kind} wartet, nicht verworfen`);
  return {
    status: "retry",
    error: tr("sync.projectFolderDeleted"),
    afterMs: PROJECT_FOLDER_RETRY_MS,
    ordnerFehlt: p.id,
    apply: (d) => {
      const y = d.projects.find((x) => x.id === p.id);
      if (!y || y.archived) return;
      y.vanishedAt ??= at;
      y.ordnerGeloeschtAt ??= at;
    },
  };
}

async function ausfuehren(op: GraphOp, ctx: ExecContext): Promise<ExecResult> {
  try {
    let handler: Handler;
    try {
      handler = await handlerFor(op.kind);
    } catch (error) {
      // Bereichsmodul nicht ladbar (z. B. Web-Fassung nach einem neuen Stand mit anderen Dateinamen): später erneut, nie verwerfen
      const why = String((error as Error)?.message ?? error);
      appLog("warn", "abgleich", `Bereich ${AREA_OF[op.kind]} für ${op.kind} nicht geladen: ${why}`); // i18n-ignore (Protokoll)
      return { status: "retry", error: why, afterMs: 30_000 };
    }
    return await handler(op, new Exec(ctx, op));
  } catch (error) {
    if (error instanceof Stop) return error.result;
    // Fehler aus den Lesehilfen (resolveStorage, getAll …): wie direkte Anfragen einordnen – Netz weg, 5xx oder
    // abgelaufene Anmeldung pausieren bzw. wiederholen, statt die Änderung als gescheitert zu verwerfen
    if (error instanceof GraphError) return classify({ status: error.status, headers: {}, body: { error: { code: error.code, message: error.message } } }, error.request ?? { method: "GET", path: "" });
    return { status: "failed", text: String((error as Error)?.message ?? error) };
  }
}

/** Hilfen für die Handler: Anfragen mit Fehlerklassen, Zustand lesen, IDs auflösen */
export class Exec {
  /** Für diesen Versuch schon unmittelbar vor dem POST gespeichert (auch ohne Teilnehmer bzw. Zuständige). */
  aufrufGemerkt = false;
  transactionId?: string;

  /** Eine neue Kennung je Anlage, auch wenn Strg+Z dieselbe lokale Termin-ID wiederbringt. */
  terminId(op: GraphOp): string {
    // Nach „Nicht sicher, ob gesendet“ hat der Nutzer ausdrücklich „Erneut versuchen“ gewählt: neue Kennung, sonst lehnte
    // Exchange einen inzwischen gelöschten ersten Termin dauerhaft als Doppel ab (#419)
    if (op.data?.nachgefragt) return crypto.randomUUID();
    return this.s.graph?.terminTransaktionen?.[op.key] ?? op.data?.transactionId ?? crypto.randomUUID();
  }

  /** `op`: der Auftrag aus der Warteschlange (auch für darin aufgerufene Handler, z. B. project.doc aus project.team) */
  constructor(
    readonly ctx: ExecContext,
    readonly op?: GraphOp,
  ) {}
  get s() {
    return this.ctx.state;
  }
  get t() {
    return this.ctx.t;
  }

  /** Anfrage; Fehler werden zu Stop(retry/auth/failed …); `allow` = Statuscodes, die der Handler selbst behandelt */
  async call<T = any>(req: GraphRequest, allow: number[] = []): Promise<GraphResponse<T>> {
    const termin = req.method === "POST" && req.path.endsWith("/events");
    if (this.op && req.method === "POST" && !this.aufrufGemerkt && (termin || req.path === "/planner/tasks")) {
      // Zeitbuchungen suchen bei unklarem Ausgang vorher wie normale Termine nach der lokalen ID.
      // Auch ohne Empfänger darf eine leere Suche nicht zur zweiten Anlage führen.
      // Hier nur Anlagen ohne Empfänger (Zeitbuchungen, Planner ohne Zuständige): ohne Wartefrist, nur Merker und
      // transactionId. Termine und Aufgaben mit Empfängern haben schon im Handler gesucht und gemerkt.
      await merkeAufruf(this, this.op, termin ? { transactionId: this.terminId(this.op) } : undefined);
    }
    if (termin && this.transactionId) req = { ...req, body: { ...req.body as object, transactionId: this.transactionId } };
    const res = await this.t.request<T>(req);
    if ((res.status >= 200 && res.status < 300) || allow.includes(res.status)) return res;
    // Gleicher Weg wie bei verlorener Antwort: der nächste Lauf sucht nach der lokalen ID.
    if (termin && doppelteTransaktion(res.body)) throw new Stop({ status: "retry", error: tr("sync.sendChecking"), unknown: true });
    throw new Stop(classify(res, req));
  }

  defer(reason: string): never {
    throw new Stop({ status: "defer", reason });
  }

  mailbox(mailboxId: ID): { base: string; address: string } {
    const box = this.s.mailboxes.find((m) => m.id === mailboxId);
    if (!box) throw new Stop({ status: "failed", text: tr("sync.mailboxUnknown", { mailboxId }) });
    const own = box.kind === "personal" && (box.ownerId === this.s.me || !box.ownerId);
    return { base: own ? "/me" : `/users/${encodeURIComponent(box.address)}`, address: box.address };
  }

  /** Graph-ID (oder Standardname) eines Outlook-Ordners */
  folder(folderId: ID): string {
    const f = this.s.mailFolders.find((x) => x.id === folderId);
    if (f?.graph) return f.graph.id;
    const kind = f?.kind ?? folderId.split(":").pop();
    const wellKnown: Record<string, string> = { inbox: "inbox", sent: "sentitems", drafts: "drafts", archive: "archive", trash: "deleteditems" };
    if (kind && wellKnown[kind]) return wellKnown[kind]!;
    if (!f) throw new Stop({ status: "failed", text: tr("sync.folderNoLongerExists", { folderId }) });
    return this.defer(tr("sync.folderIsStillBeingCreated", { name: f.name }));
  }

  person(id: ID) {
    return this.s.people.find((p) => p.id === id);
  }

  teamId(): string | undefined {
    // Team der Einrichtung vor dem, das dieses Gerät gefunden hat; „Ohne Team“ gilt (domain/einrichtung.ts companyTeamId)
    return companyTeamId(this.s);
  }
}

/** Graph liefert den genaueren Fehlercode ggf. erst in innerError. Der Meldungstext ist nicht stabil. */
function doppelteTransaktion(body: unknown): boolean {
  type Fehler = { code?: string; innerError?: Fehler; innererror?: Fehler };
  let e = (body as { error?: Fehler } | null)?.error;
  while (e) {
    if (e.code === "ErrorDuplicateTransactionId") return true;
    e = e.innerError ?? e.innererror;
  }
  return false;
}

export function classify(res: GraphResponse, req: GraphRequest): ExecResult {
  const msg = (res.body as { error?: { code?: string; message?: string } } | null)?.error;
  const text = `${req.method} ${req.path.split("?")[0]}: ${res.status} ${msg?.code ?? ""} ${msg?.message ?? ""}`.trim();
  // ohne Antwort: eine Änderung kann angekommen sein – außer die Anfrage ging nie raus (kein Token)
  if (res.status === 0) return { status: "offline", error: text, unknown: req.method !== "GET" && !res.notSent };
  if (res.status === 401) return { status: "auth", error: text };
  // Planner: 403 heißt fast immer „nicht im Team“. Florian nimmt Martin auf → der nächste Abgleich holt nach; verworfen
  // wäre die Aufgabe weg (Rückmeldung 23.11.2026, Fund 4)
  if (res.status === 403 && /^\/?(planner\/|groups\/[^/]+\/planner\b)/.test(req.path)) return { status: "member", error: text };
  if (res.status === 403) return { status: "denied", error: tr("sync.noPermission", { text }) };
  if (res.status === 409 || res.status === 412) return { status: "conflict", text };
  // Datei gerade in Word/Excel geöffnet (gesperrt): später noch einmal, nichts verwerfen
  if (res.status === 423) return { status: "retry", error: `${tr("sync.fileLocked")} (${text})`, afterMs: 60_000 };
  // 500/502/504 bei Änderungen: vielleicht schon ausgeführt → vor dem nächsten Versuch nachsehen. Erzeugen mit Wirkung
  // bei Dritten (#261, http.ts `createsForOthers`): auch 503 und 429 ohne Retry-After sind unklar – der Transport hat
  // sie nicht wiederholt, die Schicht davor kann nach der Ausführung geantwortet haben
  if (res.status === 429 || res.status >= 500) {
    const forOthers = createsForOthers(req);
    const afterMs = retryAfter(res.headers["retry-after"]);
    // nie gesendet (Dienst gedrosselt, #332): sicher nicht ausgeführt
    const sure = !!res.notSent || (res.status === 429 ? !forOthers || afterMs !== undefined : res.status === 503 && !forOthers);
    return { status: "retry", error: text, unknown: req.method !== "GET" && !sure, afterMs: afterMs || undefined };
  }
  return { status: "failed", text };
}

export const done = (apply?: (draft: State) => void, log?: string, follow?: GraphOp[]): ExecResult => ({ status: "done", apply, log, ...(follow?.length ? { follow } : {}) });

/**
 * IDs, die vor dem Anlegen schon da waren (#269, ohne Geräteuhr): nach einem unklaren Ausgang gilt nur eine neue ID als
 * eigener erster Versuch. Fehlt die Liste, ist das Anlegen nie abgesetzt worden (`merke` steht vor dem Aufruf)
 */
export const knownBefore = (op: GraphOp): string[] | undefined => (Array.isArray(op.data?.knownIds) ? (op.data!.knownIds as string[]) : undefined);
export async function rememberKnown(x: Exec, ids: string[]) {
  await x.ctx.merke?.({ data: { knownIds: ids } });
}

/**
 * OneNote listet eine neue Seite verzögert (#268): nach einem unklaren Ausgang (Aufwachen, 5xx, App beendet) und
 * erfolgloser Suche einmal so lange warten und erneut suchen, erst dann anlegen. Gezählt über den Auftrag, nicht über
 * die Uhr (#269)
 */
export const PAGE_LIST_DELAY_MS = 90_000;
export const gone = (): ExecResult => ({ status: "done" });

/** In Microsoft 365 nicht mehr da (404 nach dem Neusuchen): eigener Hinweis „… gibt es nicht mehr“, kein Konflikt */
export const weg = (text: string): ExecResult => ({ status: "gone", text });

export function find<T extends { id: ID }>(list: T[], id: ID, what: string): T {
  const x = list.find((i) => i.id === id);
  if (!x) throw new Stop({ status: "done" });
  return x;
  void what;
}

/** Wert eines Eintrags im Entwurf setzen (Rückschreiben nach erfolgreicher Übertragung) */
export function patchItem<T extends { id: ID }>(list: T[], id: ID, fn: (x: T) => void) {
  const x = list.find((i) => i.id === id);
  if (x) fn(x);
}

export const clearConflict = <T extends { graph?: { conflict?: unknown } }>(x: T) => {
  if (x.graph) delete x.graph.conflict;
};

export const extProps = (localId: ID, project?: string) => [
  { id: PROP_LOCAL_ID, value: localId },
  ...(project !== undefined ? [{ id: PROP_PROJECT, value: project }] : []),
];

/** Protokoll: nach verlorener Antwort wiedergefunden und verknüpft statt neu angelegt (nur Art und Kurz-IDs) */
export const relinked = (art: string, localId: ID, graphId: string) =>
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "abgleich", `${art} #${kurz(localId)} nach verlorener Antwort wiedergefunden (${kurz(graphId)}), verknüpft statt neu angelegt`);

/** Vor einer Neuanlage nachsehen, ob es sie schon gibt: Ausgang unklar oder Auftrag aus einem älteren Stand (#401) */
export const erstNachsehen = (x: Exec): boolean => !!x.ctx.unknown || !!x.ctx.wieder;

/** Nachgereihtes, das älter ist, stammt wohl aus einer Sicherung: nicht ohne Nachfrage hinausschicken (#401) */
export const ALTER_STAND_MS = 7 * 86_400_000;

/** So lange nach einem abgesetzten Aufruf gilt „nicht gefunden“ nicht als Beweis (Listen bei Microsoft hinken nach; ungemessen) */
export const NACHSEHEN_MS = 2 * 60_000;
const NACHSEHEN_TAKT_MS = 30_000;

/**
 * Unmittelbar vor einem Aufruf, der andere erreicht und den Microsoft 365 nicht selbst als Wiederholung erkennt: Merker in
 * den Zustand und warten, bis er auf der Platte ist (#401; Mail: eigener Merker `sendAbgesetzt`). Lässt er sich nicht
 * schreiben, geht der Aufruf nicht hinaus. Der Aufrufer liest unmittelbar vorher etwas (Liste, Suche): ohne Netz scheitert
 * schon das, und es bleibt kein Merker – sonst fragte die App später nach etwas, das nie abging. `data`: gleich mit am Auftrag
 */
export async function merkeAufruf(x: Exec, op: GraphOp, data?: Record<string, unknown>): Promise<void> {
  x.aufrufGemerkt = true;
  if (typeof data?.transactionId === "string") x.transactionId = data.transactionId;
  if (!x.ctx.merke) return;
  const am = new Date(x.ctx.now?.() ?? Date.now()).toISOString();
  const fest = await x.ctx.merke({
    data: { ...data, nachgefragt: undefined },
    apply: (s) => {
      s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, aufrufe: { ...s.graph?.aufrufe, [op.key]: am } };
      if (typeof data?.transactionId === "string")
        s.graph.terminTransaktionen = { ...s.graph.terminTransaktionen, [op.key]: data.transactionId };
    },
  });
  if (x.ctx.merkerDauerhaft && !fest) throw new Stop({ status: "retry", error: tr("sync.sendNotSaved") });
}

/** Merker weg: in derselben Änderung wie das Ergebnis bzw. wenn der Aufruf nachweislich nicht ausgeführt wurde */
export function aufrufErledigt(s: State, key: string) {
  if (!s.graph?.aufrufe?.[key]) return;
  const { [key]: _weg, ...rest } = s.graph.aufrufe;
  void _weg;
  s.graph = { ...s.graph, aufrufe: Object.keys(rest).length ? rest : undefined };
  if (s.graph.terminTransaktionen?.[key]) {
    const { [key]: _id, ...offen } = s.graph.terminTransaktionen;
    s.graph.terminTransaktionen = Object.keys(offen).length ? offen : undefined;
  }
}

/**
 * Beim Nachsehen nichts gefunden. Ohne Merker ging der Aufruf nie ab (z. B. gestern offline angelegt): `null` = normal
 * ausführen. Mit Merker ist „nicht gefunden“ auch in derselben Sitzung kein Beweis: bis `NACHSEHEN_MS` weiter suchen, dann
 * `frage` – sichtbar nachfragen statt ausführen. Bestätigt der Nutzer („Erneut versuchen“), läuft der Auftrag
 */
export async function nichtGefunden(x: Exec, op: GraphOp, frage: () => ExecResult, dritte: boolean): Promise<ExecResult | null> {
  const am = x.s.graph?.aufrufe?.[op.key];
  // Die Frist gilt nur, wenn Microsoft Dritten eine Mail schickt (Termin mit Gästen, Planner-Zuweisung an andere).
  // Alles andere wie vor #417: einmal nachsehen, dann anlegen. Ein Doppel ist dort harmlos (Rückmeldung 26.12.).
  if (!am || !dritte || !erstNachsehen(x) || op.data?.nachgefragt) return null;
  const alter = (x.ctx.now?.() ?? Date.now()) - Date.parse(am);
  if (alter < NACHSEHEN_MS) return { status: "retry", error: tr("sync.sendChecking"), unknown: true, afterMs: Math.max(1_000, Math.min(NACHSEHEN_TAKT_MS, NACHSEHEN_MS - alter)) };
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "abgleich", `${op.kind} #${kurz(op.ref)}: Aufruf abgesetzt, bei Microsoft 365 nicht gefunden – nicht wiederholt, nachgefragt`);
  const hinweis = frage();
  return hinweis.status === "failed" ? { ...hinweis, nachfragen: true } : hinweis;
}

/** Ein Auftrag war schon ausgeführt und ging deshalb nicht noch einmal hinaus (#401): nur Art, Kurz-Kennung und woran erkannt */
export const zweiterLauf = (op: GraphOp, woran: string) =>
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "abgleich", `zweiter Lauf verhindert: ${op.kind} #${kurz(op.ref)} – ${woran}`);

/** Nach Eintrag mit Bergwork-ID suchen (Neuanlage nach Ausfall ohne Antwort) */
export async function findByLocalId(x: Exec, collection: string, localId: ID, select = "id,changeKey,webLink"): Promise<{ id: string; changeKey?: string; webLink?: string } | null> {
  const filter = `singleValueExtendedProperties/Any(ep: ep/id eq '${PROP_LOCAL_ID}' and ep/value eq '${localId}')`;
  const res = await x.call<{ value: { id: string; changeKey?: string; webLink?: string }[] }>({ method: "GET", path: `${collection}?$filter=${encodeURIComponent(filter)}&$select=${select}` });
  return res.body.value[0] ?? null;
}

// ---------------------------------------------------------------- Dateien

/** „Plan.pdf“ → „Plan (2).pdf“ */
export function numberedName(name: string, n: number): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

export type DraftRef = { id: string; changeKey?: string; webLink?: string; created: boolean; html?: string; internetMessageId?: string; /** gewünschte Message-ID nicht übernommen */ messageIdUebernommen?: false; /** Antwort von Exchange auf das Schreiben */ antwort?: Antwort; /** neue Mail: noch ohne Anhänge */ leer?: true; /** eben neu angelegt */ frisch?: boolean; /** Mail samt übernommenen fremden Änderungen, wie geschrieben */ mail?: MailMessage; /** eigener Text nicht geschrieben: der Stand dazu gilt weiter */ stand?: EntwurfStand; /** fremde Änderungen für den Zustand */ fremd?: { stand: EntwurfStand; f: Gelesen; eigene: ReadonlyMap<ID, string> }; vorher?: { f: Gelesen; zu: Zuordnung; stand?: EntwurfStand } };
/** Stückgröße der Upload-Sitzung: Vielfaches von 320 KiB, unter 4 MB je Anfrage – zugleich die Obergrenze je Stück */
const UPLOAD_CHUNK = 10 * 320 * 1024;
/** Wiederholungen eines Uploads (#309): je Stück und insgesamt; danach endgültig (bzw. der Aufrufer zählt selbst) */
export const UPLOAD_RETRIES = { perChunk: 3, total: 8 };
/** Wartezeit vor einer Wiederholung: Retry-After (höchstens 60 s), sonst 1, 2, 4 s; Tests setzen `scale` auf 0 */
export const uploadWait = { scale: 1 };
/** Ein Stück höchstens so lange, alle Wiederholungen eingeschlossen (Wache 19:14: sonst bis ~52 min je Stück) */
export const CHUNK_DEADLINE_MS = 180_000;
/** Kleinste Stückgröße (Graph verlangt ein Vielfaches von 320 KiB): bis hierhin halbiert eine langsame Leitung */
const UPLOAD_UNIT = 320 * 1024;
/** Frist des ganzen Uploads nach Größe: 600 s plus 1 s je 2 kB – eine Baustellenleitung mit ~2 kB/s kommt noch durch */
export const uploadDeadline = (bytes: number) => 600_000 + Math.ceil(bytes / 2048) * 1000;

/** Erstes noch erwartetes Byte – nur aus einer Antwort 200 mit `nextExpectedRanges` („3276800-“); sonst kein Stand */
function nextExpected(res: GraphResponse | undefined): number | null {
  if (res?.status !== 200) return null;
  const first = (res.body as { nextExpectedRanges?: string[] } | null)?.nextExpectedRanges?.[0];
  const n = first ? Number(first.split("-")[0]) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** Zeichenarten eines Dateinamens fürs Protokoll (ohne den Namen selbst): Leerzeichen, Umlaute, Sonderzeichen, Punkte … */
// i18n-ignore-start (Protokoll, nicht für Nutzer)
export function nameZeichen(name: string): string {
  const out: string[] = [];
  if (/\s/.test(name)) out.push("Leerzeichen");
  if (/[^\x00-\x7F]/.test(name)) out.push("Nicht-ASCII");
  if (/["*:<>?/\\|#%&~{}]/.test(name)) out.push("Sonderzeichen");
  if (/^\s|\s$|\.$/.test(name)) out.push("Rand");
  if ((name.match(/\./g) ?? []).length > 1) out.push("mehrere Punkte");
  return out.join(", ") || "nur Buchstaben/Ziffern/-_";
}
// i18n-ignore-end

/**
 * Grenze des einfachen Uploads (`PUT …:/{Name}:/content`): „This method only supports files up to 250 MB in size.“
 * https://learn.microsoft.com/en-us/graph/api/driveitem-put-content?view=graph-rest-1.0 (Stand der Seite 11.08.2026,
 * früher 4 MB). Als Dezimal-MB gerechnet, also eher darunter (#378).
 */
export const DRIVE_PUT_MAX = 250 * 1000 * 1000;
/** Zeitlimit eines einfachen PUT nach Größe: 120 s plus 1 s je 16 kB (langsame Leitung, z. B. Hotspot – Wache 10:13) */
export const drivePutTimeout = (bytes: number) => 120_000 + Math.ceil(bytes / 16_384) * 1000;
/**
 * Laufwerke, in denen Microsoft Upload-Sitzungen in dieser App-Sitzung abgelehnt hat (#378): dort gleich der einfache
 * PUT bis `DRIVE_PUT_MAX`, statt bei jeder Datei zwei 400 abzuwarten. Nur im Speicher – nach einem Neustart neu probiert.
 */
const sessionRefused = new Set<string>();
/** Nur für Tests: wie nach einem App-Neustart */
export const forgetRefusedSessions = () => sessionRefused.clear();
const driveOf = (at: string) => /^\/drives\/([^/]+)\//.exec(at)?.[1] ?? at;

/** Ausgang von `driveUploadSession`: Sitzung (mit Weg fürs Protokoll), Name belegt oder einfacher PUT */
export type DriveSession = { status: "session"; uploadUrl: string; weg: string } | { status: 409 } | { status: "put"; weg: string };

// i18n-ignore-start (Protokoll, nicht für Nutzer)
/**
 * Graph-Fehler fürs Protokoll (#378): Code, Text, innerError (Code, Text, request-id), gekürzt – ohne Namen. Steht der
 * Name oder ein Pfadteil im Text, wird er ersetzt; dazu Text in Anführungszeichen.
 */
function graphFehler(res: GraphResponse, name: string, at: string): string {
  type Inner = { code?: string; message?: string; "request-id"?: string; innerError?: Inner };
  const e = (res.body as { error?: Inner } | null)?.error;
  const parts = new Set([name, ...at.split(":/").slice(1).join("/").split("/")].flatMap((p) => [p, safeDecode(p)]).filter((p) => p.length >= 3));
  const clean = (t: string | undefined, max: number) => {
    if (!t) return "–";
    let out = t;
    for (const p of parts) out = out.split(p).join("‹Name›");
    out = out.replace(/'[^']*'|"[^"]*"|„[^“]*“/g, "‹…›").replace(/\s+/g, " ").trim();
    return out.length > max ? `${out.slice(0, max)}…` : out;
  };
  const inner = e?.innerError;
  const tief = inner?.innerError ? `, darunter ${clean(inner.innerError.code, 40)}: ${clean(inner.innerError.message, 120)}` : "";
  return `code ${clean(e?.code, 40)}, Text „${clean(e?.message, 160)}“, innerError ${clean(inner?.code, 40)}: ${clean(inner?.message, 160)}${tief}, request-id ${inner?.["request-id"]?.slice(0, 40) ?? res.headers?.["request-id"]?.slice(0, 40) ?? "–"}`;
}
// i18n-ignore-end
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Upload-Sitzung im Laufwerk anlegen (`…/items/{Ordner}:/{Name}:/createUploadSession`), ohne Vorhandenes zu überschreiben.
 * `fileSize` ist laut Microsoft nur für OneDrive Personal (Kontingentprüfung vorab). Rückmeldung 17.–21.12.2026 (#372): ein
 * ZIP-Anhang im Kanal scheiterte bei jedem Versuch mit 400 invalidRequest, Name und Größe unauffällig – lehnt Microsoft
 * die Anfrage so ab, einmal ohne die Angabe; Protokoll mit Größe, Namenslänge und Zeichenarten (kein Name).
 * #378: Rückmeldung 21.12. – jede Upload-Sitzung im Laufwerk 400, der einfache PUT in denselben Ordner ging. Scheitert auch der
 * Versuch ohne `fileSize` mit 400, lädt der Aufrufer bis `DRIVE_PUT_MAX` per PUT (`status: "put"`); das Laufwerk ist bis
 * zum Neustart gemerkt. Größere Dateien: der Fehler wie bisher.
 */
export async function driveUploadSession(x: Exec, at: string, name: string, size: number, wo: "chat" | "dateien" | "aufgaben"): Promise<DriveSession> {
  const drive = driveOf(at);
  const fits = size <= DRIVE_PUT_MAX;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (fits && sessionRefused.has(drive)) return { status: "put", weg: "PUT (Upload-Sitzungen im Laufwerk abgelehnt, gemerkt)" };
  const session = (item: Record<string, unknown>, allow: number[]) => x.call<{ uploadUrl: string }>({ method: "POST", path: `${at}/createUploadSession`, body: { item } }, allow);
  // außenwirkung: niemand – Upload-Sitzung für eine neue Datei (fail bei belegtem Namen)
  const first = await session({ "@microsoft.graph.conflictBehavior": "fail", fileSize: size }, [409, 400]);
  if (first.status === 409) return { status: 409 };
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (first.status !== 400) return { status: "session", uploadUrl: first.body.uploadUrl, weg: "Upload-Sitzung" };
  const code = (first.body as { error?: { code?: string } } | undefined)?.error?.code ?? "–";
  // nur Länge, Zeichenarten und Endung, nie der Name (#330)
  // i18n-ignore (Protokoll, nicht für Nutzer)
  const art = `${name.length} Zeichen (${nameZeichen(name)}), Endung ${name.includes(".") ? name.split(".").pop()!.toLowerCase().slice(0, 8) : "–"}`;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "upload", `${wo}: createUploadSession 400 ${code} – ${Math.round(size / 1024)} kB, Name ${art}; nochmal ohne fileSize`);
  const tiefe = Math.max(0, at.split(":/").slice(1).join("/").replace(/:$/, "").split("/").length - 1);
  // i18n-ignore (Protokoll, nicht für Nutzer) – protokoll-namen-ok: Name nur zum Ersetzen im Graph-Text (graphFehler)
  appLog("warn", "upload", `${wo}: createUploadSession 400 mit fileSize – ${graphFehler(first, name, at)}; Pfadtiefe ${tiefe}`);
  // außenwirkung: niemand – derselbe Versuch ohne die Größenangabe
  const second = await session({ "@microsoft.graph.conflictBehavior": "fail" }, fits ? [409, 400] : [409]);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "upload", `${wo}: createUploadSession ohne fileSize → ${second.status}`);
  if (second.status === 409) return { status: 409 };
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (second.status !== 400) return { status: "session", uploadUrl: second.body.uploadUrl, weg: "Upload-Sitzung ohne fileSize" };
  sessionRefused.add(drive);
  // i18n-ignore (Protokoll, nicht für Nutzer) – protokoll-namen-ok: Name nur zum Ersetzen im Graph-Text (graphFehler)
  appLog("warn", "upload", `${wo}: createUploadSession 400 auch ohne fileSize – ${graphFehler(second, name, at)}; Laufwerk ${kurz(drive)}: bis zum Neustart einfacher PUT bis ${DRIVE_PUT_MAX / 1_000_000} MB`);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  return { status: "put", weg: "PUT (Upload-Sitzung abgelehnt)" };
}

/** Am Ende eines Uploads im Laufwerk: welcher Weg funktioniert hat (#378) – Weg, Größe, nie der Name */
export function uploadWeg(wo: "chat" | "dateien" | "aufgaben", weg: string, size: number) {
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "upload", `${wo}: hochgeladen per ${weg} – ${Math.round(size / 1024)} kB`);
}

/**
 * Stücke einer Upload-Sitzung (Outlook-Anhang oder Datei in OneDrive/SharePoint) mit Content-Range an die vorab
 * berechtigte uploadUrl (ohne Token); Fortschritt in der Übertragungsliste. Liefert die Antwort auf das letzte Stück.
 * #309: Nur hier wird wiederholt (der Transport nicht): Drosselung (429/503, Retry-After) und fehlende Antworten,
 * begrenzt je Stück und insgesamt, ein Stück höchstens `CHUNK_DEADLINE_MS`, der ganze Upload nach Größe. Vor dem
 * Wiederholen der Stand der Sitzung – nur 200 mit `nextExpectedRanges` gilt (für Outlook nicht belegt); dann weiter beim
 * ersten fehlenden Byte, nichts doppelt. Ohne Stand wie vor #309: „Bereich passt nicht“ (416) bzw. Sitzung weg (404) →
 * neuer Versuch mit `unknown` (der Aufrufer sieht nach). Grenzen erreicht bzw. uploadUrl unerreichbar bei sonst
 * erreichbarem Graph: endgültig mit klarer Meldung (`countOutside`: der Aufrufer zählt die Versuche selbst, #308).
 */
export async function sendChunks(x: Exec, uploadUrl: string, data: Uint8Array, name: string, area: "mail" | "chat" | "aufgaben", opts: { transfer?: TransferHandle; chunk?: number; countOutside?: boolean } = {}): Promise<GraphResponse | undefined> {
  const started = Date.now();
  const allUntil = started + uploadDeadline(data.length);
  let last: GraphResponse | undefined;
  // eigene Übertragung des Aufrufers (Fortschritt an der Datei, #308) bzw. eine neue
  const transfer = opts.transfer ?? startTransfer({ name, kind: "upload", total: data.length });
  let step = Math.min(opts.chunk ?? UPLOAD_CHUNK, UPLOAD_CHUNK);
  let sent = 0;
  let retries = 0;
  let here = 0;
  let start = 0;
  let chunkUntil = Math.min(allUntil, started + CHUNK_DEADLINE_MS);
  // Protokoll ohne Namen und Pfad: Stücke, Wiederholungen, Dauer
  const summary = (how: string) => appLog(how ? "warn" : "info", "upload", `${sent + Math.ceil((data.length - start) / step)} Stücke, Wiederholungen ${retries}, ${Date.now() - started} ms${how}`); // i18n-ignore (Protokoll)
  const stop = (res: GraphResponse, result: ExecResult): never => {
    const text = `PUT uploadUrl: ${res.status} ${(res.body as { error?: { code?: string } } | null)?.error?.code ?? ""}`.trim(); // i18n-ignore (Protokoll)
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", area, `Upload-Sitzung abgebrochen bei ${Math.round(start / 1024)} von ${Math.round(data.length / 1024)} kB: ${text}`);
    summary(", abgebrochen");
    transfer.fail("text" in result ? result.text : text);
    throw new Stop("error" in result ? { ...result, error: text } : result);
  };
  /** Graph antwortet sonst? (uploadUrl unerreichbar ≠ Gerät offline) */
  const graphUp = () => x.t.request({ method: "GET", path: "/me?$select=id" }).then((r) => r.status > 0 && r.status < 500, () => false);
  const gaveUp = async (res: GraphResponse): Promise<never> => {
    if (res.status === 0 && !(await graphUp())) return stop(res, { status: "offline", error: "", unknown: true });
    // der Aufrufer zählt (#308): ohne Antwort wie bisher „offline“, er unterscheidet selbst, ob Graph erreichbar ist
    if (opts.countOutside) return stop(res, { status: res.status === 0 ? "offline" : "retry", error: "", unknown: true });
    return stop(res, { status: "failed", text: tr("sync.uploadNotThrough", { name }) });
  };
  /** höchstens `ms`, dann „keine Antwort“ (der PUT selbst läuft ins Leere, sein Zeitlimit beendet ihn) */
  const within = <T,>(p: Promise<T>, ms: number, none: T) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([p, new Promise<T>((r) => (timer = setTimeout(() => r(none), Math.max(0, ms))))]).finally(() => clearTimeout(timer));
  };
  const noAnswer: GraphResponse = { status: 0, headers: {}, body: { error: { code: "timeout" } } };
  /** Stand der Sitzung (nur 200 mit `nextExpectedRanges`): weiter beim ersten fehlenden Byte; false = kein Stand */
  const resume = async (): Promise<boolean> => {
    const state = x.t.uploadStatus ? await within(x.t.uploadStatus(uploadUrl), Math.max(1, Math.min(30_000, allUntil - Date.now())), noAnswer) : undefined;
    const next = nextExpected(state);
    if (next === null || next < start || next > data.length) return false;
    if (next > start) transfer.progress(next, data.length);
    start = next;
    return true;
  };
  while (start < data.length) {
    // Stück riss die Frist: langsame Leitung – mit halber Stückgröße erneut (bis 320 KiB); erst dann endgültig
    if (chunkUntil - Date.now() <= 0) {
      const size = Math.min(step, data.length - start);
      if (allUntil - Date.now() <= 0 || size <= UPLOAD_UNIT) return gaveUp(noAnswer);
      step = Math.max(UPLOAD_UNIT, Math.floor(size / 2 / UPLOAD_UNIT) * UPLOAD_UNIT);
      appLog("warn", "upload", `Stück zu langsam: weiter mit ${Math.round(step / 1024)} kB`); // i18n-ignore (Protokoll)
      here = 0;
      chunkUntil = Math.min(allUntil, Date.now() + CHUNK_DEADLINE_MS);
      await resume();
      continue;
    }
    const end = Math.min(start + step, data.length);
    const left = chunkUntil - Date.now();
    // außenwirkung: niemand – Stück einer Upload-Sitzung, die der Aufrufer für den Nutzer angelegt hat
    const put = x.t.uploadChunk!(uploadUrl, data.subarray(start, end), { "content-range": `bytes ${start}-${end - 1}/${data.length}` }, { timeoutMs: left, retries: 0 });
    const res = await within(put, left, noAnswer);
    if (res.status >= 200 && res.status < 300) {
      last = res;
      transfer.progress(end, data.length);
      start = end;
      sent += 1;
      here = 0;
      chunkUntil = Math.min(allUntil, Date.now() + CHUNK_DEADLINE_MS);
      continue;
    }
    // Frist erreicht (keine Antwort bis zur Grenze): oben halbieren bzw. aufgeben
    if (chunkUntil - Date.now() <= 0) continue;
    const code = (res.body as { error?: { code?: string } } | null)?.error?.code;
    // 404 = Sitzung abgelaufen bzw. mit dem letzten Stück abgeschlossen: neuer Versuch, vorher nachsehen
    if (res.status === 404) return stop(res, { status: "retry", error: "", unknown: true });
    const mismatch = res.status === 416 || (res.status === 400 && code === "InvalidRange");
    if (!mismatch && res.status !== 0 && res.status !== 429 && res.status < 500) return stop(res, { status: "failed", text: `PUT uploadUrl: ${res.status} ${code ?? ""}`.trim() });
    if (here >= UPLOAD_RETRIES.perChunk || retries >= UPLOAD_RETRIES.total) return mismatch ? stop(res, { status: "retry", error: "", unknown: true }) : gaveUp(res);
    here += 1;
    retries += 1;
    if (!mismatch) {
      const after = Number(res.headers["retry-after"]);
      const pause = uploadWait.scale * (Number.isFinite(after) && after >= 0 ? Math.min(after, 60) * 1000 : 1000 * 2 ** (here - 1));
      if (pause >= chunkUntil - Date.now()) return gaveUp(res);
      await new Promise((r) => setTimeout(r, pause));
    }
    // Stand der Sitzung: weiter beim ersten fehlenden Byte (kam das Stück an, nur die Antwort nicht, nichts doppelt)
    if (await resume()) continue;
    // kein Stand und der Bereich passt nicht: wie vor #309 – neue Sitzung im nächsten Versuch, vorher nachsehen
    if (mismatch) return stop(res, { status: "retry", error: "", unknown: true });
  }
  transfer.done();
  summary("");
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", area, `Datei hochgeladen: ${Math.round(data.length / 1024)} kB in ${sent} Stücken, ${Date.now() - started} ms`);
  return last;
}

// ---------------------------------------------------------------- Kalender

/**
 * Letzte Prüfung vor einem Kalender-Aufruf mit Außenwirkung (domain/aussen.ts): ohne ausdrückliche Freigabe des Nutzers
 * geht nichts raus. `jetzt` = aus dem aktuellen Stand berechnet; `alle` = jeder Empfänger muss in der Freigabe stehen.
 */
export function aussenOffen(x: Exec, op: GraphOp, jetzt: AussenWirkung | null, alle = false): ExecResult | null {
  const frei = op.data?.aussen as AussenWirkung | undefined;
  // Empfänger: aus dem aktuellen Stand nachgerechnet (nie nur dem Auftrag geglaubt), dazu die im Auftrag genannten
  const an = [...(jetzt?.an ?? [])];
  for (const y of frei?.an ?? []) if (!an.some((z) => z.email.toLowerCase() === y.email.toLowerCase() && z.art === y.art)) an.push(y);
  if (!an.length) return null;
  const covered = (a: { email: string }) => !!frei?.an.some((y) => y.email.toLowerCase() === a.email.toLowerCase());
  if (frei?.ok && (!alle || an.every(covered))) return null;
  // erfragt werden nur die nicht freigegebenen; die freigegebenen bleiben auch bei „Nicht senden“ (#356b)
  const offen = frei?.ok ? an.filter((a) => !covered(a)) : an;
  const gedeckt = frei?.ok ? an.filter(covered) : [];
  appLog("warn", "aussen", `${op.kind} #${kurz(op.ref)} zurückgehalten: ${offen.length} Empfänger ohne Freigabe`); // i18n-ignore
  // Rückfrage statt still verwerfen: der Auftrag endet hier, „Senden“ reiht ihn freigegeben neu ein
  if (x.ctx.frageAussen) {
    x.ctx.frageAussen(op, { an: offen, ...(gedeckt.length ? { frei: gedeckt } : {}) });
    return gone();
  }
  return { status: "conflict", text: tr("aussen.zurueckgehalten", { count: offen.length }) };
}

// ---------------------------------------------------------------- Kontakte

const nameTeile = (name: string) => {
  const parts = name.trim().split(/\s+/);
  return { displayName: name, givenName: parts.length > 1 ? parts.slice(0, -1).join(" ") : name, surname: parts.length > 1 ? parts.at(-1) : "" };
};
const adresseTeile = (text: string | undefined) => {
  const m = text?.match(/^(.*?),\s*(\d{4,5})?\s*(.*)$/);
  return { street: m ? m[1]! : (text ?? ""), postalCode: m?.[2] ?? "", city: m?.[3] ?? "" };
};

/** Neuer Kontakt: alle Felder (Ändern: `kontaktAenderung`) */
function contactBody(c: Contact): Record<string, unknown> {
  return {
    ...nameTeile(c.name),
    companyName: c.organization ?? "",
    jobTitle: c.jobTitle ?? "",
    emailAddresses: c.emails.map((e) => ({ address: e, name: c.name })),
    businessPhones: c.phones,
    ...(c.address ? { businessAddress: adresseTeile(c.address) } : {}),
    personalNotes: c.notes ?? "",
    singleValueExtendedProperties: extProps(c.id, c.projectIds.join(",")),
  };
}

type Adresse = { street?: string; postalCode?: string; city?: string; state?: string; countryOrRegion?: string };
type GKontaktVoll = Omit<GContact, "businessAddress"> & { businessAddress?: Adresse };
type KontaktFelder = Partial<Pick<Contact, "name" | "organization" | "jobTitle" | "emails" | "phones" | "address" | "notes" | "projectIds">>;
const KONTAKT_EINZELN = ["name", "organization", "jobTitle", "address", "notes"] as const;
const projekteVon = (g: GKontaktVoll) => (propOf(g, PROP_PROJECT) ?? "").split(",").filter(Boolean);
/** Meine geänderten Zuordnungen auf die in Outlook stehenden */
const projekteNeu = (c: Contact, base: KontaktFelder | undefined, g: GKontaktVoll) => {
  const id = (p: string) => p;
  return anwenden(projekteVon(g), unterschied(base?.projectIds, c.projectIds, id), { mein: id, frisch: id }, id) ?? projekteVon(g);
};
/** Zum Vergleichen: Exchange liefert Notizen mit `\r\n` und kürzt Leerraum; das ist keine fremde Änderung */
const angeglichen = (k: string, v: unknown): string => {
  const text = String(v ?? "").replace(/\r\n?/g, "\n");
  if (k === "notes") return text.replace(/[^\S\n]+$/gm, "").trim();
  const zeile = text.replace(/\s+/g, " ").trim();
  return k === "address" ? Object.values(adresseTeile(zeile)).join("|") : zeile;
};
const gleich = (k: string, a: unknown, b: unknown) => angeglichen(k, a) === angeglichen(k, b);

/** Einzelne Felder, die Outlook seit meinem Stand anders führt und ich auch geändert habe */
const kontaktKonflikte = (c: Contact, f: Record<string, unknown>, base: KontaktFelder | undefined, g: GKontaktVoll) => {
  const da = kontaktFelder(g);
  return !base ? [] : KONTAKT_EINZELN.filter((k) => k in f && !gleich(k, da[k], base[k]) && !gleich(k, da[k], c[k]));
};

/** Weicht eine Liste, die ich geändert habe, in Outlook von meinem Stand vorher ab? */
function kontaktListenAnders(f: Record<string, unknown>, base: KontaktFelder | undefined, g: GKontaktVoll): boolean {
  if (!base) return false;
  const da = { ...kontaktFelder(g), projectIds: projekteVon(g) };
  return (["emails", "phones", "projectIds"] as const).some((k) => k in f && [...(base[k] ?? [])].sort().join("\n") !== [...da[k]].sort().join("\n"));
}

/**
 * Kontakt ändern (#417): nur geänderte Felder. Nummern und Adressen als eigener Unterschied auf den frisch gelesenen Stand –
 * vorhandene Nummern behalten ihre Art (geschäftlich, Handy, privat), Mailadressen ihren Anzeigenamen, die Anschrift Land und
 * Bundesland. `ohne`: Felder im Konflikt, sie bleiben, wie Outlook sie hat
 */
function kontaktAenderung(c: Contact, f: Record<string, unknown>, base: KontaktFelder | undefined, g: GKontaktVoll, ohne: readonly string[]): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const will = (k: string) => k in f && !ohne.includes(k);
  const text = (x: string) => x.trim();
  if (will("name")) Object.assign(body, nameTeile(c.name));
  if (will("organization")) body.companyName = c.organization ?? "";
  if (will("jobTitle")) body.jobTitle = c.jobTitle ?? "";
  if (will("notes")) body.personalNotes = c.notes ?? "";
  if (will("address")) {
    const { state = "", countryOrRegion = "" } = g.businessAddress ?? {};
    body.businessAddress = c.address ? { ...adresseTeile(c.address), state, countryOrRegion } : { street: "", postalCode: "", city: "", state: "", countryOrRegion: "" };
  }
  if (will("phones")) {
    const u = unterschied(base?.phones, c.phones, text);
    // nur anders geschrieben („0171/2000“): dieselbe Nummer, sie bleibt in ihrem Feld
    const ziffern = (x: string) => x.replace(/[^\d+]/g, "");
    const neuFuer = new Map([...u.weg].flatMap((alt) => ((neu) => (neu && ziffern(alt) ? [[alt, neu] as const] : []))(u.dazu.find((n) => ziffern(n) === ziffern(alt)))));
    const dazu = u.dazu.filter((n) => ![...neuFuer.values()].includes(n));
    // genau eine durch genau eine ersetzt (gleiche Stelle in der Liste): die neue kommt an den Platz der alten, Handy bleibt Handy.
    // Steht die alte in Outlook nicht mehr, kommt die neue geschäftlich dazu
    const [alteNr] = [...u.weg];
    const ersetzt = dazu.length === 1 && u.weg.size === 1 && !neuFuer.size && base?.phones?.findIndex((n) => text(n) === alteNr) === c.phones.indexOf(dazu[0]!);
    if (ersetzt && !kontaktFelder(g).phones.some((n) => text(n) === text(dazu[0]!))) neuFuer.set(alteNr!, dazu[0]!);
    const feld = (list: string[]) => list.flatMap((n) => (neuFuer.has(text(n)) ? [neuFuer.get(text(n))!] : u.weg.has(text(n)) ? [] : [n]));
    const alt = { geschaeftlich: g.businessPhones ?? [], handy: g.mobilePhone ? [g.mobilePhone] : [], privat: g.homePhones ?? [] };
    const handy = feld(alt.handy);
    const privat = feld(alt.privat);
    const da = new Set([...feld(alt.geschaeftlich), ...handy, ...privat].map(text));
    const geschaeftlich = [...feld(alt.geschaeftlich), ...dazu.filter((n) => !da.has(text(n)))];
    if (!same(geschaeftlich, alt.geschaeftlich)) body.businessPhones = geschaeftlich;
    if (!same(handy, alt.handy)) body.mobilePhone = handy[0] ?? null;
    if (!same(privat, alt.privat)) body.homePhones = privat;
  }
  if (will("emails")) {
    const u = unterschied(base?.emails, c.emails, klein);
    const alt = (g.emailAddresses ?? []).filter((e) => e.address);
    const da = new Set(alt.map((e) => klein(e.address!)));
    const dazu = u.dazu.filter((e) => !da.has(klein(e))).map((address) => ({ address, name: c.name }));
    // ersetzt: die neue steht an der Stelle der alten (die erste gilt als Hauptadresse)
    const next = [...alt.flatMap((e) => (u.weg.has(klein(e.address!)) ? dazu.splice(0, 1) : [e])), ...dazu];
    if (!same(next, alt)) body.emailAddresses = next;
  }
  const projekte = projekteNeu(c, base, g);
  if (will("projectIds") && !same(projekte, projekteVon(g))) body.singleValueExtendedProperties = extProps(c.id, projekte.join(","));
  // berg:work-ID auch an Kontakten, die in Outlook entstanden sind (Wiederfinden nach geänderter Kennung)
  else if (Object.keys(body).length) body.singleValueExtendedProperties = extProps(c.id);
  // Outlook kann den Anzeigenamen sonst aus Vor- und Nachname neu bilden (Graph: Update contact).
  if (Object.keys(body).length && !will("name") && g.displayName != null) body.displayName = g.displayName;
  return body;
}

const KONTAKT_LESEN = `?$select=id,changeKey,displayName,companyName,jobTitle,emailAddresses,businessPhones,mobilePhone,homePhones,businessAddress,personalNotes&$expand=${EXPAND_PROPS}`;

function contactBase(x: Exec, c: Pick<Contact, "ownerId">, mailbox?: string): string {
  if (mailbox && mailbox !== "me") return `/users/${encodeURIComponent(mailbox)}/contacts`;
  if (!c.ownerId && x.ctx.caps.sharedMailbox) {
    const shared = x.s.mailboxes.find((m) => m.id === x.s.company.sharedMailboxId);
    if (shared) return `/users/${encodeURIComponent(shared.address)}/contacts`;
  }
  return "/me/contacts";
}

// ---------------------------------------------------------------- Aufgaben: Anhänge (Planner, To Do)

export type TaskAttItem = { webUrl: string; driveId: string; itemId: string; size: number; mime?: string };
export type AttErr = NonNullable<TaskAttachment["error"]>;
export type AttErrs = Record<ID, Omit<AttErr, "at">>;

export type TodoAtt = { id: string; name?: string; size?: number; contentType?: string };
export type TodoLink = { id: string; webUrl?: string; displayName?: string };

export type DriveItemRes = { id: string; eTag?: string; webUrl?: string; name?: string; size?: number; folder?: unknown; parentReference?: { driveId?: string } };
export type ChatFile = { att: Attachment; guid: string; webUrl: string; driveId: string; itemId: string; how: "upload" | "link" };
export type ChatImage = { att: Attachment; temp: string; bytes: string };

export const b64Length = (b64: string) => Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);

type Reader = { email: string } | { objectId: string };

/** Wer eine geteilte Datei lesen soll: die Personen außer mir (Adresse, sonst Entra-ID) */
export function readersOf(x: Exec, personIds: ID[]): Reader[] {
  return [...new Set(personIds)]
    .filter((id) => id !== x.s.me)
    .map((id) => x.person(id))
    .map((p) => (p?.email ? { email: p.email } : p?.graph?.id ? { objectId: p.graph.id } : null))
    .filter((r): r is Reader => !!r);
}

/**
 * Datei in OneDrive/SharePoint für diese Personen lesbar machen (Leserechte, ohne Einladungsmail) – wie Teams es beim
 * Anhängen im Chat tut. Eine Stelle für Chat-Anhänge und Aufgaben-Anhänge (Planner-Verweis auf eine eigene Datei).
 */
export async function shareRead(x: Exec, f: { driveId: string; itemId: string }, recipients: Reader[]): Promise<GraphResponse> {
  // außenwirkung: niemand – Leserecht ohne Mail (sendInvitation: false); eine Einladungs-Mail nur mit eigener Kennzeichnung und Rückfrage
  return x.call({ method: "POST", path: `/drives/${f.driveId}/items/${f.itemId}/invite`, body: { recipients, roles: ["read"], requireSignIn: true, sendInvitation: false } }, [400, 403, 404]);
}

/** Pfade ohne Datei- und Personennamen fürs Protokoll */
export const logSafe = (text: string) =>
  text
    .replace(/:\/[^:]*:/g, ":/…:")
    .replace(/\/users\/[^/ ]+/g, "/users/…")
    .replace(/u![A-Za-z0-9_-]+/g, "u!…")
    .replace(/„[^“]*“/g, "„…“");

export const same = (a: unknown, b: unknown) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));
function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === "object") {
    if ("text" in (v as object) && "done" in (v as object)) return { text: (v as { text: string }).text, done: (v as { done: boolean }).done };
    return v;
  }
  return v ?? null;
}

// ---------------------------------------------------------------- Bergwork-Dateien

export async function putJson(x: Exec, path: string, doc: unknown, etag?: string, accept: number[] = [412]): Promise<GraphResponse<{ id: string; eTag?: string; webUrl?: string; parentReference?: { driveId?: string }; merged?: boolean }>> {
  return x.call({ method: "PUT", path: `${path}:/content`, bodyText: JSON.stringify(doc, null, 2), contentType: "application/json", headers: etag ? { "if-match": etag } : undefined }, accept);
}

/**
 * JSON-Datei schreiben; bei 412 die aktuelle Fassung holen und nur die geänderten Schlüssel einsetzen,
 * sofern Microsoft 365 genau diese nicht auch geändert hat.
 */
/** Pfad im App-Ordner (`special/approot`) */
export const APPROOT = /^\/me\/drive\/special\/approot:\//;

/** Ersatz, wenn der App-Ordner nicht geht (gleiches Ziel für pull.ts) */
export function appFolderFallback(path: string): string {
  return path.replace(APPROOT, `/me/drive/root:/${APP_FOLDER_FALLBACK}/`);
}

export { setupPath };

/** Datei von Hand unlesbar gemacht: so oft wird das Schreiben erneut versucht (wartet, bis sie repariert ist) */
export const UNREADABLE_RETRY_MS = 120_000;

/** Ort einer Datei für den Hinweis (graph/doc-file.ts) */
export const whereOf = (path: string, meta: { id?: string; webUrl?: string; parentReference?: { driveId?: string } } | undefined, label?: string) => {
  const file = docFileOf(path) ?? path.replace(/:\/content$/, "").split(/[/:]/).filter(Boolean).at(-1) ?? "datei";
  return { file, label: label ?? docLabel(file), driveId: meta?.parentReference?.driveId, itemId: meta?.id, webUrl: meta?.webUrl };
};

/**
 * Inhalt vor dem Schreiben lesen (Bytes: BOM, UTF-16). Von Hand unlesbar gemacht (kaputt, leer): nie schreiben – auch
 * nicht „reparieren“ –, Hinweis mit Auswegen, der Auftrag wartet und versucht es später erneut. `null` = inzwischen
 * gelöscht.
 */
export async function readForWrite(x: Exec, path: string, meta: { id?: string; webUrl?: string; parentReference?: { driveId?: string } } | undefined, label?: string): Promise<Record<string, unknown> | null> {
  const parsed = await fetchDoc((req) => x.call(req, [404]), `${path}:/content`);
  if (!parsed) return null;
  if (parsed.ok) return parsed.doc;
  const where = whereOf(path, meta, label);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  dateiLog("warn", where.file, dateiOrt(path), `nicht geschrieben: Datei unlesbar (${parsed.problem}: ${parsed.detail}) – bekannter Stand bleibt, erneut in ${UNREADABLE_RETRY_MS / 1000} s`);
  meldeUnlesbar(where, parsed.problem, parsed.detail);
  throw new Stop({ status: "retry", error: tr("hw.datei.unreadable", { name: where.label }), afterMs: UNREADABLE_RETRY_MS });
}

/** Zweite Einrichtung, auf die ein vorhandener Wegweiser zeigt (für den Hinweis „Vergleichen“) */
export interface RivalSign {
  anchor: string;
  company?: string;
  by?: string;
  at?: string;
}

/** Hinweis an die Person (Banner bis „Verstanden“); gleiche Art ersetzt die ältere */
/** Eigene Eingaben am Kontakt, die im Konflikt nicht nach Outlook kamen: im Kontobanner lesen und kopieren; mehrere sammeln sich */
export function merkeKontaktEingabe(d: State, name: string, werte: { feld: string; wert: string }[]) {
  const da = d.graph?.notices?.find((n) => n.kind === "contact");
  const item = `${name} (${werte.map((w) => w.feld).join(", ")})`;
  const detail = [name, ...werte.map((w) => `${w.feld}: ${w.wert}`)].join("\n");
  pushNotice(d, { kind: "contact", items: [...new Set([...(da?.items ?? []), item])], detail: [da?.detail, detail].filter(Boolean).join("\n\n") });
}

export function pushNotice(d: State, n: Omit<AccountNotice, "id" | "at">) {
  const list = (d.graph?.notices ?? []).filter((x) => x.kind !== n.kind);
  d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, notices: [...list, { id: `${n.kind}-${Date.now().toString(36)}`, at: new Date().toISOString(), ...n }] };
}

/** Wie eine Bergwork-Datei bei gleichzeitiger Änderung (412) zusammengeführt wird */
interface DocMerge {
  /** fremde Fassung in die eigene Form bringen (z. B. ältere Formate) */
  normalize?: (remote: Record<string, unknown>) => Record<string, unknown>;
  /** vor dem Schreiben ergänzen (z. B. Spiegel für ältere App-Stände) */
  finish?: (doc: Record<string, unknown>) => Record<string, unknown>;
  /** dasselbe Feld auf beiden Seiten geändert: Konflikt melden (Standard) oder die eigene, neuere Änderung nehmen */
  clash?: "conflict" | "local";
  /** gleichzeitige Änderungen bis auf den einzelnen Eintrag zusammenführen (doc-merge.ts), nur echte Widersprüche melden */
  deep?: boolean;
  /** Datei von einer neueren App-Fassung, nicht geschrieben: gemerkten Stand vergessen (neu lesen) */
  reread?: (d: State) => void;
  /**
   * Echter Widerspruch: nicht abbrechen, sondern die fremde (frühere) Fassung behalten und die eigenen Werte melden –
   * der Aufrufer macht sie sichtbar (projekt.json → `.bergwork/projekt-team.json` `conflicts`)
   */
  keepRemote?: (clashed: Record<string, unknown>) => void;
  /** Zeitstempel-Felder (ISO): beim Zusammenführen gilt der spätere, nie ein Widerspruch (z. B. „Letzte Aktivität“) */
  latest?: string[];
}

/**
 * Bergwork-Datei schreiben: immer lesen, ändern, bedingt schreiben (If-Match), nie aus dem eigenen Stand neu. So
 * bleiben Felder erhalten, die diese App nicht kennt (neuere App-Fassung eines Kollegen; Rückmeldung 23.11.2026: was
 * gilt, wenn Teammitglieder verschiedene Stände haben). Geändert werden nur die eigenen geänderten Schlüssel, je Eintrag
 * zusammengeführt (doc-merge.ts). Stammt die Datei von einer neueren Fassung (`minApp`/`format`, domain/doc-format.ts),
 * wird nichts geschrieben. Ein anderes Gerät dazwischen (412): von vorn.
 */
export async function writeDoc(x: Exec, path: string, local: Record<string, unknown>, op: GraphOp, etag: string | undefined, how: DocMerge & { label?: string } = {}) {
  const finish = how.finish ?? ((d: Record<string, unknown>) => d);
  let res: Awaited<ReturnType<typeof putJson>> | null = null;
  const keys = Object.keys(op.fields ?? {});
  // Protokoll (platform/teamlog.ts): Datei, Ort gekürzt, ETag gemerkt → Datei → neu, Schlüssel, Versuche
  // i18n-ignore (Protokoll, nicht für Nutzer)
  const log = (level: "info" | "warn", msg: string, attempt: number) => dateiLog(level, docFileOf(path) ?? "datei", dateiOrt(path), `${msg}${attempt ? `; ${attempt + 1} Versuche (zwischendurch geändert, 409/412)` : ""}`);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    // erst den ETag, dann den Inhalt lesen (umgekehrt könnte eine Änderung dazwischen unbemerkt überschrieben werden)
    let meta = await x.call<{ id?: string; eTag?: string; webUrl?: string; lastModifiedBy?: DriveUser; parentReference?: { driveId?: string } }>({ method: "GET", path: `${path}?$select=id,eTag,webUrl,lastModifiedBy,parentReference` }, APPROOT.test(path) ? [404, 400] : [404]);
    // App-Ordner in OneDrive for Business mancher Mandanten: 400 invalidRequest → normaler Ordner „Apps/…“
    if (meta.status === 400) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "schreiben", `App-Ordner lehnt ab (HTTP 400), nehme ${APP_FOLDER_FALLBACK}`);
      path = appFolderFallback(path);
      meta = await x.call({ method: "GET", path: `${path}?$select=id,eTag,webUrl,lastModifiedBy,parentReference` }, [404]);
    }
    if (meta.status === 404) {
      // neu anlegen, aber nur, wenn sie inzwischen niemand angelegt hat (sonst beim nächsten Durchgang zusammenführen)
      res = await x.call({ method: "PUT", path: `${path}:/content?@microsoft.graph.conflictBehavior=fail`, bodyText: JSON.stringify(finish(local), null, 2), contentType: "application/json" }, APPROOT.test(path) ? [409, 412, 400] : [409, 412]);
      if (res.status === 400) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "schreiben", `App-Ordner lehnt ab (HTTP 400), nehme ${APP_FOLDER_FALLBACK}`);
        path = appFolderFallback(path);
        continue;
      }
      if (res.status === 409 || res.status === 412) continue;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      log("info", `angelegt (gab es noch nicht), ETag ${etagKurz(res.body.eTag)}${etag ? `, gemerkt war ${etagKurz(etag)} (Datei inzwischen gelöscht?)` : ""}; Schlüssel ${schluessel(keys.length ? keys : Object.keys(local))}`, attempt);
      return res;
    }
    // lesen vor dem Schreiben; von Hand unlesbar gemacht: nie überschreiben (readForWrite), inzwischen gelöscht: neu anlegen
    const read = await readForWrite(x, path, meta.body, how.label);
    if (!read) continue;
    let remote: Record<string, unknown> = read;
    guardNewer(path, remote, meta.body.lastModifiedBy, how.label, how.reread);
    if (how.normalize) remote = how.normalize(remote);
    // ohne Liste der geänderten Schlüssel (erstes Schreiben eines schon vorhandenen Projekts): eigene Schlüssel, die
    // die Datei nicht hat, dazu; ihre Werte bleiben
    if (!keys.length) {
      if (meta.body.eTag !== etag) {
        const add = Object.keys(local).filter((k) => !(k in remote) && local[k] !== undefined);
        if (!add.length) {
          // i18n-ignore (Protokoll, nicht für Nutzer)
          log("info", `nicht geschrieben: schon vorhanden (ETag ${etagWechsel(etag, meta.body.eTag)}), nichts zu ergänzen – übernommen beim nächsten Lesen`, attempt);
          return { status: 200, body: { ...meta.body, id: (meta.body as { id?: string }).id ?? "", merged: true } } as Awaited<ReturnType<typeof putJson>>;
        }
        res = await putJson(x, path, finish({ ...remote, ...Object.fromEntries(add.map((k) => [k, local[k]])) }), meta.body.eTag);
        if (res.status === 412) continue;
        // i18n-ignore (Protokoll, nicht für Nutzer)
        log("info", `ergänzt: fremde Fassung behalten (gemerkt ${etagKurz(etag)}, Datei ${etagKurz(meta.body.eTag)} → ${etagKurz(res.body.eTag)}), nur fehlende Schlüssel ${schluessel(add)}`, attempt);
        return { ...res, body: { ...res.body, merged: true } };
      }
      res = await putJson(x, path, finish({ ...remote, ...local }), meta.body.eTag);
      if (res.status === 412) continue;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      log("info", `geschrieben ETag ${etagWechsel(meta.body.eTag, res.body.eTag)} (ganze eigene Fassung über die gelesene)`, attempt);
      return res;
    }
    const values: Record<string, unknown> = {};
    const clash: string[] = [];
    for (const k of keys) {
      // Dreiwege je Eintrag: auch ohne fremde Änderung, sonst gingen Felder verloren, die diese App nicht kennt
      // seit dem eigenen Lesen hat niemand geschrieben (ETag gleich): die eigene Fassung gilt, nur Unbekanntes aus der Datei
      // bleibt; sonst Dreiwege je Eintrag gegen die Basis der eigenen Änderung
      const later = how.latest?.includes(k) ? [local[k], remote[k]].filter((x): x is string => typeof x === "string").sort().at(-1) : undefined;
      const v = later !== undefined ? later : !(k in remote) ? local[k] : meta.body.eTag === etag ? overlay(op.base?.[k], local[k], remote[k]) : merge3(op.base?.[k], local[k], remote[k]);
      if (v === CLASH) {
        clash.push(k);
        values[k] = local[k];
      } else values[k] = v;
    }
    const clashed: Record<string, unknown> = {};
    if (clash.length && how.keepRemote) for (const k of clash) (clashed[k] = local[k]), (values[k] = remote[k]);
    else if (clash.length && how.clash !== "local") {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      log("warn", `nicht geschrieben: Konflikt, dieselben Einträge gleichzeitig geändert in ${schluessel(clash)} (gemerkt ${etagKurz(etag)}, Datei ${etagKurz(meta.body.eTag)})`, attempt);
      throw new Stop({ status: "conflict", text: tr("sync.changedAtTheSameTime", { join: clash.join(", ") }) });
    }
    const merged = { ...remote, ...values };
    for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
    res = await putJson(x, path, finish(merged), meta.body.eTag);
    if (res.status !== 412 && clash.length && how.keepRemote) how.keepRemote(clashed);
    // fremde Änderungen dabei: der nächste Abgleich liest die Datei wieder ein (Felder der anderen Geräte), docRef merkt das
    if (res.status !== 412) {
      const foreign = meta.body.eTag !== etag;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      log("info", `geschrieben ETag ${etagWechsel(meta.body.eTag, res.body.eTag)}; Schlüssel ${schluessel(keys)}; ${foreign ? `fremde Änderung seit eigenem Lesen (gemerkt ${etagKurz(etag)}) – je Eintrag zusammengeführt, neu lesen` : "seit eigenem Lesen unverändert"}${clash.length ? `; Widerspruch, eigene Fassung gewinnt: ${schluessel(clash)}` : ""}`, attempt);
      return foreign ? { ...res, body: { ...res.body, merged: true } } : res;
    }
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  log("warn", "nicht geschrieben: ändert sich gerade (4× 409/412) – später erneut", 3);
  throw new Stop({ status: "retry", error: tr("sync.fileIsChangingRightNow") });
}

export type DriveUser = { user?: { id?: string; email?: string; displayName?: string } };

/**
 * Datei einer neueren App-Fassung (domain/doc-format.ts): nicht schreiben, sichtbarer Hinweis mit „Aktualisieren“
 * (Banner, sammelt die betroffenen Dateien), Protokoll. Der eigene Stand wird beim nächsten Abgleich wieder der Datei
 * entnommen.
 */
export function guardNewer(path: string, remote: unknown, by: DriveUser | undefined, label?: string, reread?: (d: State) => void) {
  const file = docFileOf(path);
  const newer = newerDoc(remote, file);
  if (!newer) return;
  const item = label ?? docLabel(newer.file);
  const name = by?.user?.displayName || by?.user?.email || undefined;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  dateiLog("warn", newer.file, dateiOrt(path), `nicht geschrieben: stammt von einer neueren App-Fassung (Format ${String((remote as { format?: unknown }).format ?? "?")}${newer.minApp ? `, minApp ${newer.minApp}` : ", neuere Bauart"}, zuletzt von ${kurz(by?.user?.id)}), diese ist ${currentAppVersion() || "Entwicklung"}`);
  throw new Stop({
    status: "failed",
    text: name ? tr("stand.newer", { name, items: item }) : tr("stand.newerUnknown", { items: item }),
    apply: (d) => {
      const before = (d.graph?.notices ?? []).find((n) => n.kind === "newer");
      const items = [...(before?.items ?? []).filter((x) => x !== item), item];
      pushNotice(d, { kind: "newer", by: name ?? before?.by, items });
      // gemerkten Stand vergessen: der nächste Abgleich liest die Datei neu, die eigene Änderung weicht nicht still ab
      reread?.(d);
    },
  });
}

/**
 * Wo die Aufgaben eines Projekts liegen: Firmenprojekte im Planner des Teams (bzw. To Do ohne Team/persönliches
 * Konto); Projekte aus einem persönlichen Überordner (domain/project-bases.ts) immer in der eigenen To-Do-Liste –
 * ein Team-Plan wäre für alle im Team sichtbar.
 */
export function tasksIn(x: Exec, p: Project | undefined): Capabilities["tasks"] {
  if (p?.baseId && x.ctx.caps.tasks) return "todo";
  return x.ctx.caps.tasks;
}

export function projectDrive(x: Exec, p: Project): { driveId: string; folderId: string } {
  const folderId = p.graph?.extra?.folderId;
  const driveId = p.graph?.extra?.driveId;
  if (!folderId || !driveId) waitProjectFolder(x, p);
  return { driveId: driveId!, folderId: folderId! };
}

/**
 * So lange wartet ein Auftrag auf den noch unbekannten Projektordner – gleiche Grenze wie die Ablauf-Sperre
 * (exec-planner.ts `FLOW_LOCK_STALE_MS`). Gemessen ab dem ersten Warten dieses Auftrags, nicht ab dem Einreihen: offline
 * Eingereihtes wartete sonst gar nicht, sobald die Verbindung zurück ist. Bis #353 wartete projekt.json bei einem
 * Projektordner, der mit 404 antwortet, für immer auf „Projektordner wird noch angelegt“.
 */
export const PROJECT_FOLDER_WAIT_MS = 2 * 60_000;
/** Projektordner fehlt (nach der Frist): so oft erneut nachsehen; der Auftrag bleibt, nichts geht verloren */
export const PROJECT_FOLDER_RETRY_MS = 5 * 60_000;
/** Schlüssel am Auftrag: seit wann er auf den Projektordner wartet */
export const FOLDER_WAIT_KEY = "folderWait";

/**
 * Projektordner in Microsoft 365 (noch) unbekannt: warten, höchstens PROJECT_FOLDER_WAIT_MS. Danach „Projektordner
 * fehlt“ (graph/queue.ts → Hinweis mit Auswegen, graph/auftrag-hinweis.ts `meldeProjektordnerFehlt`) und alle
 * PROJECT_FOLDER_RETRY_MS erneut. Ohne Ort in Microsoft 365 (Netzlaufwerk, Ordner-Projekt) wie bisher nur warten.
 */
export function waitProjectFolder(x: Exec, p: Project): never {
  const storage = x.s.fileRoots.find((r) => r.id === projectRootId(p.id))?.storage ?? x.s.setup?.projectsStorage;
  if (!x.op || p.folderOnly || !storage || storage.kind === "network") return x.defer(tr("sync.projectFolderIsStillBeing"));
  const now = x.ctx.now?.() ?? Date.now();
  const since = x.op.data?.[FOLDER_WAIT_KEY];
  if (typeof since !== "number") {
    // am Auftrag merken (die Warteschlange speichert ihn nach dem Lauf); kein Aufruf nach außen folgt
    x.op.data = { ...x.op.data, [FOLDER_WAIT_KEY]: now };
    return x.defer(tr("sync.projectFolderIsStillBeing"));
  }
  if (now - since < PROJECT_FOLDER_WAIT_MS) return x.defer(tr("sync.projectFolderIsStillBeing"));
  throw new Stop({ status: "retry", error: tr("sync.projectFolderMissing"), afterMs: PROJECT_FOLDER_RETRY_MS, ordnerFehlt: p.id });
}

/**
 * Wohin die gemeinsamen Projektdaten eines Projekts (termine.json, mails.json, projekt-team.json) geschrieben werden.
 * "ok": Projektordner in Microsoft 365 bekannt. Ordner wird noch angelegt bzw. ist noch nicht gelesen: später
 * (`defer`). Kein Ort in Microsoft 365 (Netzlaufwerk, lokaler Ordner): Text für „nur auf diesem Gerät“ – die Zuordnung
 * bleibt am eigenen Eintrag und wird nachgetragen, sobald der Ort bekannt ist.
 * Gemeinsame Stelle mit dem Finden des SharePoint-Orts eines Sync-Ordners (Zweig einrichtung-finden-2, projekt.json):
 * kennt der Abgleich den Ort, stehen Drive- und Ordner-ID am Projekt und es gilt "ok"
 * (interne Notiz team-geltung-0120-offen).
 */
export function linkTarget(x: Exec, p: Project): "ok" | string {
  if (linkStorage(p)) return "ok";
  const storage = x.s.setup?.projectsStorage;
  // Ablage in Microsoft 365, Ordner nur noch nicht übertragen/gelesen: warten statt aufgeben
  if (storage && storage.kind !== "network" && !p.folderOnly) waitProjectFolder(x, p);
  return tr("termine.linkOnlyHere");
}

// ---------------------------------------------------------------- Terminzuordnung (.bergwork/termine.json)

/** `item` null: nichts geschrieben, Datei gibt es nicht */
type Locks = Record<string, { by: ID; at: string; origin?: ID }>;
type LinkWrite = { item: { id: string; eTag?: string } | null; events: Record<string, EventLinkEntry>; private?: Locks; /** nur nach einem Schreiben: lastModifiedDateTime der geschriebenen Fassung */ modified?: string } | { denied: string };

/**
 * termine.json lesen, ändern, bedingt schreiben (If-Match; neu nur, wenn es sie noch nicht gibt). Schreibt jemand
 * dazwischen (412/409), von vorn – so gehen gleichzeitige Zuordnungen anderer nie verloren. Unlesbare Datei wird nie
 * überschrieben.
 */
/** Geänderte Sperren einsetzen (leer: Schlüssel weg); sonst bleibt `private` wie gelesen */
function withLocks(doc: Record<string, unknown>, locks: Locks | undefined, unlocked?: Locks): Record<string, unknown> {
  if (!locks) return doc;
  const { private: _old, unlocked: _oldUnlocked, ...rest } = doc;
  return { ...rest, ...(Object.keys(locks).length ? { private: locks } : {}), ...(unlocked && Object.keys(unlocked).length ? { unlocked } : {}) };
}

export async function updateLinkFile(x: Exec, driveId: string, folderId: string, change: (events: Record<string, EventLinkEntry>) => boolean, file = LINK_FILE, section: "events" | "mails" = "events", changeLocks?: (locks: Locks, created: boolean, unlocked: Locks) => boolean): Promise<LinkWrite> {
  const path = `/drives/${driveId}/items/${folderId}:/.bergwork/${file}`;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const meta = await x.call<{ id: string; eTag?: string; webUrl?: string; lastModifiedBy?: DriveUser; parentReference?: { driveId?: string } }>({ method: "GET", path: `${path}?$select=id,eTag,webUrl,lastModifiedBy,parentReference` }, [404, 403]);
    if (meta.status === 403) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      dateiLog("warn", file, kurz(folderId), "nicht gelesen: kein Zugriff (403) – nicht Mitglied des Projektordners?");
      return { denied: tr("sync.noPermission", { text: file }) };
    }
    let events: Record<string, EventLinkEntry> = {};
    // übrige Schlüssel der Datei (neuere App-Fassung) bleiben beim Schreiben erhalten
    let rest: Record<string, unknown> = {};
    if (meta.status !== 404) {
      const p = x.s.projects.find((y) => y.graph?.extra?.folderId === folderId);
      const label = docLabel(file, p ? projectTitle(p, x.s) : "");
      // von Hand unlesbar gemacht: nie überschreiben (readForWrite wartet und meldet)
      const doc = await readForWrite(x, path, meta.body, label);
      if (!doc) continue;
      guardNewer(path, doc, meta.body.lastModifiedBy, label);
      const list = doc[section];
      // Liste von Hand gelöscht: keine Zuordnungen; falscher Typ: nicht überschreiben, Hinweis
      if (list !== undefined && list !== null && (typeof list !== "object" || Array.isArray(list))) {
        meldeUngueltig(whereOf(path, meta.body, label), [section]);
        throw new Stop({ status: "retry", error: tr("hw.datei.invalid", { name: label }), afterMs: UNREADABLE_RETRY_MS });
      }
      events = { ...((list ?? {}) as Record<string, EventLinkEntry>) };
      rest = doc;
    }
    // „nur für mich“-Sperren (mails.json `private`, ab 0.1.65): ohne `changeLocks` bleiben sie wie jeder unbekannte Schlüssel
    const lockDoc = rest.private;
    const locks: Locks = lockDoc && typeof lockDoc === "object" && !Array.isArray(lockDoc) ? { ...(lockDoc as Locks) } : {};
    // zurückgenommene Sperren (#295): ändern sich nur zusammen mit den Sperren
    const unlockDoc = rest.unlocked;
    const unlocked: Locks = unlockDoc && typeof unlockDoc === "object" && !Array.isArray(unlockDoc) ? { ...(unlockDoc as Locks) } : {};
    const changedEvents = change(events);
    const changedLocks = changeLocks ? changeLocks(locks, meta.status === 404, unlocked) : false;
    if (!changedEvents && !changedLocks) return { item: meta.status === 404 ? null : meta.body, events, private: locks };
    // Wenn ohnehin geschrieben wird: alte Grabsteine aufräumen, die kein Kollege mehr braucht (nie eine Zuordnung,
    // domain/event-links.ts `tombstoneSettled`); je Eintrag auf der gerade gelesenen Fassung, geschrieben mit If-Match
    const dropped = compactLinks(events, Date.now(), tombstoneSettled(x.s, x.s.projects.find((y) => y.graph?.extra?.folderId === folderId)));
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (dropped) dateiLog("info", file, kurz(folderId), `${dropped} alte gelöste Einträge aufgeräumt`);
    const put = await x.call<{ id: string; eTag?: string; lastModifiedDateTime?: string }>(
      {
        method: "PUT",
        path: meta.status === 404 ? `${path}:/content?@microsoft.graph.conflictBehavior=fail` : `${path}:/content`,
        bodyText: JSON.stringify(withLocks({ ...rest, format: (rest.format as number | undefined) ?? 1, [section]: events }, changedLocks ? locks : undefined, unlocked), null, 1),
        contentType: "application/json",
        headers: meta.status === 404 ? undefined : { "if-match": meta.body.eTag ?? "*" },
      },
      [412, 409, 403],
    );
    if (put.status === 403) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      dateiLog("warn", file, kurz(folderId), "nicht geschrieben: kein Schreibrecht (403)");
      return { denied: tr("sync.noPermission", { text: file }) };
    }
    if (put.status === 412 || put.status === 409) continue;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    dateiLog("info", file, kurz(folderId), `${meta.status === 404 ? "angelegt" : "geschrieben"} ETag ${etagWechsel(meta.status === 404 ? undefined : meta.body.eTag, put.body.eTag)}, ${Object.keys(events).length} Einträge${attempt ? `; ${attempt + 1} Versuche (409/412)` : ""}`);
    // Fassung, die genau das Geschriebene enthält (If-Match): ihr Stand (Server-Zeit) für readModified (FUND 111)
    return { item: put.body, events, private: locks, ...(put.body?.lastModifiedDateTime ? { modified: put.body.lastModifiedDateTime } : {}) };
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  dateiLog("warn", file, kurz(folderId), "nicht geschrieben: ändert sich gerade (4× 409/412) – später erneut");
  throw new Stop({ status: "retry", error: tr("sync.fileIsChangingRightNow") });
}

// ---------------------------------------------------------------- Verweise in projekt.json (m365)

/**
 * Für ein Projekt in Microsoft 365 angelegt (Kanal, Notizbuch, Abschnitt, Outlook-Ordner, Plan): den Verweis gleich in
 * projekt.json (`m365`) nachziehen, nur diesen Eintrag, je Schlüssel zusammengeführt. Sonst kennt ihn nur dieses Gerät:
 * Kollegen finden ihn höchstens über den gleichen Namen (nie bei Ordner-Projekten, nie bei abweichendem Kanalnamen)
 * und bieten „Kanal anlegen“ an (Rückmeldung 24.11.2026, Martin' Kanal). Eigener Auftrag je Projekt (graph/m365-heal.ts).
 * Ohne Ort in Microsoft 365 (Netzlaufwerk) bleibt es wie bisher beim eigenen Gerät.
 */
export function m365Follow(x: Exec, projects: (Project | undefined)[], heal: M365Heal): GraphOp[] {
  const out: GraphOp[] = [];
  for (const p of projects) {
    if (!p || out.some((o) => o.ref === p.id)) continue;
    const storage = x.s.fileRoots.find((r) => r.id === projectRootId(p.id))?.storage;
    if (storage?.kind === "network" && !p.graph?.extra?.folderId) continue;
    out.push(m365HealOp(p.id, heal));
  }
  return out;
}

export type Handler = (op: GraphOp, x: Exec) => Promise<ExecResult>;

/** Bereich je Auftragsart (#234): die Handler außer dem Kern liegen in eigenen, nachgeladenen Modulen (exec-<bereich>.ts) */
export const AREA_OF: Record<GraphOp["kind"], "kern" | "mail" | "termine" | "dateien" | "planner" | "teams"> = {
  "mailFolder.create": "mail",
  "mailFolder.patch": "mail",
  "mailFolder.delete": "mail",
  "mail.draft": "mail",
  "mail.send": "mail",
  "mail.move": "mail",
  "mail.patch": "mail",
  "mail.delete": "mail",
  "mail.orphans": "mail",
  "mailShare.put": "mail",
  "mailShare.patch": "mail",
  "mailShare.delete": "mail",
  "event.create": "termine",
  "event.patch": "termine",
  "event.respond": "termine",
  "event.cancelOccurrence": "termine",
  "event.detach": "termine",
  "eventLink.set": "termine",
  "mailLink.set": "mail",
  "event.delete": "termine",
  "contact.create": "kern",
  "contact.patch": "kern",
  "contact.delete": "kern",
  "channel.create": "teams",
  "chat.create": "teams",
  "chat.rename": "teams",
  "message.post": "teams",
  "message.edit": "teams",
  "message.delete": "teams",
  "message.restore": "teams",
  "message.react": "teams",
  "message.pin": "teams",
  "project.folder": "dateien",
  "project.templateFolders": "dateien",
  "project.plan": "planner",
  "project.rename": "kern",
  "group.rename": "kern",
  "project.move": "kern",
  "project.doc": "dateien",
  "project.team": "kern",
  "project.done": "kern",
  "project.hoursOff": "kern",
  "project.hours": "kern",
  "notice.put": "kern",
  "notice.clear": "kern",
  "bucket.create": "planner",
  "bucket.restore": "planner",
  "bucket.patch": "planner",
  "bucket.delete": "planner",
  "plan.delete": "planner",
  "task.create": "planner",
  "task.patch": "planner",
  "task.restore": "planner",
  "task.delete": "planner",
  "task.attachments": "planner",
  "notebook.create": "kern",
  "section.create": "kern",
  "page.create": "kern",
  "doc.setup": "dateien",
  "doc.ablagen": "dateien",
  "doc.personal": "dateien",
  "doc.prefs": "dateien",
  "chat.read": "teams",
  "doc.time": "dateien",
  "file.create": "dateien",
  "file.upload": "dateien",
  "file.patch": "dateien",
  "file.geist": "dateien",
  "file.delete": "dateien",
  "segment.create": "termine",
  "segment.patch": "termine",
  "segment.delete": "termine",
  "workSegment.create": "termine",
  "workSegment.patch": "termine",
  "workSegment.delete": "termine",
};

/** Bereichsmodule: erst beim ersten Auftrag dieser Art geladen (Abgleich-Chunk bleibt klein) */
const AREA_MODULES: Record<Exclude<(typeof AREA_OF)[GraphOp["kind"]], "kern">, () => Promise<{ HANDLERS: Partial<Record<GraphOp["kind"], Handler>> }>> = {
  mail: () => import("./exec-mail"),
  termine: () => import("./exec-termine"),
  dateien: () => import("./exec-dateien"),
  planner: () => import("./exec-planner"),
  teams: () => import("./exec-teams"),
};

/** Handler einer Auftragsart (lädt den Bereich beim ersten Mal) */
export async function handlerFor(kind: GraphOp["kind"]): Promise<Handler> {
  const area = AREA_OF[kind];
  const handler = area === "kern" ? HANDLERS[kind] : (await AREA_MODULES[area]()).HANDLERS[kind];
  if (!handler) throw new Error(`kein Handler für ${kind}`); // i18n-ignore (Programmfehler, nicht für Nutzer)
  return handler;
}

/** Handler des Kerns (Kontakte, Projekte, Hinweise, OneNote) */
export const HANDLERS: Partial<Record<GraphOp["kind"], Handler>> = {

  // ------------------------------------------------------------ Kontakte
  async "contact.create"(op, x) {
    if (!x.ctx.caps.contacts) return gone();
    const c = find(x.s.contacts, op.ref, tr("common.contact"));
    if (c.graph) return gone();
    const base = contactBase(x, c);
    let created = erstNachsehen(x) ? await findByLocalId(x, base, c.id) : null;
    const follow: GraphOp[] = [];
    if (created) {
      relinked("contact.create", c.id, created.id);
      // seit dem ersten Versuch weiterbearbeitet (#417): nachreichen, sonst nähme das nächste Lesen die Änderung zurück
      const g = await x.call<GKontaktVoll>({ method: "GET", path: `${base}/${created.id}${KONTAKT_LESEN}` }, [404]);
      if (g.status !== 404) {
        const da: KontaktFelder = { ...kontaktFelder(g.body), projectIds: projekteVon(g.body) };
        const anders = (Object.keys(da) as (keyof KontaktFelder)[]).filter((k) => ((KONTAKT_EINZELN as readonly string[]).includes(k) ? !gleich(k, da[k], c[k]) : !same(da[k] ?? "", c[k] ?? "")));
        if (anders.length) follow.push({ key: `contact.patch:${c.id}`, kind: "contact.patch", ref: c.id, fields: Object.fromEntries(anders.map((k) => [k, c[k] ?? null])), base: Object.fromEntries(anders.map((k) => [k, da[k] ?? null])) });
      }
    }
    // außenwirkung: keine Post an andere (eigene bzw. Firmen-Kontakte) – Nutzer legt einen Kontakt an
    created ??= (await x.call<{ id: string; changeKey?: string }>({ method: "POST", path: base, body: contactBody(c), once: true })).body;
    const mailbox = base.startsWith("/users/") ? decodeURIComponent(base.split("/")[2]!) : undefined;
    return { ...done((s) => patchItem(s.contacts, c.id, (y) => (y.graph = { id: created!.id, etag: created!.changeKey, extra: mailbox ? { mailbox } : undefined }))), ...(follow.length ? { follow } : {}) };
  },
  async "contact.patch"(op, x) {
    const c = find(x.s.contacts, op.ref, tr("common.contact"));
    const base = contactBase(x, c, c.graph?.extra?.mailbox);
    const f = op.fields ?? {};
    const vorher = op.base as KontaktFelder | undefined;
    let da: GKontaktVoll | null = null;
    let konflikte: string[] = [];
    /** Projekte, wie sie danach in Outlook stehen (die Antwort auf das Schreiben nennt sie nicht) */
    let projekte: string[] = [];
    /** 404 = Kennung veraltet bzw. gelöscht; scheitert das Lesen, geht nichts hinaus und der Auftrag bleibt */
    const schutz = kennungsSchutz(op, x.ctx);
    const patch = async (id: string): Promise<{ status: number; body?: GKontaktVoll }> => {
      let abgelehnt: string | undefined;
      for (let i = 0; ; i += 1) {
        da = await frischLesen<GKontaktVoll>(async () => {
          const res = await x.call<GKontaktVoll>({ method: "GET", path: `${base}/${id}${KONTAKT_LESEN}` }, [404]);
          await schutz.gelesen(res.status === 404 ? undefined : res.body.changeKey);
          return res.status === 404 ? null : res.body;
        }, { fassung: (g) => g.changeKey, bekannt: c.graph!.etag, abgelehnt, auffaellig: (g) => kontaktKonflikte(c, f, vorher, g).length > 0 || kontaktListenAnders(f, vorher, g) });
        if (!da) return { status: 404 };
        konflikte = da.changeKey === c.graph!.etag ? [] : kontaktKonflikte(c, f, vorher, da);
        const body = kontaktAenderung(c, f, vorher, da, konflikte);
        projekte = projekteNeu(c, vorher, da);
        if (!Object.keys(body).length) return { status: 200, body: da };
        const res = await x.call<GKontaktVoll>({ method: "PATCH", path: `${base}/${id}`, body, headers: ifMatch(da.changeKey, abgelehnt, i, "contact.patch", schutz.ohneErlaubt(da.changeKey)) }, [404, 412]);
        if (res.status !== 412) return res;
        abgelehnt = da.changeKey;
        if (i < VERSUCHE - 1) continue;
        await schutz.abgelehnt(abgelehnt);
        throw new Stop({ status: "retry", error: tr("sync.contactIsChangingRightNow") });
      }
    };
    let id = c.graph!.id;
    let res = await patch(id);
    if (res.status === 404) {
      // veraltete Kennung bzw. gelöscht: über die berg:work-ID neu suchen (#291); sonst „gibt es nicht mehr“, kein Konflikt
      const found = await findByLocalId(x, base, c.id);
      if (!found || found.id === id) return weg(tr("sync.contactNoLongerExistsIn"));
      id = found.id;
      res = await patch(id);
      if (res.status === 404) return weg(tr("sync.contactNoLongerExistsIn"));
    }
    // Ergebnis in den eigenen Stand: was Outlook in den von mir geänderten Listen und den strittigen Feldern hat
    const steht = res.body?.displayName !== undefined ? res.body : null;
    // i18n-ignore (Feldname für den Konflikthinweis, kein Datenname)
    const label: Record<string, string> = { name: tr("common.name"), organization: tr("common.company"), jobTitle: tr("sync.contactPosition"), address: tr("common.address"), notes: tr("common.notes") };
    return {
      ...done((s) =>
        patchItem(s.contacts, c.id, (y) => {
          if (!y.graph) return;
          const nochMeine = konflikte.filter((k) => gleich(k, (y as unknown as Record<string, unknown>)[k], (c as unknown as Record<string, unknown>)[k]));
          if (nochMeine.length) merkeKontaktEingabe(s, c.name, nochMeine.map((k) => ({ feld: label[k] ?? k, wert: String((c as unknown as Record<string, unknown>)[k] ?? "") || "–" })));
          y.graph.id = id;
          y.graph.etag = res.body?.changeKey;
          clearConflict(y);
          if (steht) {
            const felder = kontaktFelder(steht);
            if ("phones" in f) y.phones = uebernehmen(y.phones, c.phones, felder.phones, (n) => n.trim());
            if ("emails" in f) y.emails = uebernehmen(y.emails, c.emails, felder.emails, klein);
          }
          if ("projectIds" in f) y.projectIds = uebernehmen(y.projectIds, c.projectIds, projekte, (p) => p);
          if (!konflikte.length) return;
          const outlook = kontaktFelder(da!) as Record<string, unknown>;
          // nur, wenn der Nutzer das Feld seitdem nicht noch einmal geändert hat
          for (const k of nochMeine) (y as unknown as Record<string, unknown>)[k] = outlook[k];
          y.graph.conflict = { at: new Date().toISOString(), text: tr("sync.changedInOutlookAtThe", { join: konflikte.map((k) => label[k] ?? k).join(", ") }) };
        }),
      ),
      ...(konflikte.length ? { keepMark: true } : {}),
    } as ExecResult;
  },
  async "contact.delete"(op, x) {
    const base = contactBase(x, { ownerId: x.s.me }, op.data!.mailbox);
    await x.call({ method: "DELETE", path: `${base}/${op.data!.graphId}` }, [404]);
    return done();
  },
  async "project.rename"(op, x) {
    const p = find(x.s.projects, op.ref, tr("common.project"));
    const title = projectTitle(p, x.s);
    // Bezeichnung = Ordnername: Projektordner umbenennen (Explorer-Umbenennungen kommen umgekehrt über den Abgleich)
    const folderId = p.graph?.extra?.folderId;
    const driveId = p.graph?.extra?.driveId;
    const folderName = sanitizeName("folder", p.name);
    let webUrl: string | undefined;
    // Ohne Namensfeld (Bezeichnung von außen übernommen: Explorer, Kollege) bleibt der Ordner, wie er ist – er heißt schon
    // so; ein zweites Umbenennen desselben Ordners durch ein zweites Gerät gibt es nicht (#281)
    const folder = op.fields && "name" in op.fields ? (folderId && driveId ? "umbenannt" : "ohne Ordner in Microsoft 365, nicht umbenannt") : "übernommen, nicht angefasst"; // i18n-ignore (Protokoll)
    if (folderId && driveId && op.fields && "name" in op.fields) {
      const path = `/drives/${driveId}/items/${folderId}`;
      const { body: stand } = await x.call<{ name: string; eTag?: string; webUrl?: string }>({ method: "GET", path: `${path}?$select=id,name,eTag,webUrl` });
      const konflikt = (): ExecResult => ({ status: "conflict", text: tr("sync.wasChangedInOnedriveSharepoint", { name: folderName }) });
      // Auch nach verlorener Antwort: heißt er schon so, müssen nur noch Plan und Liste nachziehen.
      if (stand.name === folderName) webUrl = stand.webUrl;
      else {
        // alte Bezeichnungen können Zeichen enthalten, die der Ordner nie hatte („Talweg: Nord“)
        if (!stand.eTag || stand.name !== sanitizeName("folder", String(op.base?.name ?? ""))) return konflikt();
        // außenwirkung: Der Nutzer benennt den gemeinsamen Projektordner um, nur in der geprüften Fassung.
        const res = await x.call<{ webUrl?: string }>({ method: "PATCH", path, headers: { "if-match": stand.eTag }, body: { name: folderName, "@microsoft.graph.conflictBehavior": "fail" } }, [409, 412]);
        if (res.status === 412) return konflikt();
        if (res.status === 409) {
          // i18n-ignore (Protokoll, nicht für Nutzer)
          appLog("warn", "schreiben", `Projektordner ${kurz(p.id)}: nicht umbenannt, Name in Microsoft 365 schon vergeben (409)`);
          return { status: "conflict", text: tr("bez.folderExists", { name: folderName }) };
        }
        webUrl = res.body.webUrl;
      }
    }
    // gemeinsamer Plan: nur umbenennen, wenn er noch anders heißt (ein Kollege hat ihn meist schon mit umbenannt)
    let plan = "keiner"; // i18n-ignore (Protokoll)
    if (p.graph?.extra?.planId) {
      const got = await x.call<{ "@odata.etag": string; title?: string }>({ method: "GET", path: `/planner/plans/${p.graph.extra.planId}` });
      if (got.body.title === title) plan = "hieß schon so"; // i18n-ignore (Protokoll)
      else {
        await x.call({ method: "PATCH", path: `/planner/plans/${p.graph.extra.planId}`, body: { title }, headers: { "if-match": got.body["@odata.etag"] } });
        plan = "umbenannt"; // i18n-ignore (Protokoll)
      }
    }
    if (p.graph?.extra?.todoListId) await x.call({ method: "PATCH", path: `/me/todo/lists/${p.graph.extra.todoListId}`, body: { displayName: title } });
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "schreiben", `Projektordner ${kurz(p.id)}: ${folder}; Plan ${plan}${p.graph?.extra?.todoListId ? "; Liste umbenannt" : ""}`);
    return done((s) => {
      if (!webUrl) return;
      patchItem(s.projects, p.id, (y) => y.graph && (y.graph = { ...y.graph, webUrl }));
      for (const r of s.fileRoots) if (r.projectId === p.id && r.kind === "project" && !r.linked && r.graph) r.graph = { ...r.graph, webUrl };
    });
  },
  async "group.rename"(op, x) {
    // Gruppe = Ordner zwischen Hauptablage und Projekten (domain/project-depth.ts): Ordner umbenennen
    const g = find(x.s.projectGroups ?? [], op.ref, tr("common.folder"));
    const driveId = g.graph?.extra?.driveId;
    if (!g.graph || !driveId) return gone();
    const res = await x.call<{ webUrl?: string }>({ method: "PATCH", path: `/drives/${driveId}/items/${g.graph.id}`, body: { name: sanitizeName("folder", g.name), "@microsoft.graph.conflictBehavior": "fail" } }, [409]);
    if (res.status === 409) return { status: "conflict", text: tr("bez.folderExists", { name: g.name }) };
    return done();
  },
  async "project.move"(op, x) {
    // Projekt in eine andere Gruppe = Projektordner in den Gruppenordner verschieben (ID bleibt)
    const p = find(x.s.projects, op.ref, tr("common.project"));
    const g = x.s.projectGroups?.find((y) => y.id === p.groupId);
    const folderId = p.graph?.extra?.folderId;
    const driveId = p.graph?.extra?.driveId;
    if (!g?.graph || !folderId || !driveId) return gone();
    const res = await x.call<{ webUrl?: string }>({ method: "PATCH", path: `/drives/${driveId}/items/${folderId}`, body: { parentReference: { id: g.graph.id }, "@microsoft.graph.conflictBehavior": "fail" } }, [409]);
    if (res.status === 409) return { status: "conflict", text: tr("groups.folderExists", { group: g.name, name: p.name }) };
    const webUrl = res.body.webUrl;
    return done((s) => patchItem(s.projects, p.id, (y) => y.graph && (y.graph = { ...y.graph, ...(webUrl ? { webUrl } : {}), extra: { ...(y.graph.extra ?? {}), parentId: g.graph!.id } })));
  },
  async "project.team"(op, x) {
    const p = find(x.s.projects, op.ref, tr("common.project"));
    const { driveId, folderId } = projectDrive(x, p);
    const res = await writeDoc(x, `/drives/${driveId}/items/${folderId}:/.bergwork/${TEAM_FILE}`, teamToDoc(x.s, p) as unknown as Record<string, unknown>, op, undefined, { deep: true, clash: "local" });
    void res;
    return done();
  },
  /**
   * Von Hand erledigt bzw. zurückgenommen (#141, domain/project-done.ts) in `.bergwork/projekt-team.json` `done`: lesen,
   * der spätere Zeitpunkt gilt (zwei Personen gleichzeitig: wer zuletzt geklickt hat), bedingt schreiben (If-Match,
   * neu nur, wenn es die Datei noch nicht gibt); alle anderen Schlüssel bleiben, wie sie in der Datei stehen.
   */
  async "project.done"(op, x) {
    const p = find(x.s.projects, op.ref, tr("common.project"));
    const mine = doneOf(op.fields?.done);
    if (!mine) return done();
    const name = projectTitle(p, x.s);
    // Projekt ohne Ablage in Microsoft 365: nie still (Ordner wird angelegt → später, sonst sichtbar nur hier)
    const where = linkTarget(x, p);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (where !== "ok") return dateiLog("info", TEAM_FILE, kurz(p.id), "erledigt nicht geschrieben: Projekt ohne Ablage in Microsoft 365"), { status: "failed", text: where };
    const applies: ((d: State) => void)[] = [];
    // Ordner-Projekt ohne projekt.json: erst anlegen, sonst lesen die anderen projekt-team.json nicht (pull.ts)
    if (!p.graph?.id) {
      const woke = await (await handlerFor("project.doc"))({ key: `project.doc:${p.id}`, kind: "project.doc", ref: p.id }, x);
      if (woke.status !== "done") return woke;
      if (woke.apply) applies.push(woke.apply);
    }
    const { driveId, folderId } = projectDrive(x, p);
    const path = `/drives/${driveId}/items/${folderId}:/.bergwork/${TEAM_FILE}`;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const meta = await x.call<{ eTag?: string }>({ method: "GET", path: `${path}?$select=id,eTag` }, [404]);
      let doc: Record<string, unknown> = { format: 1 };
      if (meta.status !== 404) {
        // kodierung-ok: eigene JSON-Datei der App (projekt-team.json)
        const res = await x.call<string>({ method: "GET", path: `${path}:/content`, responseType: "text" });
        try {
          const parsed: unknown = typeof res.body === "string" ? JSON.parse(res.body) : res.body;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) doc = parsed as Record<string, unknown>;
        } catch {
          /* kaputt: neu aufbauen (nur `done` und die Bauart) */
        }
        // von einer neueren App-Fassung: nicht schreiben, sichtbar (wie writeDoc)
        guardNewer(path, doc, undefined, docLabel("projekt.json", name));
      }
      const theirs = doneOf(doc.done);
      const winner: ProjectDone = laterDone(theirs, mine) ?? mine;
      const apply = (d: State) => {
        for (const fn of applies) fn(d);
        patchItem(d.projects, p.id, (y) => {
          y.manualDone = winner;
          // Datei neu lesen (ein Kollege kann dabei anderes geändert haben)
          if (y.graph?.extra?.teamEtag) y.graph.extra = { ...y.graph.extra, teamEtag: "" };
        });
      };
      // inzwischen hat jemand später geklickt: dessen Stand gilt, nichts zu schreiben
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (winner !== mine) return done(apply, `erledigt: späterer Stand von ${kurz(winner.by)} gilt (${winner.on ? "erledigt" : "zurückgenommen"})`);
      const next = { ...doc, format: typeof doc.format === "number" ? doc.format : 1, done: mine };
      const put = await x.call<{ id: string; eTag?: string }>(
        { method: "PUT", path: meta.status === 404 ? `${path}:/content?@microsoft.graph.conflictBehavior=fail` : `${path}:/content`, bodyText: JSON.stringify(next, null, 1), contentType: "application/json", headers: meta.status === 404 ? undefined : { "if-match": meta.body.eTag ?? "*" } },
        [412, 409],
      );
      if (put.status === 412 || put.status === 409) continue;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      dateiLog("info", TEAM_FILE, kurz(folderId), `erledigt geschrieben: ${mine.on ? "erledigt" : "zurückgenommen"} (${mine.at}), ETag ${etagWechsel(meta.status === 404 ? undefined : meta.body.eTag, put.body.eTag)}`);
      return done(apply);
    }
    throw new Stop({ status: "retry", error: tr("sync.fileIsChangingRightNow") });
  },
  /**
   * Eigene Stunden im Projektordner (`.bergwork/zeiten/<Entra-ID>.json`, graph/hours-share.ts): nur die eigene Datei,
   * lesen und bedingt schreiben (If-Match; neu nur, wenn es sie noch nicht gibt). Nur die geänderten Segmente aus dem
   * jetzigen Stand übernehmen (ein anderes eigenes Gerät kann inzwischen weitere geschrieben haben); ohne `fields`
   * alle eigenen. Unverändert: nichts schreiben.
   */
  /**
   * „Stunden im Projekt“ wieder ausgeschaltet (#218): nur die eigene Stundendatei je Projektordner, nur mit if-match auf
   * ihren bekannten ETag (ohne ETag kein Löschen). Erledigt = für diesen Wechsel gemerkt. Abgelehnt wird je Datei
   * gezählt (#224, #226): endgültig (412/409 geändert, kein eTag, 400/403) höchstens HOURS_OFF_TRIES Läufe, der nächste
   * Abgleich versucht es mit frischem ETag; vorübergehend (423 gesperrt, 429, 5xx) höchstens HOURS_OFF_TRANSIENT Läufe
   * mit wachsender Pause. Danach bleibt die Datei liegen, die Einstellung zeigt es (#225). Nie über die Warteschlange.
   */
  async "project.hoursOff"(op, x) {
    const at = op.data?.at as string | undefined;
    const aad = x.s.graph?.account?.userId;
    // inzwischen wieder eingeschaltet, neuer Wechsel bzw. schon erledigt: nichts löschen
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (!at || !aad || hoursOffAt(x.s) !== at) return appLog("info", "zeiten", "Stunden-Dateien entfernt: 0, übersprungen: alle (Einstellung wieder an bzw. nicht mehr gültig)"), gone();
    // ohne OneDrive/SharePoint-Recht kein DELETE (wie project.hours, Wache 26.11. #222); der Wechsel bleibt offen
    if (!x.ctx.caps.onedrive) return gone();
    const known = x.s.graph?.hoursOffTries;
    const tries: Record<string, { n: number; t: number }> = known?.at === at ? { ...(known.files ?? {}) } : {};
    let removed = 0;
    let throttled = false;
    const skipped: Record<string, number> = {};
    const skip = (why: string) => void (skipped[why] = (skipped[why] ?? 0) + 1);
    const pending = new Set<string>();
    let transientRun = false;
    const fail = (itemId: string, why: string, transient: boolean) => {
      skip(why);
      if (transient) transientRun = true;
      const c = tries[itemId] ?? { n: 0, t: 0 };
      tries[itemId] = transient ? { ...c, t: c.t + 1 } : { ...c, n: c.n + 1 };
      if (!hoursOffGivenUp(tries[itemId])) pending.add(itemId);
    };
    const gone_: { pid: ID; itemId: string }[] = [];
    const own = ownHourFiles(x.s, aad);
    for (const f of own) {
      if (hoursOffGivenUp(tries[f.itemId])) {
        skip("aufgegeben"); // i18n-ignore (Protokoll)
        continue;
      }
      const p = x.s.projects.find((y) => y.id === f.pid);
      const driveId = p?.graph?.extra?.driveId;
      if (!driveId) {
        skip("ohne Ablage"); // i18n-ignore (Protokoll)
        continue;
      }
      if (!f.etag) {
        fail(f.itemId, "kein eTag", false); // i18n-ignore (Protokoll)
        continue;
      }
      // gedrosselt: die übrigen erst nach der Pause, ungezählt
      if (throttled) {
        skip("nicht versucht"); // i18n-ignore (Protokoll)
        pending.add(f.itemId);
        continue;
      }
      // außenwirkung: alle mit Zugriff auf den Projektordner sehen die eigene Stundendatei verschwinden (SharePoint-Papierkorb) – Verwaltung stellt „Stunden im Projekt“ auf „Nicht teilen“
      // gedrosselt länger als 10 s (Retry-After): nicht im Transport warten, sondern die eigene Pause unten
      const res = await x.call({ method: "DELETE", path: `/drives/${driveId}/items/${f.itemId}`, headers: { "if-match": f.etag }, maxWaitMs: 10_000 }, HOURS_OFF_STATUSES);
      const st = res.status;
      if (res.notSent && st === 429) {
        // Eine bereits bestehende Sperre verbraucht keinen der sechs Löschversuche.
        throttled = true;
        transientRun = true;
        pending.add(f.itemId);
        // i18n-ignore (Protokoll)
        skip("nicht versucht");
        continue;
      }
      if (st === 412 || st === 409) fail(f.itemId, `geändert ${st}`, false); // i18n-ignore (Protokoll)
      else if (st === 400 || st === 403) fail(f.itemId, `abgelehnt ${st}`, false); // i18n-ignore (Protokoll)
      else if (st === 423 || st === 429 || st >= 500) {
        fail(f.itemId, `vorübergehend ${st}`, true); // i18n-ignore (Protokoll)
        if (st === 429) throttled = true;
      } else {
        removed += 1;
        gone_.push(f);
        delete tries[f.itemId];
      }
    }
    const left = own.length - removed;
    const why = Object.entries(skipped).map(([k, n]) => `${k}: ${n}`).join(", ");
    // vorübergehend abgelehnt: Pause wächst mit den Läufen (5, 10, 20, 40, 80 min)
    const tMax = Math.max(0, ...[...pending].map((id) => tries[id]?.t ?? 0));
    const pauseMs = transientRun ? HOURS_OFF_PAUSE_MS * 2 ** Math.max(0, tMax - 1) : 0;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog(pending.size ? "warn" : "info", "zeiten", `Stunden-Dateien entfernt: ${removed}, übersprungen: ${left}${why ? ` (${why})` : ""}${pending.size ? (pauseMs ? ` – nächster Versuch in ${Math.round(pauseMs / 60_000)} min` : " – nächster Abgleich versucht es erneut") : ""}`);
    const giveUp = !pending.size;
    const stuck = Object.entries(tries).filter(([id, c]) => hoursOffGivenUp(c) && own.some((f) => f.itemId === id));
    const next = pauseMs ? Date.now() + pauseMs : undefined;
    return done((d) => {
      for (const f of gone_) {
        const files = { ...(d.projectHours?.[f.pid] ?? {}) };
        delete files[f.itemId];
        const all = { ...(d.projectHours ?? {}) };
        if (Object.keys(files).length) all[f.pid] = files;
        else delete all[f.pid];
        if (Object.keys(all).length) d.projectHours = all;
        else delete d.projectHours;
      }
      if (!d.graph) return;
      if (giveUp) {
        d.graph.hoursOffDone = at;
        delete d.graph.hoursOffTries;
        // i18n-ignore (Protokoll, nicht für Nutzer)
        if (stuck.length) appLog("warn", "zeiten", `Stunden-Dateien: aufgehört, ${stuck.length} bleiben liegen (endgültig abgelehnt: ${stuck.filter(([, c]) => c.n >= HOURS_OFF_TRIES).length}, vorübergehend: ${stuck.filter(([, c]) => c.n < HOURS_OFF_TRIES).length})`);
      } else d.graph.hoursOffTries = { at, files: Object.fromEntries(Object.entries(tries).filter(([id]) => own.some((f) => f.itemId === id))), ...(next ? { next } : {}) };
    });
  },
  async "project.hours"(op, x) {
    const pid = projectOfHoursRef(op.ref);
    const p = x.s.projects.find((y) => y.id === pid);
    const aad = x.s.graph?.account?.userId;
    if (!p || !aad || !x.ctx.caps.onedrive) return gone();
    // inzwischen ausgeschaltet (#218): nicht mehr schreiben – sonst entstünde die eben entfernte Datei neu
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (!projectHoursShared(x.s)) return dateiLog("info", "zeiten", kurz(p.id), "Stunden nicht geschrieben: „Stunden im Projekt“ ist aus"), gone();
    // ohne Ablage in Microsoft 365 bzw. unberührtes Ordner-Projekt (Stempeln weckt es nicht, wahrheitsquellen.md):
    // nicht teilen; nachgetragen, sobald es projekt.json hat (graph/hours-share.ts `hoursBackfill`)
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (!p.graph?.id || !p.graph.extra?.folderId || !p.graph.extra.driveId) return dateiLog("info", "zeiten", kurz(p.id), "Stunden nicht geteilt: Projekt ohne projekt.json bzw. Ablage in Microsoft 365"), gone();
    const { driveId, folderId } = projectDrive(x, p);
    const path = `/drives/${driveId}/items/${folderId}:/${HOURS_DIR}/${hoursFile(aad)}`;
    const mine = hoursEntries(x.s, pid);
    const keys = op.fields ? Object.keys(op.fields) : Object.keys(mine);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const meta = await x.call<{ id: string; eTag?: string; webUrl?: string; parentReference?: { driveId?: string } }>({ method: "GET", path: `${path}?$select=id,eTag,webUrl,parentReference` }, [404]);
      let doc: Record<string, unknown> = { format: HOURS_FORMAT, person: aad, segments: {} };
      if (meta.status !== 404) {
        const read = await readForWrite(x, path, meta.body, docLabel("projekt.json", projectTitle(p, x.s)));
        if (!read) continue;
        // von einer neueren App-Fassung: nicht schreiben (deren Bauart kennt diese App nicht)
        // i18n-ignore (Protokoll, nicht für Nutzer)
        if (typeof read.format === "number" && read.format > HOURS_FORMAT) return dateiLog("warn", "zeiten", kurz(folderId), `Stunden nicht geschrieben: Datei von neuerer App-Fassung (Format ${read.format})`), gone();
        doc = read;
      }
      const before = doc.segments && typeof doc.segments === "object" && !Array.isArray(doc.segments) ? (doc.segments as Record<string, unknown>) : {};
      const segments = { ...before };
      let added = 0;
      let removed = 0;
      for (const k of keys) {
        if (mine[k]) {
          if (JSON.stringify(segments[k]) !== JSON.stringify(mine[k])) added += 1;
          segments[k] = mine[k];
        } else if (k in segments) {
          delete segments[k];
          removed += 1;
        }
      }
      const apply = (etag: string | undefined, itemId: string) => (d: State) => {
        d.projectHours = { ...(d.projectHours ?? {}), [pid]: { ...(d.projectHours?.[pid] ?? {}), [itemId]: { aad, etag: etag ?? "" } } };
      };
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (meta.status !== 404 && !added && !removed) return done(apply(meta.body.eTag, meta.body.id), `Stunden ${kurz(folderId)}: unverändert, nichts geschrieben`);
      const next = { ...doc, format: HOURS_FORMAT, person: aad, segments };
      const put = await x.call<{ id: string; eTag?: string }>(
        { method: "PUT", path: meta.status === 404 ? `${path}:/content?@microsoft.graph.conflictBehavior=fail` : `${path}:/content`, bodyText: JSON.stringify(next, null, 1), contentType: "application/json", headers: meta.status === 404 ? undefined : { "if-match": meta.body.eTag ?? "*" } },
        [412, 409],
      );
      if (put.status === 412 || put.status === 409) continue;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      dateiLog("info", "zeiten", kurz(folderId), `Stunden ${meta.status === 404 ? "angelegt" : "geschrieben"}: ${Object.keys(segments).length} Segmente (+${added}/−${removed}${op.fields ? "" : ", alle eigenen"}), ETag ${etagWechsel(meta.status === 404 ? undefined : meta.body.eTag, put.body.eTag)}${attempt ? `; ${attempt + 1} Versuche` : ""}`);
      return done(apply(put.body.eTag, put.body.id));
    }
    throw new Stop({ status: "retry", error: tr("sync.fileIsChangingRightNow") });
  },
  // „Benachrichtigen“ (#174, graph/notice-share.ts): eigener Eintrag in `.bergwork/hinweise/<Entra-ID>.json` des
  // Projektordners – im Zustand vorhanden = eintragen, nicht mehr (Rückgängig) = austragen
  async "notice.put"(op, x) {
    const pid = String(op.data?.projectId ?? "");
    const p = x.s.projects.find((y) => y.id === pid);
    const aad = x.s.graph?.account?.userId;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (!p || !aad || !x.ctx.caps.onedrive) return dateiLog("info", "hinweise", kurz(op.ref), `Hinweis nicht geschrieben: ${!p ? "Projekt weg" : !aad ? "kein Konto" : "kein OneDrive/SharePoint-Recht"}`), gone();
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (!p.graph?.id || !p.graph.extra?.folderId || !p.graph.extra.driveId) return dateiLog("warn", "hinweise", kurz(op.ref), "Hinweis nicht geschrieben: Projekt ohne projekt.json bzw. Ablage in Microsoft 365"), gone();
    const n = x.s.notices?.find((y) => y.id === op.ref && !y.file);
    let entry: NoticeEntry | null = null;
    if (n) {
      const to = x.s.people.find((y) => y.id === n.to)?.graph?.id;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (!to) return dateiLog("warn", "hinweise", kurz(op.ref), "Hinweis nicht geschrieben: Empfänger ohne Konto in Microsoft 365"), gone();
      // Verweis-Bausteine erst hier laden (nicht im Chunk des Abgleichs, Startpfad-Budget)
      const link = (await import("../domain/notices")).noticeLink(x.s, n);
      // Objekt noch ohne Kennung aus Microsoft 365 (eben angelegt): warten, bis es übertragen ist
      if (!link) x.defer(tr("sync.noticeWaitsForItem"));
      entry = { to, kind: n.kind, ref: link!, at: n.at };
    }
    const { driveId, folderId } = projectDrive(x, p);
    const path = `/drives/${driveId}/items/${folderId}:/${NOTICE_DIR}/${noticeFile(aad)}`;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const meta = await x.call<{ id: string; eTag?: string; webUrl?: string; parentReference?: { id?: string; driveId?: string } }>({ method: "GET", path: `${path}?$select=id,eTag,webUrl,parentReference` }, [404]);
      // nichts auszutragen und keine Datei: nichts anlegen
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (meta.status === 404 && !entry) return done(undefined, `Hinweis ${kurz(op.ref)}: ausgetragen, Datei gibt es nicht`);
      let doc: Record<string, unknown> = { format: NOTICE_FORMAT, person: aad, notices: {} };
      if (meta.status !== 404) {
        const read = await readForWrite(x, path, meta.body, docLabel("projekt.json", projectTitle(p, x.s)));
        if (!read) continue;
        // von einer neueren App-Fassung: nicht schreiben
        // i18n-ignore (Protokoll, nicht für Nutzer)
        if (typeof read.format === "number" && read.format > NOTICE_FORMAT) return dateiLog("warn", "hinweise", kurz(folderId), `Hinweis nicht geschrieben: Datei von neuerer App-Fassung (Format ${read.format})`), gone();
        doc = read;
      }
      // Team (Entra-IDs): Einträge an Ausgetretene fallen beim Schreiben weg
      const team = new Set(x.s.people.flatMap((y) => (y.graph?.id ? [y.graph.id] : [])));
      const merged = mergeNoticeDoc(doc, aad, op.ref, entry, Date.now(), team);
      const apply = (etag: string | undefined, itemId: string, dir: string | undefined) => (d: State) => {
        const own = d.notices?.find((y) => y.id === op.ref && !y.file);
        if (own && entry) own.link = entry.ref;
        d.noticeFiles = { ...(d.noticeFiles ?? {}), [pid]: { ...(d.noticeFiles?.[pid] ?? {}), [itemId]: { aad, etag: etag ?? "", ...(dir ? { dir } : {}) } } };
      };
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (meta.status !== 404 && !merged.changed) return done(apply(meta.body.eTag, meta.body.id, meta.body.parentReference?.id), `Hinweis ${kurz(op.ref)}: unverändert, nichts geschrieben`);
      // außenwirkung: Benachrichtigung an einen Kollegen in die gemeinsame Ablage (Projektordner) – nur nach dem
      // ausdrücklichen „Benachrichtigen“ (bzw. dessen Rückgängig) bzw. Aufräumen der eigenen Datei (`tidy:`, nur wenn
      // Abgelaufenes oder Einträge an Ausgetretene drinstehen); Inhalt nur IDs und Zeit; bedingt geschrieben, nie DELETE
      const put = await x.call<{ id: string; eTag?: string; parentReference?: { id?: string } }>(
        { method: "PUT", path: meta.status === 404 ? `${path}:/content?@microsoft.graph.conflictBehavior=fail` : `${path}:/content`, bodyText: JSON.stringify(merged.doc, null, 1), contentType: "application/json", headers: meta.status === 404 ? undefined : { "if-match": meta.body.eTag ?? "*" } },
        [412, 409],
      );
      if (put.status === 412 || put.status === 409) continue;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      dateiLog("info", "hinweise", kurz(folderId), `Hinweis ${op.ref.startsWith("tidy:") ? "Datei aufgeräumt" : `${kurz(op.ref)} ${entry ? "eingetragen" : "ausgetragen"}`} (${n?.kind ?? "-"}): ${Object.keys(merged.doc.notices).length} Einträge, Datei ${meta.status === 404 ? "angelegt" : "geschrieben"}, ETag ${etagWechsel(meta.status === 404 ? undefined : meta.body.eTag, put.body.eTag)}${attempt ? `; ${attempt + 1} Versuche` : ""}`);
      return done(apply(put.body.eTag, put.body.id, put.body.parentReference?.id ?? meta.body?.parentReference?.id));
    }
    throw new Stop({ status: "retry", error: tr("sync.fileIsChangingRightNow") });
  },

  // Empfänger räumt auf (graph/notice-share.ts): eigenen Eintrag aus der Hinweis-Datei des Absenders nehmen – nur an mich
  // gerichtete, nur mit If-Match, die Datei bleibt (nie DELETE). Kein Schreibrecht bzw. gesperrt: liegen lassen
  async "notice.clear"(op, x) {
    const pid = String(op.data?.projectId ?? "");
    const sender = String(op.data?.sender ?? "");
    const p = x.s.projects.find((y) => y.id === pid);
    const aad = x.s.graph?.account?.userId;
    if (!p || !aad || !sender || !x.ctx.caps.onedrive || !p.graph?.extra?.folderId || !p.graph.extra.driveId) return gone();
    const { driveId, folderId } = projectDrive(x, p);
    const path = `/drives/${driveId}/items/${folderId}:/${NOTICE_DIR}/${noticeFile(sender)}`;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const meta = await x.call<{ id: string; eTag?: string; webUrl?: string; parentReference?: { id?: string; driveId?: string } }>({ method: "GET", path: `${path}?$select=id,eTag,webUrl,parentReference` }, [404, 403]);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (meta.status !== 200) return done((d) => void (d.notices = d.notices?.filter((y) => y.id !== op.ref)), `Hinweis ${kurz(op.ref)}: Datei ${meta.status === 404 ? "weg" : "nicht lesbar"}, nichts auszutragen`);
      const read = await readForWrite(x, path, meta.body, docLabel("projekt.json", projectTitle(p, x.s)));
      if (!read) continue;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (typeof read.format === "number" && read.format > NOTICE_FORMAT) return dateiLog("info", "hinweise", kurz(folderId), `Hinweis ${kurz(op.ref)} nicht ausgetragen: Datei von neuerer App-Fassung`), gone();
      const cleared = clearFromDoc(read, [op.ref], aad);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (!cleared.removed) return done((d) => void (d.notices = d.notices?.filter((y) => y.id !== op.ref)), `Hinweis ${kurz(op.ref)}: schon ausgetragen`);
      // außenwirkung: eigener Eintrag aus der Hinweis-Datei eines Kollegen (Projektordner) – nach eigenem Abhaken bzw.
      // weil das Objekt erledigt/gelöscht oder der Eintrag alt ist; niemand bekommt Post; nur mit If-Match, nie DELETE
      const put = await x.call<{ id: string; eTag?: string }>({ method: "PUT", path: `${path}:/content`, bodyText: JSON.stringify(cleared.doc, null, 1), contentType: "application/json", headers: { "if-match": meta.body.eTag ?? "*" } }, [412, 409, 403, 423]);
      if (put.status === 412 || put.status === 409) continue;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (put.status === 403 || put.status === 423) return dateiLog("info", "hinweise", kurz(folderId), `Hinweis ${kurz(op.ref)} nicht ausgetragen: HTTP ${put.status} (kein Schreibrecht bzw. gesperrt), bleibt bis 30 Tage`), gone();
      // i18n-ignore (Protokoll, nicht für Nutzer)
      dateiLog("info", "hinweise", kurz(folderId), `Hinweis ${kurz(op.ref)} beim Absender ausgetragen (${String(op.data?.why ?? "-")}), ETag ${etagWechsel(meta.body.eTag, put.body.eTag)}${attempt ? `; ${attempt + 1} Versuche` : ""}`);
      return done((d) => {
        d.notices = d.notices?.filter((y) => y.id !== op.ref);
        const files = d.noticeFiles?.[pid];
        if (files?.[meta.body.id]) d.noticeFiles = { ...d.noticeFiles, [pid]: { ...files, [meta.body.id]: { ...files[meta.body.id]!, etag: put.body.eTag ?? "" } } };
      });
    }
    throw new Stop({ status: "retry", error: tr("sync.fileIsChangingRightNow") });
  },

  // ------------------------------------------------------------ OneNote
  async "notebook.create"(op, x) {
    const nb = find(x.s.notebooks, op.ref, tr("common.notebook"));
    if (nb.graph || nb.scope === "personal") return gone();
    if (!x.ctx.caps.onenote) return gone();
    const owner = x.ctx.caps.teams && x.teamId() ? x.teamId()! : "me";
    const base = owner === "me" ? "/me/onenote" : `/groups/${owner}/onenote`;
    const name = nb.name.replace(/[?*\\/:<>|&#'%~]/g, " ").trim().slice(0, 128);
    const res = await x.call<{ id: string; links?: { oneNoteWebUrl?: { href: string }; oneNoteClientUrl?: { href: string } } }>({ method: "POST", path: `${base}/notebooks`, body: { displayName: name } }, [409]);
    const created =
      res.status === 409
        ? (await x.call<{ value: typeof res.body[] }>({ method: "GET", path: `${base}/notebooks?$filter=${encodeURIComponent(`displayName eq '${name.replace(/'/g, "''")}'`)}` })).body.value[0]
        : res.body;
    if (!created) return { status: "conflict", text: tr("sync.notebookExistsButCanT") };
    // OneNote listet Neues verzögert (graph/map.ts applyNotebooks): bis ein Lesen es liefert, gilt Fehlen nicht als gelöscht
    const createdHere = res.status === 409 ? undefined : new Date().toISOString();
    return {
      ...done((s) => patchItem(s.notebooks, nb.id, (y) => (y.graph = { id: created.id, webUrl: created.links?.oneNoteWebUrl?.href, clientUrl: created.links?.oneNoteClientUrl?.href, extra: { owner }, ...(createdHere ? { createdHere } : {}) })), tr("sync.notebookCreated", { name })),
      // Projektnotizbuch: in projekt.json (`m365.notebookId`)
      follow: m365Follow(x, x.s.projects.filter((p) => p.id === nb.projectId || (p.notebookId === nb.id && !p.noteSectionId)), { notebookId: created.id }),
    };
  },
  async "section.create"(op, x) {
    const sec = find(x.s.sections, op.ref, tr("sync.section"));
    if (sec.graph) return gone();
    const nb = x.s.notebooks.find((n) => n.id === sec.notebookId);
    if (!nb?.graph) x.defer(tr("sync.notebookIsStillBeingCreated"));
    const owner = nb!.graph!.extra?.owner ?? "me";
    const base = owner === "me" ? "/me/onenote" : `/groups/${owner}/onenote`;
    type GSection = { id: string; displayName?: string; links?: { oneNoteWebUrl?: { href: string }; oneNoteClientUrl?: { href: string } } };
    const display = sec.name.slice(0, 50);
    // Doppel-Schutz: Abschnitt des Projekts im Team-Notizbuch kann ein anderes Gerät schon angelegt haben (OneNote
    // erlaubt gleichnamige Abschnitte): gleichnamigen übernehmen, den hier noch kein anderer Abschnitt kennt
    const path = `${base}/notebooks/${nb!.graph!.id}/sections`;
    const known = new Set(x.s.sections.map((y) => y.graph?.id).filter(Boolean));
    // (wie der Abgleich über die Notizbuchliste mit Abschnitten, pull.ts `pullNotebooks`)
    const books = (await x.call<{ value: { id: string; sections?: GSection[] }[] }>({ method: "GET", path: `${base}/notebooks?$expand=sections` }, [404])).body?.value ?? [];
    const there = books.find((b) => b.id === nb!.graph!.id)?.sections ?? [];
    const hit = there.find((y) => !known.has(y.id) && (y.displayName ?? "").toLowerCase() === display.toLowerCase());
    // nur selbst angelegt bekommt die Schonfrist (OneNote listet Neues verzögert); übernommen = schon gelistet
    const createdHere = hit ? undefined : new Date().toISOString();
    const res = hit ?? (await x.call<GSection>({ method: "POST", path, body: { displayName: display } })).body;
    return {
      ...done((s) => patchItem(s.sections, sec.id, (y) => (y.graph = { id: res.id, webUrl: res.links?.oneNoteWebUrl?.href, clientUrl: res.links?.oneNoteClientUrl?.href, extra: { owner }, ...(createdHere ? { createdHere } : {}) }))),
      // Projektabschnitt: in projekt.json (`m365.sectionId`)
      follow: m365Follow(x, x.s.projects.filter((p) => p.noteSectionId === sec.id), { sectionId: res.id, notebookId: nb!.graph!.id }),
    };
  },
  async "page.create"(op, x) {
    const pg = find(x.s.pages, op.ref, tr("common.page"));
    if (pg.graph) return gone();
    const sec = x.s.sections.find((y) => y.id === pg.sectionId);
    if (!sec?.graph) x.defer(tr("sync.sectionIsStillBeingCreated"));
    const owner = sec!.graph!.extra?.owner ?? "me";
    const base = owner === "me" ? "/me/onenote" : `/groups/${owner}/onenote`;
    type Page = { id: string; title?: string; links?: { oneNoteWebUrl?: { href: string }; oneNoteClientUrl?: { href: string } } };
    const pagesPath = `${base}/sections/${sec!.graph!.id}/pages`;
    const sameTitle = async () => (await getAll<Page>(x.t, `${pagesPath}?$select=id,title,links`)).filter((y) => (y.title ?? "") === pg.title);
    // nach unklarem Ausgang: gleichnamige Seite, die vor dem Anlegen nicht da war (#269, ohne Geräteuhr)
    const known = knownBefore(op);
    let page = x.ctx.unknown && known ? (await sameTitle()).find((y) => !known.includes(y.id)) : undefined;
    if (page) relinked("page.create", pg.id, page.id);
    // nicht gefunden: OneNote listet Neues verzögert – einmal später erneut suchen, bevor eine zweite Seite entsteht
    if (!page && x.ctx.unknown && known && x.ctx.merke && !op.data?.pageSearched) {
      await x.ctx.merke({ data: { pageSearched: true } });
      // i18n-ignore (Protokoll, nicht für Nutzer)
      return { status: "retry", error: `Seite ${kurz(pg.id)}: nach unklarem Ausgang nicht gefunden, erneut suchen`, unknown: true, afterMs: PAGE_LIST_DELAY_MS };
    }
    if (!page) {
      if (!(x.ctx.unknown && known)) await rememberKnown(x, (await sameTitle()).map((y) => y.id));
      // once (#269): eine zweite Seite sähe man im Notizbuch
      // Bilder und Dateien (duplizierte Seite) als Teile mitschicken (#290), sonst gingen sie verloren
      const body = await pageCreateBody(x.t, pg.title, pg.blocks);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (body.parts || body.missing.length) appLog("info", "notizen", `Seite ${kurz(pg.id)} anlegen: ${body.parts} Bilder/Dateien mitgeschickt${body.missing.length ? `, ${body.missing.length} nicht ladbar (${[...new Set(body.missing)].join(", ")})` : ""}`);
      page = (await x.call<Page>({ method: "POST", path: pagesPath, ...body.req, once: true })).body;
    }
    const got = page;
    const createdHere = new Date().toISOString();
    return done((s) => patchItem(s.pages, pg.id, (y) => (y.graph = { id: got.id, webUrl: got.links?.oneNoteWebUrl?.href, clientUrl: got.links?.oneNoteClientUrl?.href, extra: { owner }, createdHere })));
  }
};

/** Graph-Pfad eines Mail-Anhangs (für die Vorschau in der Oberfläche) */
export function attachmentPath(s: State, mailId: ID, attachmentId: ID): string | null {
  const m = s.mails.find((x) => x.id === mailId);
  const a = m?.attachments.find((y) => y.id === attachmentId);
  const box = m && s.mailboxes.find((b) => b.id === m.mailboxId);
  if (!m?.graph || !a?.graph || !box) return null;
  const base = box.kind === "personal" && box.ownerId === s.me ? "/me" : `/users/${encodeURIComponent(box.address)}`;
  return `${base}/messages/${m.graph.id}/attachments/${a.graph.id}/$value`;
}
