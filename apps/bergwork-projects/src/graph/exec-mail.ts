// Mail (Outlook-Ordner, Mails, geteilte Projektmails): Handler und ihre Hilfen aus graph/exec.ts (#234). Nachgeladen beim ersten Auftrag dieser Art
// (exec.ts `handlerFor`); gemeinsame Hilfen und Typen bleiben im Kern.

import { signatureImageData } from "../domain/signature";
import { appLog } from "../platform/applog";
import { dateiLog, etagWechsel, kurz } from "../platform/teamlog";
import type { EntwurfStand, EventLinkEntry, ID, MailMessage, State } from "../domain/types";
import { fromDayKey } from "../domain/dates";
import { projectTitle } from "../domain/selectors";
import { toGraphTime, toRecipient } from "./convert";
import { docLabel, meldeUngueltig } from "./doc-file";
import { linkStorage } from "../domain/event-links";
import { MAIL_LINK_FILE, mailKeysOf } from "../domain/mail-links";
import { knownLocks, lapsed, lockOrigin } from "../domain/link-claim";
import type { GraphOp } from "./ops";
import { bodyInner, htmlToText, quoteHeadHtml, quoteHtml, quoteStart, spliceOwn, splitQuotedText, textToHtml, wrapHtml } from "../domain/mail-compose";
import { quote } from "../domain/mail-actions";
import { cidKey, cidRefs } from "../domain/mail-html";
import type { GraphRequest, GraphResponse } from "./types";
import { batchGet, PROP_ITEM, PROP_LOCAL_ID, localId, textToBase64 } from "./util";
import { forOutside } from "../domain/app-links-aussen";
import { DELETE_ASK } from "../domain/delete-guard";
import { t as tr } from "../i18n";
import { isShareBox, replyHeaders, readableShareSource, sharesProjectMails, isPrivateConversation, isOwnAssigned } from "../domain/mail-share";
import { base64ToBytes } from "./http";
import { datenPfad } from "./datenbibliothek";
import { indexEntry, MAIL_DIR, type MailIndexDoc, type MailIndexEntry } from "./mailshare";
import "../i18n/einrichtung";
import "../i18n/vorlage-ordner";
import "../i18n/aufgaben-anhaenge";
import "../i18n/aussen";
import "../i18n/einrichtung";
import "../i18n/voraussetzungen";
import "../i18n/hinweise";
import { NACHGEREIHT } from "./ops";
import { ALTER_STAND_MS, type DraftRef, type DriveUser, Exec, type ExecResult, type Handler, Stop, UNREADABLE_RETRY_MS, classify, clearConflict, done, extProps, find, gone, weg, guardNewer, handlerFor, linkTarget, m365Follow, patchItem, projectDrive, putJson, readForWrite, relinked, sendChunks, updateLinkFile, whereOf, zweiterLauf } from "./exec";
import { Angehalten, antwortVon, inhaltVon, laenge, leseEntwurf, leseHtmlText, uebernimm, zweiterEntwurf, ordneAnhaenge, pruefeVorher, sendenAngehalten } from "./exec-entwurf";
import { type Gelesen, abweichungen, aliasVon, eigenSumme, eigenerTextGeaendert, gleicheEmpfaenger, linkErsetzt, lockerSumme, neuerStand, nurFormatiert, standAus, textSumme, zusammenfuehren } from "./entwurf";
import { uid } from "../domain/id";
import { VERSUCHE, anwenden, frischLesen, ifMatch, kennungsSchutz, klein, nachlesen, uebernehmen, unterschied } from "./unterschied";

/**
 * Antwort auf `POST …/send` (Rückmeldung 27.11.2026): unklar ist jede Antwort außer einer eindeutigen Ablehnung (4xx außer
 * 408/429) bzw. einem 429 mit Retry-After – auch 500, 502, 503, 504 und „Netz weg“: sie können von der Schicht davor
 * kommen, nachdem Exchange schon gesendet hat. Ging die Anfrage nie raus (kein Token), ist nichts passiert. Gilt nur für
 * das Senden; die übrigen Aufträge ordnet `classify` ein
 */
function sendeAntwort(res: GraphResponse, req: GraphRequest): ExecResult {
  const c = classify(res, req);
  const ablehnung = res.status >= 400 && res.status < 500 && res.status !== 408 && (res.status !== 429 || res.headers["retry-after"] !== undefined);
  if (ablehnung || res.notSent) return c;
  const error = "error" in c ? c.error : "text" in c ? c.text : `${req.method} …/send: ${res.status}`;
  return c.status === "retry" || c.status === "offline" ? { ...c, unknown: true } : { status: "retry", error, unknown: true };
}

/** Nachrichten mit dieser Bergwork-ID (Entwurf und/oder schon gesendete Kopie) */
async function findMessages(x: Exec, base: string, localId: ID): Promise<{ id: string; changeKey?: string; webLink?: string; isDraft?: boolean; parentFolderId?: string }[]> {
  const filter = `singleValueExtendedProperties/Any(ep: ep/id eq '${PROP_LOCAL_ID}' and ep/value eq '${localId}')`;
  const res = await x.call<{ value?: { id: string; changeKey?: string; webLink?: string; isDraft?: boolean; parentFolderId?: string }[] }>({ method: "GET", path: `${base}/messages?$filter=${encodeURIComponent(filter)}&$select=id,changeKey,webLink,isDraft,parentFolderId` });
  return res.body?.value ?? [];
}

/**
 * Spanne zwischen Anlegen und letzter Änderung, in der ein Entwurf als unverändert eigener gilt (#283): die App legt an
 * und schreibt den Körper gleich danach; ein später in Outlook bearbeiteter Entwurf liegt darüber und bleibt (ungemessen)
 */
export const EIGEN_FENSTER_MS = 2 * 60_000;

/**
 * Eigene verwaiste Entwürfe einer Mail löschen (#283): gleiche Bergwork-ID (nur die App setzt sie), noch Entwurf, im
 * Ordner „Entwürfe“, nicht `keep` (der Entwurf bzw. die Kopie, zu der die Mail gehört) und seit dem Anlegen nicht mehr
 * geändert (`EIGEN_FENSTER_MS`) – sonst bleibt er. Mehr als `DELETE_ASK` auf einmal: nichts (Lösch-Bremse). Löschen
 * heißt wie in Outlook „Gelöschte Elemente“. Liefert die Zahl der gelöschten.
 */
/**
 * Schalter: verwaiste eigene Entwürfe wirklich löschen. Aus (Rückmeldung 30.11.2026): `EIGEN_FENSTER_MS` ist ungemessen,
 * `lastModifiedDateTime` und DELETE am echten Exchange-Postfach nicht belegt – ein falsch gelöschter Entwurf wiegt
 * schwerer als ein liegengebliebener. Bis dahin nur zählen und protokollieren. Tests schalten ihn ein.
 */
export const verwaisteLoeschen = { an: false };

async function eigeneVerwaiste(x: Exec, base: string, id: ID, keep: string | undefined): Promise<number> {
  type Hit = { id: string; isDraft?: boolean; parentFolderId?: string; createdDateTime?: string; lastModifiedDateTime?: string };
  const filter = `singleValueExtendedProperties/Any(ep: ep/id eq '${PROP_LOCAL_ID}' and ep/value eq '${id}')`;
  const hits = (await x.call<{ value?: Hit[] }>({ method: "GET", path: `${base}/messages?$filter=${encodeURIComponent(filter)}&$select=id,isDraft,parentFolderId,createdDateTime,lastModifiedDateTime` })).body?.value ?? [];
  const others = hits.filter((h) => h.isDraft === true && h.id !== keep);
  if (!others.length) return 0;
  const drafts = (await x.call<{ id?: string }>({ method: "GET", path: `${base}/mailFolders/drafts?$select=id` }, [404])).body?.id;
  const unchanged = (h: Hit) => {
    const a = Date.parse(h.createdDateTime ?? "");
    const b = Date.parse(h.lastModifiedDateTime ?? "");
    return Number.isFinite(a) && Number.isFinite(b) && b - a <= EIGEN_FENSTER_MS;
  };
  const gone = others.filter((h) => !!drafts && h.parentFolderId === drafts && unchanged(h));
  const kept = others.length - gone.length;
  if (!verwaisteLoeschen.an) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "mail", `Entwürfe #${kurz(id)}: ${others.length} verwaiste eigene Entwürfe gefunden (${gone.length} unverändert in Entwürfe, ${kept} anderer Ordner oder später geändert) – nicht gelöscht (Schalter aus)`);
    return 0;
  }
  if (gone.length > DELETE_ASK) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "mail", `Entwürfe #${kurz(id)}: ${gone.length} eigene verwaiste, mehr als ${DELETE_ASK} – nicht gelöscht (Lösch-Bremse), ${kept} behalten`);
    return 0;
  }
  let n = 0;
  for (const h of gone) {
    // außenwirkung: keine Post – eigener verwaister Entwurf im eigenen Postfach (Gelöschte Elemente)
    const res = await x.call({ method: "DELETE", path: `${base}/messages/${h.id}` }, [404]);
    if (res.status !== 404) n += 1;
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "mail", `Entwürfe #${kurz(id)}: ${n} eigene verwaiste gelöscht, ${kept} behalten (anderer Ordner oder später geändert)`);
  return n;
}

/** Message-ID eines MIME-Entwurfs aus der Bergwork-ID (eindeutig, über Wiederholungen gleich) */
export const draftMessageId = (localId: ID, address: string) => `<bw-${localId.replace(/[^A-Za-z0-9._-]/g, "")}@${address.split("@")[1] || "bergwork.invalid"}>`;

/** Nachrichten mit dieser Message-ID (Graph `internetMessageId`) */
async function findByMessageId(x: Exec, base: string, messageId: string): Promise<{ id: string; changeKey?: string; webLink?: string; isDraft?: boolean; parentFolderId?: string }[]> {
  const filter = `internetMessageId eq '${messageId.replace(/'/g, "''")}'`;
  const res = await x.call<{ value?: { id: string; changeKey?: string; webLink?: string; isDraft?: boolean; parentFolderId?: string }[] }>({ method: "GET", path: `${base}/messages?$filter=${encodeURIComponent(filter)}&$select=id,changeKey,webLink,isDraft,parentFolderId` });
  return res.body?.value ?? [];
}

type Fund = { id: string; changeKey?: string; webLink?: string; isDraft?: boolean; parentFolderId?: string };

/**
 * Mail mit veralteter Graph-ID neu finden (Graph vergibt beim Verschieben eine neue ID), #288. Vorrang hat die
 * berg:work-ID (erweiterte Eigenschaft); nur ohne sie die Message-ID – die tragen auch andere Exemplare im selben
 * Postfach (Kopie in „Gesendete Elemente“, Mail an sich selbst, im Firmenpostfach Antworten an eine Liste mit info@).
 * Treffer über die Message-ID zählen daher nur in der passenden Ordnerart: nie Entwürfe/Postausgang, bei eingegangenen
 * Mails nie „Gesendete Elemente“, bei gesendeten nie der Posteingang. Ergebnis:
 * - `ziel`: genau ein Exemplar, liegt schon im Zielordner → erledigt
 * - `zurueck`: genau ein Exemplar, noch im Posteingang bzw. im Ordner vor dem Verschieben → mit neuer ID verschieben
 * - `anders`: genau ein Exemplar in einem anderen Ordner – ein Mensch hat es dorthin gelegt, nicht zurückholen
 * - `mehrere`: mehrere Exemplare kommen in Frage → nichts tun, Hinweis
 * - `weg`: keins (bzw. nur in „Gelöschte Elemente“ oder dessen Unterordnern)
 * Ist der Papierkorb nicht bestimmbar (404), gilt ein Exemplar außerhalb von Posteingang/Herkunft/Ziel als `anders`
 * (im Zweifel nicht zurückholen).
 */
// i18n-ignore (Protokoll, nicht für Nutzer)
async function wiederfinden(x: Exec, base: string, m: MailMessage, dest: string | null, herkunft: string | undefined, was = "Verschieben"): Promise<{ ort: "ziel" | "zurueck" | "anders" | "mehrere" | "weg"; fund?: Fund; ordner?: string; treffer: number; link?: string }> {
  const ids = new Map<string, string | null>();
  /** Graph-ID eines Ordners (Standardname → ID); null = gibt es nicht */
  const idOf = async (folder: string): Promise<string | null> => {
    if (!ids.has(folder)) ids.set(folder, (await x.call<{ id?: string }>({ method: "GET", path: `${base}/mailFolders/${folder}?$select=id` }, [404])).body?.id ?? null);
    return ids.get(folder)!;
  };
  const eigen = (await findMessages(x, base, m.id)).filter((h) => !h.isDraft === !m.isDraft);
  let kandidaten: Fund[] = eigen;
  let ueberMid = false;
  if (!eigen.length && m.internetMessageId) {
    ueberMid = true;
    const nie = new Set((await Promise.all(["drafts", "outbox", m.direction === "out" ? "inbox" : "sentitems"].map(idOf))).filter((v): v is string => !!v));
    kandidaten = (await findByMessageId(x, base, m.internetMessageId)).filter((h) => !h.isDraft && !nie.has(h.parentFolderId ?? ""));
  }
  kandidaten = kandidaten.filter((h, i, all) => all.findIndex((y) => y.id === h.id) === i);
  // Papierkorb samt Unterordnern: Elternkette bis „Gelöschte Elemente“ (begrenzt, je Ordner einmal gefragt)
  const papierkorb = await idOf("deleteditems");
  const eltern = new Map<string, { parent?: string; name?: string } | null>();
  const ordner = async (id: string) => {
    if (!eltern.has(id)) {
      const r = await x.call<{ parentFolderId?: string; displayName?: string }>({ method: "GET", path: `${base}/mailFolders/${id}?$select=id,parentFolderId,displayName` }, [404]);
      eltern.set(id, r.status === 404 ? null : { parent: r.body?.parentFolderId, name: r.body?.displayName });
    }
    return eltern.get(id)!;
  };
  const imPapierkorb = async (id: string | undefined) => {
    if (!papierkorb) return false;
    for (let cur = id, n = 0; cur && n < 8; n += 1) {
      if (cur === papierkorb) return true;
      cur = (await ordner(cur))?.parent;
    }
    return false;
  };
  const lebend: Fund[] = [];
  for (const k of kandidaten) if (!(await imPapierkorb(k.parentFolderId))) lebend.push(k);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "mail", `${was} #${kurz(m.id)}: neu gesucht über ${ueberMid ? "Message-ID" : "berg:work-ID"} – ${kandidaten.length} passende, ${kandidaten.length - lebend.length} im Papierkorb${papierkorb ? "" : " (Papierkorb nicht bestimmbar)"}`);
  if (!lebend.length) return { ort: "weg", treffer: kandidaten.length };
  const zurueck = [await idOf("inbox"), herkunft ? await idOf(herkunft) : null].filter(Boolean);
  if (lebend.length > 1) {
    // wählbar: genau ein Exemplar im Posteingang bzw. bisherigen Ordner (`fund`); Link fürs „In Outlook öffnen“
    const wahl = lebend.filter((h) => zurueck.includes(h.parentFolderId ?? ""));
    return { ort: "mehrere", ...(wahl.length === 1 ? { fund: wahl[0] } : {}), treffer: lebend.length, link: (wahl.length === 1 ? wahl[0] : lebend[0])!.webLink };
  }
  const fund = lebend[0]!;
  const destId = dest ? await idOf(dest) : null;
  if (dest && (fund.parentFolderId === destId || fund.parentFolderId === dest)) return { ort: "ziel", fund, treffer: 1 };
  if (zurueck.includes(fund.parentFolderId ?? "")) return { ort: "zurueck", fund, treffer: 1 };
  return { ort: "anders", fund, ordner: (fund.parentFolderId ? (await ordner(fund.parentFolderId))?.name : undefined) ?? "", treffer: 1 };
}

/** Prüffenster nach unklarem Ausgang: so lange sucht der Abgleich die gesendete Kopie, bevor er erneut sendet (ungemessen) */
export const PRUEF_FENSTER_MS = 2 * 60_000;

/** Abstand der Suchen im Prüffenster */
export const PRUEF_TAKT_MS = 30_000;

/**
 * Gesendete Kopie der Mail in Outlook („Gesendete Elemente“ bzw. „Postausgang“), gesucht über die berg:work-ID
 * (erweiterte Eigenschaft, bleibt beim Senden erhalten) und die Message-ID des Versuchs (bzw. die aus der berg:work-ID,
 * #221) – nie über die Graph-ID (die ändert sich beim Verschieben nach „Gesendete Elemente“). Nur ein Fund zählt.
 */
