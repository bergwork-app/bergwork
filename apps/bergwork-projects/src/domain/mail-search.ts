// Mail-Suche wie in Outlook: freie Wörter plus Filter (von:, an:, betreff:, hat:anhang, ist:ungelesen,
// ist:gekennzeichnet, kategorie:, nach:, vor:). Deutsche und englische Schlüsselwörter, Anführungszeichen für Phrasen.

import type { MailMessage } from "./types";
import { currentLang } from "../i18n";

export interface MailQuery {
  words: string[];
  from: string[];
  to: string[];
  subject: string[];
  category: string[];
  hasAttachment?: boolean;
  unread?: boolean;
  flagged?: boolean;
  /** inklusive, `YYYY-MM-DD` */
  after?: string;
  /** inklusive, `YYYY-MM-DD` */
  before?: string;
}

const KEYS: Record<string, keyof MailQuery | "has" | "is"> = {
  von: "from",
  from: "from",
  an: "to",
  to: "to",
  cc: "to",
  betreff: "subject",
  subject: "subject",
  kategorie: "category",
  category: "category",
  hat: "has",
  has: "has",
  ist: "is",
  is: "is",
  nach: "after",
  after: "after",
  ab: "after",
  vor: "before",
  before: "before",
  bis: "before",
};

/** Datum aus `2026-11-03`, `3.11.2026` oder `3.11.` (aktuelles Jahr) */
export function parseDay(v: string, now = new Date()): string | undefined {
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
  m = v.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})?$/);
  if (m) {
    const year = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : String(now.getFullYear());
    return `${year}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  }
  return undefined;
}

function tokens(input: string): string[] {
  const out: string[] = [];
  const re = /(\S+?:)?"([^"]*)"|\S+/g;
  for (let m = re.exec(input); m; m = re.exec(input)) out.push(m[2] !== undefined ? `${m[1] ?? ""}${m[2]}` : m[0]);
  return out;
}

export function parseMailQuery(input: string, now = new Date()): MailQuery {
  const q: MailQuery = { words: [], from: [], to: [], subject: [], category: [] };
  for (const tok of tokens(input)) {
    const i = tok.indexOf(":");
    const key = i > 0 ? KEYS[tok.slice(0, i).toLowerCase()] : undefined;
    const value = key ? tok.slice(i + 1).trim() : "";
    if (!key || !value) {
      if (tok.trim()) q.words.push(tok.toLowerCase());
      continue;
    }
    const v = value.toLowerCase();
    if (key === "has") {
      if (/^(anhang|anhänge|anlage|attachments?)$/.test(v)) q.hasAttachment = true;
      else q.words.push(tok.toLowerCase());
    } else if (key === "is") {
      if (/^(ungelesen|unread)$/.test(v)) q.unread = true;
      else if (/^(gelesen|read)$/.test(v)) q.unread = false;
      else if (/^(gekennzeichnet|markiert|flagged)$/.test(v)) q.flagged = true;
      else q.words.push(tok.toLowerCase());
    } else if (key === "after" || key === "before") {
      const day = parseDay(value, now);
      if (day) q[key] = day;
      else q.words.push(tok.toLowerCase());
    } else (q[key] as string[]).push(v);
  }
  return q;
}

export const isEmptyQuery = (q: MailQuery) =>
  !q.words.length && !q.from.length && !q.to.length && !q.subject.length && !q.category.length && q.hasAttachment === undefined && q.unread === undefined && q.flagged === undefined && !q.after && !q.before;

const addr = (a: { name: string; email: string }) => `${a.name} ${a.email}`.toLowerCase();

/** Passt eine einzelne Nachricht? */
export function matchesMail(m: MailMessage, q: MailQuery): boolean {
  if (q.from.length && !q.from.every((f) => addr(m.from).includes(f))) return false;
  if (q.to.length && !q.to.every((t) => [...m.to, ...m.cc, ...(m.bcc ?? [])].some((a) => addr(a).includes(t)))) return false;
  if (q.subject.length && !q.subject.every((t) => m.subject.toLowerCase().includes(t))) return false;
  if (q.category.length && !q.category.every((c) => (m.categories ?? []).some((x) => x.toLowerCase().includes(c)))) return false;
  if (q.hasAttachment && !m.attachments.some((a) => !a.inline)) return false;
  if (q.unread !== undefined && (m.direction !== "in" || m.read === q.unread)) return false;
  if (q.flagged && !m.flagged) return false;
  const day = m.date.slice(0, 10);
  if (q.after && day < q.after) return false;
  if (q.before && day > q.before) return false;
  if (q.words.length) {
    const hay = `${m.subject} ${addr(m.from)} ${m.to.map(addr).join(" ")} ${m.cc.map(addr).join(" ")} ${m.body} ${m.attachments.map((a) => a.name).join(" ")} ${(m.categories ?? []).join(" ")}`.toLowerCase();
    if (!q.words.every((w) => hay.includes(w))) return false;
  }
  return true;
}

/** Felder des Suchformulars ↔ Suchtext */
export interface SearchForm {
  from: string;
  to: string;
  subject: string;
  words: string;
  after: string;
  before: string;
  hasAttachment: boolean;
  unread: boolean;
  flagged: boolean;
  category: string;
}

export const EMPTY_FORM: SearchForm = { from: "", to: "", subject: "", words: "", after: "", before: "", hasAttachment: false, unread: false, flagged: false, category: "" };

const quoteIf = (v: string) => (/\s/.test(v.trim()) ? `"${v.trim()}"` : v.trim());

// i18n-ignore-start – Suchbegriffe wie in Outlook, je Sprache (der Parser versteht beide)
const WORDS = {
  de: { from: "von", to: "an", subject: "betreff", category: "kategorie", attachment: "hat:anhang", unread: "ist:ungelesen", flagged: "ist:gekennzeichnet", after: "nach", before: "vor" },
  en: { from: "from", to: "to", subject: "subject", category: "category", attachment: "has:attachment", unread: "is:unread", flagged: "is:flagged", after: "after", before: "before" },
};
// i18n-ignore-end

export function formToQuery(f: SearchForm): string {
  const w = WORDS[currentLang()];
  return [
    f.words.trim(),
    f.from.trim() && `${w.from}:${quoteIf(f.from)}`,
    f.to.trim() && `${w.to}:${quoteIf(f.to)}`,
    f.subject.trim() && `${w.subject}:${quoteIf(f.subject)}`,
    f.category && `${w.category}:${quoteIf(f.category)}`,
    f.hasAttachment && w.attachment,
    f.unread && w.unread,
    f.flagged && w.flagged,
    f.after && `${w.after}:${f.after}`,
    f.before && `${w.before}:${f.before}`,
  ]
    .filter(Boolean)
    .join(" ");
}

export function queryToForm(input: string, now = new Date()): SearchForm {
  const q = parseMailQuery(input, now);
  return {
    words: q.words.join(" "),
    from: q.from.join(" "),
    to: q.to.join(" "),
    subject: q.subject.join(" "),
    category: q.category[0] ?? "",
    after: q.after ?? "",
    before: q.before ?? "",
    hasAttachment: !!q.hasAttachment,
    unread: !!q.unread,
    flagged: !!q.flagged,
  };
}
