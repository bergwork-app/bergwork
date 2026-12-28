// Verlauf eines Threads: bekannte Nachrichten chronologisch, dazu „Zwischenmails“ (nur als Zitat bekannt, man war
// nicht beteiligt) und Sprünge in andere Threads mit gemeinsamer Vorgeschichte (über References/In-Reply-To, als
// Rückfall über sicher zugeordnete Zitate). Zuordnung: Absender + Zeit mit Toleranz + Betreff ohne AW/WG + Textanfang.

import type { ID, MailMessage } from "../types";
import type { Eingebettet, Treffer, VerlaufEintrag, Zerlegung } from "./types";
import { zeitMs } from "./zeit";

// ---------------------------------------------------------------- Betreff

// i18n-ignore-start (Präfixe fremder Mail-Programme)
const PRAEFIX = new RegExp(
  "^\\s*(?:" +
    [
      "re", "aw", "antw", "antwort", "wg", "fw", "fwd", "tr", "sv", "vs", "vl", "vb", "r", "i", "rv", "enc", "res", "doorst", "odp", "pd", "ynt", "ilt", "i̇lt", "ref", "rif", "réf",
      "fyi", "wtr", "ant", "vá", "továbbítás", "відп", "отв", "ответ", "השב", "回复", "答复", "转发", "回覆", "轉寄", "返信", "転送", "απ", "σχετ", "πρθ", "προωθ", "přep", "př",
    ].join("|") +
    ")(?:\\s*\\[\\d{1,4}\\]|\\s*\\(\\d{1,4}\\))?\\s*[:：]\\s*",
  "iu",
);
/** Warnmarken von Mail-Gateways am Anfang („[EXTERN]“, „*EXTERNAL*“ …) */
const MARKE = new RegExp("^\\s*[\\[(*]{1,2}\\s*(?:" + ["extern", "external", "ext", "externe e-mail", "external email", "external sender", "externer absender", "caution", "warnung", "spam", "suspected spam"].join("|") + ")\\s*[\\])*]{1,2}\\s*:?\\s*", "i");
// i18n-ignore-end

/** Betreff ohne AW:/WG:/RE:/FW:/Fwd:/Antw:/TR:/SV:/VS:/R:/I: … (mehrfach, alle gängigen Sprachen) */
export function threadTitel(subject: string): string {
  let s = (typeof subject === "string" ? subject : "").replace(/\s+/g, " ").trim();
  if (s.length > 2000) s = s.slice(0, 2000);
  for (let n = 0; n < 50; n++) {
    const m = PRAEFIX.exec(s) ?? MARKE.exec(s);
    if (!m || !m[0].length) break;
    s = s.slice(m[0].length);
  }
  return s.trim();
}

/** Betreff zum Vergleichen: ohne Präfixe, Listen-Marken („[liste]“), Groß/Klein und Satzzeichen */
export function betreffSchluessel(subject: string | undefined): string {
  let s = threadTitel(subject ?? "");
  for (let n = 0; n < 5; n++) {
    const m = /^\s*\[[^\]]{1,40}\]\s*/.exec(s);
    if (!m) break;
    s = threadTitel(s.slice(m[0].length));
  }
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

// ---------------------------------------------------------------- Abdruck

interface Abdruck {
  email: string;
  name: string;
  ms: number | null;
  zone: boolean;
  genau: string;
  betreff: string;
  text: string;
  /** Wortmenge des Textanfangs (gemerkt) */
  worte?: Set<string>;
}

const nameSchluessel = (n: string | undefined) =>
  (n ?? "")
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((w) => w.length > 1)
    .sort()
    .join(" ");

/** Textanfang zum Vergleichen (ohne Verweise, Bildplatzhalter, Zitatzeichen) */
export function textSchluessel(t: string | undefined): string {
  return (t ?? "")
    .slice(0, 1500)
    .replace(/<(?:mailto:|https?:\/\/)[^>]*>/gi, " ")
    .replace(/\[(?:cid|image|bild|grafik)[^\]]*\]/gi, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/^[ \t]*>+/gm, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .slice(0, 400);
}

