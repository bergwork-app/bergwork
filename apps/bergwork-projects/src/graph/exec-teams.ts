// Teams (Kanäle, Chats, Nachrichten): Handler und ihre Hilfen aus graph/exec.ts (#234). Nachgeladen beim ersten Auftrag dieser Art
// (exec.ts `handlerFor`); gemeinsame Hilfen und Typen bleiben im Kern.

import { appLog } from "../platform/applog";
import { kurz } from "../platform/teamlog";
import type { Attachment, ChatChannel, ChatMessage, ID, Project, State } from "../domain/types";
import { projectTitle } from "../domain/selectors";
import { sanitizeName } from "../domain/naming";
import type { GraphOp } from "./ops";
import { NACHGEREIHT } from "./ops";
import { channelFits } from "../domain/chat";
import { encodePath } from "./pull";
import type { GraphRequest } from "./types";
import { chatTextToHtml } from "../domain/chat-code";
import { escapeHtml, localId, shareId, textToBase64 } from "./util";
import { currentLang, t as tr } from "../i18n";
import { base64ToBytes, retryAfter } from "./http";
import "../i18n/einrichtung";
import "../i18n/vorlage-ordner";
import "../i18n/aufgaben-anhaenge";
import "../i18n/aussen";
import "../i18n/einrichtung";
import "../i18n/voraussetzungen";
import { ALTER_STAND_MS, erstNachsehen, merkeAufruf, nichtGefunden, zweiterLauf, type ChatFile, type ChatImage, type DriveItemRes, Exec, type ExecResult, GRAPH_URL, type Handler, Stop, b64Length, classify, clearConflict, done, driveUploadSession, drivePutTimeout, find, gone, knownBefore, logSafe, m365Follow, numberedName, patchItem, readersOf, sendChunks, shareRead, uploadWeg } from "./exec";

/** Gruppenchat-Suche: so viele gescheiterte Versuche, dann aufgeben (#261, Frage der Wache 27.11.2026) */
export const CHAT_SEARCH_MAX = 10;

/**
 * Gruppenchat nach unklarem Ausgang suchen (#261): gleiches Thema, genau dieselben Mitglieder. Ohne Zeitgrenze: die
 * Uhr des Geräts und `createdDateTime` des Servers können auseinanderliegen (e2e mit vorgestellter Seitenuhr: der Chat aus
 * dem ersten Versuch galt als „zu alt“, „Erneut versuchen“ legte einen zweiten an). Gleiches Thema und dieselben Leute
 * sind derselbe Chat – wie bei `createChat` in der App und der Übernahme im Abgleich (map.ts `pendingGroupChat`).
 * `/me/chats` lässt sich nur nach lastMessagePreview/createdDateTime ordnen – ein frischer Chat ohne Nachricht hat keine
 * Vorschau –, also alle Seiten (`@odata.nextLink`). `$expand=members` liefert höchstens 25 Mitglieder: Kandidaten mit
 * 25 werden über `/chats/{id}/members` vollständig verglichen. Scheitert die Suche (400/403/429/5xx, kein Netz), wird
 * nicht angelegt: der Auftrag bleibt unklar und wird später erneut versucht (Rückmeldung 27.11.2026). Nach
 * `CHAT_SEARCH_MAX` gescheiterten Suchen (mit Backoff knapp eine Stunde; ohne Netz zählt nicht) gibt er auf: der Chat
 * zeigt „Nicht angelegt“ mit „Erneut versuchen“ (`createError`)
 */
async function findGroupChat(x: Exec, op: GraphOp, ch: ChatChannel, aad: string[]): Promise<{ id: string; webUrl?: string } | null> {
  type Listed = { id: string; webUrl?: string; topic?: string | null; createdDateTime?: string; members?: { userId?: string }[] };
  // `client-request-id` (Graph-Diagnose, wie im Graph-SDK): ein scheiternder Suchlauf lässt sich bei Microsoft zuordnen
  const cid = globalThis.crypto.randomUUID();
  const read = async <T>(path: string): Promise<{ value: T[]; "@odata.nextLink"?: string }> => {
    const req: GraphRequest = { method: "GET", path, headers: { "client-request-id": cid } };
    const res = await x.t.request<{ value: T[]; "@odata.nextLink"?: string }>(req);
    if (res.status >= 200 && res.status < 300) return res.body;
    if (res.status === 401) throw new Stop(classify(res, req));
    const fails = res.status === 0 ? Number(op.data?.searchFails ?? 0) : Number(op.data?.searchFails ?? 0) + 1;
    if (fails >= CHAT_SEARCH_MAX) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "abgleich", `Chat ${kurz(ch.id)}: Suche ${fails}-mal gescheitert (zuletzt ${res.status}, client-request-id ${cid}), aufgegeben – nicht angelegt, am Chat „Erneut versuchen“`);
      const text = tr("chat.notCreatedUnsure");
      throw new Stop({ status: "failed", text, apply: (s) => patchItem(s.channels, ch.id, (y) => (y.createError = { at: new Date().toISOString(), text })) });
    }
    if (fails) await x.ctx.merke?.({ data: { searchFails: fails } });
    // i18n-ignore (Protokoll, nicht für Nutzer)
    const why = `Chat ${kurz(ch.id)}: Suche nach unklarem Ausgang gescheitert (${res.status}), nicht neu angelegt – später erneut (client-request-id ${cid})`;
    appLog("warn", "abgleich", why);
    throw new Stop(res.status === 0 ? { status: "offline", error: why, unknown: true } : { status: "retry", error: why, unknown: true, afterMs: retryAfter(res.headers["retry-after"]) || undefined });
  };
  const ids = (ms: { userId?: string }[] | undefined) => (ms ?? []).map((m) => m.userId ?? "").sort().join(",");
  const want = [...aad].sort().join(",");
  for (let next: string | undefined = "/me/chats?$expand=members&$top=50"; next; ) {
    const page: { value: Listed[]; "@odata.nextLink"?: string } = await read<Listed>(next);
    for (const c of page.value) {
      if ((c.topic ?? "") !== (ch.name ?? "")) continue;
      let members = c.members ?? [];
      if (members.length >= 25) {
        members = [];
        for (let more: string | undefined = `/chats/${c.id}/members`; more; ) {
          const p: { value: { userId?: string }[]; "@odata.nextLink"?: string } = await read<{ userId?: string }>(more);
          members.push(...p.value);
          more = p["@odata.nextLink"];
        }
      }
      if (ids(members) === want) return c;
    }
    next = page["@odata.nextLink"];
  }
  return null;
}