async function gesendeteKopie(x: Exec, base: string, address: string, m: MailMessage, messageId: string | undefined): Promise<{ id: string; changeKey?: string; webLink?: string; ort: string } | null> {
  type Hit = { id: string; changeKey?: string; webLink?: string; isDraft?: boolean; parentFolderId?: string };
  const folderId = async (name: string) => (await x.call<{ id?: string }>({ method: "GET", path: `${base}/mailFolders/${name}?$select=id` }, [404])).body?.id;
  const eigene: Hit[] = await findMessages(x, base, m.id);
  const kandidaten: Hit[] = [
    ...eigene,
    ...(messageId ? await findByMessageId(x, base, messageId) : []),
    ...(await findByMessageId(x, base, draftMessageId(m.id, address))),
  ].filter((f) => f.isDraft === false);
  if (!kandidaten.length) return null;
  // nur „Gesendete Elemente“ bzw. „Postausgang“ zählen – nie eine eingegangene Mail mit gleicher Kennung
  const gesendet = await folderId("sentitems");
  const postausgang = await folderId("outbox");
  const hit = kandidaten.find((f) => f.parentFolderId && f.parentFolderId === gesendet) ?? kandidaten.find((f) => f.parentFolderId && f.parentFolderId === postausgang);
  if (!hit) {
    // gesendete Kopie inzwischen woanders (z. B. im Projektordner, #401): nur über die berg:work-ID, die trägt keine
    // eingegangene Mail
    const verschoben = kandidaten.find((f) => eigene.some((e) => e.id === f.id));
    return verschoben ? { id: verschoben.id, changeKey: verschoben.changeKey, webLink: verschoben.webLink, ort: "einem anderen Ordner" } : null; // i18n-ignore (Protokoll)
  }
  return { id: hit.id, changeKey: hit.changeKey, webLink: hit.webLink, ort: hit.parentFolderId === gesendet ? "Gesendete Elemente" : "Postausgang" }; // i18n-ignore (Protokoll: Ort der gesendeten Kopie)
}

/**
 * Spur eines Sendeauftrags aus einem älteren Stand (#401), bevor er sendet:
 * - `gesendet`: eine Kopie mit dieser berg:work-ID bzw. Message-ID ist kein Entwurf mehr
 * - `entwurf`: der Entwurf liegt noch in Outlook → nie gesendet, dieser Entwurf geht hinaus
 * - `weg`: der bekannte Entwurf ist verschwunden – gesendet oder von Hand gelöscht; oder Zweifel ohne Entwurf (unten)
 * - `nie`: Auftrag mit keinerlei Spur in Outlook (App vor dem Senden beendet, offline geschrieben)
 */
async function sendeSpur(x: Exec, base: string, address: string, m: MailMessage, op: GraphOp): Promise<{ art: "gesendet" | "entwurf" | "weg" | "nie"; id?: string }> {
  const treffer = [...(await findMessages(x, base, m.id)), ...(await findByMessageId(x, base, draftMessageId(m.id, address)))];
  // i18n-ignore (Zustandscode, nicht für Nutzer)
  if (treffer.some((f) => f.isDraft === false)) return { art: "gesendet" };
  if (treffer[0]) return { art: "entwurf", id: treffer[0].id };
  const bekannt = [m.graph?.id, typeof op.data?.draftId === "string" ? op.data.draftId : undefined].filter((v): v is string => !!v);
  for (const id of new Set(bekannt)) {
    const res = await x.call<{ isDraft?: boolean }>({ method: "GET", path: `${base}/messages/${id}?$select=id,isDraft` }, [404]);
    // i18n-ignore (Zustandscode, nicht für Nutzer)
    if (res.status !== 404) return res.body?.isDraft === false ? { art: "gesendet" } : { art: "entwurf", id };
  }
  // nachgereiht und nichts zu finden: normal nie gesendet (vor der Anmeldung geschrieben). Zweifel, wenn die Mail alt ist
  // (Stand aus einer Sicherung, Kopie inzwischen gelöscht) oder ganz frisch und dieser Speicher keinen Merker zusagt
  const alter = (x.ctx.now?.() ?? Date.now()) - Date.parse(m.date);
  const zweifel = !!op.data?.[NACHGEREIHT] && (alter > ALTER_STAND_MS || (alter < PRUEF_FENSTER_MS && !x.ctx.merkerDauerhaft));
  // i18n-ignore (Zustandscode, nicht für Nutzer)
  return { art: bekannt.length || zweifel ? "weg" : "nie" };
}

// ---------------------------------------------------------------- Mail

/**
 * ImmutableId bleibt auch nach einer Wiederherstellung gültig. Vor permanentDelete deshalb den tatsächlichen
 * Ordner prüfen. Je Paket bis 19 Nachrichten und einmal der Papierkorb desselben Postfachs (#417).
 */
async function permanentDelete(x: Exec, op: GraphOp): Promise<ExecResult> {
  const warten = (): ExecResult => ({ status: "retry", error: tr("sync.mailIsChangingRightNow") });
  const box = x.s.mailboxes.find((b) => b.id === op.data?.mailboxId);
  if (!box || !op.data?.graphId || (op.data.address && klein(box.address) !== klein(op.data.address))) return warten();
  const { base } = x.mailbox(box.id);
  const { faellig, gelesen }: NonNullable<typeof x.ctx.papierkorb> = x.ctx.papierkorb ?? { faellig: [op], gelesen: new Map() };
  const zeit = Date.now();
  const alt = gelesen.get(op);
  if (!alt || zeit - alt.zeit > 5000 || zeit < alt.zeit) {
    const paket = faellig.filter((o) => o.kind === "mail.delete" && o.data?.permanent && o.data.mailboxId === box.id).slice(0, 19);
    const status: number[] = [];
    const [korb, ...mails] = await batchGet<{ id?: string; parentFolderId?: string }>(x.t, [
      `${base}/mailFolders/deleteditems?$select=id,parentFolderId`,
      ...paket.map((o) => `${base}/messages/${o.data!.graphId}?$select=id,parentFolderId`),
    ], undefined, undefined, status);
    paket.forEach((o, i) => gelesen.set(o, {
      zeit, papierkorb: korb?.id, wurzel: korb?.parentFolderId, fehlt: status[i + 1] === 404,
      ordner: mails[i]?.id === o.data!.graphId ? mails[i]?.parentFolderId : undefined,
    }));
  }
  const stand = gelesen.get(op);
  gelesen.delete(op);
  if (stand?.fehlt) return done();
  if (!stand?.papierkorb || !stand.ordner) return warten();
  let id = stand.ordner;
  const besucht = new Set<string>();
  while (id !== stand.papierkorb) {
    if (id === stand.wurzel) return done(); // zurückgeholt, der nächste Abgleich zeigt sie wieder
    if (besucht.has(id) || besucht.size >= 64) return warten();
    besucht.add(id);
    const r = await x.call<{ parentFolderId?: string }>({ method: "GET", path: `${base}/mailFolders/${id}?$select=parentFolderId` }, [404]);
    if (r.status === 404 || !r.body?.parentFolderId) return warten();
    id = r.body.parentFolderId;
  }
  // Den geprüften Ordner auch im Schreibpfad nennen. Kein Ausweichen auf die postfachweite Kennung bei 404.
  await x.call({ method: "POST", path: `${base}/mailFolders/${stand.ordner}/messages/${op.data.graphId}/permanentDelete`, once: true }, [404]);
  return done();
}

function flagOf(m: MailMessage) {
  if (m.done) return { flagStatus: "complete" };
  if (!m.flagged) return { flagStatus: "notFlagged" };
  if (!m.flagDue) return { flagStatus: "flagged" };
  return { flagStatus: "flagged", startDateTime: toGraphTime(fromDayKey(m.flagDue).toISOString()), dueDateTime: toGraphTime(fromDayKey(m.flagDue).toISOString()) };
}

/** Entwurfsfelder; `html` = ganzer HTML-Körper (eigener Teil + Verlauf), sonst Klartext wie bisher */
function draftBody(m: MailMessage, html?: string) {
  return {
    subject: m.subject,
    body: html !== undefined ? { contentType: "html", content: html } : { contentType: "text", content: m.body },
    toRecipients: m.to.map(toRecipient),
    ccRecipients: m.cc.map(toRecipient),
    bccRecipients: (m.bcc ?? []).map(toRecipient),
    singleValueExtendedProperties: extProps(m.id),
  };
}

/** HTML-Körper eines Outlook-Entwurfs (HTML erbeten: der Client fragt sonst Text an, cid-Verweise gingen verloren) */
async function draftHtmlOf(x: Exec, base: string, id: string): Promise<string | null> {
  const res = await x.call<{ body?: { contentType?: string; content?: string } }>({ method: "GET", path: `${base}/messages/${id}?$select=body`, headers: { prefer: 'outlook.body-content-type="html"' } }, [404]);
  if (res.status === 404) return null;
  return res.body?.body?.contentType?.toLowerCase() === "html" ? res.body.body.content ?? "" : null;
}

/** Unsichtbare Marke vor dem Verlauf, wie Outlook im Web sie setzt (spätere Speichern finden den eigenen Teil) */
const APPEND_MARK = '<div id="appendonsend"></div>';

/** Steht etwas darin (Text oder Bild)? */
const hasContent = (html: string) => !!htmlToText(html).trim() || /<img\b/i.test(html);

/** Verlauf ab der ersten Marke im eigenen Körper vorhanden und nicht leer? */
function historyKept(doc: string): boolean {
  const inner = bodyInner(doc);
  const at = quoteStart(inner);
  return at >= 0 && hasContent(inner.slice(at));
}

/**
 * Ganzer HTML-Körper für eine in berg:work geschriebene HTML-Mail (#177, #187). Belegt ist nur: createReply/createForward
 * legen einen Entwurf mit dem Original an (Microsoft-Doku); welche Marken Exchange in den Körper schreibt, nicht. Darum:
 * - `fresh` (eben angelegt): der ganze Körper ist Verlauf – eigener Teil davor, Marke dazwischen, nichts ersetzt
 * - später (Speichern, Senden): Verlauf ab der ersten erkannten Marke bzw. Trennlinie mit „Von:/From:“ bleibt
 * - nichts erkennbar: Verlauf neu aus dem echten HTML des Originals (cid-Bilder bleiben verwiesen)
 * - noch kein Entwurf und kein Original-HTML (geteilte Kopie): Verlauf aus dem Text des Originals (#371)
 * Ist der Verlauf so nicht sicher (leerer Entwurf, Original unbekannt, Verlauf nach dem Einsetzen leer), liefert es
 * `null` mit Grund: dann geht die Mail als Klartext mit eigenem Zitat – der geprüfte Weg von vor #177 (Rückmeldung
 * 27.11.2026: belegt ist der Empfängerweg nur am Mock, kein halbes HTML senden).
 */
async function fullHtml(x: Exec, m: MailMessage, base: string, draftId: string | null, fresh = false): Promise<{ html: string } | { fallback: string }> {
  const own = m.html ?? "";
  if (!m.quoted) return { html: wrapHtml(own) };
  const current = draftId ? await draftHtmlOf(x, base, draftId) : null;
  const parent = m.inReplyTo ? x.s.mails.find((o) => o.id === m.inReplyTo) : undefined;
  const checked = (doc: string, how: string) => (historyKept(doc) ? { html: doc } : { fallback: `${how}: history empty after insert` });
  if (current !== null && fresh) {
    const inner = bodyInner(current);
    if (!hasContent(inner)) return { fallback: "fresh draft without history" };
    // Beginnt der Entwurf nicht mit einem erkennbaren Verlauf (Kopf fehlt), Outlooks Kopf davor – sonst fände ein
    // späteres Speichern den Anfang nicht oder hielte einen verschachtelten Verlauf im Original dafür
    const at = quoteStart(inner);
    const head = at >= 0 && !hasContent(inner.slice(0, at)) ? "" : parent ? quoteHeadHtml(parent) : APPEND_MARK;
    return checked(spliceBody(current, `${own}${head}${inner}`), "fresh");
  }
  if (current !== null && quoteStart(bodyInner(current)) >= 0) return checked(spliceOwn(current, own), "splice");
  if (!parent) return { fallback: "original unknown" };
  const original = parent.graph && !parent.shared ? await draftHtmlOf(x, x.mailbox(parent.mailboxId).base, parent.graph.id) : null;
  if ((original === null || !hasContent(bodyInner(original))) && current === null && hasContent(textToHtml(parent.body))) {
    // Noch kein Entwurf in Outlook und kein Original-HTML (Antwort auf die geteilte Kopie eines Kollegen: MIME-Entwurf,
    // Original im fremden Postfach): Verlauf aus dem bekannten Text des Originals – derselbe Inhalt wie im Klartext-Zitat,
    // der eigene Teil bleibt HTML (#371, Rückmeldung 17.12.2026: solche Antworten gingen ganz als Klartext, Formatierung und
    // Signaturbilder weg; ohne Marke fiel danach jedes Speichern ebenso zurück). Ein Entwurf, dem in Outlook die Marke
    // genommen wurde, bekommt keinen Verlauf zurück (Rückfall unten wie bisher).
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "mail", `Verlauf im Entwurf #${kurz(m.id)} aus dem Text des Originals (kein Original-HTML${parent.shared ? ", geteilte Kopie" : ""})`);
    return checked(wrapHtml(`${own}${quoteHtml(parent)}`), "text rebuild");
  }
  if (original === null || !hasContent(bodyInner(original))) return { fallback: current === null ? "no draft html, no original html" : "no history mark, no original html" };
  return checked(wrapHtml(`${own}${quoteHtml(parent, original)}`), "rebuild");
}

/**
 * HTML-Körper oder – Verlauf nicht sicher – Klartext (undefined), mit Protokollzeile (nur Grund und Kurz-ID). Der
 * Klartext ist `m.body`: eigener Text samt Zitat „> …“ wie vor #177.
 */
async function htmlOrText(x: Exec, m: MailMessage, base: string, draftId: string | null, fresh = false): Promise<string | undefined> {
  if (m.html === undefined) return undefined;
  const got = await fullHtml(x, m, base, draftId, fresh);
  if ("html" in got) return got.html;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "mail", `Verlauf im Entwurf #${kurz(m.id)} nicht sicher erkannt (${got.fallback}), Mail geht als Klartext mit Zitat`);
  return undefined;
}

/** Inhalt von <body> eines Dokuments ersetzen (Kopf mit Stilen bleibt) */
function spliceBody(doc: string, inner: string): string {
  const open = /<body\b[^>]*>/i.exec(doc);
  if (!open) return wrapHtml(inner);
  const start = open.index + open[0].length;
  const close = doc.slice(start).search(/<\/body\s*>/i);
  return `${doc.slice(0, start)}${inner}${close >= 0 ? doc.slice(start + close) : "</body></html>"}`;
}

/**
 * Versand wie 0.1.41 (Schalter aus): Klartext (`body` = eigener Text samt Signatur als Text und „> “-Zitat), ohne
 * eingebettete Bilder – die Bilder des Editors und der Signatur gehen nicht mit
 */
const asPlainMail = (m: MailMessage): MailMessage => {
  const { html: _html, ...rest } = m;
  void _html;
  return { ...rest, attachments: m.attachments.filter((a) => !a.inline) };
};

/** Weiterleitung: Betreff „WG:“ oder Anhänge des Originals dabei (Betreff geändert, Mail #3) */
function isForward(m: MailMessage, original: MailMessage): boolean {
  const carries = m.attachments.some((a) => a.graph && original.attachments.some((o) => o.graph?.id === a.graph!.id));
  return /^(wg|fw|fwd)\s*:/i.test(m.subject) || carries;
}

/**
 * Klartext-Weiterleitung (Vorlage, Schnittstelle) einer Mail mit eingebetteten Bildern: geht als HTML, eigener Text
 * davor – sonst hingen die Bilder des Originals unverwiesen am Entwurf und kämen beim Empfänger als normale Anhänge an
 * (Rückmeldung 25.11.: eingebettete Bilder sollen an ihrer Stelle bleiben, #187). Antworten bleiben Klartext.
 */
function withPlainForwardHtml(x: Exec, m: MailMessage): MailMessage {
  if (m.html !== undefined || !m.inReplyTo) return m;
  const original = x.s.mails.find((o) => o.id === m.inReplyTo && o.graph);
  if (!original || original.shared || original.mailboxId !== m.mailboxId || !original.attachments.some((a) => a.inline) || !isForward(m, original)) return m;
  const q = quote(original);
  const own = (m.body.endsWith(q) ? m.body.slice(0, m.body.length - q.length) : splitQuotedText(m.body).own).replace(/\s+$/, "");
  return { ...m, html: textToHtml(own), quoted: true };
}

