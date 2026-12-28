// Ältere Mails auf Abruf (#409): ein Outlook-Ordner, „Alle Mails“ eines Postfachs und die Mails eines Projekts über alle
// eigenen Postfächer. Je Postfach erst nur Kopfdaten von neu nach alt (`/messages`, ohne Text), daraus
// was in die Ansicht gehört und noch fehlt; ganz gelesen werden höchstens `PAGE` Mails je Klick, über alle Postfächer
// gemischt nach Datum. So bleibt die Liste ohne Lücken und der Speicher am Handy klein.
// Zum Projekt gehört, was auch der Abgleich dorthin legt: zugeordnetes Gespräch, Outlook-Projektordner, Eintrag in den
// Projektdaten (auch über die Antwort-Kopfzeilen). Es wird nur gelesen: nichts verschoben, geteilt oder eingetragen –
// auch später nicht (`MailMessage.aufAbruf`).

import type { ID, MailFolder, State } from "../domain/types";
import { ownBoxes } from "../domain/mail-share";
import { teamProjectOf } from "../domain/mail-links";
import { addOnDemandMails, referencesOf } from "./map";
import { MSG_SELECT, pullOlderMessages, type GMessage } from "./pull";
import type { GraphTransport } from "./types";
import { batchGet, EXPAND_MAIL_PROPS, get, GraphError, PROP_IN_REPLY_TO, PROP_REFERENCES } from "./util";

type Kopf = Pick<GMessage, "id" | "conversationId" | "internetMessageId" | "parentFolderId" | "receivedDateTime" | "isDraft" | "singleValueExtendedProperties">;

/** Mails je Klick */
export const PAGE = 50;
/** Kopfdaten je Anfrage bzw. Anfragen je Klick (dann erst einmal zeigen, bis wohin gelesen ist) */
const HEADS = 250;
const MAX_READS = 20;
const HEAD_SELECT = "id,conversationId,internetMessageId,parentFolderId,receivedDateTime,isDraft";
const EXPAND_REFS = `singleValueExtendedProperties($filter=id eq '${PROP_IN_REPLY_TO}' or id eq '${PROP_REFERENCES}')`;

interface Quelle {
  box: ID;
  /** nächste Seite; fehlt = noch nicht angefangen */
  next?: string;
  ende: boolean;
  /** gehören in die Ansicht, noch nicht geladen (neueste zuerst) */
  rest: Kopf[];
  /** bis hier sind die Kopfdaten gelesen */
  bis?: string;
}

/**
 * Lesestand einer Ansicht: nur diese Sitzung, Beginn am Abgleichsfenster. Nie aus den vorhandenen Mails abgeleitet – eine
 * einzelne sehr alte (aus dem Projekt geladen) ließe sonst alles dazwischen aus. Bekannte fallen beim Lesen heraus
 */
export interface OlderCursor {
  quellen: Map<ID, Quelle>;
}
export const olderCursor = (): OlderCursor => ({ quellen: new Map() });

export interface OlderView {
  /** null = Ordner `folderId` bzw. „Alle Mails“ von `mailboxId` */
  projectId: ID | null;
  mailboxId: ID;
  folderId?: ID;
}

export interface OlderResult {
  /** lokale IDs der neuen Mails */
  added: ID[];
  /** in keinem lesbaren Postfach kommt noch etwas */
  end: boolean;
  /** ohne Zugriff (403) bzw. gerade nicht lesbar: die übrigen sind trotzdem geladen */
  denied: ID[];
  failed: ID[];
  /** nach `MAX_READS` Anfragen noch nicht am Ende: bis zu diesem Zeitpunkt durchsucht */
  searchedTo?: string;
}

export interface OlderDeps {
  transport: GraphTransport;
  getState(): State;
  apply(fn: (d: State) => void): void;
  /** Beginn des Abgleichsfensters */
  before: string;
}

/** Pfad des Postfachs: eigenes `/me`, sonst über die Adresse */
function pathOf(s: State, box: ID): string {
  const b = s.mailboxes.find((x) => x.id === box)!;
  return b.kind === "personal" && (b.ownerId === s.me || !b.ownerId) ? "/me" : `/users/${encodeURIComponent(b.address)}`;
}

/**
 * Outlook-Projektordner beim Öffnen am Desktop (Mail #7, features/mail/olderFolder.ts): seine Mails von vor dem
 * Abgleichsfenster auf einmal, wie auf Abruf nur zum Lesen. Liefert gelesen und neu.
 */
export async function loadFolderBefore(deps: OlderDeps, folderId: ID): Promise<{ read: number; added: number }> {
  const s = deps.getState();
  const folder = s.mailFolders.find((f) => f.id === folderId);
  if (!folder?.graph) return { read: 0, added: 0 };
  const path = pathOf(s, folder.mailboxId);
  const address = s.mailboxes.find((b) => b.id === folder.mailboxId)!.address;
  const items = await pullOlderMessages(deps.transport, path === "/me" ? "me" : address, folder.graph.id, deps.before);
  let added = 0;
  if (items.length) deps.apply((d) => void (added = addOnDemandMails(d, folder.mailboxId, items).length));
  return { read: items.length, added };
}

const hidden = (f: MailFolder | undefined) => !f || f.kind === "trash" || f.kind === "drafts";
const at = (k: Kopf) => k.receivedDateTime ?? "";

