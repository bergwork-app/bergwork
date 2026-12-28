// Häufige und zuletzt angeschriebene Empfänger (Rückmeldung 22.11.: Nice-to-have #8, wie Outlook/Gmail).
// Zwei Quellen, je Adresse zusammengeführt (größere Zahl, neueres Datum – nichts doppelt gezählt):
//   - gesendete Mails im Zustand (kommen aus dem Konto, also auf jedem Gerät gleich)
//   - der Merker „mail.recipients“ (beim Senden gezählt, sofort lokal, folgt dem Konto wie „mail.recentProjects“)
// Daraus: Rangfolge beim Tippen (häufig und kürzlich oben) und die Vorschläge im leeren An-Feld. Nur der Composer
// braucht das – darum hier und nicht in mail-actions (Startpfad).

import type { Address, ID, MailMessage, State } from "./types";
import { accountPrefs } from "./account-prefs";
import { addressBook, isEmail, type AddressEntry } from "./mail-actions";
import { fold, foldTerms } from "./fold";

const PREF = "mail.recipients";
const MAX_REMEMBERED = 150;

export interface RecipientStat {
  /** Anzeigename aus der letzten Mail */
  name: string;
  email: string;
  count: number;
  /** zuletzt angeschrieben (ISO) */
  last: string;
}

type Remembered = Record<string, [count: number, last: string, name?: string]>;

const stats = new WeakMap<MailMessage[], Map<string, RecipientStat>>();

/** Je Adresse (klein geschrieben): wie oft und wann zuletzt aus eigenen Postfächern angeschrieben */
function fromMails(s: State): Map<string, RecipientStat> {
  const hit = stats.get(s.mails);
  if (hit) return hit;
  const own = new Set(s.mailboxes.filter((b) => b.ownerId === s.me).map((b) => b.id));
  const out = new Map<string, RecipientStat>();
  for (const m of s.mails) {
    if (m.direction !== "out" || m.isDraft || !own.has(m.mailboxId)) continue;
    for (const a of [...m.to, ...m.cc, ...(m.bcc ?? [])]) {
      const key = a.email.toLowerCase();
      const cur = out.get(key);
      if (!cur) out.set(key, { name: a.name || a.email, email: a.email, count: 1, last: m.date });
      else {
        cur.count++;
        if (m.date > cur.last) Object.assign(cur, { last: m.date, name: a.name || cur.name });
      }
    }
  }
  stats.set(s.mails, out);
  return out;
}

function remembered(): Remembered {
  const v = accountPrefs().get(PREF);
  return v && typeof v === "object" ? (v as Remembered) : {};
}

/** Gesendete Mails und Merker zusammen */
export function recipientStats(s: State): Map<string, RecipientStat> {
  const mails = fromMails(s);
  const mem = remembered();
  if (!Object.keys(mem).length) return mails;
  const out = new Map(mails);
  for (const [key, [count, last, name]] of Object.entries(mem)) {
    const cur = out.get(key);
    if (!cur) out.set(key, { name: name || key, email: key, count, last });
    else out.set(key, { ...cur, count: Math.max(cur.count, count), last: last > cur.last ? last : cur.last });
  }
  return out;
}

/** Häufig und kürzlich: log-Zahl plus Bonus für die letzten 7 bzw. 30 Tage (0 = nie angeschrieben) */
export function recipientScore(st: RecipientStat | undefined, now = Date.now()): number {
  if (!st) return 0;
  const days = (now - Date.parse(st.last)) / 86_400_000;
  return Math.log2(1 + st.count) + (days <= 7 ? 2 : days <= 30 ? 1 : 0);
}

