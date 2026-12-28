// Darstellung „Verlauf“ (Mail als Chat, docs/MAIL-VERLAUF.md): reine Regeln ohne Oberfläche – Thread-Zeilen der Liste,
// Gegenüber, Betreff-Regel, Aufgeklappt-Regel, Grundlage und Empfänger des Antwortfelds, Personen-Index, Tagestrenner.
// Die Zerlegung einer Nachricht (eigener Text, Zitat, Zwischenmails, Hops) liefert der Kern domain/mail-zerleger.

import { addressName } from "../../../domain/address-list";
import type { Address, ID, MailMessage, State } from "../../../domain/types";
import { conversationThread, inConversation, isTrash, replyInput, stripPrefix, type Conversation, type DraftInput } from "../../../domain/mail-actions";
import { showsCopy } from "../../../domain/mail-share";
import { shownAttachments } from "../../../domain/mail";
import { statistik, threadTitel, type VerlaufEintrag } from "../../../domain/mail-zerleger";

export type Darstellung = "classic" | "verlauf";
export type Ordnung = "threads" | "people";
export type Art = "reply" | "replyAll" | "forward";

const low = (a: string) => a.trim().toLowerCase();

/** Thread-Titel: Betreff ohne AW:/WG:/RE:/FW: … in allen Sprachen (Zerleger), dazu die Präfixe der App */
export const titel = (subject: string) => stripPrefix(threadTitel(subject ?? ""));

/**
 * Eigene Adressen der Ansicht: die eigene Person, das eigene Postfach und die Postfächer der Ansicht (Firmenpostfach in
 * der Unternehmensansicht). Auf persönlicher Ebene ist info@ ein Gegenüber wie andere (KONZEPT 7).
 */
export function eigeneAdressen(s: State, boxes: readonly ID[]): Set<string> {
  const out = new Set<string>();
  const me = s.people.find((p) => p.id === s.me);
  if (me?.email) out.add(low(me.email));
  for (const b of s.mailboxes) if ((b.kind === "personal" && b.ownerId === s.me) || boxes.includes(b.id)) out.add(low(b.address));
  return out;
}

export const istEigen = (own: ReadonlySet<string>, a: Pick<Address, "email"> | undefined) => !!a?.email && own.has(low(a.email));

/** Nachricht von mir (gesendet bzw. Absender ist eine eigene Adresse) */
export const vonMir = (m: MailMessage, own: ReadonlySet<string>) => m.direction === "out" || istEigen(own, m.from);

/** Alle Beteiligten einer Nachricht (Von, An, Cc; Bcc nur bei eigenen Nachrichten) */
export function beteiligte(m: MailMessage, own?: ReadonlySet<string>): Address[] {
  const list = [m.from, ...m.to, ...m.cc, ...(m.direction === "out" || (own && istEigen(own, m.from)) ? (m.bcc ?? []) : [])];
  return dedupe(list);
}

export function dedupe(list: readonly Address[]): Address[] {
  const seen = new Set<string>();
  const out: Address[] = [];
  for (const a of list) {
    if (!a?.email) continue;
    const k = low(a.email);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(a);
  }
  return out;
}

/**
 * Gegenüber eines Threads ohne mich: zuerst der Absender der neuesten fremden Nachricht, dann die übrigen Beteiligten
 * in der Reihenfolge ihres letzten Auftretens (neueste zuerst). Namen aus der neuesten Nennung.
 */
export function gegenueber(mails: readonly MailMessage[], own: ReadonlySet<string>): Address[] {
  const out: Address[] = [];
  const seen = new Set<string>();
  const add = (a: Address) => {
    if (!a?.email || istEigen(own, a)) return;
    const k = low(a.email);
    if (seen.has(k)) return;
    seen.add(k);
    out.push(a);
  };
  for (let i = mails.length - 1; i >= 0; i -= 1) {
    const m = mails[i]!;
    if (!vonMir(m, own)) add(m.from);
    for (const a of beteiligte(m, own)) add(a);
  }
  return out;
}

