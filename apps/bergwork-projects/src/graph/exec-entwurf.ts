// Entwurf in Outlook vor dem Schreiben und Senden prüfen: lesen, Anhänge zuordnen, bei fremden Änderungen anhalten und den Stand
// holen (graph/entwurf.ts). Gebraucht von `mail.draft` und `mail.send` (graph/exec-mail.ts).

import type { Attachment, EntwurfStand, ID, MailMessage, State } from "../domain/types";
import { htmlToText } from "../domain/mail-compose";
import { uid } from "../domain/id";
import { cidKey, cidRefs } from "../domain/mail-html";
import { appLog } from "../platform/applog";
import { kurz } from "../platform/teamlog";
import { t as tr } from "../i18n";
import { addressOf } from "./convert";
import { type Exec, type ExecResult, patchItem, pushNotice } from "./exec";
import { type Abweichung, type GAnhang, type Gelesen, abweichungen, eigenSumme, enthaeltEigenen, eigenerTextGeaendert, ganzAusOutlook, gleicheEmpfaenger, neuerStand, standAus, textSumme, zusammenfuehren } from "./entwurf";
import type { GraphOp } from "./ops";
import type { GEmail } from "./pull";
import { klein, nachlesen } from "./unterschied";

type Eigene = ReadonlyMap<ID, string>;

/** Nicht senden: in Outlook steht etwas anderes, der Entwurf ist schon gesendet oder verschwunden */
export class Angehalten extends Error {
  constructor(
    readonly art: "changed" | "sent" | "gone",
    readonly f?: Gelesen,
    readonly was: Abweichung[] = [],
    readonly stand?: EntwurfStand,
    readonly eigene?: Eigene,
  ) {
    super(art);
  }
}

type GNachricht = { id: string; changeKey?: string; webLink?: string; internetMessageId?: string; isDraft?: boolean; subject?: string; toRecipients?: GEmail[]; ccRecipients?: GEmail[]; bccRecipients?: GEmail[]; body?: { contentType?: string; content?: string } };

/** Klartext eines Körpers aus Outlook */
export const klartext = (body: GNachricht["body"]) => (body?.contentType?.toLowerCase() === "html" ? htmlToText(body.content ?? "") : (body?.content ?? ""));

/** Was Exchange auf unser Schreiben geantwortet hat: nur dagegen wird danach verglichen, nie gegen die eigene Eingabe */
export interface Antwort extends Pick<Gelesen, "betreff" | "an" | "cc" | "bcc" | "text"> {
  /** Körper kam als HTML: verglichen wird dann mit dem HTML des Entwurfs, beides durch denselben Wandler */
  html: boolean;
}
export function antwortVon(body: unknown): Antwort | undefined {
  const g = body as GNachricht | undefined;
  if (!g?.toRecipients || !g.body) return undefined;
  return { betreff: g.subject ?? "", an: g.toRecipients.map(addressOf), cc: (g.ccRecipients ?? []).map(addressOf), bcc: (g.bccRecipients ?? []).map(addressOf), text: klartext(g.body), html: g.body.contentType?.toLowerCase() === "html" };
}

const HTML = { prefer: 'outlook.body-content-type="html"' };
/** Text des Entwurfs über das HTML, mit dem eigenen Wandler */
export async function leseHtmlText(x: Exec, base: string, id: string): Promise<string | null> {
  const res = await x.call<GNachricht>({ method: "GET", path: `${base}/messages/${id}?$select=body`, headers: HTML }, [404]);
  return res.status === 404 ? null : klartext(res.body?.body);
}