function abdruckMail(m: MailMessage, z: Zerlegung | null): Abdruck {
  const ms = Date.parse(m.date);
  return {
    email: (m.from?.email ?? "").trim().toLowerCase(),
    name: nameSchluessel(m.from?.name),
    ms: Number.isFinite(ms) ? ms : null,
    zone: true,
    genau: "sekunde",
    betreff: betreffSchluessel(m.subject),
    text: textSchluessel(z ? z.eigen.text : m.body),
  };
}

function abdruckEing(e: Eingebettet): Abdruck {
  const k = e.kopf;
  return {
    email: (k.from?.email ?? "").trim().toLowerCase(),
    name: nameSchluessel(k.from?.name),
    ms: zeitMs(k.date),
    zone: !!k.date?.zone,
    genau: k.date?.genau ?? "unbekannt", // i18n-ignore (Kennung, kein UI-Text)
    betreff: betreffSchluessel(k.subject),
    text: textSchluessel(e.inhalt.eigen.text),
  };
}

const MIN = 60_000;
const STD = 60 * MIN;

function gleicherAbsender(a: Abdruck, b: Abdruck): boolean {
  if (a.email && b.email) return a.email === b.email;
  return !!a.name && !!b.name && (a.name === b.name || (a.name.length >= 5 && b.name.length >= 5 && (a.name.includes(b.name) || b.name.includes(a.name))));
}

function zeitToleranz(a: Abdruck, b: Abdruck): number {
  const g = (x: Abdruck) => (x.genau === "tag" ? 36 * STD : x.genau === "unbekannt" ? Infinity : 3 * MIN);
  let t = Math.max(g(a), g(b));
  if (!a.zone || !b.zone) t += 14 * STD;
  return t;
}

function gleicheZeit(a: Abdruck, b: Abdruck): boolean {
  if (a.ms === null || b.ms === null) return false;
  return Math.abs(a.ms - b.ms) <= zeitToleranz(a, b);
}

const worte = (x: Abdruck) => (x.worte ??= new Set(x.text.split(" ").slice(0, 40)));