/** Anzeigename: Name, sonst Adresse */
export const nameOf = addressName;

export interface ThreadZeile {
  id: ID;
  conv: Conversation;
  titel: string;
  /** neueste Nachricht des ganzen Threads (ein- oder ausgehend), sonst der Entwurf */
  letzte: MailMessage;
  /** offener Entwurf zum Thread (steht im Antwortfeld) */
  entwurf: MailMessage | undefined;
  gegenueber: Address[];
  /** Nachrichten im ganzen Thread (ohne Entwürfe) */
  anzahl: number;
  anhang: boolean;
  ungelesen: boolean;
  /** neueste Nachricht ist von mir */
  meine: boolean;
}

/**
 * Zeile der Thread-Liste: Die Liste zeigt die Threads mit mindestens einer Nachricht in der Auswahl (`conv` aus
 * listConversations), Zeile und Verlauf aber immer den ganzen Thread – so verschmelzen Gesendet und Empfangen.
 */
export function threadZeile(s: State, conv: Conversation, boxes: readonly ID[], own: ReadonlySet<string>, inTrash = false): ThreadZeile {
  const thread = conversationThread(s, conv.id, [...boxes], inTrash);
  const entwurf = inConversation(s, conv.id).find((m) => m.isDraft && !isTrash(m) && boxes.includes(m.mailboxId));
  const letzte = thread.at(-1) ?? entwurf ?? conv.latest;
  return {
    id: conv.id,
    conv,
    titel: titel((thread[0] ?? conv.latest).subject) || conv.subject,
    letzte,
    entwurf,
    gegenueber: gegenueber(thread.length ? thread : conv.mails, own),
    anzahl: thread.length || conv.mails.length,
    anhang: thread.some((m) => shownAttachments(m).length > 0) || conv.attachments > 0,
    ungelesen: conv.unread > 0 || thread.some((m) => m.direction === "in" && !m.read),
    meine: !!thread.length && vonMir(letzte, own),
  };
}

/** Liste nach der neuesten Nachricht des ganzen Threads (neueste oben); andere Sortierungen bleiben, wie sie sind */
export function nachLetzter(rows: ThreadZeile[]): ThreadZeile[] {
  return [...rows].sort((a, b) => (b.letzte.date < a.letzte.date ? -1 : b.letzte.date > a.letzte.date ? 1 : 0));
}

// ---------------------------------------------------------------- Karten

/** Schlüssel eines Eintrags (Karte, Zwischenmail, Hop) – stabil, solange der Thread offen ist */
export function eintragKey(e: VerlaufEintrag, i: number): string {
  if (e.art === "nachricht") return e.mail.id;
  if (e.art === "zwischen") return `z:${e.aus}:${e.e.kopf.date?.text ?? ""}:${e.e.kopf.from?.email ?? ""}:${i}`;
  return `h:${e.richtung}:${e.nachThread}:${e.nachMail}`;
}

/** Betreff eines Eintrags (Karte oder Zwischenmail) */
const betreffVon = (e: VerlaufEintrag) => (e.art === "nachricht" ? e.mail.subject : e.art === "zwischen" ? (e.e.kopf.subject ?? null) : null);

/**
 * Betreff-Regel (KONZEPT 5.2, [Entscheidung]): Der Betreff steht auf der ersten Karte und dann nur, wenn er sich
 * gegenüber der vorigen Karte ändert (Vergleich ohne AW:/WG:). Unbekannter Betreff (Zwischenmail ohne Feld) ändert nichts.
 * Liefert die Indizes der Einträge, die den Betreff zeigen.
 */
export function betreffZeigen(eintraege: readonly VerlaufEintrag[]): Set<number> {
  const out = new Set<number>();
  let vorher: string | null = null;
  eintraege.forEach((e, i) => {
    const b = betreffVon(e);
    if (b === null) return;
    const t = titel(b).toLowerCase();
    if (vorher === null || t !== vorher) out.add(i);
    vorher = t;
  });
  return out;
}