/** Entwurf anlegen oder aktualisieren; Antworten/Weiterleitungen über createReply/createForward (Unterhaltung bleibt) */
/** `messageId`: neu angelegter Entwurf bekommt diese Message-ID (erneutes Senden nach unklarem Ausgang: dieselbe wie zuvor) */
async function ensureDraft(x: Exec, mail: MailMessage, messageId?: string, eigen: Eigen = {}): Promise<DraftRef> {
  // mit Message-ID (Senden nach unklarem Ausgang): den Entwurf von damals über die berg:work-ID wieder aufnehmen
  const ref = await ensureDraftInner(x, mail, !!messageId, eigen);
  if (!messageId || !ref.created || ref.internetMessageId === messageId) return ref;
  const { base } = x.mailbox(mail.mailboxId);
  // außenwirkung: keine Post (eigener Entwurf) – dieselbe Message-ID wie beim ersten Versuch
  const res = await x.call<{ changeKey?: string; internetMessageId?: string }>({ method: "PATCH", path: `${base}/messages/${ref.id}`, body: { internetMessageId: messageId } }, [400, 403, 409]);
  // abgelehnt bzw. nicht übernommen: gesendet wird nur nach ausdrücklichem „Trotzdem senden“ – dann mit der ID von Exchange
  if (res.status >= 300 || (res.body?.internetMessageId && res.body.internetMessageId !== messageId)) return { ...ref, messageIdUebernommen: false };
  return { ...ref, changeKey: res.body?.changeKey ?? ref.changeKey, internetMessageId: res.body?.internetMessageId ?? messageId };
}

/**
 * Entwurf idempotent anlegen (#283): `known` = Graph-ID eines früheren Versuchs desselben Auftrags (am Auftrag gemerkt);
 * `gemerkt` hält eine neue Graph-ID sofort nach dem Anlegen fest – scheitert danach etwas (Anhänge, Körper), nimmt der
 * nächste Versuch diesen Entwurf statt einen weiteren anzulegen
 */
type Eigen = { known?: string; gemerkt?: (id: string) => Promise<unknown>; /** vor dem Senden prüfen; `nachgesehen`: gesendete Kopie schon gesucht */ senden?: { nachgesehen: boolean } };

/** Mail, auf die diese antwortet bzw. die sie weiterleitet */
const vorlageVon = (x: Exec, m: MailMessage) => {
  const original = m.inReplyTo ? x.s.mails.find((o) => o.id === m.inReplyTo && o.graph && !o.shared) : undefined;
  return { original, weiter: !!original && isForward(m, original) };
};

/** Vor dem Schreiben am Entwurf merken: bricht danach etwas ab, sagt der gemerkte Text nichts mehr darüber, wer ihn geändert hat */
const merkeUnterwegs = (x: Exec, id: ID) =>
  x.ctx.merke?.({ apply: (s) => patchItem(s.mails, id, (y) => void (y.graph?.entwurf && (y.graph.entwurf = { ...y.graph.entwurf, unterwegs: true }))), nurAuftrag: true });

/** Mail, wie sie hinausgeht: ohne App-Links nach außen (#283), Klartext-Schalter, Weiterleitung aus Klartext als HTML */
const wieGeschrieben = (x: Exec, mail: MailMessage) => forOutside(x.s, x.ctx.plainMail?.() ? asPlainMail(mail) : withPlainForwardHtml(x, mail));

/** Muss der Text geschrieben werden? Aus Outlook übernommener bleibt dort, wie er ist – samt Formatierung */
function textSchreiben(x: Exec, stand: EntwurfStand | undefined, mail: MailMessage, m: MailMessage): boolean {
  if (!stand || eigenerTextGeaendert(stand, mail)) return true;
  if (stand.form) return stand.form !== eigenSumme(m);
  return !!x.ctx.plainMail?.() || eigenSumme(forOutside(x.s, mail)) !== eigenSumme(mail);
}

/**
 * Vorhandenen Entwurf ändern: frisch lesen, fremde Änderungen übernehmen (Speichern) bzw. anhalten (Senden) und nur schreiben,
 * was in der App geändert wurde, mit If-Match. `null` = Entwurf gibt es unter dieser Kennung nicht
 */
async function schreibeEntwurf(x: Exec, original: MailMessage, base: string, id: string, eigen: Eigen): Promise<DraftRef | null> {
  const verknuepft = id === original.graph?.id;
  const gemerkt = verknuepft && original.graph!.entwurf?.box === original.mailboxId ? original.graph!.entwurf : undefined;
  // Kennung dauerhaft abgelehnt: wie bei Kontakten und Kategorien erst nach `KENNUNG_MS` einmal ohne If-Match
  const schutz = x.op ? kennungsSchutz(x.op, x.ctx) : null;
  let abgelehnt: string | undefined;
  for (let i = 0; ; i += 1) {
    let f = await leseEntwurf(x, base, id);
    if (f && abgelehnt !== undefined && f.fassung === abgelehnt) {
      await new Promise<void>((r) => setTimeout(r, nachlesen.ms));
      f = await leseEntwurf(x, base, id);
    }
    if (!f) {
      if (!gemerkt) return null;
      // bekannter Entwurf verschwunden: nie still neu anlegen und senden, er kann anderswo gesendet worden sein
      if (eigen.senden) {
        if (!eigen.senden.nachgesehen) throw new Angehalten("gone");
        return null;
      }
      const kopie = await gesendeteKopie(x, base, x.mailbox(original.mailboxId).address, original, undefined);
      const dort = kopie && (await leseEntwurf(x, base, kopie.id));
      if (dort) throw new Angehalten("sent", { ...dort, isDraft: false }, [], gemerkt);
      return null;
    }
    if (f.isDraft === false) throw new Angehalten("sent", f, [], gemerkt);
    let mail = original;
    let m = wieGeschrieben(x, mail);
    const ordne = () => ordneAnhaenge(x, m, base, f!, gemerkt, { frisch: false, ...vorlageVon(x, m), bytes: (a) => anhangBytes(x, m, a) });
    let zu = await ordne();
    const geprueft = await pruefeVorher(x, mail, base, f, zu, gemerkt, !verknuepft || !original.graph?.etag);
    let stand = gemerkt;
    let fremd: DraftRef["fremd"];
    if (geprueft.f !== f) {
      f = geprueft.f;
      zu = await ordne();
    }
    // Hier nur formatiert: Hat Outlook den Text geändert (auch nur ein Vorzeichen) oder ein Linkziel ersetzt, das der
    // Textvergleich nicht sieht? Dann nicht schreiben, der Weg „In Outlook geändert“ (#427 F1/F2). Eine neue Fassung ohne
    // Inhaltsänderung (eigener Anhang, Exchange bearbeitet nach) zählt nicht
    if (gemerkt && nurFormatiert(geprueft.stand, mail)) {
      if (!geprueft.was.includes("text") && m.html !== undefined) {
        const roh = await x.call<{ body?: { content?: string } }>({ method: "GET", path: `${base}/messages/${id}?$select=body`, headers: { prefer: 'outlook.body-content-type="html"' } }, [404]);
        if (roh.status !== 404 && linkErsetzt(roh.body?.body?.content ?? "", m.html)) f = { ...f, linksAnders: true };
      }
      if (geprueft.was.includes("text") || f.linksAnders) throw new Angehalten("changed", f, geprueft.was.length ? geprueft.was : ["text"], geprueft.stand, zu.eigene);
    }
    if (geprueft.was.length) {
      if (eigen.senden) throw new Angehalten("changed", f, geprueft.was, geprueft.stand, zu.eigene);
      const neu = structuredClone(original);
      if (!zusammenfuehren(neu, geprueft.stand, f, zu.eigene)) throw new Angehalten("changed", f, geprueft.was, geprueft.stand, zu.eigene);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "mail", `Entwurf #${kurz(mail.id)}: in Outlook geändert (${geprueft.was.join(", ")}), übernommen`);
      fremd = { stand: geprueft.stand, f, eigene: zu.eigene };
      stand = neuerStand(neu, geprueft.stand, f, neu.mailboxId);
      mail = neu;
      m = wieGeschrieben(x, mail);
    }
    const mitText = textSchreiben(x, stand, mail, m);
    const html = mitText ? await htmlOrText(x, m, base, id) : undefined;
    const alles = draftBody(m, html);
    const body: Record<string, unknown> = {
      ...(m.subject.replace(/\s+/g, " ").trim() !== f.betreff.replace(/\s+/g, " ").trim() ? { subject: alles.subject } : {}),
      ...(mitText ? { body: alles.body } : {}),
      ...(!gleicheEmpfaenger(m.to, f.an, stand?.alias) ? { toRecipients: alles.toRecipients } : {}),
      ...(!gleicheEmpfaenger(m.cc, f.cc, stand?.alias) ? { ccRecipients: alles.ccRecipients } : {}),
      ...(!gleicheEmpfaenger(m.bcc, f.bcc, stand?.alias) ? { bccRecipients: alles.bccRecipients } : {}),
    };
    if (!stand?.kennung || Object.keys(body).length) body.singleValueExtendedProperties = alles.singleValueExtendedProperties;
    const ref = { id, created: !verknuepft, mail, fremd, vorher: { f, zu, stand }, ...(mitText ? {} : { stand }) };
    const unberuehrt = { ...ref, changeKey: f.fassung, webLink: f.webLink, internetMessageId: f.internetMessageId, antwort: { ...f, html: false } };
    if (!Object.keys(body).length) return unberuehrt;
    if (verknuepft && mitText) await merkeUnterwegs(x, m.id);
    await schutz?.gelesen(f.fassung);
    const res = await x.call<{ changeKey?: string; webLink?: string; internetMessageId?: string }>({ method: "PATCH", path: `${base}/messages/${id}`, body, headers: ifMatch(f.fassung, abgelehnt, i, "mail.draft", !!schutz?.ohneErlaubt(f.fassung)) }, [404, 412]);
    if (res.status === 412) {
      abgelehnt = f.fassung;
      if (i < VERSUCHE - 1) continue;
      await schutz?.abgelehnt(f.fassung);
      throw new Stop({ status: "retry", error: tr("sync.mailIsChangingRightNow") });
    }
    if (res.status === 404) continue;
    return { ...ref, changeKey: res.body?.changeKey, webLink: res.body?.webLink ?? f.webLink, html, internetMessageId: res.body?.internetMessageId ?? f.internetMessageId, antwort: antwortVon(res.body) };
  }
}

async function ensureDraftInner(x: Exec, mail: MailMessage, wiederaufnehmen = false, eigen: Eigen = {}): Promise<DraftRef> {
  // außenwirkung: Empfänger außerhalb des Unternehmens – bekommen keine App-Links (`bergwork://`), nur den Titel (#283)
  const m = forOutside(x.s, x.ctx.plainMail?.() ? asPlainMail(mail) : withPlainForwardHtml(x, mail));
  const { base } = x.mailbox(m.mailboxId);
  for (const id of new Set([m.graph?.id, eigen.known].filter((v): v is string => !!v))) {
    const ref = await schreibeEntwurf(x, mail, base, id, eigen);
    if (ref) return ref;
  }
  const merke = async (id: string) => {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "mail", `Entwurf #${kurz(m.id)} in Outlook angelegt (#${kurz(id)})${eigen.gemerkt ? ", Graph-ID gemerkt" : ""}`);
    // Merken gescheitert: nicht weitermachen (#293) – sonst legte der nächste Versuch ohne die ID einen weiteren Entwurf an.
    // Als unklarer Ausgang wiederholt: dann sucht der Auftrag den Entwurf über die Bergwork-ID (`findMessages`) und nimmt ihn
    if (eigen.gemerkt) {
      try {
        await eigen.gemerkt(id);
      } catch (e) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "mail", `Entwurf #${kurz(m.id)}: Graph-ID nicht gemerkt (${e instanceof Error ? e.message.slice(0, 80) : "?"}) – gestoppt, nächster Versuch sucht ihn über die Bergwork-ID`);
        throw new Stop({ status: "retry", error: tr("sync.draftNotRemembered"), unknown: true });
      }
    }
  };
  if (x.ctx.unknown || wiederaufnehmen) {
    // nur Entwürfe: die gesendete Kopie trägt dieselbe Bergwork-ID (sonst schlüge das Bearbeiten fehl → „nicht gesendet“)
    const found = (await findMessages(x, base, m.id)).find((f) => f.isDraft !== false && !mail.alteEntwuerfe?.some((a) => a.graph.id === f.id));
    if (found) {
      relinked("mail.draft", m.id, found.id);
      await merke(found.id);
      const ref = await schreibeEntwurf(x, mail, base, found.id, eigen);
      if (ref) return { ...found, ...ref, created: true };
    }
  }
  const original = m.inReplyTo ? x.s.mails.find((o) => o.id === m.inReplyTo && o.graph) : undefined;
  const sharedParent = m.inReplyTo ? x.s.mails.find((o) => o.id === m.inReplyTo && o.shared) : undefined;
  let created: { id: string; changeKey?: string; webLink?: string };
  let html: string | undefined;
  let fresh = false;
  let leer = false;
  let antwort: DraftRef["antwort"];
  if (sharedParent) {
    // Antwort auf eine geteilte Projektmail (Original im Postfach eines Kollegen): als MIME-Entwurf, damit
    // In-Reply-To/References stimmen und der Empfänger die Antwort im selben Verlauf sieht
    const { address } = x.mailbox(m.mailboxId);
    const headers = replyHeaders(x.s, sharedParent);
    // Message-ID aus der Bergwork-ID (#221): MIME trägt keine Eigenschaften, die Bergwork-ID folgt erst im PATCH danach.
    // Ging die Antwort auf das Anlegen verloren, findet der nächste Versuch den Entwurf über die Message-ID – sonst
    // läge ein zweiter Entwurf in den eigenen Entwürfen
    const messageId = draftMessageId(m.id, address);
    const earlier = x.ctx.unknown ? (await findByMessageId(x, base, messageId)).find((f) => f.isDraft !== false) : undefined;
    if (earlier) {
      relinked("mail.draft (MIME)", m.id, earlier.id);
      created = earlier;
      await merke(created.id);
    } else {
      const { buildMime } = await import("./mime");
      const mime = buildMime({ from: { name: m.from.name, email: m.from.email || address }, to: m.to, cc: m.cc, bcc: m.bcc, subject: m.subject, body: m.body, messageId, inReplyTo: headers.inReplyTo, references: m.references?.length ? m.references : headers.references });
      // außenwirkung: keine Post (Entwurf im eigenen Postfach) – Nutzer antwortet auf eine geteilte Projektmail
      // once (#269): ein zweiter Entwurf läge sichtbar in den Entwürfen; nach unklarem Ausgang findet ihn die Message-ID
      created = (await x.call({ method: "POST", path: `${base}/messages`, bodyText: textToBase64(mime), contentType: "text/plain", once: true })).body;
      fresh = true;
      await merke(created.id);
    }
    // Bergwork-ID nachtragen: ohne sie ordnet der Abgleich den Entwurf nicht zu; HTML-Mail: Körper als HTML (Kopfzeilen
    // der Antwort bleiben, sie hängen am Entwurf, nicht am Körper)
    html = await htmlOrText(x, m, base, null);
    // außenwirkung: keine Post (eigener Entwurf)
    const nachtrag = await x.call({ method: "PATCH", path: `${base}/messages/${created.id}`, body: { singleValueExtendedProperties: extProps(m.id), ...(html !== undefined ? { body: { contentType: "html", content: html } } : {}) } }).catch((e: unknown) => {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "mail", `Bergwork-ID am MIME-Entwurf #${kurz(m.id)} nicht nachgetragen (${e instanceof Error ? e.message.slice(0, 80) : "?"})`);
    });
    antwort = nachtrag ? antwortVon(nachtrag.body) : undefined;
  } else if (original?.graph && original.mailboxId === m.mailboxId) {
    const action = isForward(m, original) ? "createForward" : "createReply";
    // Bergwork-ID gleich beim Anlegen (Graph: `message` mit schreibbaren Eigenschaften): ging die Antwort verloren, findet
    // der nächste Versuch den Entwurf über sie (vorher erst im PATCH danach – ein zweiter Entwurf blieb in Outlook liegen)
    // außenwirkung: keine Post (Entwurf im eigenen Postfach) – Nutzer schreibt eine Antwort bzw. Weiterleitung
    // once (#269): nach unklarem Ausgang findet die Bergwork-ID den Entwurf (`findMessages` oben)
    created = (await x.call({ method: "POST", path: `${base}/messages/${original.graph.id}/${action}`, body: { message: { singleValueExtendedProperties: extProps(m.id) } }, once: true })).body;
    fresh = true;
    await merke(created.id);
    // HTML-Mail: Outlooks Entwurf behält Verlauf und eingebettete Bilder, der eigene Teil kommt davor (#187)
    html = await htmlOrText(x, m, base, created.id, true);
    created = (await x.call({ method: "PATCH", path: `${base}/messages/${created.id}`, body: draftBody(m, html) })).body ?? created;
    antwort = antwortVon(created);
  } else {
    html = await htmlOrText(x, m, base, null);
    // außenwirkung: keine Post (Entwurf im eigenen Postfach, Bergwork-ID im Körper) – Nutzer schreibt bzw. speichert eine Mail
    // once (#269): nach unklarem Ausgang findet die Bergwork-ID den Entwurf (`findMessages` oben)
    created = (await x.call({ method: "POST", path: `${base}/messages`, body: draftBody(m, html), once: true })).body;
    antwort = antwortVon(created);
    leer = true;
    fresh = true;
    await merke(created.id);
  }
  // neu angelegt: Entwürfe früherer Versuche dieser Mail, deren Graph-ID verloren ging, sind verwaist (#283)
  if (fresh) await eigeneVerwaiste(x, base, m.id, created.id).catch((e: unknown) => {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "mail", `Entwürfe #${kurz(m.id)}: verwaiste nicht geprüft (${e instanceof Error ? e.message.slice(0, 80) : "?"})`);
  });
  return { ...created, created: true, html, frisch: fresh, antwort, ...(leer ? { leer: true as const } : {}) };
}

