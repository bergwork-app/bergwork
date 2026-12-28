// Suche über alles (Strg K und Schnittstelle): Projekte, Aufgaben, Mails, Dateien, Kontakte, Mitarbeiter, Notizen,
// Termine. Liefert reine Treffer; was ein Klick öffnet, entscheidet die Oberfläche bzw. der Aufrufer.

import type { ID, Scope, State } from "./types";
import { compareProjects, myMailboxIds, project } from "./selectors";
import { moduleOn } from "./modules";
import { isCommitted } from "./indexes";
import { showsCopy } from "./mail-share";
import { fold, foldMatches, foldTerms } from "./fold";

/**
 * Gefalteter Suchtext je Eintrag (domain/fold.ts: klein, Umlaute/ß, ohne Trennzeichen), einmal je Version des Eintrags (geänderte Einträge sind neue Objekte).
 * Nur für übernommene Listen; Entwürfe und Testzustände rechnen jedes Mal neu.
 */
const lowered = new WeakMap<object, string>();
function hayOf(list: readonly object[], o: object, parts: () => (string | undefined)[]): string {
  const cache = isCommitted(list);
  let h = cache ? lowered.get(o) : undefined;
  if (h === undefined) {
    h = parts()
      .filter((p): p is string => !!p)
      .map(fold)
      .join("\u0000");
    if (cache) lowered.set(o, h);
  }
  return h;
}

/**
 * Suchtexte einer ganzen Liste als ein Text (Einträge durch \u0001 getrennt) mit dem Anfang jedes Eintrags: eine Suche
 * sind dann wenige `indexOf` über den ganzen Text statt eines `includes` je Eintrag (Strg K tippt über 70 000 Einträge).
 * Gleiches Ergebnis wie `hayOf(…).includes(needle)`, Treffer in Listenreihenfolge. Je übernommener Liste einmal.
 */
interface Corpus {
  text: string;
  /** Anfang von Eintrag i; am Ende die Gesamtlänge */
  starts: Int32Array;
}
const corpora = new WeakMap<object, Corpus>();
function corpusOf<T extends object>(list: readonly T[], parts: (o: T) => (string | undefined)[]): Corpus | null {
  if (!isCommitted(list)) return null;
  let c = corpora.get(list);
  if (c) return c;
  const hays = new Array<string>(list.length);
  const starts = new Int32Array(list.length + 1);
  let at = 0;
  list.forEach((o, i) => {
    const h = hayOf(list, o, () => parts(o));
    hays[i] = h;
    starts[i] = at;
    at += h.length + 1;
  });
  starts[list.length] = at;
  c = { text: hays.join("\u0001"), starts };
  // Suchtexte der Einträge als Ausschnitte des gemeinsamen Texts (verweisen auf ihn statt eigener Kopien): der Speicher
  // für die vorgebauten Suchtexte zählt so nur einmal, und ein älterer gemeinsamer Text wird frei
  list.forEach((o, i) => lowered.set(o, c!.text.slice(starts[i]!, starts[i + 1]! - 1)));
  corpora.set(list, c);
  return c;
}

/** Stellen der Einträge, deren Suchtext `needle` enthält (aufsteigend) */
function* matchesIn(c: Corpus, needle: string): Generator<number> {
  const { text, starts } = c;
  let from = 0;
  let lo = 0;
  for (;;) {
    const at = text.indexOf(needle, from);
    if (at < 0) return;
    // Eintrag mit starts[i] <= at < starts[i + 1]; Treffer kommen aufsteigend, also ab dem letzten suchen
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= at) lo = mid;
      else hi = mid - 1;
    }
    yield lo;
    from = starts[lo + 1]!;
    lo += 1;
  }
}

/** Einträge von `list`, deren Suchtext `needle` enthält, in Listenreihenfolge (ohne Text: alle) */
function* matching<T extends object>(list: readonly T[], needle: string, parts: (o: T) => (string | undefined)[]): Generator<T> {
  const c = needle && !needle.includes("\u0001") ? corpusOf(list, parts) : null;
  if (c) {
    for (const i of matchesIn(c, needle)) yield list[i]!;
    return;
  }
  for (const o of list) if (!needle || hayOf(list, o, () => parts(o)).includes(needle)) yield o;
}