/** Neueste Karte (immer aufgeklappt, KONZEPT 5.3): die letzte Nachricht im Verlauf */
export function neuesteKarte(eintraege: readonly VerlaufEintrag[]): ID | undefined {
  for (let i = eintraege.length - 1; i >= 0; i -= 1) {
    const e = eintraege[i]!;
    if (e.art === "nachricht") return e.mail.id;
  }
  return undefined;
}

/**
 * Aufgeklappt-Regel: die neueste Karte immer, sonst nur, was man in dieser Sitzung aufgeklappt hat. `toggled` sind die
 * Schlüssel, deren Zustand vom Start (zu) abweicht.
 */
export const istOffen = (key: string, newest: ID | undefined, toggled: ReadonlySet<string>) => key === newest || toggled.has(key);

/** Erste ungelesene eingehende Karte (Scrollziel mit Ungelesen-Linie) */
export function ersteUngelesene(eintraege: readonly VerlaufEintrag[]): ID | undefined {
  for (const e of eintraege) if (e.art === "nachricht" && e.mail.direction === "in" && !e.mail.read) return e.mail.id;
  return undefined;
}

/**
 * Sicherung gegen leere Zwischenmails: Ein Zwischen-Eintrag ohne Absender und ohne eigenen Text wird nie als Karte
 * gezeigt – er bleibt Teil des Zitats der Nachricht, in der er steht (dort ist er samt Rückfall sichtbar).
 */
export function alsKarte(e: VerlaufEintrag): boolean {
  if (e.art !== "zwischen") return true;
  const from = e.e.kopf.from;
  const hatAbsender = !!(from && (from.email?.trim() || from.name?.trim()));
  const z = e.e.inhalt;
  const text = `${z.eigen.text}${z.signatur?.text ?? ""}`.replace(/[\s>↪]+/g, "");
  return hatAbsender && text.length > 0;
}

/** Einträge des Verlaufs, die als Karte bzw. Zeile erscheinen */
export const sichtbareEintraege = (eintraege: readonly VerlaufEintrag[]): VerlaufEintrag[] => eintraege.filter(alsKarte);

/** Tag eines Datums (lokal) als Schlüssel */
export const tagKey = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

/** Zeit eines Eintrags für Tagestrenner und Einsortieren (Zwischenmail: nur eine sicher geparste Zeit) */
export function eintragZeit(e: VerlaufEintrag): string | undefined {
  if (e.art === "nachricht") return e.mail.date;
  // Zwischenmail: sichere Zeit des Zerlegers, sonst die geschriebene Wanduhrzeit (nur für den Tag, nie umgerechnet)
  if (e.art === "zwischen") return e.zeit ?? (e.e.kopf.date?.iso && e.e.kopf.date.genau !== "unbekannt" ? e.e.kopf.date.iso : undefined);
  return undefined;
}

// ---------------------------------------------------------------- Antwortfeld

/**
 * Grundlage einer Antwort: Standard ist die neueste Karte (KONZEPT 6). „Antworten“ an einer älteren Karte setzt diese.
 */
export function standardGrundlage(thread: readonly MailMessage[]): MailMessage | undefined {
  return thread.at(-1);
}

/**
 * Entwurf für das Antwortfeld: Empfänger, Betreff und Verlauf wie Outlook (`replyInput`). Antworte ich auf meine eigene
 * Nachricht, gehen „Antworten“ an deren An und „Allen antworten“ an An+Cc (KONZEPT 6, wie Outlook); Bcc nie.
 */