/** Größte Anhangsgröße für den einfachen Upload (Graph: unter 3 MB je Datei, darüber Upload-Sitzung) */
export const SIMPLE_ATTACHMENT_MAX = 3 * 1024 * 1024;

/** Größte Datei über eine Upload-Sitzung (Graph-Grenze für Outlook-Anhänge) */
export const LARGE_ATTACHMENT_MAX = 150 * 1024 * 1024;

/**
 * Anhänge des Outlook-Entwurfs an die Mail angleichen (Mail #3): Was schon am Entwurf liegt (gespeicherter Entwurf,
 * von createForward mitgebrachte Anhänge des Originals), bleibt; was in berg:work entfernt wurde, wird dort gelöscht
 * (eingebettete Signaturbilder bleiben); was fehlt, wird hochgeladen – auch Anhänge anderer Mails (Hineinziehen,
 * Weiterleiten als Antwort), deren Inhalt dafür aus Outlook geholt wird. Einfacher Upload bis unter 3 MB je Datei;
 * größere: ehrlicher Fehler (Upload-Sitzung folgt). `strict` (Senden): fehlender Inhalt ist ein Fehler, kein Auslassen.
 */
async function uploadAttachments(x: Exec, m: MailMessage, d: DraftRef, strict = false, stand?: EntwurfStand): Promise<{ atts: Record<ID, string>; bekannt: Set<string> }> {
  const { base } = x.mailbox(m.mailboxId);
  const messageId = d.id;
  const html = d.html;
  const out: Record<ID, string> = {};
  // eben gelesen bzw. eben neu angelegt: nicht noch einmal; was seitdem dazukam, zeigt die Prüfung nach dem Schreiben
  const f = d.vorher?.f ?? (d.leer ? { id: messageId, betreff: "", an: [], cc: [], bcc: [], text: "", anhaenge: [] } : await leseEntwurf(x, base, messageId));
  if (!f) throw new Stop({ status: "retry", error: tr("sync.mailIsChangingRightNow") });
  const present = f.anhaenge!;
  const bytesVon = new Map<ID, Promise<string | null>>();
  const bytesOf = (a: MailMessage["attachments"][number]) => bytesVon.get(a.id) ?? (bytesVon.set(a.id, anhangBytes(x, m, a)), bytesVon.get(a.id)!);
  // HTML-Mail: welche cid-Bilder der Körper verweist (eigene und die des Verlaufs)
  const refs = html !== undefined ? new Set(cidRefs(html)) : null;
  const zu = await ordneAnhaenge(x, m, base, f, stand, { frisch: !!d.frisch, html, ...vorlageVon(x, m), bytes: bytesOf });
  if (strict && zu.fremd.length) throw new Angehalten("changed", f, ["anhaenge"], unfertig(m, m, d, [...(stand?.anhaenge ?? []), ...present.filter((p) => !zu.fremd.includes(p))]), zu.eigene);
  for (const [a, p] of zu.eigene) out[a] = p;
  const claimed = new Set(zu.eigene.values());
  const todo = zu.fehlt;
  let removed = 0;
  const huge = todo.find((a) => a.size > LARGE_ATTACHMENT_MAX);
  if (huge) throw new Stop({ status: "failed", text: tr("sync.attachmentOverLimit", { name: huge.name }) });
  // ohne Upload-Sitzung (Transport kann es nicht) bleibt es bei der ehrlichen Meldung
  const big = x.t.uploadChunk ? undefined : todo.find((a) => a.size >= SIMPLE_ATTACHMENT_MAX);
  if (big) throw new Stop({ status: "failed", text: tr("sync.attachmentTooLarge", { name: big.name }) });
  // erst wenn alles Neue hochgeladen werden darf: was der Nutzer entfernt hat (fremde Anhänge bleiben immer)
  for (const p of zu.entfernt) {
    await x.call({ method: "DELETE", path: `${base}/messages/${messageId}/attachments/${p.id}` }, [404]);
    removed += 1;
  }
  let fetched = 0;
  for (const a of todo) {
    const bytes = await bytesOf(a);
    if (bytes !== null && !a.content && a.graph) fetched += 1;
    // leere Datei (Base64 "") ist ein Inhalt, wie beim Hochladen in eine Ablage (#372)
    if (bytes === null) {
      if (strict) throw new Stop({ status: "failed", text: tr("sync.attachmentMissing", { name: a.name }) });
      continue;
    }
    if (laenge(bytes) >= SIMPLE_ATTACHMENT_MAX && x.t.uploadChunk) {
      out[a.id] = await uploadLarge(x, base, messageId, a, base64ToBytes(bytes));
      continue;
    }
    const inline = a.inline && a.contentId ? { isInline: true, contentId: a.contentId } : {};
    // once (#269): doppelt ginge der Anhang zweimal an die Empfänger; der nächste Versuch gleicht mit dem Entwurf ab
    const res = await x.call({ method: "POST", path: `${base}/messages/${messageId}/attachments`, body: { "@odata.type": "#microsoft.graph.fileAttachment", name: a.name, contentType: a.mime, contentBytes: bytes, ...inline }, once: true });
    out[a.id] = res.body.id;
  }
  // Verlauf einer Antwort: createReply bringt die eingebetteten Bilder des Originals nicht mit – wie Outlook nachtragen
  if (refs?.size) {
    const kept = present.filter((p) => claimed.has(p.id) || p.isInline);
    const have = new Set(kept.filter((p) => p.contentId).map((p) => cidKey(p.contentId!)));
    for (const a of m.attachments) if (a.contentId) have.add(cidKey(a.contentId));
    // Outlook-Verweis „image001.png@01DA…“ auf ein Bild ohne passende contentId: hängt schon dran (Leser ordnet über
    // den Namen zu) – nicht noch einmal kopieren
    const named = (r: string) => kept.some((p) => p.name && r.startsWith(`${p.name.toLowerCase()}@`));
    const missing = [...refs].filter((r) => !have.has(r) && !named(r));
    if (missing.length) {
      const kopiert = await copyInlineImages(x, m, base, messageId, missing, rawCids(html!));
      fetched += kopiert.length;
      for (const id of kopiert) claimed.add(id);
    }
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (removed || fetched) appLog("info", "mail", `Entwurfsanhänge angeglichen: ${claimed.size} vorhanden, ${removed} entfernt, ${todo.length} hochgeladen (${fetched} aus anderer Mail geholt)`);
  // Senden nur mit Beleg: jeder Anhang hat eine ID am Entwurf (die Upload-Sitzung liefert sie nur über `Location`);
  // fehlt eine, am Entwurf nachsehen – sonst ginge die Mail ohne den Anhang hinaus
  const unproven = strict ? m.attachments.filter((a) => !out[a.id]) : [];
  if (unproven.length) {
    const listed = (await leseEntwurf(x, base, messageId))?.anhaenge ?? [];
    for (const a of unproven) {
      // nur neu Dazugekommenes: ein fremder Anhang gleichen Namens stand schon vorher da
      const hit = listed.find((p) => p.name === a.name && Math.abs(p.size - a.size) <= Math.max(16_384, a.size * 0.05) && !present.some((q) => q.id === p.id) && !Object.values(out).includes(p.id));
      if (!hit) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "mail", `Anhang nach dem Hochladen nicht am Entwurf (${unproven.length} von ${m.attachments.length})`);
        throw new Stop({ status: "failed", text: tr("sync.attachmentMissing", { name: a.name }) });
      }
      out[a.id] = hit.id;
    }
  }
  const weg = new Set(zu.entfernt.map((p) => p.id));
  const fremd = new Set(zu.fremd.map((p) => p.id));
  return { atts: out, bekannt: new Set([...present.map((p) => p.id).filter((id) => !weg.has(id) && !fremd.has(id)), ...claimed, ...Object.values(out).filter(Boolean)]) };
}

/** Inhalt eines Anhangs (Base64): lokal gespeichert, aus einer anderen Mail oder aus OneDrive; `null` = nicht zu bekommen */
async function anhangBytes(x: Exec, m: MailMessage, a: MailMessage["attachments"][number]): Promise<string | null> {
  if (a.content?.type === "text") return textToBase64(a.content.text);
  // Signaturbild: Inhalt steht in der Einrichtung (einstellungen.json), falls dieses Gerät es noch nicht gespeichert hat
  const lokal = a.content?.type === "blob" ? ((await x.ctx.blob?.(a.content.key)) ?? signatureImageData(x.s, a.content.key)?.data ?? null) : null;
  if (lokal !== null) return lokal;
  const andere = a.graph ? ((await sourceAttachmentBytes(x, m, a.graph.id)) ?? (await ausAltemEntwurf(x, m, a.graph.id))) : null;
  if (andere !== null || !a.source) return andere;
  // Projektdatei nur in OneDrive/SharePoint (Ablage hier nicht synchronisiert): Inhalt aus Microsoft 365 (#319)
  const res = await x.call<string>({ method: "GET", path: `/drives/${a.source.driveId}/items/${a.source.itemId}/content`, responseType: "base64", timeoutMs: 120_000 + Math.ceil(a.size / 16_384) * 1000 }, [403, 404]);
  const bytes = res.status === 200 && typeof res.body === "string" ? res.body : null;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog(bytes !== null ? "info" : "warn", "mail", `Anhang aus OneDrive ${bytes !== null ? `geholt: ${Math.round(a.size / 1024)} kB` : `nicht lesbar: HTTP ${res.status}`}`);
  return bytes;
}

/** Absender gewechselt: Anhang, der nur am Entwurf im bisherigen Postfach liegt */
async function ausAltemEntwurf(x: Exec, m: MailMessage, attachmentId: string): Promise<string | null> {
  for (const a of m.alteEntwuerfe ?? []) {
    const res = await x.call<string>({ method: "GET", path: `${x.mailbox(a.mailboxId).base}/messages/${a.graph.id}/attachments/${attachmentId}/$value`, responseType: "base64" }, [400, 403, 404]);
    if (res.status === 200 && typeof res.body === "string") return res.body;
  }
  return null;
}

type AmEntwurf = { id: string; name: string; size: number; isInline?: boolean; inline?: true; inhalt?: string };

/** Stand nach dem eigenen Schreiben aus der Antwort von Exchange, noch ohne Lesen; `mail` = im Zustand, `m` = wie geschrieben */
const unfertig = (mail: MailMessage, m: MailMessage, d: DraftRef, anhaenge: readonly AmEntwurf[], b: Pick<Gelesen, "betreff" | "an" | "cc" | "bcc"> = d.antwort ?? { betreff: m.subject, an: m.to, cc: m.cc, bcc: m.bcc ?? [] }): EntwurfStand => {
  const alias = { ...d.vorher?.stand?.alias, ...aliasVon([m.to, m.cc, m.bcc], [b.an, b.cc, b.bcc]) };
  const stand = standAus({ ...b, anhaenge: anhaenge.map((a) => ({ ...a, isInline: a.isInline ?? a.inline })) }, m.mailboxId, "", eigenSumme(mail), { form: eigenSumme(m), kennung: true, ...(Object.keys(alias).length ? { alias } : {}) });
  // Text nicht geschrieben: er gilt weiter wie zuvor (aus Outlook übernommen bzw. zuletzt geschrieben)
  if (d.stand) {
    stand.eigen = d.stand.eigen;
    for (const k of ["form", "klar"] as const) if (d.stand[k]) stand[k] = d.stand[k]!;
      else delete stand[k];
  }
  stand.unterwegs = true;
  return stand;
};

/**
 * Nach dem Schreiben lesen und mit der Antwort von Exchange vergleichen, nie mit der eigenen Eingabe: Exchange schreibt HTML um,
 * wandelt es anders in Text und ersetzt Adressen durch Hauptadressen. Der Text wird auf beiden Seiten in derselben Form gelesen.
 * `senden`: direkt vor dem Aufruf zählt eine Abweichung nur im Text nicht (nur Protokoll), falsch anzuhalten wiegt dort schwerer
 */
async function nachSchreiben(x: Exec, mail: MailMessage, d: DraftRef, a: { atts: Record<ID, string>; bekannt: Set<string> }, senden = false): Promise<{ f: Gelesen | null; stand: EntwurfStand; was: ReturnType<typeof abweichungen> }> {
  const m = wieGeschrieben(x, mail);
  const { base } = x.mailbox(m.mailboxId);
  const inhalt = new Map(m.attachments.flatMap((q) => (a.atts[q.id] && inhaltVon(q) ? [[a.atts[q.id]!, inhaltVon(q)!] as const] : [])));
  const pruefe = async () => {
    const alsHtml = senden && !!d.antwort?.html;
    const f = await leseEntwurf(x, base, d.id, alsHtml);
    const anhaenge: AmEntwurf[] = (f?.anhaenge ?? []).filter((p) => a.bekannt.has(p.id)).map((p) => ({ ...p, ...(inhalt.has(p.id) ? { inhalt: inhalt.get(p.id)! } : {}) }));
    for (const id of a.bekannt) if (f && !anhaenge.some((p) => p.id === id)) anhaenge.push({ id, name: "", size: 0 });
    const stand = unfertig(mail, m, d, anhaenge, d.antwort ?? f ?? undefined);
    for (const p of stand.anhaenge) if (inhalt.has(p.id)) p.inhalt = inhalt.get(p.id)!;
    const was = f ? abweichungen(stand, f, { attachments: [] }) : [];
    if (f && d.antwort) {
      const dort = d.antwort.html && !alsHtml ? ((await leseHtmlText(x, base, d.id)) ?? "") : f.text;
      if (textSumme(dort) !== textSumme(d.antwort.text) && lockerSumme(dort) !== lockerSumme(d.antwort.text)) was.push("text");
    }
    if (f && !was.includes("text")) {
      stand.text = textSumme(f.text);
      delete stand.unterwegs;
    } else if (f) {
      // nicht der eigene Text: beim nächsten Vergleich gilt er als fremd
      delete stand.unterwegs;
    }
    if (f?.fassung && !was.length) stand.fassung = f.fassung;
    return { f, stand, was };
  };
  let r = await pruefe();
  const schwer = () => r.was.some((w) => !senden || w !== "text");
  if (schwer() && r.f?.isDraft !== false) {
    // vielleicht noch die Fassung von vor dem eigenen Schreiben (graph/unterschied.ts)
    await new Promise<void>((ok) => setTimeout(ok, nachlesen.ms));
    r = await pruefe();
  }
  if (!senden) return r;
  if (!schwer()) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (r.was.length) appLog("info", "mail", `Senden #${kurz(m.id)}: Text in Outlook weicht vom eben geschriebenen ab, trotzdem gesendet`);
    return { ...r, was: [] };
  }
  // für die Anzeige als Klartext lesen, wie ihn auch der Abgleich bekommt
  const f = (await leseEntwurf(x, base, d.id)) ?? r.f;
  return { f, stand: { ...r.stand, unterwegs: true }, was: r.was.filter((w) => w !== "text") };
}

/**
 * Großer Anhang (ab 3 MB, bis 150 MB) über eine Upload-Sitzung (Mail #4): createUploadSession, dann Stücke mit
 * Content-Range an die vorab berechtigte uploadUrl (ohne Token). Liefert die Anhang-ID aus `Location` (sonst leer).
 * Abbruch mitten drin: Wiederholung legt eine neue Sitzung an (der Anhang entsteht erst mit dem letzten Stück).
 */
async function uploadLarge(x: Exec, base: string, messageId: string, a: MailMessage["attachments"][number], data: Uint8Array): Promise<string> {
  const session = (await x.call<{ uploadUrl: string }>({ method: "POST", path: `${base}/messages/${messageId}/attachments/createUploadSession`, body: { AttachmentItem: { attachmentType: "file", name: a.name, size: data.length, contentType: a.mime } } })).body;
  const last = await sendChunks(x, session.uploadUrl, data, a.name, "mail");
  return /attachments\('([^']+)'\)/.exec(last?.headers.location ?? "")?.[1] ?? "";
}

/**
 * Eingebettete Bilder des zitierten Originals an den Entwurf hängen (gleiche contentId, `isInline`), damit der Verlauf
 * beim Empfänger mit Bildern ankommt. Nur verwiesene; nicht auffindbare bleiben weg (Bild fehlte schon im Original).
 */
