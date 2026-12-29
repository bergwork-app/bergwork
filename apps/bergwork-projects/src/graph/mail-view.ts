// Mail beim Öffnen nachladen (Mail-Vorschau wie Outlook): HTML-Inhalt, eingebettete Bilder (cid:/isInline) und bei
// Termineinladungen (eventMessage) die Besprechungsdaten samt Termin im Kalender. Der Abgleich bleibt schlank – er holt
// weiter nur Text und Kopfdaten; nichts hiervon landet im gespeicherten Zustand.
//
// Graph:
// - GET …/messages/{id}?$select=body,hasAttachments,replyTo – `@odata.type` verrät eventMessage(Request|Response)
// - GET …/messages/{id}?$expand=microsoft.graph.eventMessage/event(…) – nur für Einladungen/Antworten/Absagen
// - GET …/messages/{id}/attachments?$select=id,name,contentType,size,isInline – nur wenn das HTML cid: enthält
//   (Outlook setzt `hasAttachments` bei rein eingebetteten Bildern auf false, darum nicht danach fragen)
// - GET …/messages/{id}/attachments/{aid} (Batch) – fileAttachment mit contentId + contentBytes, nur eingebettete
// Alles mit Mail.Read(Write) bzw. Calendars.ReadWrite, keine neuen Berechtigungen.

import type { Address } from "../domain/types";
import type { GEmail } from "./pull";
import { addressOf } from "./convert";
import type { GraphTransport } from "./types";
import { sameJson } from "./doc-merge";
import type { GEvent } from "./pull";
import { batchGet, get } from "./util";
import { cidKey, cidRefs } from "../domain/mail-html";

export interface GraphMeeting {
  /** meetingRequest | meetingCancelled | meetingAccepted | meetingTenativelyAccepted | meetingDeclined | none */
  type: string;
  start?: { dateTime: string; timeZone?: string };
  end?: { dateTime: string; timeZone?: string };
  isAllDay?: boolean;
  location?: string;
  isOutOfDate?: boolean;
  /** Termin im Kalender des Postfachs (Outlook legt ihn bei Einladungen vorläufig an) */
  event?: {
    id: string;
    subject?: string;
    start?: { dateTime: string; timeZone?: string };
    end?: { dateTime: string; timeZone?: string };
    isAllDay?: boolean;
    location?: { displayName?: string };
    responseStatus?: { response?: string };
    responseRequested?: boolean;
    isOrganizer?: boolean;
    isCancelled?: boolean;
    isOnlineMeeting?: boolean;
    onlineMeeting?: { joinUrl?: string } | null;
    webLink?: string;
    type?: string;
    seriesMasterId?: string;
  };
}

export interface MailView {
  contentType: "html" | "text";
  content: string;
  /** cid (normalisiert) → data:-URL */
  inline: Record<string, string>;
  replyTo?: Address[];
  meeting?: GraphMeeting;
}

const EVENT_SELECT = "id,subject,start,end,isAllDay,location,responseStatus,responseRequested,isOrganizer,isCancelled,isOnlineMeeting,onlineMeeting,webLink,type,seriesMasterId";

const mailboxBase = (address: string | "me") => (address === "me" ? "/me" : `/users/${encodeURIComponent(address)}`);

export async function loadReplyTo(t: GraphTransport, address: string, id: string): Promise<Address[]> {
  const msg = await get<GBody>(t, `${mailboxBase(address)}/messages/${encodeURIComponent(id)}?$select=replyTo`);
  return (msg.replyTo ?? []).map(addressOf);
}

type GAttachmentMeta = { id: string; name?: string; contentType?: string; size?: number; isInline?: boolean };
type GBody = { replyTo?: GEmail[]; "@odata.type"?: string; body?: { contentType?: string; content?: string } };

/**
 * Inhalt einer Mail zum Anzeigen holen. Zwei Wege höchstens (Rückmeldung 24.11.2026: das Anzeigen dauerte einige
 * Sekunden – vorher drei nacheinander: Inhalt, Anhangliste, Bilder):
 * 1. Inhalt und Anhangliste zusammen in einem $batch
 * 2. eingebettete Bilder (nur die im HTML verwiesenen) und bei Einladungen die Termindaten, beides gleichzeitig.
 * `onBody` bekommt den Inhalt schon nach Weg 1 (Bilder noch leer), damit die Mail sofort lesbar ist.
 */