export function antwortEntwurf(s: State, base: MailMessage, art: Art, boxes: readonly ID[], own: ReadonlySet<string>): DraftInput {
  const input = replyInput(s, base, art, boxes.includes(base.mailboxId) ? base.mailboxId : undefined);
  if (art === "forward" || !vonMir(base, own)) return input;
  const to = dedupe(base.to.filter((a) => !istEigen(own, a)));
  const cc = art === "replyAll" ? dedupe(base.cc.filter((a) => !istEigen(own, a) && !to.some((t) => low(t.email) === low(a.email)))) : [];
  return { ...input, to: to.length ? to : input.to, cc };
}

/** Kurzbeschriftung der Grundlage („Georg Maier, Di 14:02“ – Zeit setzt die Oberfläche) */
export const grundlageName = (m: MailMessage, own: ReadonlySet<string>) => (vonMir(m, own) ? null : nameOf(m.from));

// ---------------------------------------------------------------- Personen-Ansicht

export interface Person {
  key: string;
  name: string;
  adressen: string[];
  /** Firma bzw. Rolle, falls bekannt */
  firma?: string;
  /** chronologisch, älteste zuerst */
  mails: MailMessage[];
  letzte: MailMessage;
  ungelesen: boolean;
  /** mindestens ein offener Thread mit der Person (Erledigt-Kreis nur als Anzeige) */
  offen: boolean;
}

interface IndexCache {
  mails: State["mails"];
  contacts: State["contacts"];
  boxes: string;
  index: Map<string, Person>;
  byAddress: Map<string, string>;
}
let cache: IndexCache | null = null;

/**
 * Personen-Index (KONZEPT 7): eine Person je Adresse; Kontakte und Team-Mitglieder mit mehreren Adressen werden eine
 * Person. Ich und eigene Postfächer kommen nicht vor. Je Person alle Nachrichten, in denen sie in Von, An oder Cc steht
 * (Bcc nur bei eigenen Nachrichten) – Gruppenmails stehen bei jeder Person einzeln. Einmal aufgebaut und erst bei einer
 * Änderung der Mails neu (gleiche `s.mails`-Liste = gleicher Index).
 */
export function personenIndex(s: State, boxes: readonly ID[]): Map<string, Person> {
  const key = boxes.join("|");
  if (cache && cache.mails === s.mails && cache.contacts === s.contacts && cache.boxes === key) return cache.index;
  const own = eigeneAdressen(s, boxes);
  // Adresse → Personenschlüssel (Kontakt bzw. Team-Mitglied mit allen Adressen)
  const byAddress = new Map<string, string>();
  const addrsOf = new Map<string, string[]>();
  const link = (a: string, k: string) => {
    byAddress.set(a, k);
    (addrsOf.get(k) ?? addrsOf.set(k, []).get(k)!).push(a);
  };
  const named = new Map<string, { name: string; firma?: string }>();
  for (const p of s.people) {
    if (p.id === s.me || !p.email) continue;
    link(low(p.email), `p:${p.id}`);
    named.set(`p:${p.id}`, { name: p.name, firma: p.title || undefined });
  }
  for (const c of s.contacts) {
    const k = `c:${c.id}`;
    let used = false;
    for (const e of c.emails ?? []) {
      const a = low(e);
      if (!a || own.has(a) || byAddress.has(a)) continue;
      link(a, k);
      used = true;
    }
    if (used) named.set(k, { name: c.name, firma: c.organization || c.jobTitle || undefined });
  }
  const index = new Map<string, Person>();
  const lists = new Map<string, MailMessage[]>();
  const shown = s.mails.filter((m) => !m.isDraft && !isTrash(m) && boxes.includes(m.mailboxId) && showsCopy(s, m));
  shown.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  // offene Threads einmal bestimmen (eingehend, nicht erledigt), statt je Person die Unterhaltungen zu durchsuchen
  const openConv = new Set<ID>();
  for (const m of shown) if (m.direction === "in" && !m.done) openConv.add(m.conversationId);
  for (const m of shown) {
    for (const a of beteiligte(m, own)) {
      const addr = low(a.email);
      if (own.has(addr)) continue;
      const k = byAddress.get(addr) ?? `a:${addr}`;
      let list = lists.get(k);
      if (!list) lists.set(k, (list = []));
      if (list.at(-1) !== m) list.push(m);
      if (!named.has(k)) named.set(k, { name: nameOf(a) });
      else if (k.startsWith("a:") && a.name?.trim()) named.set(k, { name: a.name.trim() });
    }
  }
  for (const [k, mails] of lists) {
    const info = named.get(k)!;
    const adressen = addrsOf.get(k) ?? [];
    const offen = mails.some((m) => openConv.has(m.conversationId));
    index.set(k, {
      key: k,
      name: info.name,
      adressen: adressen.length ? adressen : [k.slice(2)],
      firma: info.firma,
      mails,
      letzte: mails.at(-1)!,
      ungelesen: mails.some((m) => m.direction === "in" && !m.read),
      offen,
    });
  }
  cache = { mails: s.mails, contacts: s.contacts, boxes: key, index, byAddress };
  return index;
}