/** cid-Verweise im HTML: normalisiert (cidKey) → wie geschrieben (ohne „cid:“ und <>), für die contentId der Kopie */
function rawCids(html: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const hit of html.matchAll(/cid:([^"'\s)>]+)/gi)) {
    const raw = hit[1]!.replace(/&amp;/gi, "&").replace(/^(&lt;|<|%3C)/i, "").replace(/(&gt;|>|%3E)$/i, "");
    const key = cidKey(raw);
    if (!out.has(key)) out.set(key, raw);
  }
  return out;
}

async function copyInlineImages(x: Exec, m: MailMessage, base: string, messageId: string, missing: string[], raw: Map<string, string>): Promise<string[]> {
  const src = m.inReplyTo ? x.s.mails.find((o) => o.id === m.inReplyTo && o.graph && !o.shared) : undefined;
  if (!src?.graph) return [];
  const from = x.mailbox(src.mailboxId).base;
  type Listed = { id: string; name?: string; contentType?: string; isInline?: boolean };
  const listed = (await x.call<{ value?: Listed[] }>({ method: "GET", path: `${from}/messages/${src.graph.id}/attachments?$select=id,name,contentType,size,isInline` }, [404])).body?.value ?? [];
  const copied: string[] = [];
  const want = new Set(missing);
  for (const a of listed.filter((l) => l.isInline || /^image\//i.test(l.contentType ?? ""))) {
    if (!want.size) break;
    const full = await x.call<{ name?: string; contentType?: string; contentId?: string | null; contentBytes?: string }>({ method: "GET", path: `${from}/messages/${src.graph.id}/attachments/${a.id}` }, [404]);
    const f = full.status === 200 ? full.body : null;
    if (!f?.contentBytes) continue;
    // cid ohne passende contentId: Outlook nennt sie „image001.png@01DA…“ – über den Dateinamen zuordnen
    const key = [...want].find((r) => (f.contentId && cidKey(f.contentId) === r) || (f.name && r.startsWith(`${f.name.toLowerCase()}@`)));
    if (!key) continue;
    want.delete(key);
    // contentId genau wie im Text verwiesen (nicht die des Originals: über den Namen zugeordnet weicht sie ab)
    const neu = await x.call<{ id: string }>({ method: "POST", path: `${base}/messages/${messageId}/attachments`, body: { "@odata.type": "#microsoft.graph.fileAttachment", name: f.name ?? a.name ?? "image.png", contentType: f.contentType ?? a.contentType ?? "image/png", contentBytes: f.contentBytes, isInline: true, contentId: raw.get(key) ?? key } });
    copied.push(neu.body.id);
  }
  return copied;
}

/** Inhalt eines Anhangs einer anderen Mail (Weiterleiten, Hineinziehen) aus Outlook */
async function sourceAttachmentBytes(x: Exec, m: MailMessage, attachmentGraphId: string): Promise<string | null> {
  const src = x.s.mails.find((o) => o.id !== m.id && o.graph && !o.shared && o.attachments.some((a) => a.graph?.id === attachmentGraphId));
  if (!src?.graph) return null;
  const { base } = x.mailbox(src.mailboxId);
  const res = await x.call<string>({ method: "GET", path: `${base}/messages/${src.graph.id}/attachments/${attachmentGraphId}/$value`, responseType: "base64" }, [404]);
  return res.status === 200 ? res.body : null;
}

/** Senden gescheitert: Mail wieder als Entwurf (Outlook-Entwurf übernehmen, falls angelegt), Grund an der Mail */
/**
 * „Nicht sicher, ob gesendet“: nach unklarem Ausgang nichts gefunden (bzw. dieselbe Message-ID nicht möglich) – nie von
 * selbst erneut senden. Mail wieder als Entwurf mit Marke; „In Gesendete Elemente nachsehen“ oder „Trotzdem senden“
 * (Rückfrage). `sendUnklar` (Zeit, Message-ID) bleibt für „Trotzdem senden“.
 */
function nichtSicher(m: MailMessage): ExecResult {
  return {
    status: "done",
    keepMark: true,
    log: tr("sync.sendUnsureBack", { subject: m.subject || tr("common.noSubject") }),
    apply: (s) =>
      patchItem(s.mails, m.id, (y) => {
        y.isDraft = true;
        y.done = false;
        y.folderId = `${y.mailboxId}:drafts`;
        y.sendError = { at: new Date().toISOString(), text: tr("sync.sendUnsure"), unklar: true, unsicher: true };
        delete y.sendRetry;
        delete y.sendTrotzdem;
        delete y.sendAbgesetzt;
      }),
  };
}

/** `unklar`: ein Versuch dieser Mail endete ohne klare Antwort – „Erneut senden“ prüft dann zuerst (mail.send) */
function sendFailed(m: MailMessage, d: { id: string; changeKey?: string; webLink?: string } | undefined, atts: Record<ID, string>, text: string, unklar = false, stand?: EntwurfStand): ExecResult {
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "mail", `Senden gescheitert (${d ? "Entwurf in Outlook" : "kein Entwurf"}, ${m.attachments.length} Anhänge): ${text.replace(/\/users\/[^/ ]+/g, "/users/…")}`);
  return {
    status: "done",
    gescheitert: text,
    keepMark: true,
    log: tr("sync.notSentBack", { subject: m.subject || tr("common.noSubject") }),
    apply: (s) => {
      if (d) writeDraft(m.id, d, atts, stand)(s);
      patchItem(s.mails, m.id, (y) => {
        y.isDraft = true;
        y.done = false;
        y.folderId = `${y.mailboxId}:drafts`;
        y.sendError = { at: new Date().toISOString(), text, ...(unklar ? { unklar: true } : {}) };
        delete y.sendRetry;
        delete y.sendTrotzdem;
        delete y.sendAbgesetzt;
      });
    },
  };
}

// ---------------------------------------------------------------- Absender eines gespeicherten Entwurfs gewechselt (#423)

function vermerkeAlten(s: State, m: MailMessage, graph: NonNullable<MailMessage["graph"]>) {
  patchItem(s.mails, m.id, (y) => void (y.alteEntwuerfe = [...(y.alteEntwuerfe ?? []).filter((a) => a.graph.id !== graph.id), { mailboxId: m.mailboxId, graph }]));
}

/**
 * Alten Entwurf nur löschen, wenn er noch genau unsere Fassung ist. Vorher lesen: Dass Exchange If-Match beim Löschen beachtet,
 * ist nicht belegt. Liefert, ob er gelöscht wurde
 */
async function loescheUnsere(x: Exec, base: string, id: string, fassung: string): Promise<boolean> {
  const path = `${base}/messages/${id}`;
  const da = await x.call<{ changeKey?: string; isDraft?: boolean }>({ method: "GET", path: `${path}?$select=changeKey,isDraft` }, [404]);
  if (da.status !== 200 || da.body.isDraft !== true || da.body.changeKey !== fassung) return false;
  // außenwirkung: eigener Entwurf, im Firmenpostfach für Kollegen sichtbar (Gelöschte Elemente) – Nutzer hat den Absender gewechselt bzw. verworfen
  const res = await x.call({ method: "DELETE", path, headers: { "if-match": `W/"${fassung}"` } }, [404, 412]);
  return res.status >= 200 && res.status < 300;
}

/**
 * Die Mail liegt jetzt im neuen Postfach (bzw. ist gesendet): bisherige Entwürfe löschen, höchstens einmal und nur in unserer
 * letzten Fassung (#428). Ihr Stand wird vorher vergessen: Ging es nicht oder ist der Ausgang unklar, bleibt der Entwurf für
 * sich stehen. Doppelt ist besser als weg. Die Kennung bleibt vermerkt, sonst hielte der Abgleich den alten für diese Mail
 */
async function raeumeAlte(x: Exec, m: MailMessage): Promise<void> {
  const alte = (m.alteEntwuerfe ?? []).filter((a) => a.graph.entwurf);
  if (!alte.length) return;
  const ids = new Set(alte.map((a) => a.graph.id));
  await x.ctx.merke?.({ apply: (s) => patchItem(s.mails, m.id, (y) => void (y.alteEntwuerfe = y.alteEntwuerfe?.map((a) => (ids.has(a.graph.id) ? { ...a, graph: { id: a.graph.id } } : a)))) });
  for (const { mailboxId, graph } of alte) {
    // `unterwegs` bzw. nur der Klartext bekannt: die App weiß nicht genau, was darin steht
    const fassung = !graph.entwurf!.unterwegs && (m.html !== undefined || x.ctx.plainMail?.()) ? graph.entwurf!.fassung : undefined;
    let weg = false;
    try {
      weg = !!fassung && (await loescheUnsere(x, x.mailbox(mailboxId).base, graph.id, fassung));
    } catch {
      // still: kein zweiter Versuch, der Entwurf bleibt stehen
    }
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "mail", `Absender gewechselt #${kurz(m.id)}: bisheriger Entwurf ${weg ? "gelöscht" : "bleibt oder war schon weg"}`);
  }
}
async function altenGesendet(x: Exec, m: MailMessage): Promise<boolean> {
  for (const a of m.alteEntwuerfe ?? []) {
    const { base, address } = x.mailbox(a.mailboxId);
    const f = await leseEntwurf(x, base, a.graph.id);
    if (f ? f.isDraft === false : await gesendeteKopie(x, base, address, m, undefined)) return true;
  }
  return false;
}

const writeDraft = (mailId: ID, d: { id: string; changeKey?: string; webLink?: string }, atts: Record<ID, string>, entwurf?: EntwurfStand) => (s: State) =>
  patchItem(s.mails, mailId, (m) => {
    m.graph = { id: d.id, etag: entwurf?.fassung ?? d.changeKey, webUrl: d.webLink, ...(entwurf ? { entwurf } : {}) };
    for (const a of m.attachments) if (atts[a.id]) a.graph = { id: atts[a.id]! };
  });

/** index.json der geteilten Projektmails lesen, ändern, mit If-Match schreiben (bei gleichzeitiger Änderung neu) */
async function updateMailIndex(x: Exec, driveId: string, folderId: string, change: (doc: MailIndexDoc, etag?: string) => void | false | Promise<void | false>, path = `/drives/${driveId}/items/${folderId}:/${MAIL_DIR}/index.json`) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const meta = await x.call<{ id?: string; eTag?: string; webUrl?: string; lastModifiedBy?: DriveUser; parentReference?: { driveId?: string } }>({ method: "GET", path: `${path}?$select=id,eTag,webUrl,lastModifiedBy,parentReference` }, [404]);
    let doc: MailIndexDoc = { format: 1, mails: [] };
    if (meta.status !== 404) {
      const p = x.s.projects.find((y) => y.graph?.extra?.folderId === folderId);
      const label = docLabel("index.json", p ? projectTitle(p, x.s) : "");
      // von Hand unlesbar gemacht: nicht neu aufbauen (die Liste der geteilten Mails ginge verloren)
      const parsed = (await readForWrite(x, path, meta.body, label)) as MailIndexDoc | null;
      if (!parsed) continue;
      guardNewer(path, parsed, meta.body.lastModifiedBy, label);
      if (Array.isArray(parsed.mails)) doc = parsed;
      else if (parsed.mails !== undefined) {
        meldeUngueltig(whereOf(path, meta.body, label), ["mails"]);
        throw new Stop({ status: "retry", error: tr("hw.datei.invalid", { name: label }), afterMs: UNREADABLE_RETRY_MS });
      } else doc = { ...parsed, format: 1, mails: [] } as MailIndexDoc;
    }
    if ((await change(doc, meta.body?.eTag)) === false) return;
    // außenwirkung: Freigabe und Bearbeitungsstand der Projektmail für das Team aktualisieren.
    const put = meta.status === 404
      ? await x.call<{eTag?:string}>({method:"PUT",path:`${path}:/content?@microsoft.graph.conflictBehavior=fail`,bodyText:JSON.stringify(doc),contentType:"application/json"},[409,412])
      : await putJson(x, path, doc, meta.body.eTag);
    if (put.status !== 412 && put.status !== 409) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      dateiLog("info", "index.json", kurz(folderId), `${meta.status === 404 ? "angelegt" : "geschrieben"} ETag ${etagWechsel(meta.status === 404 ? undefined : meta.body.eTag, put.body.eTag)}, ${doc.mails.length} Mails${attempt ? `; ${attempt + 1} Versuche (412)` : ""}`);
      return put.body.eTag;
    }
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  dateiLog("warn", "index.json", kurz(folderId), "nicht geschrieben: ändert sich gerade (3× 412) – später erneut");
  throw new Stop({ status: "retry", error: tr("sync.fileIsChangingRightNow") });
}

/** Erst den eigenen Eintrag bedingt entfernen. Die Datei nur in der geprüften Fassung und ohne weitere Verweise löschen. */
async function removeSharedMail(op: GraphOp, exec: Exec): Promise<ExecResult> {
  const d = op.data!;
  const me = exec.person(exec.s.me)?.email.toLowerCase();
  const project = exec.s.projects.find((p) => p.id === d.projectId);
  const file: string = d.file;
  if (!project || !me || !file || !/^[^/\\]+\.eml$/i.test(file)) return gone();
  const { driveId, folderId } = projectDrive(exec, project);
  if (d.driveId && d.driveId !== driveId) return gone();
  const wiederGeteilt = () => (exec.ctx.jetzt?.() ?? exec.s).mails.some((m) =>
    m.shared?.projectId === d.projectId && (m.shared?.file === file || m.graph?.id === d.graphId));
  if (wiederGeteilt()) return gone();

  // Die Umleitung der Datenbibliothek spiegelt ein DELETE ohne If-Match. Hier hat jeder Ort eigene IDs und ETags.
  const daten = exec.ctx.daten;
  const x = daten ? new Exec({ ...exec.ctx, t: daten.roh }, op) : exec;
  const legacy = `/drives/${driveId}/items/${folderId}:/${MAIL_DIR}/index.json`;
  const orte = [{ path: legacy, drive: driveId }];
  if (daten) orte.unshift({ path: datenPfad(legacy, daten.driveId)!.data, drive: daten.driveId });
  type Datei = { id: string; etag: string; drive: string };
  const dateien: Record<string, Datei> = { ...d.dateien };
  const staende = new Map<string, string | undefined>();
  let geteilt = false;
  for (const { path, drive } of orte) {
    const tag = await updateMailIndex(x, drive, folderId, async (doc, etag) => {
      staende.set(path, etag);
      // Vor 0.1.106 stand der Zeitpunkt nur im Index. Eine spätere Freigabe gehört nie zum alten Auftrag.
      const seit = (op as { createdAt?: number }).createdAt;
      const own = doc.mails.find((e) => e.file === file && e.item === d.graphId && e.sharedBy?.toLowerCase() === me
        && (d.sharedAt ? e.sharedAt === d.sharedAt : !!seit && Date.parse(e.sharedAt) <= seit));
      const andere = doc.mails.filter((e) => e !== own);
      const bleibt = andere.some((e) => e.item === d.graphId || e.file.toLowerCase() === file.toLowerCase());
      if (bleibt) geteilt = true;
      if (!own || !etag || wiederGeteilt()) return false;
      delete dateien[drive];
      doc.mails = andere;
      if (bleibt) return;
      const eml = path.replace(/index\.json$/, encodeURIComponent(file));
      const meta = await x.call<{ id: string; eTag: string; file?: unknown; lastModifiedBy?: DriveUser }>({ method: "GET", path: eml + "?$select=id,eTag,file,lastModifiedBy" }, [404]);
      if (meta.status === 404) return;
      const item = meta.body;
      const by = item.lastModifiedBy?.user?.email?.toLowerCase();
      // Der Spiegel hat eine andere ID. Nur bei belegtem Original und eigenem letzten Schreibzugriff mitnehmen.
      const spiegel = path === legacy && daten && dateien[daten.driveId]?.id === own.item && by === me;
      if (!item.file || !item.eTag || (by && by !== me) || (item.id !== own.item && !spiegel)) return false;
      // Schon vor dem Index merken: Antwort verloren, Datei gesperrt oder Netz weg, der nächste Versuch kennt diese Fassung.
      dateien[drive] = { id: item.id, etag: item.eTag, drive };
      await x.ctx.merke?.({ data: { dateien }, nurAuftrag: true });
    }, path);
    if (tag) staende.set(path, tag);
  }
  // Auch eine Freigabe nur im alten Index schützt beide Kopien.
  if (geteilt || !Object.keys(dateien).length) return done();
  for (const { path } of orte) {
    const check = await x.call<{ eTag: string }>({ method: "GET", path: path + "?$select=eTag" }, [404]);
    const tag = check.status === 200 ? check.body.eTag : undefined;
    // Seit dem Lesen oben geändert (z. B. eine weitere Mail geteilt): noch einmal nach Verweisen sehen (#439)
    if (tag !== staende.get(path)) return { status: "retry", error: tr("sync.fileIsChangingRightNow"), afterMs: 1_000 };
  }
  for (const { drive } of orte) {
    const ziel = dateien[drive];
    if (!ziel || ziel.drive !== drive || wiederGeteilt()) continue;
    // außenwirkung: Die eigene, nicht mehr geteilte Projektmail aus dem Projektordner entfernen.
    await x.call({ method: "DELETE", path: `/drives/${drive}/items/${ziel.id}`, headers: { "if-match": ziel.etag } }, [404, 412]);
  }
  return done();
}