/** Entwurf samt allen Anhängen (auch Folgeseiten); `null` = gibt es unter dieser Kennung nicht. `html`: Körper als HTML lesen */
export async function leseEntwurf(x: Exec, base: string, id: string, html = false): Promise<Gelesen | null> {
  type Seite = { value?: GAnhang[]; "@odata.nextLink"?: string };
  const [res, erste] = await Promise.all([
    x.call<GNachricht>({ method: "GET", path: `${base}/messages/${id}?$select=id,changeKey,webLink,internetMessageId,isDraft,subject,toRecipients,ccRecipients,bccRecipients,body`, ...(html ? { headers: HTML } : {}) }, [404]),
    x.call<Seite>({ method: "GET", path: `${base}/messages/${id}/attachments?$select=id,name,contentType,size,isInline` }, [404]),
  ]);
  if (res.status === 404) return null;
  const g = res.body;
  const anhaenge: GAnhang[] = erste.status === 404 ? [] : [...(erste.body?.value ?? [])];
  let seite = erste.status === 404 ? undefined : erste.body?.["@odata.nextLink"];
  while (seite) {
    const r: { body?: Seite } = await x.call<Seite>({ method: "GET", path: seite });
    anhaenge.push(...(r.body?.value ?? []));
    seite = r.body?.["@odata.nextLink"];
  }
  return { id, fassung: g.changeKey, webLink: g.webLink, internetMessageId: g.internetMessageId, isDraft: g.isDraft, betreff: g.subject ?? "", an: (g.toRecipients ?? []).map(addressOf), cc: (g.ccRecipients ?? []).map(addressOf), bcc: (g.bccRecipients ?? []).map(addressOf), text: klartext(g.body), anhaenge };
}

/** Kennung der eingebetteten Bilder: gehört zu fileAttachment, die Liste kennt sie nicht (400) */
export async function leseBildkennungen(x: Exec, base: string, id: string, anhaenge: readonly GAnhang[]) {
  for (const p of anhaenge) {
    if (!p.isInline || p.contentId !== undefined) continue;
    const one = await x.call<{ contentId?: string | null }>({ method: "GET", path: `${base}/messages/${id}/attachments/${p.id}` }, [404]);
    p.contentId = one.status === 200 ? (one.body?.contentId ?? null) : null;
  }
}

/** Ab hier entscheidet bei gleichem Namen die Größe, nicht der Inhalt (sonst Herunterladen bis 150 MB) */
const INHALT_MAX = 3 * 1024 * 1024;
export const laenge = (b64: string) => Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);

export interface Zuordnung {
  /** Anhang der Mail → Kennung am Entwurf */
  eigene: Map<ID, string>;
  /** fehlen am Entwurf */
  fehlt: Attachment[];
  /** kannte die App, der Nutzer hat sie entfernt */
  entfernt: GAnhang[];
  /** hat jemand anderes angehängt */
  fremd: GAnhang[];
}

/** Woher der Inhalt eines lokalen Anhangs kommt: ersetzt jemand die Datei unter derselben lokalen Kennung, ist sie neu */
export const inhaltVon = (a: Attachment): string | undefined => (a.content?.type === "blob" ? a.content.key : a.content?.type === "text" ? textSumme(`t${a.content.text}`) : undefined);

/**
 * Anhänge des Entwurfs den Anhängen der Mail zuordnen: über die Kennung, eingebettete Bilder über ihre cid, sonst Name und
 * Inhalt, nie nur über den Namen. `frisch`: den Entwurf hat die App eben angelegt, alles daran kommt von ihr bzw. vom Original
 */