/** Personenschlüssel einer Adresse (für „Verlauf mit Person“ an einem Namen) */
export function personKeyOf(s: State, boxes: readonly ID[], email: string): string | undefined {
  const index = personenIndex(s, boxes);
  const k = cache?.byAddress.get(low(email)) ?? `a:${low(email)}`;
  return index.has(k) ? k : undefined;
}

/** Personen nach der letzten Nachricht, neueste zuerst; `q` filtert nach Name, Adresse und Firma */
export function personenListe(index: Map<string, Person>, q = ""): Person[] {
  const needle = q.trim().toLowerCase();
  const list = [...index.values()].filter((p) => !needle || p.name.toLowerCase().includes(needle) || p.adressen.some((a) => a.includes(needle)) || (p.firma ?? "").toLowerCase().includes(needle));
  return list.sort((a, b) => (b.letzte.date < a.letzte.date ? -1 : b.letzte.date > a.letzte.date ? 1 : 0));
}

/** Beteiligt die Adresse(n) einer Person an einer eingebetteten Nachricht (Zwischenmail in der Personen-Ansicht)? */
export function zwischenMitPerson(kopf: { from?: Address; to: Address[]; cc: Address[] }, adressen: readonly string[]): boolean {
  const set = new Set(adressen);
  return [kopf.from, ...kopf.to, ...kopf.cc].some((a) => !!a?.email && set.has(low(a.email)));
}

// ---------------------------------------------------------------- Lesebestätigung (kompakte Einzeile)

/** Lesebestätigung (Outlook „Gelesen: …“ / „Read: …“) */
export const istLesebestaetigung = (m: Pick<MailMessage, "subject" | "body">) => /^\s*(Gelesen|Read|Lu|Letto|Leído|Gelezen)\s*:/i.test(m.subject) && m.body.trim().length < 600;