// ---------------------------------------------------------------- Mail-Zuordnung (.bergwork/mails.json)

/**
 * Mail-Zuordnung in die Projektdaten (domain/mail-links.ts, gleiche Bauart wie setEventLink): neues Projekt bekommt je
 * Message-ID der eigenen Kopien einen Eintrag, das vorige einen gelösten. `heal`: nur, wo noch nichts steht.
 */
async function setMailLink(op: GraphOp, x: Exec): Promise<ExecResult> {
  const data = op.data ?? {};
  const cacheOf = (projectId: ID, item: { id: string; eTag?: string } | null, events: Record<string, EventLinkEntry>, locks?: Record<string, { by: ID; at: string }>, modified?: string) => (d: State) => {
    if (!item) return;
    // Stand der Fassung, deren Inhalt jetzt hier steht (FUND 109/111): nach eigenem Schreiben die geschriebene (Antwort
    // des PUT) – darin steht eine eben gesetzte Sperre nachweislich; ohne Schreiben der bisherige nur bei gleichem ETag;
    // sonst keiner (eine übernommene Kopie bekommt dann keinen Stand und verfällt nie)
    const prev = d.mailLinks?.[projectId];
    const readModified = modified ?? (prev?.etag && prev.etag === item.eTag ? prev.readModified : undefined);
    d.mailLinks = { ...(d.mailLinks ?? {}), [projectId]: { etag: item.eTag, itemId: item.id, entries: events, known: true, ...(locks && Object.keys(locks).length ? { private: locks } : {}), ...(readModified ? { readModified } : {}) } };
  };
  // Datei neu angelegt (war weg): die hier bekannten „nur für mich“-Sperren mitschreiben – von wem auch immer, sonst
  // zählten Einträge anderer wieder als Zuordnung (FUND 93); bei vorhandener Datei bleiben sie, wie sie dort stehen
  const keepLocks = (projectId: ID) => (locks: Record<string, { by: ID; at: string }>, created: boolean) => {
    let changed = false;
    if (created) for (const [k, v] of Object.entries(x.s.mailLinks?.[projectId]?.private ?? {})) if (!locks[k]) (locks[k] = v), (changed = true);
    return changed;
  };
  if (data.restore) {
    const projectId = data.restore as ID;
    const p = x.s.projects.find((y) => y.id === projectId);
    const cache = x.s.mailLinks?.[projectId];
    if (!p || !cache || !linkStorage(p) || !p.graph?.id) return done();
    const res = await updateLinkFile(x, p.graph.extra!.driveId!, p.graph.extra!.folderId!, (events) => {
      let changed = false;
      for (const [k, v] of Object.entries(cache.entries)) if (!events[k]) (events[k] = v), (changed = true);
      return changed;
    }, MAIL_LINK_FILE, "mails", keepLocks(projectId));
    if ("denied" in res) return { status: "failed", text: res.denied };
    return done(cacheOf(projectId, res.item, res.events, res.private, res.modified));
  }
  // Nachtragen beim ersten Start: alle Unterhaltungen eines Projekts in einem Lesen und einem Schreiben
  const convs: ID[] = Array.isArray(data.convs) ? (data.convs as ID[]) : [op.ref];
  // verfallene Kopien einer Sperre (#295): Schlüssel stehen im Auftrag, nicht an eigenen Mails
  const keys = Array.isArray(data.lapseKeys) ? (data.lapseKeys as string[]) : mailKeysOf(x.s, convs);
  const locked = knownLocks(x.s.mailLinks);
  // eigenes persönliches Exemplar, ausdrücklich in der App zugeordnet: Anspruch auch bei Sperre (FUND 95)
  const convSet0 = new Set(convs);
  const ownPersonalKeys = new Set(x.s.mails.filter((m) => convSet0.has(m.conversationId) && !m.shared && !m.isDraft && m.internetMessageId && isOwnAssigned(x.s, m.conversationId) && x.s.mailboxes.find((b) => b.id === m.mailboxId && b.kind === "personal" && b.ownerId === x.s.me)).map((m) => m.internetMessageId!));
  if (!keys.length) {
    // eigene Kopie noch nicht aus Outlook gelesen (keine Message-ID): später
    if (x.s.mails.some((m) => m.conversationId === op.ref && !m.shared && !m.isDraft && !m.internetMessageId && m.graph)) x.defer(tr("sync.teamMailLinks"));
    return done();
  }
  const to = (op.fields?.projectId ?? null) as ID | null;
  const from = (op.base?.projectId ?? null) as ID | null;
  const at = new Date((op as { createdAt?: number }).createdAt ?? Date.now()).toISOString();
  const me = x.person(x.s.me);
  const stamp: EventLinkEntry = { by: x.s.me, ...(me?.name ? { byName: me.name } : {}), at };
  const applies: ((d: State) => void)[] = [];
  let denied: string | undefined;
  type Locks = Record<string, { by: ID; at: string; origin?: ID }>;
  const write = async (projectId: ID, change: (events: Record<string, EventLinkEntry>) => boolean, changeLocks?: (locks: Locks, unlocked: Locks) => boolean) => {
    const keep = keepLocks(projectId);
    const locksChange = (locks: Locks, created: boolean, unlocked: Locks) => {
      const kept = keep(locks, created);
      const own = !!changeLocks?.(locks, unlocked);
      return kept || own;
    };
    const p = x.s.projects.find((y) => y.id === projectId);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (!p) return void dateiLog("info", "mails.json", kurz(projectId), "nicht geschrieben: Projekt unbekannt");
    // ohne Ablage in Microsoft 365: nie still (siehe linkTarget)
    const where = linkTarget(x, p);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (where !== "ok") return void (dateiLog("info", "mails.json", kurz(projectId), "nicht geschrieben: Projekt ohne Ablage in Microsoft 365 – Zuordnung vorerst nur auf diesem Gerät"), (denied = where));
    // wer nicht im Projektteam ist, ordnet trotzdem fürs Team zu (#276: sonst fehlte die Mail bei den Mitgliedern)
    if (!p.graph?.id) {
      const woke = await (await handlerFor("project.doc"))({ key: `project.doc:${p.id}`, kind: "project.doc", ref: p.id }, x);
      if (woke.status !== "done") return void (denied = "text" in woke && woke.text ? woke.text : tr("sync.fileIsChangingRightNow"));
      if (woke.apply) applies.push(woke.apply);
    }
    const res = await updateLinkFile(x, p.graph!.extra!.driveId!, p.graph!.extra!.folderId!, change, MAIL_LINK_FILE, "mails", locksChange);
    if ("denied" in res) denied = res.denied;
    else applies.push(cacheOf(projectId, res.item, res.events, res.private, res.modified));
  };
  // „nur für mich“ einer Firmenpostfach-Unterhaltung fürs ganze Team sperren bzw. eigene Sperre zurücknehmen
  // (mail-links.ts privateMarks): nur im eigenen Bereich `private`, nie in `mails` – dort läsen Geräte bis 0.1.64 eine
  // Zuordnung (FUND 92); Einträge anderer bleiben unangetastet
  if (typeof data.lapse === "string") {
    // übernommene Sperre verfällt mit ihrer Herkunft (#295): nur, solange die Herkunft hier gelesen ist und dort
    // wirklich keine Sperre mehr steht; als Rücknahme vermerkt, damit andere Geräte sie sofort verwerfen
    const origin = data.lapse;
    const src = x.s.mailLinks?.[origin];
    if (to && src?.known)
      await write(to, () => false, (locks, unlocked) => {
        let changed = false;
        for (const k of keys) {
          const lock = locks[k];
          // nur mit nachweislich neuerem Stand der Herkunft (lapsed, FUND 109) – sonst kein Herausnehmen, kein `unlocked`
          if (!lock || lockOrigin(lock, to) !== origin || !lapsed(x.s.mailLinks ?? {}, k, lock, to)) continue;
          delete locks[k];
          unlocked[k] = { by: lock.by, at, origin };
          changed = true;
        }
        return changed;
      });
  } else if (typeof data.private === "boolean") {
    if (to)
      await write(to, () => false, (locks, unlocked) => {
        let changed = false;
        for (const k of keys) {
          if (data.private) {
            if (locks[k]) continue;
            // übernommene Sperre (anderes Projekt) behält, wer sie gewählt hat, und ihre Herkunft (#295); sonst die eigene
            const copy = (data.copy as Locks | undefined)?.[k];
            if (data.copy && !copy) continue;
            locks[k] = copy ?? { by: x.s.me, at };
            delete unlocked[k];
          } else {
            if (locks[k]?.by !== x.s.me) continue;
            delete locks[k];
            // Rücknahme vermerkt: Geräte, die die Sperre kannten, verwerfen sie sofort (#295)
            unlocked[k] = { by: x.s.me, at };
          }
          changed = true;
        }
        return changed;
      });
  } else if (to)
    await write(to, (events) => {
      let changed = false;
      // inzwischen „nur für mich“ (Auftrag älter als die Wahl, neue Kennung der Unterhaltung): im Zweifel nicht eintragen
      const teilbar = new Set(mailKeysOf(x.s, convs.filter((c) => !isPrivateConversation(x.s, c))));
      for (const k of keys) {
        if (!teilbar.has(k)) continue;
        const old = events[k];
        // „nur für mich“ gesperrt (irgendein Projekt): keine Zuordnung fürs Team – Geräte bis 0.1.64 läsen sie (FUND 94);
        // außer für das eigene persönliche Exemplar, ausdrücklich zugeordnet (FUND 95)
        if (locked.has(k) && !ownPersonalKeys.has(k)) continue;
        // Nachtragen: steht dort inzwischen etwas (zugeordnet oder gelöst), gilt das
        if (data.heal && old) continue;
        // schon diesem Projekt zugeordnet (auch von einem Kollegen): nicht neu stempeln – wer zuerst zugeordnet hat,
        // bleibt (Reihenfolge bei Widerspruch, wer die Anhänge ablegt)
        if (old && !old.removed) continue;
        // über einen Grabstein: wer zuerst zugeordnet hat, bleibt vermerkt (er hat die Anhänge schon abgelegt)
        const first = old?.firstBy ?? old?.by;
        events[k] = { ...stamp, ...(first && first !== stamp.by ? { firstBy: first } : {}), ...(ownPersonalKeys.has(k) ? { personal: true as const } : {}) };
        changed = true;
      }
      return changed;
    });
  if (typeof data.private !== "boolean" && typeof data.lapse !== "string" && from && from !== to)
    await write(from, (events) => {
      let changed = false;
      for (const k of keys) {
        const old = events[k];
        // nichts eingetragen (z. B. „nur für mich“): nichts zu lösen; neuer als meine Wahl: nicht still lösen
        if (!old || old.removed || old.at > at) continue;
        const first = old.firstBy ?? old.by;
        events[k] = { ...stamp, removed: true, ...(first !== stamp.by ? { firstBy: first } : {}) };
        changed = true;
      }
      return changed;
    });
  // Schreiben ins neue Projekt abgelehnt: Zuordnung bleibt im eigenen Postfach, sichtbar an der Mail und im Protokoll
  const convSet = new Set(convs);
  const mark = (d: State) => {
    for (const m of d.mails) {
      if (!convSet.has(m.conversationId) || m.shared || m.isDraft) continue;
      if (denied && to) m.linkError = { projectId: to, text: denied, at: new Date().toISOString(), ...(denied === tr("termine.linkOnlyHere") ? { local: true as const } : {}) };
      else if (m.linkError) delete m.linkError;
    }
  };
  const apply = (d: State) => {
    for (const fn of applies) fn(d);
    mark(d);
  };
  if (denied) return { status: "failed", text: denied, apply };
  return done(apply);
}

// ---------------------------------------------------------------- Outlook-Ordner: nicht anlegbar

/** Ordner (und Unterordner) aus dem Zustand, Mails darin in den Eingang ihres Postfachs */
function dropFolder(s: State, mailboxId: ID, folderId: ID, mark?: (m: MailMessage) => void) {
  const gone = new Set([folderId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of s.mailFolders) if (f.parentId && gone.has(f.parentId) && !gone.has(f.id)) (gone.add(f.id), (grew = true));
  }
  for (const m of s.mails) if (gone.has(m.folderId)) (mark?.(m), (m.folderId = `${mailboxId}:inbox`));
  s.mailFolders = s.mailFolders.filter((f) => !gone.has(f.id));
  for (const p of s.projects) if (p.outlookFolderIds.some((id) => gone.has(id))) p.outlookFolderIds = p.outlookFolderIds.filter((id) => !gone.has(id));
}

/**
 * Projektordner ließ sich nicht anlegen: Mails, die hinein sollten, bleiben im Posteingang (Zuordnung bleibt) und tragen
 * den Grund (`moveBlocked`); der Ordner verschwindet aus dem Zustand, „Erneut versuchen“ im Mail-Reader legt ihn neu an
 */
function blockMove(s: State, folderId: ID, text: string) {
  const f = s.mailFolders.find((x) => x.id === folderId);
  if (!f) return;
  const at = new Date().toISOString();
  const path = [f.name];
  for (let p = f.parentId ? s.mailFolders.find((x) => x.id === f.parentId) : undefined; p; p = p.parentId ? s.mailFolders.find((x) => x.id === p!.parentId) : undefined) path.unshift(p.name);
  dropFolder(s, f.mailboxId, folderId, (m) => (m.moveBlocked = { at, folder: path.join(" › "), text }));
}

