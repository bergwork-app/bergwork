// Marken an Mails in Microsoft 365: jede eingegangene Mail läuft je Automation genau einmal, egal auf wie vielen
// Geräten Bergwork offen ist und ob eines mitten im Nachholen abstürzt. Die Marke ist eine erweiterte Eigenschaft der
// Nachricht (Recht Mail.ReadWrite bzw. Mail.ReadWrite.Shared – beide schon erteilt, keine neue Berechtigung):
//   claim:<gerät>:<zeit>   ein Gerät arbeitet daran (nach 15 min ohne Abschluss darf ein anderes übernehmen)
//   done:<lauf>:<zeit>     ausgeführt          failed:<lauf>:<zeit>   gescheitert (steht im Protokoll)
//   …:<projekt>            seit #276 mit dem Projekt des Laufs: zieht man die Mail in ein anderes Projekt, läuft die
//                          Automation dort noch einmal (Anhänge der neuesten Mail fehlten im neuen Projekt)
//   skipped:<grund>:<zeit> hier nicht ausgeführt (abgeschaltet, gilt hier nicht, ohne Projekt) – gibt die Mail wieder frei
// Bis 0.1.59 stand für einen nicht ausgeführten Lauf „done:skipped:…“: das zählt ebenfalls nicht als erledigt (#276,
// Rückmeldung 30.11.2026: neue Mail ins Projekt gezogen, nur die Anhänge der älteren Mails wurden abgelegt).
// Das erste Gerät gewinnt: Setzen nur mit If-Match (changeKey) – ein zweites Gerät bekommt 412 und liest neu –,
// danach Nachlesen, ob die eigene Marke steht.

import type { GraphTransport } from "../../graph/types";
import type { GAttachment, GMessage } from "../../graph/pull";
import { MSG_SELECT } from "../../graph/pull";
import { EXPAND_MAIL_PROPS, get } from "../../graph/util";

export const MARK_SET = "{7d3e2a51-4c8b-4f0e-9a61-2b5c8d7e0f13}";
/** Wie lange eine Übernahme gilt, bevor ein anderes Gerät sie für verwaist hält */
export const CLAIM_TTL_MS = 15 * 60_000;
export const PAGE = 50;

export const markProp = (automationId: string) => `String ${MARK_SET} Name bwAuto.${automationId.replace(/[^A-Za-z0-9._-]/g, "_")}`;

export const mailboxBase = (address: string, own: boolean) => (own ? "/me" : `/users/${encodeURIComponent(address)}`);

type WithProps = { singleValueExtendedProperties?: { id: string; value: string }[] };

export interface MailRef {
  id: string;
  at: string;
  subject: string;
  mark?: string;
  /** Konversation (Outlook) – „zugeordnet“ prüft damit, ob die Mail in ein Projekt-Gespräch gehört (#241) */
  conv?: string;
}

const markOf = (m: WithProps, prop: string) => m.singleValueExtendedProperties?.find((p) => p.id.toLowerCase() === prop.toLowerCase())?.value;
export const isFinished = (mark: string | undefined) => !!mark && /^(done|failed):/.test(mark) && !mark.startsWith("done:skipped:");

/** Projekt eines Laufs an der Marke (bis 0.1.59 ohne) */
export const markProject = (mark: string | undefined) => {
  const p = mark?.split(":")[3];
  return p ? decodeURIComponent(p) : undefined;
};

/**
 * Erledigt für dieses Projekt? Ohne Projekt (Nachholen): jede erledigte Marke. Marke ohne Projekt (bis 0.1.59): erledigt,
 * außer sie ist älter als die Zuordnung zu diesem Projekt (`since`, Stempel in den Projektdaten) – dann galt der Lauf
 * einem früheren Projekt oder tat nichts
 */
export const finishedFor = (mark: string | undefined, projectId?: string, since?: string) => {
  if (!isFinished(mark)) return false;
  if (!projectId) return true;
  const p = markProject(mark);
  if (p) return p === projectId;
  const at = decodeURIComponent(mark!.split(":")[2] ?? "");
  return !since || !at || at >= since;
};

