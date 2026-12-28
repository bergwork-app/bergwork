// Schnelleingabe einer Aufgabe (Handy-Etappe 2, Todoist/Microsoft To Do): erkennt im getippten Text ein Datum
// („heute“, „morgen“, „übermorgen“, Wochentag ausgeschrieben, „28.11.“), eine Person („@Lukas“) und ein Projekt
// („#<Nummer>“, „#<Wort aus dem Namen>“; seit 0.1.18 auch am Desktop). Die Ansicht zeigt
// das Erkannte als Chip „aus Text ×“ – sichtbar und verwerfbar (Florians Regel „Ableitungen sichtbar und wählbar“);
// angelegt wird erst beim Senden. Nichts wird geraten, was nicht wörtlich dasteht.

import { fold } from "./fold";
import type { ID, Person, Project } from "./types";
import { addDays, dayKey, startOfDay } from "./dates";

export interface Hit {
  /** Stelle im Text */
  start: number;
  end: number;
  token: string;
}

export interface QuickParse {
  /** Titel ohne die erkannten (nicht verworfenen) Stellen */
  title: string;
  due?: Hit & { key: string };
  person?: Hit & { id: ID; name: string };
  project?: Hit & { id: ID };
}

const WEEKDAYS: Record<string, number> = {
  sonntag: 0, montag: 1, dienstag: 2, mittwoch: 3, donnerstag: 4, freitag: 5, samstag: 6,
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
};
const RELATIVE: Record<string, number> = { heute: 0, today: 0, morgen: 1, tomorrow: 1, übermorgen: 2, "day after tomorrow": 2 };

/** Wort-Grenzen ohne \b (Umlaute) */
const W = "(?<![\\p{L}\\p{N}])";
const E = "(?![\\p{L}\\p{N}])";
// Erkennungswörter (Deutsch und Englisch), keine Oberflächentexte – i18n-ignore
const DATE_RE = new RegExp(`${W}(übermorgen|day after tomorrow|heute|today|morgen|tomorrow|${Object.keys(WEEKDAYS).join("|")}|(\\d{1,2})\\.(\\d{1,2})\\.(\\d{2,4})?)${E}`, "giu");
const PERSON_RE = /(?<![\p{L}\p{N}])@([\p{L}][\p{L}\-]*)(?:\s+([\p{L}][\p{L}\-]*))?/gu;
const PROJECT_RE = /(?<![\p{L}\p{N}])#([\p{L}\p{N}](?:[\p{L}\p{N}\-_./]*[\p{L}\p{N}])?)/gu;
// Suchform der App (domain/fold.ts: Umlaute, ß, Trennzeichen), dazu ohne Leerzeichen
const compact = (x: string) => fold(x).replace(/\s+/g, "");

/** „#<Nummer>“ (auch ohne Trennzeichen) oder „#<Wortanfang im Namen>“ – nur eindeutig */
function projectOf(token: string, projects: readonly Pick<Project, "id" | "name" | "number">[]): ID | undefined {
  const want = compact(token);
  if (!want) return undefined;
  const byNumber = projects.filter((p) => p.number && compact(p.number) === want);
  if (byNumber.length === 1) return byNumber[0]!.id;
  if (byNumber.length > 1) return undefined;
  const low = fold(token);
  const exact = projects.filter((p) => fold(p.name) === low);
  if (exact.length === 1) return exact[0]!.id;
  // Nummer vorn im Namen ohne eigenes Nummernfeld (Ordner „<Nummer> <Name>“ übernommen, Windows-Prüfung 0.1.18)
  const byStart = projects.filter((p) => compact(p.name).startsWith(want));
  const byWord = projects.filter((p) => p.name.split(/[\s\-_./]+/).some((w) => fold(w).startsWith(low)));
  const hit = byStart.length === 1 ? byStart : byWord;
  return hit.length === 1 ? hit[0]!.id : undefined;
}

function dueOf(match: RegExpExecArray, now: Date): string | undefined {
  const word = match[1]!.toLowerCase();
  const today = startOfDay(now);
  if (word in RELATIVE) return dayKey(addDays(today, RELATIVE[word]!));
  if (word in WEEKDAYS) {
    // nächster dieser Wochentag; heute gesagt meint den kommenden (Todoist)
    const diff = (WEEKDAYS[word]! - today.getDay() + 7) % 7 || 7;
    return dayKey(addDays(today, diff));
  }
  const d = Number(match[2]);
  const m = Number(match[3]);
  if (!d || !m || d > 31 || m > 12) return undefined;
  let y = match[4] ? Number(match[4]) : today.getFullYear();
  if (y < 100) y += 2000;
  let date = new Date(y, m - 1, d);
  if (date.getMonth() !== m - 1) return undefined;
  // ohne Jahr und schon vorbei: nächstes Jahr
  if (!match[4] && date < today) date = new Date(y + 1, m - 1, d);
  return dayKey(date);
}

/**
 * Text auswerten. `ignore`: verworfene Stellen (Token-Text, kleingeschrieben) – sie bleiben im Titel und werden nicht
 * erkannt. Erkannt wird je Art die erste Stelle.
 */
export function parseQuickTask(
  text: string,
  people: readonly Pick<Person, "id" | "name">[],
  ignore: ReadonlySet<string> = new Set(),
  now = new Date(),
  /** Projekte, unter denen „#…“ wählen darf (leer: Projekt steht fest, „#…“ bleibt Text) */
  projects: readonly Pick<Project, "id" | "name" | "number">[] = [],
): QuickParse {
  const out: QuickParse = { title: text };
  for (const m of text.matchAll(DATE_RE)) {
    const token = m[0];
    if (ignore.has(token.toLowerCase())) continue;
    const key = dueOf(m as RegExpExecArray, now);
    if (!key) continue;
    out.due = { start: m.index!, end: m.index! + token.length, token, key };
    break;
  }
  for (const m of text.matchAll(PERSON_RE)) {
    const first = m[1]!.toLowerCase();
    const second = m[2]?.toLowerCase();
    // „@Lukas Brandt“ (ganzer Name) vor „@Lukas“ (Vorname, eindeutig)
    const full = second ? people.filter((p) => p.name.toLowerCase() === `${first} ${second}`) : [];
    const byFirst = people.filter((p) => p.name.toLowerCase().split(/\s+/)[0] === first);
    const hit = full.length === 1 ? { p: full[0]!, token: m[0] } : byFirst.length === 1 ? { p: byFirst[0]!, token: `@${m[1]}` } : null;
    if (!hit || ignore.has(hit.token.toLowerCase())) continue;
    out.person = { start: m.index!, end: m.index! + hit.token.length, token: hit.token, id: hit.p.id, name: hit.p.name };
    break;
  }
  if (projects.length)
    for (const m of text.matchAll(PROJECT_RE)) {
      const token = m[0];
      if (ignore.has(token.toLowerCase())) continue;
      const id = projectOf(m[1]!, projects);
      if (!id) continue;
      out.project = { start: m.index!, end: m.index! + token.length, token, id };
      break;
    }
  const cut: Hit[] = [];
  if (out.due) cut.push(out.due);
  if (out.person) cut.push(out.person);
  if (out.project) cut.push(out.project);
  cut.sort((a, b) => b.start - a.start);
  let title = text;
  for (const h of cut) title = title.slice(0, h.start) + title.slice(h.end);
  out.title = title.replace(/\s{2,}/g, " ").trim();
  return out;
}