export const HANDLERS: Partial<Record<GraphOp["kind"], Handler>> = {
  // ------------------------------------------------------------ Outlook-Ordner
  async "mailFolder.create"(op, x) {
    const f = find(x.s.mailFolders, op.ref, tr("common.folder"));
    if (f.graph) return gone();
    // Ordner in einem Postfach, das Outlook nicht kennt (gedachtes `share:<Projekt>` der geteilten Kopien, bis 0.1.23
    // vom Abgleich angelegt): Ordner aus dem Zustand, Mails darin zurück in ihren Eingang – kein Fehler, kein Hinweis
    if (isShareBox(f.mailboxId) || !x.s.mailboxes.some((b) => b.id === f.mailboxId)) return done((s) => dropFolder(s, f.mailboxId, f.id));
    let res: Awaited<ReturnType<typeof x.call<{ id: string }>>>;
    let gid: string | undefined;
    let path = "";
    try {
      const { base } = x.mailbox(f.mailboxId);
      const parent = f.parentId ? x.folder(f.parentId) : null;
      path = parent ? `${base}/mailFolders/${parent}/childFolders` : `${base}/mailFolders`;
      // außenwirkung: alle mit Zugriff auf das Postfach (geteiltes info@: Kollegen) sehen den neuen Ordner – Nutzer ordnet eine Mail einem Projekt zu bzw. schaltet den Projektordner ein
      res = await x.call<{ id: string }>({ method: "POST", path, body: { displayName: f.name } }, [409, 400]);
      gid = res.status < 300 ? res.body.id : undefined;
      if (!gid) {
        // Ordner gibt es schon (ErrorFolderExists): übernehmen
        const list = await x.call<{ value: { id: string; displayName: string }[] }>({ method: "GET", path: `${path}?$filter=${encodeURIComponent(`displayName eq '${f.name.replace(/'/g, "''")}'`)}&$select=id,displayName` });
        gid = list.body.value[0]?.id;
        if (!gid) throw new Stop(classify(res, { method: "POST", path }));
      }
    } catch (error) {
      // Projektordner nicht anlegbar (Rückmeldung 24.11.2026): NICHT verschieben – die Mails bleiben im Posteingang, wo jeder
      // mit Zugriff sie findet, mit Grund an der Mail und „Erneut versuchen“ im Mail-Reader. Wiederholbares (Netz,
      // Drosselung) bleibt in der Warteschlange.
      const r = error instanceof Stop ? error.result : null;
      if (!r || (r.status !== "failed" && r.status !== "conflict" && r.status !== "denied")) throw error;
      const text = r.status === "failed" || r.status === "conflict" ? r.text : r.error;
      return { status: "failed", text, apply: (s) => blockMove(s, f.id, text) };
    }
    const { address } = x.mailbox(f.mailboxId);
    return {
      ...done((s) => {
        patchItem(s.mailFolders, f.id, (y) => (y.graph = { id: gid! }));
        if (f.projectId) patchItem(s.projects, f.projectId, (p) => (p.graph = { id: p.graph?.id ?? "", ...p.graph, extra: { ...(p.graph?.extra ?? {}), [`outlook:${address.toLowerCase()}`]: gid! } }));
      }, tr("sync.outlookFolderCreated", { name: f.name })),
      // Projektordner in Outlook: in projekt.json (`m365.outlookFolders`), sonst findet ihn nur dieses Gerät
      follow: m365Follow(x, x.s.projects.filter((p) => p.id === f.projectId || p.outlookFolderIds.includes(f.id)), { [`outlook:${address.toLowerCase()}`]: gid! }),
    };
  },
  async "mailFolder.patch"(op, x) {
    const f = find(x.s.mailFolders, op.ref, tr("common.folder"));
    const { base } = x.mailbox(f.mailboxId);
    if ("name" in (op.fields ?? {})) await x.call({ method: "PATCH", path: `${base}/mailFolders/${f.graph!.id}`, body: { displayName: f.name } });
    if ("parentId" in (op.fields ?? {}) && f.parentId) {
      const res = await x.call<{ id: string }>({ method: "POST", path: `${base}/mailFolders/${f.graph!.id}/move`, body: { destinationId: x.folder(f.parentId) } });
      return done((s) => patchItem(s.mailFolders, f.id, (y) => (y.graph = { id: res.body.id })));
    }
    return done();
  },
  async "mailFolder.delete"(op, x) {
    const base = op.data!.address ? (x.s.mailboxes.find((m) => m.id === op.data!.mailboxId)?.ownerId === x.s.me ? "/me" : `/users/${encodeURIComponent(op.data!.address)}`) : "/me";
    await x.call({ method: "DELETE", path: `${base}/mailFolders/${op.data!.graphId}` }, [404]);
    return done();
  },

  // ------------------------------------------------------------ Mail
  async "mail.draft"(op, x) {
    const m = find(x.s.mails, op.ref, "Mail");
    if (!m.isDraft) return gone();
    const plain = x.ctx.plainMail?.() ?? false;
    // Graph-ID sofort an die Mail (#283): scheitert danach etwas, speichert der nächste Auftrag in diesen Entwurf
    // Absender inzwischen gewechselt: Dieser Entwurf liegt dann schon im bisherigen Postfach
    const hier = (s: State) => s.mails.find((y) => y.id === m.id)?.mailboxId === m.mailboxId;
    const gemerkt = async (id: string) => x.ctx.merke?.({ apply: (s) => (hier(s) ? patchItem(s.mails, m.id, (y) => void (y.graph ??= { id })) : vermerkeAlten(s, m, { id })), nurAuftrag: true });
    let d: DraftRef;
    try {
      d = await ensureDraft(x, m, undefined, { gemerkt });
    } catch (error) {
      if (error instanceof Angehalten && error.f) return error.art === "sent" ? sendenAngehalten(m, error) : zweiterEntwurf(m, error);
      throw error;
    }
    // samt übernommenen fremden Änderungen
    const mm = d.mail ?? m;
    const a = await uploadAttachments(x, plain ? asPlainMail(mm) : mm, d, false, m.graph?.id === d.id ? m.graph.entwurf : undefined);
    const { stand } = await nachSchreiben(x, mm, d, a);
    const neu = uid("m");
    // fehlt noch ein Anhang, kommt er vom bisherigen Entwurf: erst dann aufräumen
    if (mm.attachments.every((q) => a.atts[q.id])) await raeumeAlte(x, m);
    return done((s) => {
      if (!hier(s)) return vermerkeAlten(s, m, { id: d.id, etag: stand.fassung, entwurf: stand });
      const { fremd } = d;
      if (fremd) patchItem(s.mails, m.id, (y) => void uebernimm(s, y, fremd.stand, fremd.f, fremd.eigene, neu));
      writeDraft(m.id, d, a.atts, stand)(s);
    }, d.created ? tr("sync.draftSavedInOutlook", { subject: m.subject }) : undefined);
  },
  async "mail.send"(op, x) {
    const m = find(x.s.mails, op.ref, "Mail");
    const { base, address } = x.mailbox(m.mailboxId);
    const jetzt = x.ctx.now?.() ?? Date.now();
    // außenwirkung: kein zweites Senden nach unklarem Ausgang (Rückmeldung 27.11.2026, vor 0.1.47). Endete ein Versuch
    // dieser Mail ohne klare Antwort (Antwort verloren, Zeitüberschreitung, 5xx, 429, Neustart mitten im Senden) oder
    // sendet der Nutzer einen Entwurf mit „Nicht gesendet“ erneut („Erneut senden“, „Bearbeiten“ → großes Fenster →
    // „Senden“), sucht der Abgleich zuerst die gesendete Kopie – jeder Weg, der diese Mail-ID sendet, kommt hier durch.
    // Gefunden: nicht senden, als gesendet auflösen. Nicht gefunden: nach unklarem Ausgang bis etwa 2 min nach dem ersten
    // Fehler weiter suchen („Wird geprüft …“), dann **nie von selbst** erneut senden, sondern „Nicht sicher, ob gesendet“
    // (der Nutzer sieht in „Gesendete Elemente“ nach oder sendet mit Rückfrage „Trotzdem senden“ – dann noch eine Suche,
    // sonst mit derselben Message-ID). Eindeutige Ablehnung (4xx außer 408/429): eine Suche, dann senden.
    // unklar: der Sendeaufruf blieb ohne klare Antwort (gemerkt), oder der Merker „Sendeaufruf abgesetzt“ steht noch
    // (am Entwurf bzw. Auftrag; gelöscht wird er nur bei klarem Ausgang) – dann kann `POST …/send` abgegangen sein,
    // ohne dass die Antwort ankam (hartes Ende der App). Fehlt der Merker nach einem Neustart, heißt das nur dann „nie
    // gesendet“, wenn dieser Speicher ihn vor dem Aufruf nachweislich auf die Platte bringt (`merkerDauerhaft`, Rückmeldung
    // 27.11.2026): dann lief nur ein Schritt davor (Entwurf, Anhang), die Mail geht normal raus. Ohne die Zusage endet
    // ein beim Beenden laufendes Senden bei der Prüfung und höchstens bei „Nicht sicher, ob gesendet“, nie still
    const abgesetzt = !!op.data?.sendeAufruf || !!m.sendAbgesetzt;
    let unklar = !!m.sendUnklar || abgesetzt || (!!x.ctx.neustart && !x.ctx.merkerDauerhaft);
    const messageId = m.sendUnklar?.messageId;
    // Auftrag aus einem älteren Stand (#401): Merker und Warteschlange sagen dann nichts. Bis 0.1.101 lief ein schon
    // erledigter Auftrag noch einmal: Entwurf 404 → neuer Entwurf → zweite Mail beim Kunden
    const spur = x.ctx.wieder && !unklar && !m.sendRetry && !m.sendTrotzdem ? await sendeSpur(x, base, address, m, op) : null;
    if (spur?.art === "weg") {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "mail", `Senden #${kurz(m.id)}: Auftrag aus einem älteren Stand, Entwurf nicht mehr da – erst nachsehen, nicht neu angelegt`);
      unklar = true;
    }
    if (unklar || m.sendRetry || m.sendTrotzdem || spur?.art === "gesendet") {
      const seit = m.sendUnklar ? Date.parse(m.sendUnklar.seit) : jetzt;
      const versuche = (m.sendUnklar?.versuche ?? 0) + 1;
      const anlass = spur ? "vor Auftrag aus älterem Stand" : m.sendTrotzdem ? "vor „Trotzdem senden“" : unklar ? "nach unklarem Ausgang" : "vor erneutem Senden"; // i18n-ignore (Protokoll)
      const kopie = await gesendeteKopie(x, base, address, m, messageId);
      // Uhr nach der Suche neu lesen: lag dazwischen ein Ruhezustand (Laptop zugeklappt, #268 – die Suche wurde beim
      // Aufwachen neu angesetzt), ist das Prüffenster vielleicht schon vorbei. Mit der Zeit vom Anfang käme sonst noch
      // ein Takt „Wird geprüft …“ (bis 30 s) obendrauf – erst danach „Nicht sicher, ob gesendet“
      const nach = x.ctx.now?.() ?? Date.now();
      const dauer = Math.max(0, Math.round((nach - seit) / 1000));
      if (kopie) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("info", "mail", `Senden #${kurz(m.id)}: Prüfung ${anlass} – gefunden in ${kopie.ort}, ${versuche} Suche(n), ${dauer} s – nicht erneut gesendet`);
        if (x.ctx.wieder) zweiterLauf(op, `gesendete Kopie in ${kopie.ort}`); // i18n-ignore (Protokoll)
        return done((s) => {
          writeDraft(m.id, kopie, {})(s);
          patchItem(s.mails, m.id, (y) => {
            delete y.sendError;
            delete y.sendRetry;
            delete y.sendUnklar;
            delete y.sendTrotzdem;
            delete y.sendAbgesetzt;
          });
        }, tr("sync.sent", { subject: m.subject }));
      }
      if (unklar && !m.sendTrotzdem && nach < seit + PRUEF_FENSTER_MS) {
        const merke = { seit: new Date(seit).toISOString(), versuche, ...(messageId ? { messageId } : {}) };
        return { status: "retry", error: tr("sync.sendChecking"), unknown: true, afterMs: Math.max(1000, Math.min(PRUEF_TAKT_MS, seit + PRUEF_FENSTER_MS - nach)), apply: (s) => patchItem(s.mails, m.id, (y) => void (y.sendUnklar = merke)) };
      }
      if (unklar && !m.sendTrotzdem) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("info", "mail", `Senden #${kurz(m.id)}: Prüfung ${anlass} – nicht gefunden (Gesendete Elemente, Postausgang), ${versuche} Suche(n), ${dauer} s – nicht erneut gesendet, „Nicht sicher, ob gesendet“`);
        return nichtSicher(m);
      }
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "mail", `Senden #${kurz(m.id)}: Prüfung ${anlass} – nicht gefunden (Gesendete Elemente, Postausgang), ${versuche} Suche(n), ${dauer} s – ${m.sendTrotzdem ? `gesendet auf „Trotzdem senden“${messageId ? " mit derselben Message-ID" : ""}` : "gesendet"}`);
    }
    // Absender gewechselt, und jemand hat den bisherigen Entwurf inzwischen in Outlook gesendet: nie von selbst ein zweites Mal
    if (!m.sendTrotzdem && (await altenGesendet(x, m))) return nichtSicher(m);
    let d: Awaited<ReturnType<typeof ensureDraft>> | undefined;
    let atts: Record<ID, string> = {};
    let sendeAufruf = false;
    // Merker vor diesem Versuch (zurück, wenn der Aufruf nicht abging bzw. klar nicht ausgeführt wurde)
    const vorher = { data: op.data?.sendeAufruf, mail: m.sendAbgesetzt };
    const merkerZurueck = () => x.ctx.merke?.({ data: { sendeAufruf: vorher.data }, apply: (s) => patchItem(s.mails, m.id, (y) => void (vorher.mail ? (y.sendAbgesetzt = vorher.mail) : delete y.sendAbgesetzt)) });
    try {
      const plain = x.ctx.plainMail?.() ?? false;
      // Graph-ID am Auftrag (#283), nicht an der Mail: der Entwurf verschwindet beim Senden (sonst hielte der Abgleich die
      // Mail für gelöscht); der nächste Versuch dieses Auftrags nimmt ihn
      const known = spur?.id ?? (typeof op.data?.draftId === "string" ? op.data.draftId : undefined);
      const gemerkt = async (id: string) => x.ctx.merke?.({ data: { draftId: id }, nurAuftrag: true });
      d = await ensureDraft(x, { ...m, isDraft: true }, unklar || m.sendTrotzdem ? messageId : undefined, { known, gemerkt, senden: { nachgesehen: unklar || !!m.sendTrotzdem || !!m.sendRetry } });
      const angehaengt = await uploadAttachments(x, plain ? asPlainMail(m) : m, d, true, m.graph?.id === d.id ? m.graph.entwurf : undefined);
      atts = angehaengt.atts;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      const art = `${plain ? "Klartext wie 0.1.41 (Schalter aus)" : d.html !== undefined ? "HTML mit eingebetteten Bildern" : "Klartext"}, ${Object.keys(atts).length} Anhänge`;
      // Merker vor dem Aufruf auf die Platte (Entwurf im Zustand, dazu am Auftrag) und darauf warten: ein hartes Ende
      // direkt danach gilt beim Neustart als unklarer Ausgang. Sagt der Speicher die Platte zu, kommt der Aufruf erst
      // nach dem Schreiben; scheitert das Schreiben, gar nicht (Merker zurück, neuer Versuch) – sonst hieße ein nach
      // dem Neustart fehlender Merker zu Unrecht „nie gesendet“
      const am = new Date(jetzt).toISOString();
      // Dauer bis „auf der Platte“ (Warteschlange, Zustand, Rust `sync_data`) – so lange wartet jedes Senden (Wache 27.11.)
      const merkerAb = performance.now();
      const fest = (await x.ctx.merke?.({ data: { sendeAufruf: am }, apply: (s) => patchItem(s.mails, m.id, (y) => void (y.sendAbgesetzt = am)) })) ?? false;
      const merkerMs = Math.round(performance.now() - merkerAb);
      if (x.ctx.merkerDauerhaft && !fest) {
        await merkerZurueck();
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "mail", `Senden #${kurz(m.id)}: ${art}, Merker nicht auf der Platte (${merkerMs} ms) – nicht gesendet, neuer Versuch`);
        throw new Stop({ status: "retry", error: tr("sync.sendNotSaved") });
      }
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "mail", `Senden #${kurz(m.id)}: ${art}, Merker ${fest ? "auf der Platte" : "gespeichert (ohne Zusage)"} nach ${merkerMs} ms`);
      // Unmittelbar vor dem Aufruf: im Entwurf steht genau, was die App zeigt (Senden selbst kennt kein If-Match)
      const jetztDort = await nachSchreiben(x, m, d, angehaengt, true).catch(async (e: unknown) => {
        // nie abgesetzt (z. B. kein Token)
        await merkerZurueck();
        throw e;
      });
      if (!jetztDort.f || jetztDort.f.isDraft === false || jetztDort.was.length) {
        await merkerZurueck();
        if (!jetztDort.f) throw new Angehalten("gone");
        throw new Angehalten(jetztDort.f.isDraft === false ? "sent" : "changed", jetztDort.f, jetztDort.was, jetztDort.stand, new Map(Object.entries(atts)));
      }
      sendeAufruf = true;
      // außenwirkung: An, CC und BCC der Mail – Nutzer drückt „Senden“ im Verfasser (Empfänger sichtbar); API mail_send nur mit Bestätigung in der App
      const sendReq: GraphRequest = { method: "POST", path: `${base}/messages/${d.id}/send`, once: true };
      // ohne `x.call`: der Sendeweg ordnet selbst ein (`sendeAntwort`), der Transport wiederholt ihn nie (`once`)
      const res = await x.t.request(sendReq);
      if (res.status < 200 || res.status >= 300) throw new Stop(sendeAntwort(res, sendReq));
    } catch (error) {
      if (error instanceof Angehalten) {
        if (error.art !== "gone") return sendenAngehalten(m, error);
        // Entwurf verschwunden: gesendet oder von Hand gelöscht. Erst nach der gesendeten Kopie suchen, wie nach unklarem Ausgang
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "mail", `Senden #${kurz(m.id)}: Entwurf nicht mehr in Outlook – erst nachsehen, nicht neu angelegt`);
        return { status: "retry", error: tr("sync.sendChecking"), unknown: true, afterMs: 1000, apply: (s) => patchItem(s.mails, m.id, (y) => void (y.sendUnklar ??= { seit: new Date(jetzt).toISOString(), versuche: 0 })) };
      }
      const r = error instanceof Stop ? error.result : null;
      // Ausgang des Sendeaufrufs unklar – `POST …/send` ging ab, und es kam keine eindeutige Ablehnung (`sendeAntwort`):
      // Antwort verloren bzw. Netz weg (Status 0), 408, 429 ohne Retry-After, 500/502/503/504, dazu eine Ausnahme ohne
      // Status (ob der Aufruf abging, ist dann nicht zu sagen; der Transport liefert ab dem Absenden immer eine Antwort,
      // graph/http.ts). Zeitpunkt und Message-ID dieses Versuchs merken – der nächste Versuch sucht zuerst die gesendete
      // Kopie (oben), Oberfläche „Wird geprüft …“
      if (sendeAufruf && (!r || ((r.status === "retry" || r.status === "offline") && r.unknown))) {
        const mid = d?.internetMessageId ?? messageId;
        const merke = { seit: new Date(jetzt).toISOString(), versuche: 0, ...(mid ? { messageId: mid } : {}) };
        return {
          status: "retry",
          error: r && (r.status === "retry" || r.status === "offline") ? r.error : String(error),
          unknown: true,
          // erste Suche bald (die übrigen Aufträge laufen derweil weiter)
          afterMs: r?.status === "retry" && r.afterMs ? r.afterMs : 5_000,
          // nicht mit dem Entwurf verknüpfen: der verschwindet beim Senden (sonst hielte der Abgleich die Mail für gelöscht)
          apply: (s) => patchItem(s.mails, m.id, (y) => void (y.sendUnklar ??= merke)),
        };
      }
      // Eindeutige Ablehnung ohne Ausführung (`sendeAntwort`) – 429 mit Retry-After, 423, 401 bzw. kein Token
      // (Anmeldung), Status 0 ohne Absenden (kein Token): Merker zurück, die Mail bleibt im Postausgang und geht beim
      // nächsten Versuch normal raus (ohne Prüfung). 403/409/412/übrige 4xx: unten „Nicht gesendet“ (Merker weg)
      if (sendeAufruf && r && r.status !== "denied" && r.status !== "failed" && r.status !== "conflict") {
        await merkerZurueck();
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("info", "mail", `Senden #${kurz(m.id)}: nicht ausgeführt (${r.status}) – Merker zurück, später normal gesendet`);
      }
      // Endgültig gescheitert (z. B. 403 „Senden als“, Anhang zu groß): nicht still „gesendet“ lassen, sondern als
      // Entwurf mit Marke zurück (mit Outlook-Entwurf, falls schon angelegt); Wiederholbares geht an die Warteschlange
      // 403 („Senden als“ nicht erlaubt): hier nicht parken – die Mail kommt als Entwurf mit „Nicht gesendet“ zurück
      if (r?.status === "denied") return sendFailed(m, d, atts, r.error, unklar, d && unfertig(m, wieGeschrieben(x, m), d, m.graph?.entwurf?.anhaenge ?? []));
      if (r?.status !== "failed" && r?.status !== "conflict") throw error;
      return sendFailed(m, d, atts, r.text, unklar, d && unfertig(m, wieGeschrieben(x, m), d, m.graph?.entwurf?.anhaenge ?? []));
    }
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (d?.messageIdUebernommen === false) appLog("warn", "mail", `Senden #${kurz(m.id)}: Message-ID nicht übernommen, gesendet nach Bestätigung`);
    await raeumeAlte(x, m);
    return done((s) => {
      writeDraft(m.id, d!, atts)(s);
      patchItem(s.mails, m.id, (y) => {
        delete y.sendError;
        delete y.sendRetry;
        delete y.sendUnklar;
        delete y.sendTrotzdem;
        delete y.sendAbgesetzt;
      });
    }, tr("sync.sent", { subject: m.subject }));
  },
  async "mail.move"(op, x) {
    const m = find(x.s.mails, op.ref, "Mail");
    if (!m.graph) x.defer(tr("sync.emailNotInOutlookYet"));
    const { base } = x.mailbox(m.mailboxId);
    // Ziel aus dem Auftrag (nach „Trotzdem ins Projekt“ kann der Abgleich den Ordner inzwischen zurückgesetzt haben)
    const target = typeof op.fields?.folderId === "string" ? op.fields.folderId : m.folderId;
    const dest = x.folder(target);
    // außenwirkung: alle mit Zugriff auf das Postfach (geteiltes info@: Kollegen) finden die Mail danach im Zielordner statt im Posteingang – Nutzer ordnet zu bzw. verschiebt; Ort steht im Mail-Reiter („In Outlook: Postfach › Ordner“)
    // Nachprüfung nach „mehrfach vorhanden“ (graph/auftrag-hinweis.ts `mehrfachNachpruefen`): erst neu suchen, nie direkt
    const pruefen = !!op.fields?.pruefen;
    let res = pruefen ? ({ status: 404 } as { status: number; body: { id: string; changeKey?: string } }) : await x.call<{ id: string; changeKey?: string }>({ method: "POST", path: `${base}/messages/${m.graph!.id}/move`, body: { destinationId: dest } }, [404]);
    const folder = x.s.mailFolders.find((f) => f.id === target);
    const moved = (id: string, changeKey?: string) =>
      done(
        (s) => patchItem(s.mails, m.id, (y) => ((y.folderId = target), (y.graph = { ...y.graph!, id, etag: changeKey ?? y.graph?.etag }), clearConflict(y))),
        `„${m.subject}“ → ${folder?.name ?? tr("common.folder")}`,
      );
    if (res.status !== 404) return moved(res.body.id, res.body.changeKey);
    // 404: Graph-ID veraltet (woanders verschoben) oder wirklich gelöscht
    let herkunft: string | undefined;
    try {
      herkunft = typeof op.base?.folderId === "string" ? x.folder(op.base.folderId) : undefined;
    } catch {
      herkunft = undefined;
    }
    const found = await wiederfinden(x, base, m, dest, herkunft);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "mail", `Verschieben #${kurz(m.id)}: ${pruefen ? "Nachprüfung" : "alte Kennung 404"} – ${({ ziel: "liegt schon im Zielordner, erledigt", zurueck: "noch im Posteingang bzw. bisherigen Ordner, verschiebe mit neuer Kennung", anders: "in einem anderen Ordner (von jemandem verschoben), nicht zurückgeholt", mehrere: "mehrere Exemplare kommen in Frage, nichts verschoben", weg: "gelöscht" } as const)[found.ort]}`);
    if (found.ort === "ziel") return moved(found.fund!.id, found.fund!.changeKey);
    if (found.ort === "zurueck") {
      // außenwirkung: wie oben – dieselbe Verschiebung, nur mit der neuen Kennung
      res = await x.call<{ id: string; changeKey?: string }>({ method: "POST", path: `${base}/messages/${found.fund!.id}/move`, body: { destinationId: dest } }, [404]);
      if (res.status !== 404) return moved(res.body.id, res.body.changeKey);
    }
    // neue Kennung merken: „Trotzdem ins Projekt“ reiht denselben Auftrag wieder ein und verschiebt dann direkt
    const neueKennung = found.fund && (found.ort === "anders" || found.ort === "mehrere") ? (s: State) => patchItem(s.mails, m.id, (y) => y.graph && (y.graph = { ...y.graph, id: found.fund!.id, etag: found.fund!.changeKey ?? y.graph.etag })) : undefined;
    // i18n-ignore (Kennung des Hinweises, kein Text)
    if (found.ort === "anders") return { status: "failed", text: tr("hw.warum.mailMovedTo", { folder: found.ordner || tr("common.folder") }), grund: "verschoben", ...(neueKennung ? { apply: neueKennung } : {}) };
    // i18n-ignore (Kennung des Hinweises, kein Text)
    if (found.ort === "mehrere") return { status: "failed", text: tr("hw.warum.mailSeveral"), grund: found.fund ? "mehrdeutig" : "mehrdeutigOhneWahl", ...(neueKennung ? { apply: neueKennung } : {}), ...(found.link ? { webUrl: found.link } : {}) };
    // wirklich gelöscht: nicht „gleichzeitig anders geändert“, sondern „nicht mehr da“
    return weg(tr("sync.emailNoLongerExistsIn"));
  },
  async "mail.patch"(op, x) {
    const m = find(x.s.mails, op.ref, "Mail");
    const { base } = x.mailbox(m.mailboxId);
    const f = op.fields ?? {};
    const body: Record<string, unknown> = {};
    if ("read" in f) body.isRead = m.read;
    if ("flagged" in f || "flagDue" in f || "done" in f) body.flag = flagOf(m);
    // Zählregel Schritt 5: Wahl „eigener Punkt“/„zusammengeführt“ an der Nachricht (leer = wieder automatisch)
    if ("item" in f) body.singleValueExtendedProperties = [{ id: PROP_ITEM, value: m.item ?? "" }];
    // Kategorien (#417): Outlook ersetzt die Liste ganz, deshalb nur der eigene Unterschied auf die frisch gelesene
    type Gelesen = { categories?: string[]; changeKey?: string };
    const meine = m.categories ?? [];
    const vorher = op.base ? ((op.base.categories as string[] | null | undefined) ?? []) : undefined;
    const menge = (list: readonly string[]) => list.map(klein).sort().join("\n");
    let kategorien: string[] | null = null;
    /** 404 = Kennung veraltet bzw. gelöscht; zwischen Lesen und Schreiben geändert (412): neu lesen */
    const schutz = kennungsSchutz(op, x.ctx);
    const patch = async (id: string): Promise<{ status: number; body?: { changeKey?: string } }> => {
      const path = `${base}/messages/${id}`;
      if (!("categories" in f)) return x.call<{ changeKey?: string }>({ method: "PATCH", path, body }, [404]);
      let abgelehnt: string | undefined;
      for (let i = 0; ; i += 1) {
        const da = await frischLesen<Gelesen>(async () => {
          const res = await x.call<Gelesen>({ method: "GET", path: `${path}?$select=categories,changeKey` }, [404]);
          await schutz.gelesen(res.status === 404 ? undefined : res.body.changeKey);
          return res.status === 404 ? null : res.body;
        }, { fassung: (g) => g.changeKey, bekannt: m.graph!.etag, abgelehnt, auffaellig: (g) => !!vorher && menge(g.categories ?? []) !== menge(vorher) });
        if (!da) return { status: 404 };
        const frisch = da.categories ?? [];
        const neu = anwenden(frisch, unterschied(vorher, meine, klein), { mein: klein, frisch: klein }, (k) => k);
        kategorien = neu ?? frisch;
        const alles = { ...body, ...(neu ? { categories: neu } : {}) };
        if (!Object.keys(alles).length) return { status: 200, body: { changeKey: da.changeKey } };
        const res = await x.call<{ changeKey?: string }>({ method: "PATCH", path, body: alles, headers: ifMatch(da.changeKey, abgelehnt, i, "mail.patch", schutz.ohneErlaubt(da.changeKey)) }, [404, 412]);
        if (res.status !== 412) return res;
        abgelehnt = da.changeKey;
        if (i < VERSUCHE - 1) continue;
        await schutz.abgelehnt(abgelehnt);
        throw new Stop({ status: "retry", error: tr("sync.mailIsChangingRightNow") });
      }
    };
    let id = m.graph!.id;
    let res = await patch(id);
    if (res.status === 404) {
      // veraltete Kennung (woanders verschoben) oder gelöscht: über berg:work- bzw. Message-ID neu suchen (#288, #291);
      // nur ein eindeutiges Exemplar außerhalb des Papierkorbs bekommt die Änderung
      // i18n-ignore (Protokoll, nicht für Nutzer)
      const found = await wiederfinden(x, base, m, null, undefined, "Ändern");
      // zwei lebende Exemplare: nicht „gibt es nicht mehr“, sondern wie beim Verschieben „mehrfach vorhanden“ (Wache 18:35)
      if (found.ort === "mehrere") return { status: "failed", text: tr("hw.warum.mailSeveral"), grund: "mehrdeutigOhneWahl", ...(found.link ? { webUrl: found.link } : {}) };
      const fund = found.ort === "zurueck" || found.ort === "anders" ? found.fund : undefined;
      if (!fund) return weg(tr("sync.emailNoLongerExistsIn"));
      id = fund.id;
      res = await patch(id);
      if (res.status === 404) return weg(tr("sync.emailNoLongerExistsIn"));
    }
    return done((s) =>
      patchItem(s.mails, m.id, (y) => {
        if (!y.graph) return;
        y.graph.id = id;
        y.graph.etag = res.body?.changeKey ?? y.graph.etag;
        clearConflict(y);
        if (!kategorien) return;
        const next = uebernehmen(y.categories ?? [], meine, kategorien, klein);
        if (next.length) y.categories = next;
        else delete y.categories;
      }),
    );
  },
  async "mail.orphans"(op, x) {
    // nur zu einer gesendeten Mail mit Kopie in Outlook: deren Kopie bleibt, eigene unveränderte Entwürfe gehen
    const m = x.s.mails.find((y) => y.id === op.ref);
    if (!m || m.isDraft || !m.graph || m.shared) return gone();
    const { base } = x.mailbox(m.mailboxId);
    await eigeneVerwaiste(x, base, m.id, m.graph.id);
    return done();
  },
  async "mail.delete"(op, x) {
    if (op.data!.permanent) return permanentDelete(x, op);
    const box = x.s.mailboxes.find((b) => b.id === op.data!.mailboxId);
    const base = !box || (box.kind === "personal" && box.ownerId === x.s.me) ? "/me" : `/users/${encodeURIComponent(box.address)}`;
    const path = `${base}/messages/${op.data!.graphId}`;
    if (op.data!.etag) await loescheUnsere(x, base, op.data!.graphId as string, op.data!.etag as string);
    else await x.call({ method: "DELETE", path }, [404]);
    return done();
  },

  // ------------------------------------------------------------ Geteilte Projektmails (.bergwork/mails/)
  async "mailShare.put"(op, x) {
    const m = find(x.s.mails, op.ref, "Mail");

    if (m.graph || !m.shared) return gone();
    const p = x.s.projects.find((y) => y.id === m.shared!.projectId);
    if (!p) return gone();
    const src = m.shared.sourceMailId ? x.s.mails.find((o) => o.id === m.shared!.sourceMailId) : undefined;
    if (!sharesProjectMails(x.s) || isPrivateConversation(x.s, m.conversationId) || m.shared.by !== x.s.me) return gone();
    if (!src || !readableShareSource(x.s, src)) return { status: "failed", text: tr("sync.emailNotInOutlookYet") };
    if (!src.graph) x.defer(tr("sync.emailNotInOutlookYet"));
    const { driveId, folderId } = projectDrive(x, p);
    const file = m.shared.file ?? `${m.id}.eml`;
    let canonical: MailIndexEntry | undefined;
    let uploaded: { id: string } | undefined;
    let body: string | undefined;
    let sourceId = src.graph!.id;
    await updateMailIndex(x, driveId, folderId, async (doc) => {
      canonical = doc.mails.find(e => e.file === file || (!!m.internetMessageId && e.messageId === m.internetMessageId));
      if (canonical?.item) {
        // Bewusst erneut geteilte eigene Kopie: vorhandene Datei behalten, neue Freigabe im Index festhalten.
        const by = x.person(x.s.me)?.email.toLowerCase();
        if (canonical.sharedBy?.toLowerCase() === by && m.shared?.at && m.shared.at > canonical.sharedAt) canonical.sharedAt = m.shared.at;
        return;
      }
      if (!body) {
        const { base } = x.mailbox(src.mailboxId);
        let res = await x.call<string>({ method: "GET", path: `${base}/messages/${encodeURIComponent(sourceId)}/$value`, responseType: "base64" }, [404]);
        if (res.status === 404) {
          // Senden/Verschieben ändert die Graph-ID. Nur die eindeutig wiedergefundene echte Quelle lesen,
          // niemals Vorschautext als Original veröffentlichen oder eine Antwort erneut senden.
          const found = await wiederfinden(x, base, src, null, undefined, "Original lesen");
          if (found.fund && found.ort !== "mehrere") {
            sourceId = found.fund.id;
            res = await x.call<string>({ method: "GET", path: `${base}/messages/${encodeURIComponent(sourceId)}/$value`, responseType: "base64" }, [404]);
          }
        }
        if (res.status !== 200 || !res.body) throw new Stop({ status: "failed", text: tr("sync.emailNotInOutlookYet") });
        body = res.body;
      }
      // Unveränderte Originalbytes. Gleicher Projekt-/Message-ID-Schlüssel auf jedem Gerät.
      const targetFile = canonical?.file ?? file;
      if (!uploaded) {
        const path = `/drives/${driveId}/items/${folderId}:/${MAIL_DIR}/${encodeURIComponent(targetFile)}`;
        const res = await x.call<{id:string}>({method:"PUT",path:`${path}:/content?@microsoft.graph.conflictBehavior=fail`,bodyBase64:body,contentType:"message/rfc822"},[409]);
        uploaded = res.status === 409 ? (await x.call<{id:string}>({method:"GET",path:`${path}?$select=id`})).body : res.body;
      }
      canonical ??= indexEntry(x.s, m, targetFile, uploaded.id);
      canonical.item = uploaded.id;
      if (!doc.mails.includes(canonical)) doc.mails.push(canonical);
    });

    const entry = canonical!;
    // Urheber und Dateiname gehören zur kanonischen Teamkopie, nicht zum zweiten veröffentlichenden Gerät.
    return done((s) => {
      if (sourceId !== src.graph!.id) patchItem(s.mails, src.id, (y) => { if (y.graph) y.graph.id = sourceId; });
      patchItem(s.mails, m.id, (y) => {
      y.graph = {id:entry.item!,extra:{driveId}};
      y.shared = {...y.shared!,file:entry.file,by:s.people.find(p=>p.email.toLowerCase()===entry.sharedBy.toLowerCase())?.id ?? "",at:entry.sharedAt};
      y.done = entry.done;
      });
    }, tr("sync.sharedWithTeam", { subject: m.subject }));
  },

  async "mailShare.patch"(op, x) {
    const m = find(x.s.mails, op.ref, "Mail");
    const p = m.shared && x.s.projects.find((y) => y.id === m.shared!.projectId);
    if (!p || !m.shared?.file) return gone();
    const { driveId, folderId } = projectDrive(x, p);
    await updateMailIndex(x, driveId, folderId, (doc) => {
      for (const e of doc.mails) if (e.file === m.shared!.file) e.done = m.done;
    });
    return done();
  },
  async "mailShare.delete"(op, x) {
    return removeSharedMail(op, x);
  },
  async "mailLink.set"(op, x) {
    return setMailLink(op, x);
  }
};