const TASK_TEXT = (t: State["tasks"][number]) => [t.title, t.notes];
const MAIL_TEXT = (m: State["mails"][number]) => [m.subject, m.from.name, m.body];
const FILE_TEXT = (f: State["files"][number]) => [f.name];
const CONTACT_TEXT = (c: State["contacts"][number]) => [c.name, c.organization, ...c.emails];
const PAGE_TEXT = (pg: State["pages"][number]) => [pg.title, ...pg.blocks.map((b) => b.text)];
const EVENT_TEXT = (e: State["events"][number]) => [e.title, e.location];

export type SearchKind = "project" | "task" | "mail" | "file" | "contact" | "person" | "note" | "event";

export interface SearchHit {
  kind: SearchKind;
  id: ID;
  title: string;
  /** Projektname, Absender, Ablage … */
  hint?: string;
  /** Wo der Treffer lebt: Projekt oder Bereich */
  projectId?: ID;
  scope?: Scope;
  /** Termin: Beginn; Mail: Datum; Datei: zuletzt geändert */
  at?: string;
  /** Datei/Ordner */
  folder?: boolean;
}

export const SEARCH_KINDS: SearchKind[] = ["project", "task", "mail", "file", "contact", "person", "note", "event"];

/** Suchbegriffe: jedes Wort einzeln gefaltet (alle müssen vorkommen, in beliebigen Feldern und beliebiger Reihenfolge) */
export const searchTerms = foldTerms;

/** Kommen alle Begriffe in den Teilen vor? (ohne Begriffe: ja) */
export const hasTerms = foldMatches;

/**
 * Treffer in fester Reihenfolge der Arten; leere Suche liefert nur Projekte. Mehrere Wörter sind einzelne Begriffe (wie
 * die Notizsuche), nicht eine Wortgruppe. `perKind` begrenzt je Art – sonst füllten Aufgaben und Mails die ganze Liste
 * und Dateien, Kontakte, Termine kämen nie vor (Audit Aufgaben #9).
 */
export function searchAll(s: State, query: string, options: { kinds?: SearchKind[]; limit?: number; perKind?: number } = {}): SearchHit[] {
  const terms = searchTerms(query);
  const needle = terms.join(" ");
  // Schnellsuche über den längsten Begriff, die übrigen prüft der Eintrag selbst
  const longest = terms.reduce((a, b) => (b.length > a.length ? b : a), "");
  function* matchAll<T extends object>(list: readonly T[], parts: (o: T) => (string | undefined)[]): Generator<T> {
    for (const o of matching(list, longest, parts)) if (terms.length < 2 || terms.every((t) => hayOf(list, o, () => parts(o)).includes(t))) yield o;
  }
  // Aufgaben und Notizen nur, wenn das Unternehmen das Programm nutzt
  const used = (k: SearchKind) => (k === "task" ? moduleOn(s, "tasks") : k === "note" ? moduleOn(s, "notes") : true);
  const want = (k: SearchKind) => used(k) && (!options.kinds?.length || options.kinds.includes(k));
  const hit = (...parts: (string | undefined)[]) => hasTerms(terms, ...parts);
  const projectName = (id?: ID) => project(s, id)?.name;
  const out: SearchHit[] = [];
  // Treffer kommen in fester Reihenfolge der Arten und werden auf `limit` (gesamt) bzw. `perKind` gekürzt
  const limit = options.limit ?? 60;
  const perKind = options.perKind ?? limit;
  let kindStart = 0;
  const begin = () => (kindStart = out.length);
  const full = () => out.length >= limit || out.length - kindStart >= perKind;

  begin();
  if (want("project"))
    for (const p of [...s.projects].sort(compareProjects(s))) {
      if (needle && full()) break;
      if (hit(p.name, p.number)) out.push({ kind: "project", id: p.id, title: p.name, hint: p.number, projectId: p.id });
    }
  if (!needle) return out.slice(0, limit);

  begin();
  if (want("task"))
    for (const t of matchAll(s.tasks, TASK_TEXT)) {
      if (full()) break;
      if (!t.deleted) out.push({ kind: "task", id: t.id, title: t.title, hint: projectName(t.projectId), projectId: t.projectId });
    }
  begin();
  if (want("mail") && !full()) {
    const boxes = myMailboxIds(s);
    for (const m of matchAll(s.mails, MAIL_TEXT)) {
      if (full()) break;
      // geteilte Projektmails nur fürs Projektteam und nur, wenn man das Original nicht selbst hat (domain/mail-share.ts)
      if (boxes.includes(m.mailboxId) || (!!m.shared && showsCopy(s, m))) {
        const projectId = s.conversations[m.conversationId];
        const shared = s.mailboxes.find((b) => b.id === m.mailboxId)?.kind === "shared";
        out.push({ kind: "mail", id: m.id, title: m.subject, hint: m.from.name, projectId, scope: projectId ? undefined : shared ? "company" : "personal", at: m.date });
      }
    }
  }
  begin();
  if (want("file") && !full())
    for (const f of matchAll(s.files, FILE_TEXT)) {
      if (full()) break;
      if (!f.trashedAt) {
        const root = s.fileRoots.find((r) => r.id === f.rootId);
        const inProject = root?.kind === "project";
        out.push({
          kind: "file",
          id: f.id,
          title: f.name,
          hint: inProject ? projectName(root.projectId) : root?.label,
          projectId: inProject ? root.projectId : undefined,
          scope: inProject ? undefined : root?.kind === "company" ? "company" : "personal",
          at: f.modifiedAt,
          folder: f.kind === "folder",
        });
      }
    }
  begin();
  if (want("contact") && !full())
    for (const c of matchAll(s.contacts, CONTACT_TEXT)) {
      if (full()) break;
      out.push({ kind: "contact", id: c.id, title: c.name, hint: c.organization, scope: "personal" });
    }
  begin();
  if (want("person"))
    for (const p of s.people) {
      if (full()) break;
      if (hit(p.name, p.title)) out.push({ kind: "person", id: p.id, title: p.name, hint: p.title, scope: "company" });
    }
  begin();
  if (want("note") && !full())
    for (const pg of matchAll(s.pages, PAGE_TEXT)) {
      if (full()) break;
      const nb = s.notebooks.find((n) => n.id === s.sections.find((x) => x.id === pg.sectionId)?.notebookId);
      out.push({ kind: "note", id: pg.id, title: pg.title, hint: nb?.name, projectId: nb?.projectId, scope: nb?.projectId ? undefined : nb?.scope === "company" ? "company" : "personal" });
    }
  begin();
  if (want("event") && !full())
    for (const e of matchAll(s.events, EVENT_TEXT)) {
      if (full()) break;
      if (e.ownerId === s.me) out.push({ kind: "event", id: e.id, title: e.title, projectId: e.projectId, scope: "personal", at: e.start });
    }
  return out.slice(0, limit);
}

