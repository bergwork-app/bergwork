// Entwurf in Outlook: So kennt ihn die App. Am Entwurf steht, wie er zuletzt in Outlook lag (`graph.entwurf`): Betreff, Adressen,
// Prüfsumme des Textes, Anhänge mit Kennung. Nur dagegen wird verglichen, wer was geändert hat. Ohne diesen Stand gälte jeder
// Unterschied als eigene Änderung, und die App nähme zurück, was jemand in Outlook ergänzt hat, bzw. sendete es ungezeigt mit.

import type { Address, Attachment, EntwurfStand, ID, MailMessage } from "../domain/types";
import { htmlToText } from "../domain/mail-compose";
import { mailText } from "../domain/mail-text";
import { klein } from "./unterschied";
import { localId } from "./util";

export interface GAnhang {
  id: string;
  name: string;
  contentType?: string;
  size: number;
  isInline?: boolean;
  contentId?: string | null;
}

/** Entwurf, wie Outlook ihn gerade hat; `anhaenge` fehlt = nicht gelesen */
export interface Gelesen {
  id: string;
  fassung?: string;
  webLink?: string;
  internetMessageId?: string;
  isDraft?: boolean;
  betreff: string;
  an: Address[];
  cc: Address[];
  bcc: Address[];
  /** Klartext, wie Outlook ihn liefert */
  text: string;
  /** Ein Linkziel wurde dort ersetzt (nur nach dem Lesen des HTML, #427 F1) */
  linksAnders?: boolean;
  anhaenge?: GAnhang[];
}

export type Abweichung = "anhaenge" | "empfaenger" | "betreff" | "text";