export async function ordneAnhaenge(x: Exec, m: MailMessage, base: string, f: Gelesen, stand: EntwurfStand | undefined, o: { frisch: boolean; html?: string; /** beantwortete bzw. weitergeleitete Mail; `weiter`: deren Anhänge legt Outlook in den Entwurf */ original?: MailMessage; weiter?: boolean; bytes: (a: Attachment) => Promise<string | null> }): Promise<Zuordnung> {
  const da = f.anhaenge ?? [];
  await leseBildkennungen(x, base, f.id, da);
  const refs = o.html !== undefined ? new Set(cidRefs(o.html)) : null;
  const eigene = new Map<ID, string>();
  const frei = new Set(da);
  const nimm = (a: Attachment, p: GAnhang) => {
    frei.delete(p);
    eigene.set(a.id, p.id);
  };
  const ersetzt = (a: Attachment) => {
    const alt = stand?.anhaenge.find((s) => s.id === a.graph?.id)?.inhalt;
    const neu = inhaltVon(a);
    return !!alt && !!neu && alt !== neu;
  };
  for (const a of m.attachments) {
    const p = !ersetzt(a) && a.graph ? da.find((q) => q.id === a.graph!.id && frei.has(q)) : undefined;
    if (p) nimm(a, p);
  }
  for (const a of m.attachments) {
    if (eigene.has(a.id) || !a.inline || !a.contentId) continue;
    const p = da.find((q) => frei.has(q) && !!q.contentId && cidKey(q.contentId) === cidKey(a.contentId!));
    if (p) nimm(a, p);
  }
  const dortBytes = async (p: GAnhang) => {
    const r = await x.call<string>({ method: "GET", path: `${base}/messages/${f.id}/attachments/${p.id}/$value`, responseType: "base64" }, [404, 405]);
    return r.status === 200 && typeof r.body === "string" ? r.body : null;
  };
  const vomOriginal = (p: GAnhang) => !!o.original?.attachments.some((q) => (o.weiter || (!!q.inline && !!p.isInline)) && q.name === p.name && q.size === p.size);
  for (const a of m.attachments) {
    if (eigene.has(a.id)) continue;
    const gleicherName = da.filter((p) => frei.has(p) && !p.isInline && p.name === a.name);
    if (!gleicherName.length) continue;
    // von createForward kopiert und der Name kommt nur einmal vor: Outlooks eigene Kopie, Inhalt nicht nachladen
    const kopie = o.weiter && a.graph && o.original?.attachments.some((q) => q.graph?.id === a.graph!.id) && o.original.attachments.filter((q) => q.name === a.name).length === 1 && gleicherName.length === 1 && (o.frisch || vomOriginal(gleicherName[0]!));
    if (kopie) {
      nimm(a, gleicherName[0]!);
      continue;
    }
    const mein = await o.bytes(a);
    for (const p of gleicherName) {
      // Outlook zählt etwas mehr als die reine Datei
      const soll = mein !== null ? laenge(mein) : a.size;
      if (Math.abs(p.size - soll) > Math.max(16_384, soll * 0.05)) continue;
      if (soll >= INHALT_MAX || (mein !== null ? (await dortBytes(p)) === mein : p.size === a.size)) {
        nimm(a, p);
        break;
      }
    }
  }
  const entfernt: GAnhang[] = [];
  const fremd: GAnhang[] = [];
  for (const p of frei) {
    const bekannt = o.frisch || !!stand?.anhaenge.some((s) => s.id === p.id) || vomOriginal(p);
    if (p.isInline) {
      // Eingebettete bleiben, solange der Text sie verweist (Verlauf, Signaturlogos); Klartext-Mail: immer
      if (bekannt && refs && p.contentId && !refs.has(cidKey(p.contentId))) entfernt.push(p);
      else if (!bekannt && !(p.contentId && refs?.has(cidKey(p.contentId)))) fremd.push(p);
    } else (bekannt ? entfernt : fremd).push(p);
  }
  return { eigene, fehlt: m.attachments.filter((a) => !eigene.has(a.id)), entfernt, fremd };
}

/** Stand für einen Entwurf von vor dieser Angabe: Was die App nicht zeigt, gilt als fremd, eigenes bleibt */
function gezeigterStand(m: MailMessage, f: Gelesen, was: readonly Abweichung[]): EntwurfStand {
  const beide = (a: { email: string }[], b: { email: string }[]) => a.filter((q) => b.some((p) => klein(p.email) === klein(q.email))).map((q) => ({ name: "", email: q.email }));
  return standAus({ betreff: f.betreff, an: beide(m.to, f.an), cc: beide(m.cc, f.cc), bcc: beide(m.bcc ?? [], f.bcc) }, m.mailboxId, was.includes("text") ? "" : textSumme(f.text), was.includes("text") ? "" : eigenSumme(m));
}

/** Weicht Outlook von dem ab, was die App zeigt? Für Entwürfe ohne gemerkten Stand */
export function gegenGezeigtes(m: MailMessage, f: Gelesen, zu: Zuordnung): Abweichung[] {
  const unveraendert = !!m.graph?.etag && m.graph.etag === f.fassung;
  const out: Abweichung[] = [];
  if (zu.fremd.length) out.push("anhaenge");
  if (unveraendert) return out;
  if (!gleicheEmpfaenger(m.to, f.an) || !gleicheEmpfaenger(m.cc, f.cc) || !gleicheEmpfaenger(m.bcc, f.bcc)) out.push("empfaenger");
  if (m.subject.trim() !== f.betreff.trim()) out.push("betreff");
  if (!enthaeltEigenen(f, m)) out.push("text");
  return out;
}