// ---------------------------------------------------------------- Teams

function messagePath(x: Exec, m: Pick<ChatMessage, "channelId" | "parentId">, gid?: string): string {
  const ch = x.s.channels.find((c) => c.id === m.channelId);
  if (!ch) throw new Stop({ status: "done" });
  if (!ch.graph) x.defer(tr("sync.channelChatIsStillBeing"));
  if (ch.kind === "chat") return `/chats/${ch.graph!.id}/messages${gid ? `/${gid}` : ""}`;
  const team = ch.graph!.extra?.teamId ?? x.teamId();
  const base = `/teams/${team}/channels/${ch.graph!.id}/messages`;
  if (m.parentId) {
    const parent = x.s.chat.find((p) => p.id === m.parentId);
    if (!parent?.graph) x.defer(tr("sync.originalMessageIsStillBeing"));
    return `${base}/${parent!.graph!.id}/replies${gid ? `/${gid}` : ""}`;
  }
  return `${base}${gid ? `/${gid}` : ""}`;
}

/** Im Chat laufen softDelete und undoSoftDelete über /users/{id}/chats/… */
function deletePath(x: Exec, m: ChatMessage, id: string): string {
  const ch = x.s.channels.find((c) => c.id === m.channelId);
  const path = messagePath(x, m, id);
  return ch?.kind === "chat" ? `/users/${x.person(x.s.me)?.graph?.id}${path}` : path;
}

/** HTML einer Nachricht: Zitat, Text, eingebettete Bilder (`src`), Datei-Anhänge als `<attachment id>` */
function chatHtml(x: Exec, m: ChatMessage, images: { src: string; name: string }[], fileIds: string[]): string {
  const quoted = m.replyTo ? x.s.chat.find((q) => q.id === m.replyTo) : undefined;
  let content = chatTextToHtml(m.text);
  if (quoted) content = `<blockquote>${escapeHtml(x.person(quoted.authorId)?.name ?? "")}: ${escapeHtml(quoted.text.slice(0, 200))}</blockquote>${content}`;
  content += images.map((i) => `<img src="${i.src}" alt="${escapeHtml(i.name)}">`).join("");
  content += fileIds.map((id) => `<attachment id="${id}"></attachment>`).join("");
  return content;
}

/**
 * Bearbeiten einer gesendeten Nachricht: Teams ersetzt Text und Anhänge, also alles mitschicken, was schon in Teams
 * liegt (Datei-Verweise mit ihrer eTag-GUID, eingebettete Bilder mit ihrer Adresse in Teams)
 */
function editBody(x: Exec, m: ChatMessage) {
  const files = (m.attachments ?? []).filter((a) => a.graph?.webUrl && a.graph.extra?.share && etagGuid(a.graph.id));
  const images = (m.attachments ?? []).filter((a) => a.graph?.extra?.hosted);
  const content = chatHtml(x, m, images.map((a) => ({ src: `${GRAPH_URL}${a.graph!.extra!.hosted}`, name: a.name })), files.map((a) => a.graph!.id));
  return { body: { contentType: "html", content }, ...(files.length ? { attachments: files.map((a) => ({ id: a.graph!.id, contentType: "reference", contentUrl: a.graph!.webUrl!, name: a.name })) } : {}) };
}

// ---------------------------------------------------------------- Teams: Anhänge

/** Bilder (PNG, JPEG, GIF) bis zu dieser Größe gehen eingebettet (hostedContents) in die Nachricht, größere als Datei */
export const CHAT_INLINE_IMAGE_MAX = 3 * 1024 * 1024;

/** Ab dieser Größe lädt eine Upload-Sitzung die Datei in Stücken hoch statt eines einzelnen PUT */
const DRIVE_SIMPLE_MAX = 4 * 1024 * 1024;

/** Ordner im OneDrive der sendenden Person, in den Teams Dateien aus Chats legt (Name in der Sprache von Teams) */
export const CHAT_FILES_FOLDERS = ["Microsoft Teams-Chatdateien", "Microsoft Teams Chat Files"] as const; // i18n-ignore (Ordnernamen von Teams)

const ITEM_SELECT = "id,eTag,webUrl,name,size,folder,parentReference";