const SKIP_FOLDERS = ["sentitems", "drafts", "deleteditems", "junkemail", "outbox"];
const skipCache = new Map<string, Promise<Set<string>>>();

/** IDs der Ordner, deren Mails nicht als „eingegangen“ zählen (Gesendet, Entwürfe, Gelöscht, Junk, Postausgang) */
function skipFolders(t: GraphTransport, base: string): Promise<Set<string>> {
  let p = skipCache.get(base);
  if (!p) {
    p = Promise.all(SKIP_FOLDERS.map((wk) => get<{ id: string }>(t, `${base}/mailFolders/${wk}?$select=id`).then((f) => f.id, () => null))).then((ids) => new Set(ids.filter((x): x is string => !!x)));
    skipCache.set(base, p);
  }
  return p;
}

export const __resetMarks = () => skipCache.clear();

/**
 * Eingegangene Mails ab `since` (einschließlich), älteste zuerst, je Seite PAGE – mit Marke dieser Automation. Nicht
 * aus dem Abgleichsfenster, sondern direkt aus dem Postfach: auch nach drei Wochen Urlaub vollständig.
 */
export async function listIncoming(t: GraphTransport, base: string, address: string, since: string, automationId: string, next?: string): Promise<{ items: MailRef[]; next?: string }> {
  const prop = markProp(automationId);
  const path =
    next ??
    `${base}/messages?$select=id,receivedDateTime,subject,isDraft,from,parentFolderId,conversationId&$filter=receivedDateTime ge ${since}&$orderby=receivedDateTime asc&$top=${PAGE}&$expand=singleValueExtendedProperties($filter=id eq '${prop}')`;
  const page = await get<{ value: (GMessage & WithProps)[]; "@odata.nextLink"?: string }>(t, path);
  const skip = await skipFolders(t, base);
  const me = address.toLowerCase();
  const items = page.value
    .filter((m) => !m.isDraft && !skip.has(m.parentFolderId) && (m.from?.emailAddress?.address ?? "").toLowerCase() !== me && !!m.receivedDateTime)
    .map((m) => ({ id: m.id, at: new Date(m.receivedDateTime!).toISOString(), subject: m.subject ?? "", mark: markOf(m, prop), ...(m.conversationId ? { conv: m.conversationId } : {}) }));
  return { items, next: page["@odata.nextLink"] };
}

/**
 * `gone`: die Mail ist unter dieser Outlook-ID nicht (mehr) da (verschoben, gelöscht) – es lief nichts, also nie
 * „erledigt“; später mit der dann gültigen ID erneut (#293)
 */
export type ClaimResult = "claimed" | "finished" | "busy" | "gone";

/** Mail für diese Automation übernehmen – erstes Gerät gewinnt */
export async function claimMail(t: GraphTransport, base: string, mailId: string, automationId: string, deviceId: string, now: Date, projectId?: string, since?: string, retry = true): Promise<ClaimResult> {
  const prop = markProp(automationId);
  const read = () => get<{ id: string; changeKey?: string } & WithProps>(t, `${base}/messages/${mailId}?$select=id,changeKey&$expand=singleValueExtendedProperties($filter=id eq '${prop}')`);
  const cur = await read();
  const mark = markOf(cur, prop);
  if (finishedFor(mark, projectId, since)) return "finished";
  if (mark?.startsWith("claim:")) {
    const [, dev, at] = mark.split(":");
    const age = now.getTime() - Date.parse(decodeURIComponent(at ?? ""));
    if (dev !== deviceId && age < CLAIM_TTL_MS) return "busy";
  }
  const value = `claim:${deviceId}:${encodeURIComponent(now.toISOString())}`;
  const res = await t.request({
    method: "PATCH",
    path: `${base}/messages/${mailId}`,
    body: { singleValueExtendedProperties: [{ id: prop, value }] },
    headers: cur.changeKey ? { "If-Match": `W/"${cur.changeKey}"` } : undefined,
  });
  if (res.status === 412) return retry ? claimMail(t, base, mailId, automationId, deviceId, now, projectId, since, false) : "busy";
  if (res.status === 404) return "gone";
  if (res.status >= 400 || res.status === 0) throw new Error(`Graph ${res.status}`);
  // Nachlesen: steht unsere Marke? (falls ein Server If-Match nicht beachtet)
  const after = markOf(await read(), prop);
  return after === value ? "claimed" : finishedFor(after, projectId, since) ? "finished" : "busy";
}