/** Steht im Outlook-Entwurf noch, was die App kennt? `was` leer = ja; `stand` = wogegen verglichen wurde */
export async function pruefeVorher(x: Exec, m: MailMessage, base: string, f: Gelesen, zu: Zuordnung, stand: EntwurfStand | undefined, eigener: boolean): Promise<{ f: Gelesen; was: Abweichung[]; stand: EntwurfStand }> {
  const sieh = (g: Gelesen) => (stand ? abweichungen(stand, g, m, zu.eigene, m) : eigener ? (zu.fremd.length ? (["anhaenge"] as Abweichung[]) : []) : gegenGezeigtes(m, g, zu));
  let was = sieh(f);
  // kurz nach dem eigenen Schreiben liefert Outlook manchmal noch die vorige Fassung (graph/unterschied.ts)
  if (was.length && stand && f.fassung !== stand.fassung) {
    await new Promise<void>((r) => setTimeout(r, nachlesen.ms));
    const g = await leseEntwurf(x, base, f.id);
    if (g?.isDraft) was = sieh((f = g));
  }
  return { f, was, stand: stand ?? (eigener ? standAus({ ...f, anhaenge: [] }, m.mailboxId, textSumme(f.text), "") : gezeigterStand(m, f, was)) };
}

const WAS = { anhaenge: "sync.draftAttachments", empfaenger: "sync.draftRecipients", betreff: "sync.draftSubject", text: "sync.draftText" } as const;
export const abweichungText = (was: readonly Abweichung[]) => tr("sync.draftChangedInOutlook", { items: was.map((w) => tr(WAS[w])).join(", ") });

/** Eigene Fassung als neuer Entwurf neben dem in Outlook: gleiche Unterhaltung, eigene Kennung, nie zusammen gesendet */
export function eigeneFassung(s: State, y: MailMessage, id: ID): MailMessage {
  const kopie = JSON.parse(JSON.stringify(y)) as MailMessage;
  kopie.id = id;
  kopie.isDraft = true;
  kopie.done = false;
  kopie.folderId = `${y.mailboxId}:drafts`;
  for (const k of ["graph", "internetMessageId", "sendError", "sendRetry", "sendUnklar", "sendTrotzdem", "sendAbgesetzt", "shared"] as const) delete kopie[k];
  s.mails.push(kopie);
  return kopie;
}

const alsEntwurf = (y: MailMessage) => {
  y.isDraft = true;
  y.done = false;
  y.folderId = `${y.mailboxId}:drafts`;
  delete y.sendRetry;
  delete y.sendTrotzdem;
  delete y.sendAbgesetzt;
};

/** Weicht meine Fassung von der gesendeten ab? */
function andersAlsGesendet(m: MailMessage, f: Gelesen, stand: EntwurfStand | undefined): boolean {
  const text = (!stand || eigenerTextGeaendert(stand, m)) && !enthaeltEigenen(f, m);
  const namen = (l: readonly { name: string; inline?: boolean; isInline?: boolean }[]) => l.filter((a) => !a.inline && !a.isInline).map((a) => a.name).sort().join("\n");
  return text || m.subject.trim() !== f.betreff.trim() || !gleicheEmpfaenger(m.to, f.an, stand?.alias) || !gleicheEmpfaenger(m.cc, f.cc, stand?.alias) || !gleicheEmpfaenger(m.bcc, f.bcc, stand?.alias) || namen(m.attachments) !== namen(f.anhaenge ?? []);
}