/**
 * Suchtexte im Leerlauf vorbauen (shell/searchWarm.ts nach dem Start und nach Änderungen; Strg K beim Öffnen): die
 * erste Taste muss dann nicht 30 000 Mails falten. Arbeitet in Zeitscheiben (höchstens `slice` ms am Stück, dazwischen
 * Leerlauf). Nachziehen kostet wenig: Suchtexte hängen am Eintrag (geänderte Einträge sind neue Objekte, nur sie
 * werden neu gefaltet), eine schon vorgebaute Liste wird übersprungen. Nur übernommene Zustände.
 */
export async function warmSearch(s: State, opts: { slice?: number; isStale?: () => boolean } = {}): Promise<void> {
  const lists: [readonly object[], (o: never) => (string | undefined)[]][] = [
    [s.tasks, TASK_TEXT],
    [s.mails, MAIL_TEXT],
    [s.files, FILE_TEXT],
    [s.contacts, CONTACT_TEXT],
    [s.pages, PAGE_TEXT],
    [s.events, EVENT_TEXT],
  ];
  const slice = opts.slice ?? 8;
  const idle = typeof requestIdleCallback === "function";
  const pause = () => new Promise<void>((resolve) => (idle ? requestIdleCallback(() => resolve(), { timeout: 1000 }) : setTimeout(resolve, 0)));
  for (const [list, parts] of lists) {
    if (!isCommitted(list) || corpora.has(list)) continue;
    let i = 0;
    while (i < list.length) {
      if (opts.isStale?.()) return;
      const end = performance.now() + slice;
      do {
        const stop = Math.min(list.length, i + 200);
        for (; i < stop; i += 1) {
          const o = list[i]!;
          hayOf(list, o, () => parts(o as never));
        }
      } while (i < list.length && performance.now() < end);
      await pause();
    }
    if (opts.isStale?.()) return;
    // gemeinsamer Suchtext (Verbinden der zwischengespeicherten Texte)
    corpusOf(list, parts as (o: object) => (string | undefined)[]);
    await pause();
  }
}