/** Ergebnis an die Mail schreiben (ohne If-Match: die Übernahme gehört uns) */
export async function finishMail(t: GraphTransport, base: string, mailId: string, automationId: string, result: "done" | "failed" | "skipped", runId: string, now: Date, projectId?: string) {
  const value = `${result}:${encodeURIComponent(runId)}:${encodeURIComponent(now.toISOString())}${projectId ? `:${encodeURIComponent(projectId)}` : ""}`;
  await t.request({ method: "PATCH", path: `${base}/messages/${mailId}`, body: { singleValueExtendedProperties: [{ id: markProp(automationId), value }] } });
}

/**
 * Gesendete Mails ab `since` (einschließlich), älteste zuerst – aus „Gesendete Elemente“ (#195, Rückmeldung 25.11.2026:
 * dasselbe für den Ausgang bei gesendeten Mails), aus berg:work wie aus Outlook gesendet. Zeit wie beim Eingang
 * `receivedDateTime` (in „Gesendete Elemente“: wann die Kopie dort ankam, also beim Senden).
 */
export async function listSent(t: GraphTransport, base: string, since: string, automationId: string, next?: string): Promise<{ items: MailRef[]; next?: string }> {
  const prop = markProp(automationId);
  const path =
    next ??
    `${base}/mailFolders/sentitems/messages?$select=id,receivedDateTime,subject,isDraft,conversationId&$filter=receivedDateTime ge ${since}&$orderby=receivedDateTime asc&$top=${PAGE}&$expand=singleValueExtendedProperties($filter=id eq '${prop}')`;
  const page = await get<{ value: (GMessage & WithProps)[]; "@odata.nextLink"?: string }>(t, path);
  const items = page.value.filter((m) => !m.isDraft && !!m.receivedDateTime).map((m) => ({ id: m.id, at: new Date(m.receivedDateTime!).toISOString(), subject: m.subject ?? "", mark: markOf(m, prop), ...(m.conversationId ? { conv: m.conversationId } : {}) }));
  return { items, next: page["@odata.nextLink"] };
}

/**
 * Volle Nachricht (für den Zustand, wenn sie außerhalb des Abgleichsfensters liegt oder der Abgleich sie noch nicht
 * gebracht hat) – mit den Bergwork-Eigenschaften (lokale ID: in berg:work gesendete Mail wiedererkennen) und den
 * Anhängen. Rückmeldung 25.11.2026 (es kam nur die .eml an, Anhänge fehlten): bis 0.1.34 kam die Mail hier ohne Anhänge in den
 * Zustand, wenn das Nachholen schneller war als der Abgleich – abgelegt wurden 0 Anhänge, die Mail galt als abgelegt,
 * nur die .eml folgte (ihr Inhalt kommt später aus Outlook).
 */
export async function fetchMail(t: GraphTransport, base: string, mailId: string): Promise<GMessage> {
  const g = await get<GMessage>(t, `${base}/messages/${mailId}?$select=${MSG_SELECT}&$expand=${EXPAND_MAIL_PROPS}`);
  // wie der Abgleich (graph/pull.ts): Anhänge nur als Metadaten, Inhalte bei Bedarf; `hasAttachments` fehlt = nachsehen
  if (g.hasAttachments !== false) g.attachments = (await get<{ value: GAttachment[] }>(t, `${base}/messages/${mailId}/attachments?$select=id,name,contentType,size,isInline`)).value;
  return g;
}