/** Leere Absätze am Anfang und Ende eines Teils (Outlook `<p>&nbsp;</p>`, OWA `<div><br></div>`) – innen bleiben sie */
const BLANK = /^(?:\s|&nbsp;|&#160;|<br\s*\/?>|<(p|div|span|font|o:p)\b[^>]*>(?:\s|&nbsp;|&#160;|<br\s*\/?>)*<\/\1>)+/i;
const BLANK_END = /(?:\s|&nbsp;|&#160;|<br\s*\/?>|<(p|div|span|font|o:p)\b[^>]*>(?:\s|&nbsp;|&#160;|<br\s*\/?>)*<\/\1>)+$/i;
export function trimBlank(html: string): string {
  // <style>-Blöcke bleiben vorn stehen
  const styles = /^(?:\s*<style>[\s\S]*?<\/style>)*/i.exec(html)?.[0] ?? "";
  let body = html.slice(styles.length);
  for (let i = 0; i < 8; i += 1) {
    const next = body.replace(BLANK, "").replace(BLANK_END, "");
    // leere Hüllen am Rand (<div><p>&nbsp;</p></div>) – eine Ebene tiefer weiter kürzen
    const inner = next.replace(/^(<(div|p|span|font)\b[^>]*>)((?:\s|&nbsp;|<br\s*\/?>|<(p|div)\b[^>]*>(?:\s|&nbsp;|<br\s*\/?>)*<\/\4>)+)/i, "$1").replace(/((?:\s|&nbsp;|<br\s*\/?>|<(p|div)\b[^>]*>(?:\s|&nbsp;|<br\s*\/?>)*<\/\2>)+)(<\/(div|p|span|font)>)$/i, "$3");
    if (inner === body) break;
    body = inner;
  }
  return styles + body;
}

// ---------------------------------------------------------------- Protokoll: Erkennungsquote des Zerlegers

export interface ZerlegerZaehlung {
  /** Nachrichten (je ID einmal) */
  n: number;
  basis: { struktur: number; muster: number; keine: number };
  /** je Stil (Bezeichner des Zerlegers, nie Inhalte) */
  stile: Record<string, number>;
  /** eigener Text leer, obwohl etwas erkannt wurde – je Basis */
  eigenLeer: { struktur: number; muster: number };
  zwischen: number;
  /** Zwischenmails ohne Absender oder Text, im Zitat gelassen (alsKarte) */
  zwischenLeer: number;
  spruenge: number;
}

export const leereZaehlung = (): ZerlegerZaehlung => ({ n: 0, basis: { struktur: 0, muster: 0, keine: 0 }, stile: {}, eigenLeer: { struktur: 0, muster: 0 }, zwischen: 0, zwischenLeer: 0, spruenge: 0 });

/** Zerlegungen und Verlaufseinträge zählen (nur Zahlen; `gesehen` verhindert Doppelzählung je Nachricht/Eintrag) */
export function zaehle(z: ZerlegerZaehlung, roh: readonly VerlaufEintrag[], gesehen: Set<string>): void {
  roh.forEach((e, i) => {
    const key = e.art === "nachricht" ? `m:${e.mail.id}` : eintragKey(e, i);
    if (gesehen.has(key)) return;
    gesehen.add(key);
    if (e.art === "nachricht") {
      // Zählung des Zerlegers selbst (statistik: je Stil und Basis, ohne Inhalte), laufend aufaddiert
      const st = statistik([e.z]);
      z.n += st.n;
      for (const b of ["struktur", "muster", "keine"] as const) z.basis[b] += st.basis[b]; // i18n-ignore (Basis-Namen des Zerlegers)
      for (const [k, v] of Object.entries(st.stile)) if (/^[a-z][a-z-]{0,30}$/.test(k)) z.stile[k] = (z.stile[k] ?? 0) + v;
      if (e.z.basis !== "keine" && !e.z.eigen.text.trim()) z.eigenLeer[e.z.basis] += 1;
    } else if (e.art === "zwischen") {
      z.zwischen += 1;
      if (!alsKarte(e)) z.zwischenLeer += 1;
    } else z.spruenge += 1;
  });
}

/** Protokollzeile (englisch, nur Zahlen): „basis struktur=… muster=… keine=…; stile …; eigen-leer=…; zwischen=…; spruenge=…“ */
export function zerlegerZeile(z: ZerlegerZaehlung): string {
  const stile = Object.entries(z.stile)
    .filter(([k]) => /^[a-z][a-z-]{0,30}$/.test(k))
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");
  // Feldnamen wie in Florians Vorgabe (27.11.2026 10:12), nur Zahlen, Protokoll – kein UI-Text
  // i18n-ignore (Protokollzeile)
  return `messages=${z.n}; basis struktur=${z.basis.struktur} muster=${z.basis.muster} keine=${z.basis.keine}; stile ${stile || "-"}; eigen-leer muster=${z.eigenLeer.muster} struktur=${z.eigenLeer.struktur}; zwischen=${z.zwischen} zwischen-leer=${z.zwischenLeer}; spruenge=${z.spruenge}`;
}