const HOSTED_SRC = /https:\/\/graph\.microsoft\.com\/v1\.0(\/[^"'\s>]*?\/hostedContents\/([^/"'\s>]+)\/\$value)/g;

/** GUID aus dem eTag eines driveItems (`"{GUID},n"`): Teams verlangt sie als `id` eines Datei-Anhangs */
export function etagGuid(etag?: string): string | undefined {
  return /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(etag ?? "")?.[1];
}

/** Wie ein Anhang nach Teams geht: eingebettetes Bild, vorhandene Datei verlinken oder Datei hochladen */
export function chatAttachmentKind(a: Attachment): "image" | "link" | "upload" {
  if (a.graph?.extra?.hosted) return "image";
  if (a.source || (a.graph?.webUrl && a.graph.extra?.share)) return "link";
  if (/^image\/(png|jpe?g|gif)$/i.test(a.mime) && a.size > 0 && a.size <= CHAT_INLINE_IMAGE_MAX) return "image";
  return "upload";
}

/** Vorbereiten scheiterte: Text für die Person (darf den Dateinamen nennen), Grund fürs Protokoll (ohne Namen) */
class ChatSendError extends Error {
  constructor(
    readonly text: string,
    readonly reason: string,
  ) {
    super(reason);
  }
}

/** Inhalt eines Anhangs als Base64: aus der App (Text, IndexedDB) oder ein eingebettetes Bild aus Teams */
async function chatBytes(x: Exec, a: Attachment): Promise<string | null> {
  if (a.content?.type === "text") return textToBase64(a.content.text);
  if (a.content?.type === "blob") {
    const b = await x.ctx.blob?.(a.content.key);
    // leere Datei (Base64 "") ist ein Inhalt (#372)
    if (b != null) return b;
  }
  if (a.graph?.extra?.hosted) {
    const res = await x.call<string>({ method: "GET", path: a.graph.extra.hosted, responseType: "base64" }, [403, 404]);
    if (res.status === 200) return res.body;
  }
  return null;
}

/**
 * Wohin Teams Dateien legt: im Kanal der Dateiordner des Kanals in der Team-Ablage (`filesFolder`), im Chat der Ordner
 * „Microsoft Teams Chat Files“ im eigenen OneDrive (vorhandener Ordner in der Sprache von Teams, sonst neu angelegt)
 */
async function chatFilesTarget(x: Exec, ch: ChatChannel): Promise<{ driveId: string; folderId: string }> {
  const of = (item: DriveItemRes) => {
    if (!item.parentReference?.driveId) throw new ChatSendError(tr("sync.chatAttachmentsMissing"), "Ablageordner ohne driveId"); // i18n-ignore (Protokoll)
    return { driveId: item.parentReference.driveId, folderId: item.id };
  };
  if (ch.kind === "channel") {
    const team = ch.graph!.extra?.teamId ?? x.teamId();
    return of((await x.call<DriveItemRes>({ method: "GET", path: `/teams/${team}/channels/${ch.graph!.id}/filesFolder` })).body);
  }
  for (const name of CHAT_FILES_FOLDERS) {
    const res = await x.call<DriveItemRes>({ method: "GET", path: `/me/drive/root:/${encodePath(name)}?$select=id,parentReference` }, [404]);
    if (res.status === 200) return of(res.body);
  }
  const name = currentLang() === "de" ? CHAT_FILES_FOLDERS[0] : CHAT_FILES_FOLDERS[1];
  const root = (await x.call<{ id: string; parentReference?: { driveId?: string } }>({ method: "GET", path: "/me/drive/root?$select=id,parentReference" })).body;
  const drive = root.parentReference?.driveId ?? (await x.call<{ id: string }>({ method: "GET", path: "/me/drive?$select=id" })).body.id;
  const res = await x.call<DriveItemRes>({ method: "POST", path: `/drives/${drive}/items/${root.id}/children`, body: { name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" } }, [409]);
  return of(res.status === 409 ? (await x.call<DriveItemRes>({ method: "GET", path: `/me/drive/root:/${encodePath(name)}?$select=id,parentReference` })).body : res.body);
}

/**
 * Datei in den Ablageordner laden, ohne Vorhandenes zu überschreiben: Name belegt und gleich groß (dieselbe Datei, z. B.
 * nach einem Versuch ohne Antwort) → diese nehmen, sonst „Name (2)“. Groß: Upload-Sitzung in Stücken.
 */
async function uploadChatFile(x: Exec, target: { driveId: string; folderId: string }, name: string, bytes: string, mime: string): Promise<DriveItemRes> {
  const size = b64Length(bytes);
  /** einfacher PUT: klein, oder Microsoft lehnt Upload-Sitzungen im Laufwerk ab (#378, Weg fürs Protokoll) */
  let put = size < DRIVE_SIMPLE_MAX || !x.t.uploadChunk;
  let putWeg: string | undefined;
  for (let n = 1; n <= 20; n += 1) {
    const each = n === 1 ? name : numberedName(name, n);
    const at = `/drives/${target.driveId}/items/${target.folderId}:/${encodePath(each)}:`;
    if (!put) {
      // außenwirkung: niemand – Anhang der Nachricht als neue Datei im Ablageordner (fail bei belegtem Namen)
      const session = await driveUploadSession(x, at, each, size, "chat");
      if (session.status === "session") {
        const last = await sendChunks(x, session.uploadUrl, base64ToBytes(bytes), each, "chat");
        const item = last?.body as DriveItemRes | undefined;
        if (!item?.id) throw new ChatSendError(tr("sync.chatAttachmentsMissing"), "Upload-Sitzung ohne driveItem"); // i18n-ignore (Protokoll)
        uploadWeg("chat", session.weg, size);
        return item;
      }
      // Microsoft lehnt Upload-Sitzungen hier ab (#378): einfacher PUT bis zur Grenze
      if (session.status === "put") {
        put = true;
        putWeg = session.weg;
      }
    }
    if (put) {
      // außenwirkung: niemand – Anhang der Nachricht als neue Datei im Ablageordner (fail bei belegtem Namen)
      const res = await x.call<DriveItemRes>({ method: "PUT", path: `${at}/content?@microsoft.graph.conflictBehavior=fail`, bodyBase64: bytes, contentType: mime || "application/octet-stream", timeoutMs: drivePutTimeout(size) }, [409]);
      if (res.status !== 409) {
        if (putWeg) uploadWeg("chat", putWeg, size);
        return res.body;
      }
    }
    const there = await x.call<DriveItemRes>({ method: "GET", path: `/drives/${target.driveId}/items/${target.folderId}:/${encodePath(each)}?$select=${ITEM_SELECT}` }, [404]);
    if (there.status === 200 && there.body.size === size) return there.body;
  }
  throw new ChatSendError(tr("sync.alreadyExistsInTheDestination", { name }), "Name 20-mal belegt"); // i18n-ignore (Protokoll)
}

/**
 * Alles, was in die Nachricht gehört, in Microsoft 365 bereitlegen (Microsoft: „Send chatMessage with file
 * attachment“): Dateien hochladen bzw. vorhandene driveItems (Projektablage, weitergeleitete Teams-Dateien) auflösen –
 * Teams braucht `webUrl` und die GUID aus dem eTag. Im Chat liegen Dateien im OneDrive der sendenden Person, also für die
 * Chatmitglieder freigeben; im Kanal nur Dateien außerhalb der Team-Ablage (die Mitglieder des Teams sehen sie schon).
 */
async function prepareChatAttachments(x: Exec, m: ChatMessage, ch: ChatChannel): Promise<{ files: ChatFile[]; images: ChatImage[] }> {
  const files: ChatFile[] = [];
  const images: ChatImage[] = [];
  let target: { driveId: string; folderId: string } | undefined;
  const where = async () => (target ??= await chatFilesTarget(x, ch));
  for (const a of m.attachments ?? []) {
    let kind = chatAttachmentKind(a);
    if (kind === "link") {
      const path = a.source ? `/drives/${a.source.driveId}/items/${a.source.itemId}?$select=${ITEM_SELECT}` : `/shares/${shareId(a.graph!.webUrl!)}/driveItem?$select=${ITEM_SELECT}`;
      const res = await x.call<DriveItemRes>({ method: "GET", path }, [403, 404]);
      const guid = res.status === 200 ? etagGuid(res.body.eTag) : undefined;
      if (res.status === 200 && guid && res.body.webUrl && !res.body.folder) {
        files.push({ att: a, guid, webUrl: res.body.webUrl, driveId: res.body.parentReference?.driveId ?? a.source?.driveId ?? "", itemId: res.body.id, how: "link" });
        continue;
      }
      // dort nicht (mehr) erreichbar: mit dem Inhalt in der App als Kopie hochladen, sonst ehrlicher Fehler
      if (!a.content) throw new ChatSendError(tr("sync.chatFileUnavailable", { name: a.name }), `Datei nicht erreichbar (HTTP ${res.status})`); // i18n-ignore (Protokoll)
      kind = "upload";
    }
    const bytes = await chatBytes(x, a);
    if (bytes == null) throw new ChatSendError(tr("sync.attachmentMissing", { name: a.name }), "Inhalt fehlt"); // i18n-ignore (Protokoll)
    if (kind === "image" && b64Length(bytes) <= CHAT_INLINE_IMAGE_MAX) {
      images.push({ att: a, temp: String(images.length + 1), bytes });
      continue;
    }
    const item = await uploadChatFile(x, await where(), a.name, bytes, a.mime);
    const guid = etagGuid(item.eTag);
    if (!guid || !item.webUrl) throw new ChatSendError(tr("sync.chatAttachmentsMissing"), "hochgeladene Datei ohne eTag-GUID oder webUrl"); // i18n-ignore (Protokoll)
    files.push({ att: a, guid, webUrl: item.webUrl, driveId: item.parentReference?.driveId ?? (await where()).driveId, itemId: item.id, how: "upload" });
  }
  // Freigabe für die Mitglieder (Leserechte, ohne Einladungsmail)
  const recipients = readersOf(x, ch.memberIds);
  for (const f of files) {
    if (!recipients.length) break;
    if (!f.driveId) continue;
    if (ch.kind === "channel" && f.driveId === (await where()).driveId) continue;
    const res = await shareRead(x, f, recipients);
    if (res.status < 300) continue;
    // eigene hochgeladene Datei ohne Freigabe: die anderen sähen nur einen Link ohne Zugriff → nicht senden
    if (f.how === "upload") throw new ChatSendError(tr("sync.chatShareFailed", { name: f.att.name }), `Freigabe abgelehnt (HTTP ${res.status})`); // i18n-ignore (Protokoll)
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "chat", `Freigabe einer verlinkten Datei abgelehnt (HTTP ${res.status}); vorhandene Rechte gelten`);
  }
  return { files, images };
}

/** Nicht gesendet: Grund an die Nachricht (mit „Erneut senden“), Protokollzeile ohne Namen */
function chatFailed(m: ChatMessage, text: string, reason: string): ExecResult {
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "chat", `Nachricht nicht gesendet (${(m.attachments ?? []).length} Anhänge): ${logSafe(reason)}`);
  const at = new Date().toISOString();
  return { status: "failed", text, apply: (s) => patchItem(s.chat, m.id, (y) => (y.sendError = { at, text })) };
}

/** Nachrichtentext ohne HTML und Leerraum (Vergleich mit dem, was Teams gespeichert hat) */
const plainOf = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

const CHANNEL_NAME = /[~#%&*{}+/\\:<>?|'"]/g;

/** Name in Teams: der Kanalname in Bergwork (bei der Anlage nach dem Benennungsmuster gesetzt) */
const channelName = (ch: ChatChannel) => sanitizeName("channel", ch.name) || ch.name.replace(CHANNEL_NAME, " ").slice(0, 50);

/**
 * Lokal angelegter Kanal ist derselbe wie ein schon bekannter: Nachrichten umhängen, lokalen Eintrag entfernen, Projekt
 * auf den bekannten zeigen lassen (kein Geister-Kanal neben dem echten, Büro-Tag BT10)
 */
function mergeChannel(s: State, fromId: ID, toId: ID, projectId?: ID) {
  for (const m of s.chat) if (m.channelId === fromId) m.channelId = toId;
  s.channels = s.channels.filter((c) => c.id !== fromId);
  if (!projectId) return;
  patchItem(s.channels, toId, (c) => (c.projectId = projectId));
  patchItem(s.projects, projectId, (p) => (p.teamsChannelId = toId));
}

/** Kanal-Verweis des Projekts: bekannt (`extra`) oder frisch aus projekt.json (Kollege hat ihn eben eingetragen) */
async function storedChannelId(x: Exec, p: Project): Promise<string | null> {
  const known = p.graph?.extra?.channelId;
  if (known && known !== "none") return known;
  const driveId = p.graph?.extra?.driveId;
  const folderId = p.graph?.extra?.folderId;
  if (!driveId || !folderId) return null;
  // kodierung-ok: eigene JSON-Datei der App (nur der Kanal-Verweis)
  const res = await x.call<string>({ method: "GET", path: `/drives/${driveId}/items/${folderId}:/.bergwork/projekt.json:/content`, responseType: "text" }, [404]);
  if (res.status !== 200) return null;
  try {
    const id = (JSON.parse(typeof res.body === "string" ? res.body : JSON.stringify(res.body)) as { m365?: { channelId?: unknown } }).m365?.channelId;
    return typeof id === "string" && id && id !== "none" ? id : null;
  } catch {
    return null;
  }
}

export const HANDLERS: Partial<Record<GraphOp["kind"], Handler>> = {

  // ------------------------------------------------------------ Teams
  async "channel.create"(op, x) {
    const ch = find(x.s.channels, op.ref, tr("common.channel"));
    if (ch.graph) return gone();
    // Ohne Teams (persönliches Konto, keine Lizenz) bleibt der Kanal lokal
    if (!x.ctx.caps.teams) return gone();
    const team = x.teamId();
    if (!team) x.defer(tr("sync.sharedTeamNotKnownYet"));
    const project = x.s.projects.find((p) => p.id === ch.projectId);
    // Projekt hängt inzwischen an einem Kanal aus Microsoft 365 (projekt.json des Kollegen gelesen): derselbe – der
    // lokale Eintrag geht darin auf, kein zweiter Kanal und kein Geister-Kanal (Büro-Tag BT10)
    const linked = project && x.s.channels.find((c) => c.id !== ch.id && c.kind === "channel" && !!c.graph && (c.projectId === project.id || c.id === project.teamsChannelId));
    if (linked) return done((s) => mergeChannel(s, ch.id, linked.id, project!.id), tr("sync.channelAdopted", { name: linked.name }));
    const name = channelName(ch);
    const title = project ? projectTitle(project, x.s) : undefined;
    // Doppel-Schutz: erst frisch lesen. Ein Kollege oder ein anderes eigenes Gerät kann den Kanal schon angelegt haben,
    // bevor dieses Gerät dessen projekt.json gelesen hat (Rückmeldung 24.11.2026); gleicher Name oder Beschreibung
    // „Projekt …“ (in Teams umbenannt) = derselbe Kanal, sofern kein anderes Projekt ihn nutzt
    type GChannel = { id: string; displayName: string; description?: string | null; webUrl?: string };
    const taken = new Set([...x.s.projects.filter((q) => q.id !== project?.id).map((q) => q.graph?.extra?.channelId), ...x.s.channels.filter((c) => c.id !== ch.id && c.projectId && c.projectId !== project?.id).map((c) => c.graph?.id)].filter(Boolean));
    const free = (c: GChannel) => !taken.has(c.id);
    const sameName = (c: GChannel) => c.displayName.toLowerCase() === name.toLowerCase();
    const all = (await x.call<{ value: GChannel[] }>({ method: "GET", path: `/teams/${team}/channels` })).body.value;
    let created: GChannel | undefined = all.find((c) => free(c) && sameName(c)) ?? (title ? all.find((c) => free(c) && channelFits({ name: "" }, title, c.description ?? "")) : undefined);
    // projekt.json nennt schon einen Kanal (Kollege hat angelegt, Teams listet ihn noch nicht): über die ID übernehmen
    if (!created && project) {
      const ref = (await storedChannelId(x, project)) ?? undefined;
      if (ref && !taken.has(ref)) {
        const one = await x.call<GChannel>({ method: "GET", path: `/teams/${team}/channels/${encodeURIComponent(ref)}` }, [403, 404]);
        if (one.status === 200 && one.body?.id) created = one.body;
      }
    }
    // gerade hier angelegt (nicht per Name gefunden): Teams listet neue Kanäle verzögert (graph/map.ts applyChannels)
    let madeHere = false;
    if (!created) {
      // gleichnamiger Kanal eines anderen Projekts: nicht übernehmen (Teams lehnt den Namen ab, sichtbar als Fehler)
      if (all.some(sameName)) return { status: "conflict", text: tr("sync.channelNameTaken", { name }) };
      // außenwirkung: Mitglieder des Firmenteams sehen den neuen Kanal (Teams-Aktivität; Mail laut Doku nicht belegt) – Nutzer legt das Projekt mit Projektkanal an
      const res = await x.call<GChannel>({ method: "POST", path: `/teams/${team}/channels`, body: { displayName: name, description: title ? tr("sync.project", { project: title }) : "", membershipType: "standard" } }, [400, 409]);
      created = res.status < 300 ? res.body : undefined;
      madeHere = !!created;
      if (!created) {
        // gleichzeitig angelegt (anderes Gerät, Wiederholung nach Zeitüberschreitung): übernehmen
        const list = await x.call<{ value: GChannel[] }>({ method: "GET", path: `/teams/${team}/channels?$filter=${encodeURIComponent(`displayName eq '${name.replace(/'/g, "''")}'`)}` });
        created = list.body.value.find(free);
        // Name vergeben, Teams listet den Kanal aber (noch) nicht: kein „abgelehnt“ als Sackgasse – warten und erneut
        // übernehmen, sobald Teams ihn zeigt (neue Kanäle erscheinen verzögert)
        if (!created && res.status === 400 && /NameAlreadyExists|already exist/i.test(JSON.stringify(res.body ?? ""))) return { status: "retry", error: tr("sync.channelExistsWaiting", { name }), afterMs: 30_000 };
        // außenwirkung: niemand – nur Fehlertext zum Kanal-Anlegen oben (kein eigener Aufruf)
        if (!created) return classify(res, { method: "POST", path: `/teams/${team}/channels` });
      }
    }
    const gid = created.id;
    const webUrl = created.webUrl;
    const createdHere = madeHere ? new Date().toISOString() : undefined;
    return {
      ...done((s) => {
        // derselbe Kanal ist hier schon bekannt (Abgleich während der Anlage): darin aufgehen statt zwei Einträge
        const twin = s.channels.find((c) => c.id !== ch.id && c.graph?.id === gid);
        if (twin) mergeChannel(s, ch.id, twin.id, project?.id);
        else patchItem(s.channels, ch.id, (y) => (y.graph = { id: gid, webUrl, extra: { teamId: team! }, ...(createdHere ? { createdHere } : {}) }));
        if (project) patchItem(s.projects, project.id, (p) => (p.graph = { id: p.graph?.id ?? "", ...p.graph, extra: { ...(p.graph?.extra ?? {}), channelId: gid } }));
      }, madeHere ? tr("sync.channelCreated", { name }) : tr("sync.channelAdopted", { name: created.displayName })),
      follow: m365Follow(x, [project], { channelId: gid }),
    };
  },
  async "chat.create"(op, x) {
    const ch = find(x.s.channels, op.ref, "Chat");
    if (ch.graph) return gone();
    if (!x.ctx.caps.chats) return gone();
    const ids = Array.from(new Set([x.s.me, ...ch.memberIds]));
    const aad = ids.map((id) => x.person(id)?.graph?.id).filter((v): v is string => !!v);
    if (aad.length < 2) return { status: "failed", text: tr("sync.aChatNeedsAtLeast") };
    const group = aad.length > 2;
    // voriger Versuch unklar (#261): Gruppenchat schon angelegt? (gleiches Thema, gleiche Mitglieder, seit dem Auftrag) –
    // ein 1:1-Chat ist bei Graph ohnehin derselbe
    if (group && (erstNachsehen(x) || op.data?.check)) {
      const hit = await findGroupChat(x, op, ch, aad);
      if (hit && x.ctx.wieder) zweiterLauf(op, "Chat besteht schon"); // i18n-ignore (Protokoll)
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (hit) return done((s) => patchItem(s.channels, ch.id, (y) => (y.graph = { id: hit.id, webUrl: hit.webUrl })), `Chat ${kurz(ch.id)}: nach unklarem Ausgang schon angelegt, nicht doppelt`);
    }
    if (group) {
      const offen = await nichtGefunden(x, op, () => {
        const text = tr("chat.notCreatedUnsure");
        return { status: "failed", text, apply: (s) => patchItem(s.channels, ch.id, (y) => (y.createError = { at: new Date().toISOString(), text })) };
      }, false);
      if (offen) return offen;
      // erreichbar? (siehe `merkeAufruf`) – nicht über die Chatliste: ist sie gesperrt, geht das Anlegen trotzdem
      await x.call({ method: "GET", path: "/me?$select=id" });
      await merkeAufruf(x, op);
    }
    // außenwirkung: Chatmitglieder sehen den neuen Chat – Nutzer legt den Chat mit genau diesen Personen an
    const res = await x.call<{ id: string; webUrl?: string }>({
      method: "POST",
      path: "/chats",
      body: {
        chatType: group ? "group" : "oneOnOne",
        ...(group && ch.name ? { topic: ch.name } : {}),
        members: aad.map((id) => ({ "@odata.type": "#microsoft.graph.aadUserConversationMember", roles: ["owner"], "user@odata.bind": `${GRAPH_URL}/users('${id}')` })),
      },
    });
    return done((s) => patchItem(s.channels, ch.id, (y) => (y.graph = { id: res.body.id, webUrl: res.body.webUrl })));
  },
  async "chat.rename"(op, x) {
    const ch = find(x.s.channels, op.ref, "Chat");
    await x.call({ method: "PATCH", path: `/chats/${ch.graph!.id}`, body: { topic: ch.name } });
    return done();
  },
  async "message.post"(op, x) {
    const m = find(x.s.chat, op.ref, tr("common.message"));
    if (m.graph) return gone();
    const path = messagePath(x, m);
    const ch = x.s.channels.find((c) => c.id === m.channelId)!;
    const atts = m.attachments ?? [];
    type Posted = { id: string; webUrl?: string; etag?: string; createdDateTime?: string; from?: { user?: { id: string } }; body?: { content?: string }; attachments?: { id: string; contentType?: string }[] };
    // was Teams von einer Nachricht zeigt: Datei-Verweise und eingebettete Bilder
    const shown = (r: Posted) => (r.attachments ?? []).filter((a) => a.contentType === "reference").length + (r.body?.content?.match(/\/hostedContents\//g)?.length ?? 0);
    // eigene Nachricht mit gleichem Text und gleich vielen Anhängen (Teams formt das HTML um: nur Text vergleichen)
    const me = x.person(x.s.me)?.graph?.id;
    const want = plainOf(chatHtml(x, m, [], []));
    const sameMine = async () => (await x.call<{ value: Posted[] }>({ method: "GET", path: `${path}?$top=50` })).body.value.filter((r) => r.from?.user?.id === me && plainOf(r.body?.content ?? "") === want && shown(r) === atts.length);
    // Schon angekommen? Nur eine, die vor dem Senden nicht da war (#269: ohne Geräteuhr – vorher zählte „seit dem
    // Einreihen“ nach der Uhr dieses Geräts; ein absichtlich wiederholtes „ok“ im Zeitfenster galt als schon gesendet)
    const known = knownBefore(op);
    // Auftrag aus einem älteren Stand (#401), ohne diese Liste: gleiche eigene Nachricht, die der Zustand keiner anderen
    // selbst geschriebenen zuordnet und die nicht älter ist als diese. Eine schon eingelesene Kopie wird diese Nachricht
    const seit = Date.parse(m.at) - 5 * 60_000;
    const eingelesen = (id: string) => x.s.chat.find((c) => c.id !== m.id && c.graph?.id === id);
    const passt = (r: Posted) => {
      const c = eingelesen(r.id);
      return (!c || c.id === localId("msg", r.id)) && !(Date.parse(r.createdDateTime ?? "") < seit);
    };
    if (erstNachsehen(x) && (known || x.ctx.wieder)) {
      const hit = (await sameMine()).find((r) => (known ? !known.includes(r.id) : passt(r)));
      if (hit && x.ctx.wieder) {
        zweiterLauf(op, "Nachricht steht schon in Teams"); // i18n-ignore (Protokoll)
        return done((s) => {
          s.chat = s.chat.filter((c) => c.id === m.id || c.graph?.id !== hit.id);
          patchItem(s.chat, m.id, (y) => ((y.graph = { id: hit.id }), delete y.sendError));
        });
      }
      if (hit) return done((s) => patchItem(s.chat, m.id, (y) => ((y.graph = { id: hit.id }), delete y.sendError)));
      const unsicher = () => chatFailed(m, tr("sync.sendUnsure"), "nach Neustart nicht zu klären"); // i18n-ignore (Protokoll)
      const offen = await nichtGefunden(x, op, unsicher, false);
      if (offen) return offen;
      // aus einer alten Sicherung nachgereiht: die Liste reicht nicht so weit zurück, dass „nicht da“ etwas hieße
      if (op.data?.[NACHGEREIHT] && !op.data.nachgefragt && (x.ctx.now?.() ?? Date.now()) - Date.parse(m.at) > ALTER_STAND_MS) return unsicher();
    }
    try {
      const { files, images } = await prepareChatAttachments(x, m, ch);
      const content = chatHtml(x, m, images.map((i) => ({ src: `../hostedContents/${i.temp}/$value`, name: i.att.name })), files.map((f) => f.guid));
      const body = {
        body: { contentType: "html", content },
        ...(files.length ? { attachments: files.map((f) => ({ id: f.guid, contentType: "reference", contentUrl: f.webUrl, name: f.att.name })) } : {}),
        ...(images.length ? { hostedContents: images.map((i) => ({ "@microsoft.graph.temporaryId": i.temp, contentBytes: i.bytes, contentType: i.att.mime })) } : {}),
      };
      // vorhandene gleichlautende eigene festhalten, unmittelbar vor dem Senden
      await merkeAufruf(x, op, x.ctx.unknown && known ? undefined : { knownIds: (await sameMine()).map((r) => r.id) });
      // außenwirkung: Chat-/Kanalmitglieder und Erwähnte (Teams-Benachrichtigung) – Nutzer drückt „Senden“ im Chat; API chat_send nur mit Bestätigung
      const res = await x.call<Posted>({ method: "POST", path, body });
      const graph = { id: res.body.id, webUrl: res.body.webUrl, etag: res.body.etag };
      // Beleg: Teams' Antwort muss jeden Datei-Verweis (gleiche GUID) und jedes Bild enthalten, sonst zeigt Teams die
      // Nachricht ohne Anhang (bei leerem Text leer) – das ist kein „gesendet“
      const got = new Set((res.body.attachments ?? []).map((a) => String(a.id).toLowerCase()));
      const lostFiles = files.filter((f) => !got.has(f.guid.toLowerCase())).length;
      const hosted = [...(res.body.body?.content ?? "").matchAll(HOSTED_SRC)].map((h) => ({ path: h[1]!, id: h[2]! }));
      const lostImages = Math.max(0, images.length - hosted.length);
      const at = new Date().toISOString();
      if (lostFiles || lostImages) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "chat", `Teams hat Anhänge nicht übernommen: Dateien ${files.length - lostFiles}/${files.length}, Bilder ${images.length - lostImages}/${images.length}`);
        return done((s) => patchItem(s.chat, m.id, (y) => ((y.graph = graph), (y.sendError = { at, text: tr("sync.chatAttachmentsMissing") }))));
      }
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (atts.length) appLog("info", "chat", `Nachricht mit ${atts.length} Anhängen gesendet: ${files.filter((f) => f.how === "upload").length} hochgeladen, ${files.filter((f) => f.how === "link").length} verlinkt, ${images.length} eingebettet`);
      return done((s) =>
        patchItem(s.chat, m.id, (y) => {
          y.graph = graph;
          delete y.sendError;
          for (const a of y.attachments ?? []) {
            const f = files.find((z) => z.att.id === a.id);
            if (f) a.graph = { id: f.guid, webUrl: f.webUrl, extra: { share: "1", driveId: f.driveId, itemId: f.itemId } };
            const i = images.findIndex((z) => z.att.id === a.id);
            if (i >= 0 && hosted[i]) {
              a.graph = { id: hosted[i]!.id, extra: { hosted: hosted[i]!.path } };
              a.inline = true;
            }
          }
        }),
      );
    } catch (error) {
      if (error instanceof ChatSendError) return chatFailed(m, error.text, error.reason);
      if (error instanceof Stop && error.result.status === "failed") return chatFailed(m, error.result.text, error.result.text);
      if (error instanceof Stop && error.result.status === "denied") return chatFailed(m, error.result.error, error.result.error);
      throw error;
    }
  },
  async "message.edit"(op, x) {
    const m = find(x.s.chat, op.ref, tr("common.message"));
    // Ein gelöschter Platzhalter ist keine Bearbeitung. Den Text liefert erst Rückgängig wieder.
    if (m.deleted) return done((s) => patchItem(s.chat, m.id, (y) => {
      if (y.graph) y.graph.extra = { ...y.graph.extra, bearbeitungOffen: "1" };
    }));
    // außenwirkung: Chat-/Kanalmitglieder sehen „bearbeitet“ – Nutzer bearbeitet die eigene Nachricht
    await x.call({ method: "PATCH", path: messagePath(x, m, m.graph!.id), body: editBody(x, m) });
    return done((s) => patchItem(s.chat, m.id, clearConflict));
  },
  async "message.delete"(op, x) {
    const m = find(x.s.chat, op.ref, tr("common.message"));
    if (!m.deleted || !m.graph || m.authorId !== x.s.me || op.data?.zurueckgenommen) return gone();
    const path = deletePath(x, m, m.graph.id);
    const lesen = () => x.call<{ deletedDateTime?: string | null }>({ method: "GET", path: messagePath(x, m, m.graph!.id) }, [404]);
    const vor = await lesen();
    if (vor.status === 404 || vor.body.deletedDateTime || !(x.ctx.jetzt?.() ?? x.s).chat.find((y) => y.id === m.id)?.deleted) return gone();
    // außenwirkung: Chat-/Kanalmitglieder sehen „gelöscht“ – Nutzer löscht die eigene Nachricht
    const antwort = await x.call({ method: "POST", path: `${path}/softDelete`, once: true }, [404]);
    if (antwort.status === 404) return gone();
    // Nur ein bestätigtes eigenes Löschen mit genau diesem Teams-Zeitstempel lässt sich zurücknehmen.
    const nach = await lesen();
    const geloescht = nach.status === 200 && nach.body.deletedDateTime;
    return done((s) => patchItem(s.chat, m.id, (y) => {
      if (geloescht && y.graph) y.graph.extra = { ...y.graph.extra, eigeneLoeschung: geloescht };
    }));
  },
  async "message.restore"(op, x) {
    const m = find(x.s.chat, op.ref, tr("common.message"));
    if (m.deleted || !m.graph || m.authorId !== x.s.me) return gone();
    const eigene = m.graph.extra?.eigeneLoeschung;
    if (!eigene) return gone();
    const current = await x.call<{ deletedDateTime?: string | null }>({ method: "GET", path: messagePath(x, m, m.graph.id) });
    if (current.body.deletedDateTime !== eigene) return gone();
    const path = deletePath(x, m, m.graph.id);
    // außenwirkung: Teams zeigt die eigene Nachricht wieder – der Verfasser nimmt das Löschen zurück
    await x.call({ method: "POST", path: `${path}/undoSoftDelete`, once: true });
    const nachtrag: GraphOp[] = m.graph.extra?.bearbeitungOffen
      ? [{ kind: "message.edit", key: `message.edit:${m.id}`, ref: m.id, fields: { text: m.text } }] : [];
    return done((s) => patchItem(s.chat, m.id, (y) => {
      if (!y.graph?.extra) return;
      delete y.graph.extra.eigeneLoeschung;
      delete y.graph.extra.bearbeitungOffen;
    }), undefined, nachtrag);
  },
  async "message.react"(op, x) {
    const m = find(x.s.chat, op.ref, tr("common.message"));
    const path = messagePath(x, m, m.graph!.id);
    const now = new Set((op.fields?.reactions as string[]) ?? []);
    const before = new Set((op.base?.reactions as string[]) ?? []);
    // außenwirkung: Verfasser der Nachricht (Teams-Aktivität) – Nutzer klickt die Reaktion an bzw. wieder weg
    for (const emoji of now) if (!before.has(emoji)) await x.call({ method: "POST", path: `${path}/setReaction`, body: { reactionType: emoji } });
    for (const emoji of before) if (!now.has(emoji)) await x.call({ method: "POST", path: `${path}/unsetReaction`, body: { reactionType: emoji } });
    return done();
  },
  async "message.pin"(op, x) {
    const m = find(x.s.chat, op.ref, tr("common.message"));
    const ch = x.s.channels.find((c) => c.id === m.channelId)!;
    if (m.pinned) {
      // außenwirkung: Chatmitglieder sehen die Anheftung – Nutzer heftet die Nachricht an bzw. löst sie
      await x.call({ method: "POST", path: `/chats/${ch.graph!.id}/pinnedMessages`, body: { "message@odata.bind": `${GRAPH_URL}/chats/${ch.graph!.id}/messages/${m.graph!.id}` } }, [409]);
    } else {
      const pins = await x.call<{ value: { id: string; message?: { id: string } }[] }>({ method: "GET", path: `/chats/${ch.graph!.id}/pinnedMessages?$expand=message` });
      const pin = pins.body.value.find((p) => p.message?.id === m.graph!.id);
      if (pin) await x.call({ method: "DELETE", path: `/chats/${ch.graph!.id}/pinnedMessages/${pin.id}` }, [404]);
    }
    return done();
  },
  /** Gelesen-Stand eines Chats in Teams (stimmt dann auch in der Teams-App); `at` vor der letzten Nachricht = ungelesen ab dort */
  async "chat.read"(op, x) {
    const ch = x.s.channels.find((c) => c.id === op.ref);
    const user = x.s.graph?.account;
    if (!x.ctx.caps.chats || ch?.kind !== "chat" || !ch.graph || !user?.userId) return gone();
    const who = { id: user.userId, tenantId: user.tenantId };
    const all = op.data?.all !== false;
    await x.call({ method: "POST", path: `/chats/${ch.graph.id}/${all ? "markChatReadForUser" : "markChatUnreadForUser"}`, body: all ? { user: who } : { user: who, lastMessageReadDateTime: op.data?.at } }, [403, 404]);
    return gone();
  }
};