/** Beim Senden zählen (folgt dem Konto); hält die häufigsten/neuesten {MAX_REMEMBERED} */
export function rememberRecipients(list: Address[], at = new Date().toISOString()) {
  const mem = { ...remembered() };
  for (const a of list) {
    const key = a.email.trim().toLowerCase();
    if (!key.includes("@")) continue;
    const cur = mem[key];
    const name = a.name && !a.name.includes("@") ? a.name : cur?.[2];
    mem[key] = name ? [(cur?.[0] ?? 0) + 1, at, name] : [(cur?.[0] ?? 0) + 1, at];
  }
  const keys = Object.keys(mem);
  if (keys.length > MAX_REMEMBERED) {
    const now = Date.parse(at);
    const score = (k: string) => recipientScore({ name: k, email: k, count: mem[k]![0], last: mem[k]![1] }, now);
    for (const k of keys.sort((a, b) => score(a) - score(b)).slice(0, keys.length - MAX_REMEMBERED)) delete mem[k];
  }
  accountPrefs().set(PREF, mem);
}

/** Zuletzt angeschrieben, neueste zuerst */
export function recentRecipients(s: State, limit = 8): RecipientStat[] {
  // ISO-Zeiten: einfacher Vergleich statt localeCompare (tausende Adressen im großen Mandanten)
  return [...recipientStats(s).values()].sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : 0)).slice(0, limit);
}

// ---------------------------------------------------------------- Vorschläge im Empfängerfeld

/** Adressbuch plus zuletzt Angeschriebene ohne Kontakt (Rang 5) */
function bookWithRecent(s: State, projectId: ID | null, stats: Map<string, RecipientStat>): AddressEntry[] {
  const book = addressBook(s, projectId);
  const known = new Set(book.map((a) => a.email.toLowerCase()));
  for (const [key, st] of stats) if (!known.has(key) && isEmail(st.email)) book.push({ kind: "recent", id: key, name: st.name, email: st.email, rank: 5 });
  return book;
}

/** Projektrolle/-team zählt beim Sortieren wie ein paarmal angeschrieben */
const PROJECT_BONUS = [2.5, 1.5];

/**
 * Suchform eines Eintrags, einmal je Name/Adresse/Rolle gefaltet (je Tastendruck sonst einige tausend fold-Aufrufe):
 * `hay` für den Treffer; Wortanfänge mit führendem Leerzeichen, `own` aus Name und Adresse vor dem @
 * („ muller eva e mueller“), `rest` aus Domain und Rolle („ buero example statiker“)
 */
const folded = new Map<string, { hay: string; own: string; rest: string }>();
const startsOf = (text: string) => ` ${text.split(/[\s,;()@._-]+/).map(fold).filter(Boolean).join(" ")}`;
function foldedOf(a: AddressEntry): { hay: string; own: string; rest: string } {
  const key = `${a.name}\u0000${a.email}\u0000${a.hint ?? ""}`;
  let f = folded.get(key);
  if (!f) {
    if (folded.size > 20_000) folded.clear();
    const at = a.email.indexOf("@");
    f = { hay: fold(key), own: startsOf(`${a.name} ${at < 0 ? a.email : a.email.slice(0, at)}`), rest: startsOf(`${at < 0 ? "" : a.email.slice(at + 1)} ${a.hint ?? ""}`) };
    folded.set(key, f);
  }
  return f;
}

/**
 * Beim Tippen: Treffer (Suchform der App, „muller“ findet Müller), zuerst die, bei denen jeder Begriff ein Wort im
 * Namen oder vor dem @ beginnt, dann in Domain/Rolle, dann mitten im Wort (Gmail, Outlook: „ma“ meint Maier, nicht
 * jedes „…@mail…“); darin häufig und kürzlich Angeschriebene oben, dann Projektbezug, dann Name
 */