/** Prüfsumme (zwei FNV-Läufe und Länge); Inhalte selbst stehen nicht im Stand */
function summe(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}.${text.length.toString(36)}`;
}

/** Text aus Outlook: Zeilenenden und Leerraum zählen nicht (Exchange schreibt sie um) */
export const textSumme = (text: string) => summe(text.replace(/[\s\u200b\ufeff]+/g, ""));
/** Eigener Text am Entwurf: der HTML-Teil, sonst der Klartext */
export const eigenSumme = (m: Pick<MailMessage, "html" | "body">) => summe(m.html !== undefined ? `h${m.html}` : `t${m.body}`);
/** Nur Buchstaben und Ziffern, ohne Adressen: derselbe Text, von der App und von Outlook in Klartext gewandelt */
export const lockerSumme = (text: string) => summe(text.replace(/<[^<>\s]*>|\[cid:[^\]]*\]|\w+:\/\/\S+/g, "").replace(/[^\p{L}\p{N}]+/gu, ""));

const flach = (x: string) => x.replace(/\s+/g, " ").trim();
const adressen = (list: readonly Address[] | undefined) => [...new Set((list ?? []).map((a) => klein(a.email)).filter(Boolean))].sort();
/** eigene Adressen, wie Exchange sie führt */
const wieDort = (list: readonly Address[] | undefined, alias: EntwurfStand["alias"]) => [...new Set(adressen(list).map((a) => alias?.[a] ?? a))].sort();
/** Hat Exchange eine Adresse umgeschrieben? Zugeordnet wird, was auf beiden Seiten übrig bleibt, der Reihe nach */
export function aliasVon(hier: readonly (readonly Address[] | undefined)[], dort: readonly (readonly Address[] | undefined)[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  hier.forEach((liste, i) => {
    const h = (liste ?? []).map((a) => klein(a.email));
    const d = (dort[i] ?? []).map((a) => klein(a.email));
    const nurHier = h.filter((a) => a && !d.includes(a));
    const nurDort = d.filter((a) => a && !h.includes(a));
    if (nurHier.length === nurDort.length) nurHier.forEach((a, k) => (out[a] = nurDort[k]!));
  });
  return Object.keys(out).length ? out : undefined;
}
/** Stehen in der Mail dieselben Empfänger wie dort? */
export const gleicheEmpfaenger = (hier: readonly Address[] | undefined, dort: readonly Address[] | undefined, alias?: EntwurfStand["alias"]) => gleicheListe(wieDort(hier, alias), adressen(dort));

const gleicheListe = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Outlook-Text in den Entwurf (wie beim Lesen, graph/map.ts) */
const alsText = (text: string) => mailText(text).replace(/\r\n/g, "\n").trim();

/** Stand nach dem Lesen bzw. Schreiben; `eigen` = eigener Text, der dazu gehört */
export function standAus(f: Pick<Gelesen, "betreff" | "an" | "cc" | "bcc" | "fassung"> & { anhaenge?: readonly Pick<GAnhang, "id" | "name" | "size" | "isInline">[] }, box: ID, text: string, eigen: string, mehr: Pick<EntwurfStand, "form" | "klar" | "kennung" | "eigeneFassung" | "alias"> = {}): EntwurfStand {
  return {
    box,
    betreff: flach(f.betreff),
    an: adressen(f.an),
    cc: adressen(f.cc),
    bcc: adressen(f.bcc),
    text,
    eigen,
    anhaenge: (f.anhaenge ?? []).map((a) => ({ id: a.id, name: a.name, size: a.size, ...(a.isInline ? { inline: true as const } : {}) })),
    ...(f.fassung ? { fassung: f.fassung } : {}),
    ...mehr,
  };
}

/** HTML, das nur Absätze trägt: vom Schreibfenster aus Klartext gewandelt, nichts formatiert */
const nurAbsaetze = (html: string) => !/<(?!\/?(?:p|div|br)\b)[a-z/]/i.test(html);
/** Habe ich den Text geändert? Übernommener Klartext, vom Schreibfenster nur in HTML gewandelt, zählt nicht */
export const eigenerTextGeaendert = (stand: EntwurfStand, m: Pick<MailMessage, "html" | "body">) =>
  eigenSumme(m) !== stand.eigen && !(!!stand.klar && m.html !== undefined && nurAbsaetze(m.html) && textSumme(m.body) === stand.klar);

/** Gehört dieser Anhang zu einem bekannten: im letzten Stand oder an der Mail verknüpft */
const bekannterAnhang = (stand: EntwurfStand, m: Pick<MailMessage, "attachments">, id: string, eigene?: ReadonlyMap<ID, string>) =>
  stand.anhaenge.some((a) => a.id === id) || m.attachments.some((a) => a.graph?.id === id) || (!!eigene && [...eigene.values()].includes(id));

const textFremd = (stand: EntwurfStand, f: Pick<Gelesen, "text">) => !stand.unterwegs && textSumme(f.text) !== stand.text;

/** Nur formatiert: der eigene Text ist derselbe wie beim letzten Lesen bzw. Schreiben, geändert ist nur die Form (#427) */
export const nurFormatiert = (stand: EntwurfStand, m: Pick<MailMessage, "html" | "body">) => eigenerTextGeaendert(stand, m) && textSumme(m.body) === stand.text;
/**
 * Ein Linkziel so, wie es gemeint ist: aufgelöst, Host klein, leerer Pfad „/“, dekodiert. Schreibt Exchange eine Adresse
 * nur anders (Schrägstrich am Ende, Großschreibung im Host, Kodierung, &amp;), bleibt es dasselbe Ziel (#427 F1)
 */
const linkZiel = (roh: string) => {
  const u = roh.trim().replace(/&amp;/gi, "&");
  try {
    const x = new URL(u);
    const dek = (t: string) => {
      try {
        return decodeURIComponent(t);
      } catch {
        return t;
      }
    };
    return `${x.protocol}//${x.host.toLowerCase()}${dek(x.pathname || "/")}${dek(x.search)}${dek(x.hash)}`;
  } catch {
    return u;
  }
};
/** Linkziele eines HTML-Körpers (ohne eingebettete Bilder und Mailadressen), normalisiert */
export const linkZiele = (html: string) => new Set([...html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map((m) => linkZiel(m[1]!)).filter((u) => !/^(cid|mailto):/i.test(u)));
/**
 * Hat jemand in Outlook ein Linkziel ersetzt, das der Textvergleich nicht sieht (#427 F1)? Nur wenn auf beiden Seiten
 * eines fehlt: Verlinkt Exchange selbst zusätzlich (Adressen im Text), ist das keine fremde Änderung
 */
export const linkErsetzt = (dort: string, mein: string) => {
  const a = linkZiele(dort), b = linkZiele(mein);
  return [...a].some((u) => !b.has(u)) && [...b].some((u) => !a.has(u));
};

/**
 * Was hat Outlook anders als beim letzten Mal? `eigene`: eigene Anhänge, deren Kennung noch nicht an der Mail steht. `zeigt`: Was die
 * Mail selbst schon so zeigt, ist nicht fremd (ein früherer Versuch hat geschrieben und ist danach abgebrochen)
 */
export function abweichungen(stand: EntwurfStand, f: Gelesen, m: Pick<MailMessage, "attachments">, eigene?: ReadonlyMap<ID, string>, zeigt?: MailMessage): Abweichung[] {
  const out: Abweichung[] = [];
  if (f.anhaenge && (f.anhaenge.some((p) => !bekannterAnhang(stand, m, p.id, eigene)) || stand.anhaenge.some((a) => !f.anhaenge!.some((p) => p.id === a.id)))) out.push("anhaenge");
  const anders = (dort: readonly Address[], alt: readonly string[], hier: readonly Address[] | undefined) => !gleicheListe(adressen(dort), alt) && !(zeigt && gleicheEmpfaenger(hier, dort, stand.alias));
  if (anders(f.an, stand.an, zeigt?.to) || anders(f.cc, stand.cc, zeigt?.cc) || anders(f.bcc, stand.bcc, zeigt?.bcc)) out.push("empfaenger");
  if (flach(f.betreff) !== stand.betreff && !(zeigt && flach(f.betreff) === flach(zeigt.subject))) out.push("betreff");
  if (textFremd(stand, f)) out.push("text");
  return out;
}

function anhangAus(p: GAnhang, prev: Attachment | undefined): Attachment {
  const mime = p.contentType ?? prev?.mime ?? "application/octet-stream";
  const inline = !!p.isInline && /^image\//i.test(mime);
  const contentId = p.contentId ?? prev?.contentId;
  return { ...(prev ?? {}), id: prev?.id ?? localId("att", p.id), name: p.name, mime, size: p.size, ...(inline ? { inline: true } : {}), ...(inline && contentId ? { contentId } : {}), graph: { id: p.id } };
}

/** Empfängerliste: fremde Änderungen übernehmen, eigene bleiben */
function empfaenger(stand: readonly string[], mein: readonly Address[], dort: readonly Address[], alias: EntwurfStand["alias"]): Address[] {
  const war = new Set(stand);
  const da = new Set(dort.map((a) => klein(a.email)));
  const haupt = (a: Address) => alias?.[klein(a.email)] ?? klein(a.email);
  const habe = new Set(mein.map(haupt));
  return [...mein.filter((a) => !war.has(haupt(a)) || da.has(haupt(a))), ...dort.filter((a) => !war.has(klein(a.email)) && !habe.has(klein(a.email)))];
}

/** Entwurf ganz so, wie Outlook ihn hat */
export function ganzAusOutlook(m: MailMessage, f: Gelesen) {
  m.subject = f.betreff;
  m.to = f.an;
  m.cc = f.cc;
  m.bcc = f.bcc;
  m.body = alsText(f.text);
  delete m.html;
  delete m.quoted;
  if (f.anhaenge) m.attachments = f.anhaenge.map((p) => anhangAus(p, m.attachments.find((a) => a.graph?.id === p.id)));
}

/**
 * Fremde Änderungen in den eigenen Entwurf, eigene bleiben. `false` = Text bzw. Betreff auf beiden Seiten verschieden geändert:
 * dann bleibt `m` unberührt
 */
export function zusammenfuehren(m: MailMessage, stand: EntwurfStand, f: Gelesen, eigene?: ReadonlyMap<ID, string>): boolean {
  const betreffFremd = flach(f.betreff) !== stand.betreff;
  const betreffMein = flach(m.subject) !== stand.betreff;
  const fremderText = textFremd(stand, f);
  if (betreffFremd && betreffMein && flach(f.betreff) !== flach(m.subject)) return false;
  // Hier nur formatiert, dort der Text (auch ein Vorzeichen) oder ein Linkziel geändert: nichts überschreiben, beide Fassungen
  // bleiben (#427 F1/F2). Verglichen wird Exchange mit Exchange (Textsumme), nicht die Fassungsnummer
  if (nurFormatiert(stand, m) && (fremderText || f.linksAnders)) return false;
  if (fremderText && eigenerTextGeaendert(stand, m) && lockerSumme(f.text) !== lockerSumme(m.body)) return false;
  if (betreffFremd) m.subject = f.betreff;
  m.to = empfaenger(stand.an, m.to, f.an, stand.alias);
  m.cc = empfaenger(stand.cc, m.cc, f.cc, stand.alias);
  m.bcc = empfaenger(stand.bcc, m.bcc ?? [], f.bcc, stand.alias);
  if (fremderText && !eigenerTextGeaendert(stand, m)) {
    m.body = alsText(f.text);
    delete m.html;
    delete m.quoted;
  }
  if (f.anhaenge) {
    const dort = f.anhaenge;
    const verknuepft = m.attachments.map((a) => (eigene?.has(a.id) ? { ...a, graph: { id: eigene.get(a.id)! } } : a));
    const weg = new Set(stand.anhaenge.filter((a) => !dort.some((p) => p.id === a.id)).map((a) => a.id));
    m.attachments = [...verknuepft.filter((a) => !a.graph || !weg.has(a.graph.id)), ...dort.filter((p) => !bekannterAnhang(stand, m, p.id, eigene)).map((p) => anhangAus(p, undefined))];
  }
  return true;
}

/** Stand nach `zusammenfuehren`/`ganzAusOutlook`: Outlook wie gelesen; ein eigener geänderter Text gilt weiter als geändert */
export function neuerStand(m: MailMessage, alt: EntwurfStand | undefined, f: Gelesen, box: ID): EntwurfStand {
  const uebernommen = !alt || textFremd(alt, f);
  // steht in der Mail jetzt der Text aus Outlook, ist er der Ausgangspunkt; sonst zählt weiter der alte
  const eigen = alt && !(uebernommen && textSumme(m.body) === textSumme(alsText(f.text))) ? alt.eigen : eigenSumme(m);
  const texte = uebernommen ? { klar: textSumme(m.body) } : { ...(alt?.form ? { form: alt.form } : {}), ...(alt?.klar ? { klar: alt.klar } : {}) };
  const inhalt = new Map(alt?.anhaenge.map((a) => [a.id, a.inhalt]));
  const neu = standAus({ ...f, anhaenge: f.anhaenge ?? alt?.anhaenge.map((a) => ({ ...a, isInline: a.inline })) }, box, textSumme(f.text), eigen, { ...texte, ...(alt?.kennung ? { kennung: true } : {}), ...(alt?.alias ? { alias: alt.alias } : {}), ...(alt?.eigeneFassung ? { eigeneFassung: alt.eigeneFassung } : {}) });
  for (const a of neu.anhaenge) if (inhalt.get(a.id)) a.inhalt = inhalt.get(a.id)!;
  return neu;
}

/** Wörter eines Texts; Adressen, Bilder (`[cid:…]`, Alternativtext `[Logo]`) zählen nicht */
const woerter = (x: string) => x.replace(/<[^<>\s]*>|\[[^\]\n]*\]|\w+:\/\/\S+/g, " ").match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Steht der eigene Text im Outlook-Entwurf? Für Entwürfe ohne gemerkten Stand: Exchange wandelt HTML anders in Text als die App
 * (Aufzählungszeichen, Tabellen, Alternativtexte), verglichen werden deshalb die Wörter. Hinter dem eigenen Teil steht bei
 * Antworten der Verlauf, sonst nichts
 */
export function enthaeltEigenen(f: Pick<Gelesen, "text">, m: Pick<MailMessage, "html" | "body" | "quoted" | "inReplyTo">): boolean {
  const dort = woerter(f.text);
  const zeichen = (w: string) => w.length <= 2;
  let j = 0;
  for (const w of woerter(m.html !== undefined ? htmlToText(m.html) : m.body)) {
    while (j < dort.length && dort[j] !== w && zeichen(dort[j]!)) j += 1;
    if (dort[j] === w) j += 1;
    else if (!zeichen(w)) return false;
  }
  return !!m.quoted || !!m.inReplyTo || dort.slice(j).every(zeichen);
}