function aehnlicherText(x: Abdruck, y: Abdruck): boolean {
  const a = x.text;
  const b = y.text;
  if (a.length < 12 || b.length < 12) return !!a && a === b;
  const n = Math.min(a.length, b.length, 120);
  let p = 0;
  while (p < n && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  if (p >= Math.min(40, n)) return true;
  // Wortmengen der Anfänge (Umbrüche, gekürzte Zitate)
  const wa = worte(x);
  const wb = worte(y);
  if (Math.min(wa.size, wb.size) < 4) return false;
  let gemein = 0;
  for (const w of wa) if (wb.has(w)) gemein++;
  return gemein / Math.min(wa.size, wb.size) >= 0.7;
}

type Grund = Treffer["gruende"][number];

function vergleich(e: Abdruck, m: Abdruck): { gruende: Grund[]; sicher: boolean; abstand: number } | null {
  // ein genannter Absender, der nicht passt, schließt aus
  const abs = gleicherAbsender(e, m);
  if (!abs && (e.email || e.name) && (m.email || m.name)) return null;
  const zeit = gleicheZeit(e, m);
  const zeitBekannt = e.ms !== null && m.ms !== null && zeitToleranz(e, m) !== Infinity;
  const text = aehnlicherText(e, m);
  // eine bekannte Zeit weit daneben schließt aus, außer der Text passt
  if (zeitBekannt && !zeit && !text) return null;
  const betreff = !!e.betreff && e.betreff === m.betreff;
  const gruende: Grund[] = [];
  if (abs) gruende.push("absender");
  if (zeit) gruende.push("zeit");
  if (betreff) gruende.push("betreff");
  if (text) gruende.push("text");
  if (gruende.length < 2 || (!abs && !text)) return null;
  const sicher = (abs && zeit && (betreff || text)) || (abs && text && (e.ms === null || zeit)) || (zeit && text && betreff && e.zone);
  const abstand = e.ms !== null && m.ms !== null ? Math.abs(e.ms - m.ms) : Infinity;
  return { gruende, sicher, abstand };
}

function besterTreffer(e: Abdruck, kandidaten: { id: ID; a: Abdruck }[]): Treffer | null {
  let best: { id: ID; v: NonNullable<ReturnType<typeof vergleich>> } | null = null;
  for (const k of kandidaten) {
    const v = vergleich(e, k.a);
    if (!v) continue;
    if (!best || Number(v.sicher) > Number(best.v.sicher) || (v.sicher === best.v.sicher && (v.gruende.length > best.v.gruende.length || (v.gruende.length === best.v.gruende.length && v.abstand < best.v.abstand)))) best = { id: k.id, v };
  }
  return best ? { mailId: best.id, sicher: best.v.sicher, gruende: best.v.gruende } : null;
}

/** eine eingebettete Nachricht einer bekannten zuordnen */
export function ordneZu(e: Eingebettet, kandidaten: MailMessage[], zerlegt: (m: MailMessage) => Zerlegung): Treffer | null {
  try {
    const a = abdruckEing(e);
    return besterTreffer(
      a,
      kandidaten.map((m) => ({ id: m.id, a: abdruckMail(m, sicherZerlegt(zerlegt, m)) })),
    );
  } catch {
    return null;
  }
}

function sicherZerlegt(zerlegt: (m: MailMessage) => Zerlegung, m: MailMessage): Zerlegung | null {
  try {
    return zerlegt(m);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- Verlauf

const kette = (z: Zerlegung | null): Eingebettet[] => {
  const out: Eingebettet[] = [];
  for (let e = z?.eingebettet ?? null; e && out.length < 200; e = e.inhalt?.eingebettet ?? null) out.push(e);
  return out;
};

interface Index {
  byMsgId: Map<string, MailMessage>;
  byId: Map<ID, MailMessage>;
  /** wer nennt eine Message-ID bzw. ID in References/In-Reply-To */
  verweise: Map<string, MailMessage[]>;
  byBetreff: Map<string, MailMessage[]>;
}
const indexe = new WeakMap<MailMessage[], Index>();

function index(alle: MailMessage[]): Index {
  const hit = indexe.get(alle);
  if (hit) return hit;
  const ix: Index = { byMsgId: new Map(), byId: new Map(), verweise: new Map(), byBetreff: new Map() };
  for (const m of alle) {
    ix.byId.set(m.id, m);
    if (m.internetMessageId && !ix.byMsgId.has(m.internetMessageId)) ix.byMsgId.set(m.internetMessageId, m);
    for (const r of [...(m.references ?? []), ...(m.inReplyTo ? [m.inReplyTo] : [])]) {
      const l = ix.verweise.get(r);
      if (l) l.push(m);
      else ix.verweise.set(r, [m]);
    }
    const b = betreffSchluessel(m.subject);
    if (b) {
      const l = ix.byBetreff.get(b);
      if (l) l.push(m);
      else ix.byBetreff.set(b, [m]);
    }
  }
  indexe.set(alle, ix);
  return ix;
}

const msVon = (m: MailMessage) => {
  const t = Date.parse(m.date);
  return Number.isFinite(t) ? t : 0;
};

/** geteilte Kopie und Original derselben Nachricht nur einmal (das eigene Original gewinnt) */
function ohneDoppel(thread: MailMessage[]): MailMessage[] {
  const nachMsg = new Map<string, MailMessage>();
  const ids = new Set(thread.map((m) => m.id));
  const out: MailMessage[] = [];
  for (const m of thread) {
    if (m.shared?.sourceMailId && ids.has(m.shared.sourceMailId) && m.shared.sourceMailId !== m.id) continue;
    const k = m.internetMessageId;
    if (k) {
      const prev = nachMsg.get(k);
      if (prev) {
        if (prev.shared && !m.shared) {
          out[out.indexOf(prev)] = m;
          nachMsg.set(k, m);
        }
        continue;
      }
      nachMsg.set(k, m);
    }
    out.push(m);
  }
  return out;
}

interface Zwischen {
  e: Eingebettet;
  a: Abdruck;
  aus: ID;
  auchIn: ID[];
  key: number;
}

/** Verlauf eines Threads inkl. Zwischenmails; `alle` = alle sichtbaren Mails (für Hops über References/In-Reply-To) */
export function baueVerlauf(thread: MailMessage[], alle: MailMessage[], zerlegt: (m: MailMessage) => Zerlegung): VerlaufEintrag[] {
  try {
    return verlauf(thread, alle, zerlegt);
  } catch {
    try {
      return [...thread].sort((a, b) => msVon(a) - msVon(b)).map((mail) => ({ art: "nachricht" as const, mail, z: sicherZerlegt(zerlegt, mail) ?? leereZerlegung(mail) }));
    } catch {
      return [];
    }
  }
}

function leereZerlegung(m: MailMessage): Zerlegung {
  return { eigen: { text: m.body ?? "" }, eingebettet: null, basis: "keine", diag: { stile: [], tiefe: 0, ms: 0 } }; // i18n-ignore (Kennung, kein UI-Text)
}

/**
 * Beantwortete Nachrichten aus einer anderen Unterhaltung (#277): Microsoft legt eine Antwort mit geändertem Betreff –
 * etwa eine automatische Antwort „…: AW: …“ – in eine eigene Unterhaltung (eigene conversationId). Die Nachricht, auf die
 * sie antwortet (In-Reply-To bzw. letzte Message-ID in References), gehört trotzdem in ihren Verlauf: als Karte davor.
 * Nur sichtbare Nachrichten (`alle`), nur der direkte Vorgänger und nur, wenn die Antwort an dessen Absender geht – eine
 * Weiterleitung an Dritte bleibt ein Abzweig mit Herkunft-Zeile (KONZEPT 5.7). Die Herkunft-Zeile bleibt in jedem Fall.
 */
export function beantworteteAusAnderen(thread: MailMessage[], alle: MailMessage[]): MailMessage[] {
  const conv = thread[0]?.conversationId;
  if (!conv) return [];
  const ix = index(alle);
  const ids = new Set(thread.map((m) => m.id));
  const msg = new Set(thread.map((m) => m.internetMessageId).filter((x): x is string => !!x));
  const out: MailMessage[] = [];
  for (const m of thread) {
    const r = m.references?.at(-1);
    let p = (m.inReplyTo ? ix.byId.get(m.inReplyTo) : undefined) ?? (r ? ix.byMsgId.get(r) : undefined);
    // geteilte Kopie: das eigene Original, wenn es sichtbar ist
    if (p?.shared?.sourceMailId) p = ix.byId.get(p.shared.sourceMailId) ?? p;
    if (!p || p.conversationId === conv || ids.has(p.id) || (p.internetMessageId && msg.has(p.internetMessageId))) continue;
    const an = new Set([...(m.to ?? []), ...(m.cc ?? [])].map((a) => (a.email ?? "").trim().toLowerCase()));
    if (!an.has((p.from?.email ?? "").trim().toLowerCase())) continue;
    ids.add(p.id);
    if (p.internetMessageId) msg.add(p.internetMessageId);
    out.push(p);
  }
  return out;
}

function verlauf(thread0: MailMessage[], alle: MailMessage[], zerlegt: (m: MailMessage) => Zerlegung): VerlaufEintrag[] {
  // Unterhaltung des Threads (vor dem Ergänzen: eine beantwortete Nachricht aus einer anderen kann älter sein)
  const conv = thread0[0]?.conversationId;
  const thread = ohneDoppel([...thread0, ...beantworteteAusAnderen(thread0, alle)]).sort((a, b) => msVon(a) - msVon(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const zs = thread.map((m) => sicherZerlegt(zerlegt, m) ?? leereZerlegung(m));
  const abd = thread.map((m, i) => abdruckMail(m, zs[i]!));
  const pos = new Map(thread.map((m, i) => [m.id, i] as const));
  // Kandidaten nach Absender (E-Mail bzw. Name)
  const nachAbs = new Map<string, number[]>();
  const merke = (k: string, i: number) => {
    if (!k) return;
    const l = nachAbs.get(k);
    if (l) l.push(i);
    else nachAbs.set(k, [i]);
  };
  abd.forEach((a, i) => {
    merke(`e:${a.email}`, i);
    merke(`n:${a.name}`, i);
  });
  const kandidatenFuer = (a: Abdruck, vor: number) => {
    const set = new Set<number>([...(a.email ? nachAbs.get(`e:${a.email}`) ?? [] : []), ...(a.name ? nachAbs.get(`n:${a.name}`) ?? [] : [])]);
    // ohne Absender im Zitat: alle (kleine Threads) – nur bis zur zitierenden Nachricht
    if (!a.email && !a.name) for (let i = 0; i < Math.min(vor, 400); i++) set.add(i);
    return [...set].filter((i) => i < vor).map((i) => ({ id: thread[i]!.id, a: abd[i]! }));
  };

  const zwischen: Zwischen[] = [];
  const ms = thread.map(msVon);
  for (let mi = 0; mi < thread.length; mi++) {
    const m = thread[mi]!;
    const ch = kette(zs[mi]!);
    let anker = -1;
    const neu: { z: Zwischen; pos: number }[] = [];
    // Versatz der Wanduhr dieser Kette (aus zugeordneten Gliedern ohne Zone)
    let versatz: number | null = null;
    for (let p = 0; p < ch.length; p++) {
      const e = ch[p]!;
      const a = abdruckEing(e);
      const t = besterTreffer(a, kandidatenFuer(a, mi));
      if (t && (t.sicher || t.gruende.length >= 3)) {
        anker = pos.get(t.mailId)!;
        if (a.ms !== null && !a.zone) versatz = a.ms - ms[anker]!;
        break;
      }
      const schon = zwischen.find((z) => {
        const v = vergleich(a, z.a);
        return !!v && (v.sicher || v.gruende.length >= 3);
      });
      if (schon) {
        if (schon.aus !== m.id && !schon.auchIn.includes(m.id)) schon.auchIn.push(m.id);
        continue;
      }
      const z: Zwischen = { e, a, aus: m.id, auchIn: [], key: 0 };
      zwischen.push(z);
      neu.push({ z, pos: p });
    }
    // einsortieren: zwischen Anker (älter) und zitierender Nachricht, Kette von tief nach direkt
    const oben = ms[mi]!;
    const unten = anker >= 0 ? ms[anker]! : -Infinity;
    let vorher = unten;
    for (let n = neu.length - 1; n >= 0; n--) {
      const { z, pos: p } = neu[n]!;
      let key: number | null = null;
      if (z.a.ms !== null && z.a.zone) key = z.a.ms;
      else if (z.a.ms !== null) {
        const g = versatz !== null ? z.a.ms - versatz : z.a.ms;
        // ohne Zone: nur, wenn im Fenster ±14 h keine andere bekannte Nachricht liegt (Reihenfolge eindeutig)
        const fenster = versatz !== null ? 3 * MIN : 14 * STD;
        const anderer = ms.some((t, i) => i !== mi && i !== anker && Math.abs(t - g) <= fenster);
        if (!anderer) key = g;
      }
      const min = vorher === -Infinity ? -Infinity : vorher + 1;
      const max = oben - (p + 1);
      // unsichere Zeit: unmittelbar vor der zitierenden Nachricht; sonst nach der Zeit, innerhalb der Kette
      if (key === null || key > max) key = max;
      if (key < min) key = min > max ? max : min;
      z.key = key;
      vorher = key;
    }
  }

  // Einträge sortieren
  type E = { key: number; ord: number; v: VerlaufEintrag };
  const eintraege: E[] = thread.map((mail, i) => ({ key: ms[i]!, ord: i * 2 + 1, v: { art: "nachricht" as const, mail, z: zs[i]! } }));
  const ix = index(alle);
  const threadMsg = new Set(thread.map((m) => m.internetMessageId).filter((x): x is string => !!x));
  const threadIds = new Set(thread.map((m) => m.id));
  const hops: VerlaufEintrag[] = [];
  const herkunftNach = new Set<ID>();
  const fremd = (m: MailMessage | undefined) => !!m && m.conversationId !== conv && !threadIds.has(m.id) && !(m.internetMessageId && threadMsg.has(m.internetMessageId));

  // Zwischenmails, die es in einem anderen sichtbaren Thread gibt, sind keine Zwischenmails: Herkunft über Zitat
  const zitatHerkunft = new Map<ID, { mail: MailMessage; key: number }>();
  for (const z of zwischen) {
    const kand: { id: ID; a: Abdruck }[] = [];
    const nachB = z.a.betreff ? ix.byBetreff.get(z.a.betreff) ?? [] : [];
    for (const m of nachB.slice(0, 60)) if (fremd(m)) kand.push({ id: m.id, a: abdruckMail(m, null) });
    const t = kand.length ? besterTreffer(z.a, kand) : null;
    const ziel = t?.sicher ? ix.byId.get(t.mailId) : undefined;
    if (ziel) {
      z.key = NaN;
      const prev = zitatHerkunft.get(ziel.conversationId);
      if (!prev || msVon(ziel) > prev.key) zitatHerkunft.set(ziel.conversationId, { mail: ziel, key: msVon(ziel) });
    }
  }
  zwischen.forEach((z, n) => {
    if (Number.isNaN(z.key)) return;
    eintraege.push({ key: z.key, ord: n * 2 + 0.5 + thread.length * 2, v: { art: "zwischen", e: z.e, aus: z.aus, ...(z.a.ms !== null && z.a.zone ? { zeit: new Date(z.a.ms).toISOString() } : {}), auchIn: z.auchIn } }); // i18n-ignore (Kennung, kein UI-Text)
  });
  eintraege.sort((a, b) => a.key - b.key || a.ord - b.ord);

  // Herkunft über Kopfzeilen (References/In-Reply-To nennen eine Nachricht eines anderen Threads)
  const herkunft = new Map<ID, MailMessage>();
  for (const m of thread)
    for (const r of [...(m.references ?? []), ...(m.inReplyTo ? [m.inReplyTo] : [])]) {
      const t = ix.byMsgId.get(r) ?? ix.byId.get(r);
      if (!fremd(t)) continue;
      const prev = herkunft.get(t!.conversationId);
      if (!prev || msVon(t!) > msVon(prev)) herkunft.set(t!.conversationId, t!);
    }
  for (const [c, t] of herkunft) {
    hops.push({ art: "sprung", richtung: "herkunft", nachThread: c, nachMail: t.id, grund: "kopf" }); // i18n-ignore (Kennung, kein UI-Text)
    herkunftNach.add(c);
  }
  for (const [c, { mail }] of zitatHerkunft) if (!herkunftNach.has(c)) hops.push({ art: "sprung", richtung: "herkunft", nachThread: c, nachMail: mail.id, grund: "zitat" }); // i18n-ignore (Kennung, kein UI-Text)

  // Abzweige über Kopfzeilen: andere Threads nennen eine Nachricht dieses Threads
  const abzweig = new Map<ID, { bei: MailMessage; nach: MailMessage; grund: "kopf" | "zitat" }>();
  for (const m of thread) {
    const nenner = [...(m.internetMessageId ? ix.verweise.get(m.internetMessageId) ?? [] : []), ...(ix.verweise.get(m.id) ?? [])];
    for (const n of nenner) {
      if (!fremd(n) || herkunft.has(n.conversationId)) continue;
      const prev = abzweig.get(n.conversationId);
      if (!prev) abzweig.set(n.conversationId, { bei: m, nach: n, grund: "kopf" });
      else {
        if (msVon(m) > msVon(prev.bei)) prev.bei = m;
        if (msVon(n) < msVon(prev.nach)) prev.nach = n;
      }
    }
  }
  // Abzweige über Zitate: Nachrichten anderer Threads mit gleichem Betreff zitieren eine Nachricht dieses Threads sicher
  const titel = new Set(abd.map((a) => a.betreff).filter(Boolean));
  let geprueft = 0;
  for (const b of titel) {
    for (const n of ix.byBetreff.get(b) ?? []) {
      if (!fremd(n) || abzweig.has(n.conversationId) || herkunft.has(n.conversationId) || zitatHerkunft.has(n.conversationId)) continue;
      if (++geprueft > 50) break;
      const ch = kette(sicherZerlegt(zerlegt, n));
      for (const e of ch) {
        const a = abdruckEing(e);
        const t = besterTreffer(a, kandidatenFuer(a, thread.length));
        if (t?.sicher) {
          const bei = thread[pos.get(t.mailId)!]!;
          const prev = abzweig.get(n.conversationId);
          if (!prev) abzweig.set(n.conversationId, { bei, nach: n, grund: "zitat" });
          else if (msVon(n) < msVon(prev.nach)) prev.nach = n;
          break;
        }
      }
    }
  }

  const out: VerlaufEintrag[] = [...hops];
  const nachKarte = new Map<ID, VerlaufEintrag[]>();
  for (const [c, a] of abzweig) {
    const l = nachKarte.get(a.bei.id) ?? [];
    l.push({ art: "sprung", richtung: "abzweig", nachThread: c, nachMail: a.nach.id, beiMail: a.bei.id, grund: a.grund }); // i18n-ignore (Kennung, kein UI-Text)
    nachKarte.set(a.bei.id, l);
  }
  for (const e of eintraege) {
    out.push(e.v);
    if (e.v.art === "nachricht") for (const h of nachKarte.get(e.v.mail.id) ?? []) out.push(h);
  }
  return out;
}