export async function loadOlder(deps: OlderDeps, view: OlderView, cursor: OlderCursor): Promise<OlderResult> {
  const { transport: t } = deps;
  const s0 = deps.getState();
  const boxes = view.projectId ? ownBoxes(s0) : [view.mailboxId];
  const quellen = boxes.map((box) => cursor.quellen.get(box) ?? cursor.quellen.set(box, { box, ende: false, rest: [] }).get(box)!);
  const out: OlderResult = { added: [], end: false, denied: [], failed: [] };
  const known = new Set(s0.mails.map((m) => m.graph?.id).filter((x): x is string => !!x));
  // inzwischen über eine andere Ansicht geladen
  for (const q of quellen) q.rest = q.rest.filter((k) => !known.has(k.id));
  const base = (box: ID) => pathOf(s0, box);
  const einOrdner = view.folderId ? s0.mailFolders.find((f) => f.id === view.folderId)?.graph?.id : undefined;
  const problem = (q: Quelle, error: unknown) => {
    if (out.denied.includes(q.box) || out.failed.includes(q.box)) return;
    const status = error instanceof GraphError ? error.status : 0;
    (status === 403 || status === 404 ? out.denied : out.failed).push(q.box);
  };
  const aus = (q: Quelle) => out.denied.includes(q.box) || out.failed.includes(q.box);

  /** Nächste Seite Kopfdaten; behält nur, was in die Ansicht gehört */
  let reads = 0;
  const lies = async (q: Quelle) => {
    reads += 1;
    const start = (expand: boolean) => `${base(q.box)}${einOrdner ? `/mailFolders/${einOrdner}` : ""}/messages?$select=${HEAD_SELECT}${expand ? `&$expand=${EXPAND_REFS}` : ""}&$filter=receivedDateTime+lt+${deps.before}&$orderby=receivedDateTime+desc&$top=${HEADS}`;
    let page: { value?: Kopf[]; "@odata.nextLink"?: string };
    try {
      page = await get(t, q.next ?? start(!!view.projectId));
    } catch (error) {
      // Mandant lehnt $expand ab (#371, dort im Delta): ohne Antwort-Kopfzeilen lesen
      if (q.next || !view.projectId || !(error instanceof GraphError) || error.status !== 400) throw error;
      page = await get(t, start(false));
    }
    const s = deps.getState();
    const folders = new Map(s.mailFolders.filter((f) => f.mailboxId === q.box && f.graph).map((f) => [f.graph!.id, f]));
    const personal = s.mailboxes.find((b) => b.id === q.box)?.kind === "personal";
    const passt = (k: Kopf) => {
      const folder = k.parentFolderId ? folders.get(k.parentFolderId) : undefined;
      // im Ordner selbst zählt alles darin, auch Entwürfe und Papierkorb
      if (view.folderId) return folder?.id === view.folderId && !known.has(k.id);
      if (k.isDraft || known.has(k.id) || hidden(folder)) return false;
      if (!view.projectId) return true;
      const conv = k.conversationId ? s.conversations[k.conversationId] : undefined;
      if (conv) return conv === view.projectId;
      if (folder!.projectId) return folder!.projectId === view.projectId;
      return teamProjectOf(s, [k.internetMessageId, ...(referencesOf(k) ?? [])], personal)?.projectId === view.projectId;
    };
    const items = page.value ?? [];
    q.rest.push(...items.filter(passt));
    q.bis = items.length ? at(items[items.length - 1]!) : q.bis;
    q.next = page["@odata.nextLink"];
    q.ende = !q.next;
  };

  // Die neuesten `PAGE` über alle Postfächer: ein Postfach ohne Vorrat erst weiterlesen, sonst fehlten seine dazwischen
  const wahl: { q: Quelle; k: Kopf }[] = [];
  while (wahl.length < PAGE) {
    const leer = quellen.filter((q) => !aus(q) && !q.rest.length && !q.ende);
    if (leer.length) {
      if (reads + leer.length > MAX_READS) break;
      await Promise.all(leer.map((q) => lies(q).catch((error: unknown) => problem(q, error))));
      continue;
    }
    const q = quellen.filter((x) => !aus(x) && x.rest.length).sort((a, b) => at(b.rest[0]!).localeCompare(at(a.rest[0]!)))[0];
    if (!q) break;
    wahl.push({ q, k: q.rest.shift()! });
  }

  for (const q of quellen) {
    const heads = wahl.filter((x) => x.q === q).map((x) => x.k);
    if (!heads.length) continue;
    let found: GMessage[] = [];
    let offen = heads;
    try {
      const statuses: number[] = [];
      const items = await batchGet<GMessage>(t, heads.map((k) => `${base(q.box)}/messages/${k.id}?$select=${MSG_SELECT}&$expand=${EXPAND_MAIL_PROPS}`), undefined, undefined, statuses);
      // gestört: beim nächsten Klick noch einmal (404 = inzwischen gelöscht bzw. verschoben)
      offen = heads.filter((_, i) => !items[i] && statuses[i] !== 404);
      found = items.filter((x): x is GMessage => !!x);
      if (offen.length) problem(q, null);
      const withAtt = found.filter((m) => m.hasAttachments);
      const atts = await batchGet<{ value: GMessage["attachments"] }>(t, withAtt.map((m) => `${base(q.box)}/messages/${m.id}/attachments?$select=id,name,contentType,size,isInline`));
      withAtt.forEach((m, i) => (m.attachments = atts[i]?.value));
    } catch (error) {
      if (!found.length) problem(q, error);
    }
    q.rest.unshift(...offen);
    if (found.length) deps.apply((d) => void out.added.push(...addOnDemandMails(d, q.box, found)));
  }

  const lesbar = quellen.filter((q) => !out.denied.includes(q.box));
  // alles gesperrt: kein Ende, der Knopf bleibt zum erneuten Versuch
  out.end = !!lesbar.length && lesbar.every((q) => q.ende && !q.rest.length);
  if (!out.end && !out.failed.length && wahl.length < PAGE) out.searchedTo = lesbar.filter((q) => !q.ende).map((q) => q.bis ?? "").filter(Boolean).sort().at(-1);
  return out;
}