export function searchAddresses(s: State, projectId: ID | null, query: string, exclude: string[] = []): AddressEntry[] {
  const terms = foldTerms(query);
  const exact = query.trim().toLowerCase();
  const skip = new Set(exclude.map((e) => e.toLowerCase()));
  const stats = recipientStats(s);
  const now = Date.now();
  const score = (a: AddressEntry) => recipientScore(stats.get(a.email.toLowerCase()), now) + (PROJECT_BONUS[a.rank] ?? 0);
  const hits: { a: AddressEntry; score: number; tier: number }[] = [];
  for (const a of bookWithRecent(s, projectId, stats)) {
    if (skip.has(a.email.toLowerCase())) continue;
    if (!terms.length || a.email.toLowerCase() === exact) {
      hits.push({ a, score: score(a), tier: terms.length ? -1 : 0 });
      continue;
    }
    const f = foldedOf(a);
    if (!terms.every((t) => f.hay.includes(t))) continue;
    // 0: jeder Begriff beginnt ein Wort im Namen oder vor dem @, 1: in Domain oder Rolle, 2: nur mitten im Wort
    const tier = terms.every((t) => f.own.includes(` ${t}`)) ? 0 : terms.every((t) => f.own.includes(` ${t}`) || f.rest.includes(` ${t}`)) ? 1 : 2;
    hits.push({ a, score: score(a), tier });
  }
  hits.sort((x, y) => x.tier - y.tier || y.score - x.score || x.a.rank - y.a.rank || x.a.name.localeCompare(y.a.name, "de"));
  // Je Adresse einmal (Rückmeldung 26.11.2026: Kollege dreimal vorgeschlagen – als Person und aus zwei Kontaktlisten): an der
  // besten Stelle, angezeigt als Person bzw. Postfach statt als Kontakt, wie Outlook es zusammenführt
  const kindRank = (a: AddressEntry) => (a.kind === "person" ? 0 : a.kind === "mailbox" ? 1 : 2);
  const out: AddressEntry[] = [];
  const at = new Map<string, number>();
  for (const { a } of hits) {
    const key = a.email.toLowerCase();
    const i = at.get(key);
    if (i === undefined) {
      at.set(key, out.length);
      out.push(a);
    } else if (kindRank(a) < kindRank(out[i]!)) out[i] = a;
  }
  return out.slice(0, 8);
}

/**
 * Leeres An-Feld: im Projekt die Rollen und das Team, danach zuletzt Angeschriebene; sonst nur zuletzt Angeschriebene.
 * Je Adresse einmal, schon eingetragene fallen weg.
 */
export function emptyFieldSuggestions(s: State, projectId: ID | null, exclude: string[] = [], limit = 8): AddressEntry[] {
  const skip = new Set(exclude.map((e) => e.toLowerCase()));
  const stats = recipientStats(s);
  const book = bookWithRecent(s, projectId, stats);
  const roles = new Set(s.projects.find((p) => p.id === projectId)?.roles.flatMap((r) => r.contactIds) ?? []);
  const inRole = (a: AddressEntry) => (a.kind === "contact" && roles.has(a.id) ? 0 : 1);
  const project = projectId ? book.filter((a) => a.rank <= 1) : [];
  const byEmail = new Map<string, AddressEntry>();
  for (const a of book) if (!byEmail.has(a.email.toLowerCase())) byEmail.set(a.email.toLowerCase(), a);
  const recent = recentRecipients(s, limit * 2)
    .map((st) => byEmail.get(st.email.toLowerCase()))
    .filter((a): a is AddressEntry => !!a);
  project.sort((a, b) => inRole(a) - inRole(b) || a.rank - b.rank || a.name.localeCompare(b.name, "de"));
  const out: AddressEntry[] = [];
  const take = (list: AddressEntry[], max: number) => {
    for (const a of list) {
      if (out.length >= max) return;
      const key = a.email.toLowerCase();
      if (skip.has(key)) continue;
      skip.add(key);
      out.push(a);
    }
  };
  // großes Team: zwei Plätze bleiben für zuletzt Angeschriebene
  take(project, recent.length ? limit - 2 : limit);
  take(recent, limit);
  take(project, limit);
  return out;
}