/** Senden angehalten: Stand aus Outlook in die Mail holen, sie liegt wieder als Entwurf da und nennt, was anders ist */
export function sendenAngehalten(m: MailMessage, a: Angehalten): ExecResult {
  const f = a.f!;
  const text = a.art === "sent" ? tr("sync.draftAlreadySent") : abweichungText(a.was);
  const neu = uid("m");
  const at = new Date().toISOString();
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "mail", `Senden #${kurz(m.id)} angehalten: ${a.art === "sent" ? "schon in Outlook gesendet" : `in Outlook geändert (${a.was.join(", ")})`}`);
  if (a.art === "sent") {
    const eigen = andersAlsGesendet(m, f, a.stand);
    return {
      status: "done",
      ...(eigen ? { gescheitert: text, follow: [entwurfAuftrag(neu)] } : {}),
      apply: (s) =>
        patchItem(s.mails, m.id, (y) => {
          // eigene Fassung nicht verlieren: eigener Entwurf, gesendet wird er nur ausdrücklich
          if (eigen) eigeneFassung(s, y, neu).sendError = { at, text, pruefen: true };
          ganzAusOutlook(y, f);
          y.graph = { id: f.id, etag: f.fassung, webUrl: f.webLink ?? y.graph?.webUrl };
          for (const k of ["isDraft", "sendError", "sendRetry", "sendUnklar", "sendTrotzdem", "sendAbgesetzt"] as const) delete y[k];
          y.folderId = `${y.mailboxId}:sent`;
        }),
    };
  }
  return {
    status: "done",
    gescheitert: text,
    keepMark: true,
    log: tr("sync.notSentBack", { subject: m.subject || tr("common.noSubject") }),
    ...(widerspruch(m, a) ? { follow: [entwurfAuftrag(neu)] } : {}),
    apply: (s) =>
      patchItem(s.mails, m.id, (y) => {
        const fehler = { at, text, pruefen: true as const };
        const kopie = uebernimm(s, y, a.stand!, f, a.eigene, neu);
        if (kopie) kopie.sendError = fehler;
        else y.sendError = fehler;
        alsEntwurf(y);
      }),
  };
}

const widerspruch = (m: MailMessage, a: Angehalten) => !zusammenfuehren(structuredClone(m), a.stand!, a.f!, a.eigene);
const entwurfAuftrag = (id: ID): GraphOp => ({ key: `mail.draft:${id}`, kind: "mail.draft", ref: id });

/**
 * Stand aus Outlook in die Mail, eigene Änderungen bleiben. Text auf beiden Seiten geändert: Die Mail zeigt Outlook, die eigene
 * Fassung wird ein zweiter Entwurf (`neu`, Rückgabe)
 */
export function uebernimm(s: State, y: MailMessage, stand: EntwurfStand, f: Gelesen, eigene: Eigene | undefined, neu: ID): MailMessage | null {
  const graph = { id: f.id, etag: f.fassung, webUrl: f.webLink ?? y.graph?.webUrl };
  const probe = JSON.parse(JSON.stringify(y)) as MailMessage;
  if (zusammenfuehren(probe, stand, f, eigene)) {
    Object.assign(y, probe);
    if (probe.html === undefined) delete y.html;
    if (probe.quoted === undefined) delete y.quoted;
    y.graph = { ...graph, entwurf: neuerStand(probe, stand, f, y.mailboxId) };
    return null;
  }
  const kopie = eigeneFassung(s, y, neu);
  zweiFassungen(s, y.subject);
  ganzAusOutlook(y, f);
  y.graph = { ...graph, entwurf: { ...neuerStand(y, undefined, f, y.mailboxId), eigeneFassung: neu } };
  delete y.sendError;
  return s.mails.find((m) => m.id === kopie.id)!;
}

/** Speichern: Text auf beiden Seiten geändert */
export function zweiterEntwurf(m: MailMessage, a: Angehalten): ExecResult {
  const neu = uid("m");
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "mail", `Entwurf #${kurz(m.id)}: hier und in Outlook geändert (${a.was.join(", ")}), eigene Fassung als zweiter Entwurf #${kurz(neu)}`);
  return { status: "done", follow: [entwurfAuftrag(neu)], apply: (s) => patchItem(s.mails, m.id, (y) => void uebernimm(s, y, a.stand!, a.f!, a.eigene, neu)) };
}

/** Beide haben den Text geändert: Hinweis im Kontobanner, die eigene Fassung liegt als zweiter Entwurf da */
export function zweiFassungen(s: State, betreff: string) {
  const da = s.graph?.notices?.find((n) => n.kind === "draft")?.items ?? [];
  pushNotice(s, { kind: "draft", items: [...new Set([...da, betreff || tr("common.noSubject")])] });
}