export async function loadMailView(t: GraphTransport, address: string | "me", messageId: string, onBody?: (view: MailView) => void): Promise<MailView> {
  const base = `${mailboxBase(address)}/messages/${messageId}`;
  const utc = { prefer: 'outlook.timezone="UTC"' };
  // HTML wie in Outlook (sonst liefert Graph wegen des Standards im HTTP-Client nur Text, Bilder fehlten)
  const html = { prefer: 'outlook.body-content-type="html"' };
  const bodyPath = `${base}?$select=body,hasAttachments,replyTo`;
  const listPath = `${base}/attachments?$select=id,name,contentType,size,isInline`;
  let msg: GBody | null = null;
  let list: GAttachmentMeta[] | null = null;
  const res = await t
    .request<{ responses?: { id: string; status: number; body: unknown }[] }>({
      method: "POST",
      path: "/$batch",
      body: { requests: [{ id: "body", method: "GET", url: bodyPath, headers: html }, { id: "atts", method: "GET", url: listPath }] },
    })
    // still: ohne $batch (Netz, Drosselung) einzeln wie bisher
    .catch(() => null);
  for (const r of res && res.status >= 200 && res.status < 300 ? (res.body?.responses ?? []) : []) {
    if (r.status < 200 || r.status >= 300) continue;
    if (r.id === "body") msg = r.body as GBody;
    if (r.id === "atts") list = (r.body as { value?: GAttachmentMeta[] }).value ?? [];
  }
  // Teilantwort gedrosselt/fehlgeschlagen: Inhalt einzeln (mit Wiederholung im HTTP-Client)
  msg ??= await get<GBody>(t, bodyPath, html);
  const contentType = msg.body?.contentType?.toLowerCase() === "html" ? "html" : "text";
  const content = msg.body?.content ?? "";
  const view: MailView = { contentType, content, inline: {}, replyTo: (msg.replyTo ?? []).map(addressOf) };
  const isEvent = /eventMessage/i.test(msg["@odata.type"] ?? "");
  const refs = contentType === "html" ? cidRefs(content) : [];
  if (!isEvent && !refs.length) return view;
  onBody?.({ ...view });
  const [meeting, inline] = await Promise.all([
    isEvent
      ? // still: Einladung ohne Termindetails: die Mail erscheint ohne Zusagen-Leiste
        get<Record<string, unknown> & { event?: GraphMeeting["event"] }>(t, `${base}?$expand=microsoft.graph.eventMessage/event($select=${EVENT_SELECT})`, utc).catch(() => null)
      : null,
    refs.length ? inlineImages(t, base, refs, list) : {},
  ]);
  if (meeting)
    view.meeting = {
      type: String(meeting.meetingMessageType ?? "none"),
      start: meeting.startDateTime as GraphMeeting["start"],
      end: meeting.endDateTime as GraphMeeting["end"],
      isAllDay: meeting.isAllDay as boolean | undefined,
      location: (meeting.location as { displayName?: string } | undefined)?.displayName || undefined,
      isOutOfDate: meeting.isOutOfDate as boolean | undefined,
      event: meeting.event ?? undefined,
    };
  view.inline = inline;
  return view;
}

/** Eingebettete Bilder als data:-URLs (nur die im HTML verwiesenen); `known` = Anhangliste aus Weg 1 */
async function inlineImages(t: GraphTransport, base: string, refs: string[], known: GAttachmentMeta[] | null): Promise<Record<string, string>> {
  if (!refs.length) return {};
  const list = known ?? (await get<{ value: GAttachmentMeta[] }>(t, `${base}/attachments?$select=id,name,contentType,size,isInline`).catch(() => ({ value: [] }))).value;
  // Eingebettete Anhänge (bei manchen Absendern fehlt isInline – dann alle Bilder bis 5 MB, nur geholt, wenn verwiesen)
  const wanted = list.filter((a) => a.isInline || (/^image\//i.test(a.contentType ?? "") && (a.size ?? 0) <= 5_000_000)).slice(0, 40);
  if (!wanted.length) return {};
  const full = await batchGet<{ id: string; name?: string; contentType?: string; contentId?: string; contentBytes?: string }>(t, wanted.map((a) => `${base}/attachments/${a.id}`));
  const out: Record<string, string> = {};
  const want = new Set(refs);
  for (const a of full) {
    if (!a?.contentBytes) continue;
    const type = /^image\//i.test(a.contentType ?? "") ? a.contentType! : "image/png";
    const url = `data:${type};base64,${a.contentBytes.replace(/\s/g, "")}`;
    const keys = [a.contentId && cidKey(a.contentId), a.name?.toLowerCase()].filter(Boolean) as string[];
    for (const k of keys) out[k] = url;
    // cid ohne passende contentId: Outlook nennt sie „image001.png@01DA…“ – über den Dateinamen zuordnen
    for (const r of want) if (!out[r] && a.name && r.startsWith(`${a.name.toLowerCase()}@`)) out[r] = url;
  }
  return out;
}

/** Auch außerhalb des Kalenderfensters gilt die Frage für genau diese Einladung und diesen Organisator. */
export async function respondToMeeting(t: GraphTransport, address: string | "me", eventId: string,
  action: "accept" | "tentativelyAccept" | "decline", fragen: false | ((termin: GEvent) => Promise<"send" | "skip" | "later">)): Promise<boolean> {
  const path = `${mailboxBase(address)}/events/${eventId}`;
  const lesen = () => get<GEvent>(t, path + "?$select=id,changeKey,subject,organizer,start,end,location,isCancelled", { prefer: 'outlook.timezone="UTC"' });
  let sendResponse = false;
  if (fragen) {
    let termin = await lesen();
    for (;;) {
      if (termin.isCancelled || !termin.organizer?.emailAddress?.address) return false;
      const antwort = await fragen(termin);
      if (antwort === "later") return false;
      const aktuell = await lesen();
      if (sameJson(termin, aktuell)) {
        sendResponse = antwort === "send";
        break;
      }
      termin = aktuell;
    }
  }
  // außenwirkung: Antwort an den aktuellen Organisator – Nutzer bestätigt Empfänger und Antwort
  const res = await t.request({ method: "POST", path: `${path}/${action}`, body: { sendResponse }, once: true });
  if (res.status < 200 || res.status >= 300) {
    const err = (res.body as { error?: { message?: string } } | null)?.error;
    throw new Error(err?.message ?? `HTTP ${res.status}`);
  }
  return true;
}
