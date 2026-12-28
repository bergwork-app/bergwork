// Karte an einer Zahl (#275, Florians Wortlaut in interne Notiz zahl-karte-275: beim Überfahren zeigen, was hinter
// Zahl und ! steht, Einträge klickbar). Was hinter einer Zahl steht – aus denselben Listen, aus denen die Zahl
// gerechnet wird (`openItemsOf`, `openEventsOf`, `unsortedMailItems`, Feed der Glocke). Summe der Zeilen = Zahl
// (offen-zahl-karte.test.ts). Gerechnet erst beim Überfahren, nie beim Zeichnen der Leiste.

import type { CalendarEvent, ID, MailMessage, Scope, State, TabId, Task } from "./types";
import type { FeedEntry } from "./notices";
import { AREA_OF } from "./notice-flags";
import { circlePerson, openEventsOf, openItemsOf, projectMailsFor, mailsCountAsOpen, openMailItems, openCountOf, localDay, type Circle } from "./selectors";
import { areaCountMode, companyInboxItems, intakeFileCount, intakeFolderIds, unsortedMailItems } from "./intake";
import { openDownloadsCount } from "./downloads";
import { visibleCompanyMailbox } from "./mailbox-access";
import { hideAssignedInInbox, inboxUnreadItems } from "./mail-actions";

/** Ziel eines Klicks: Ansicht mit ausgewähltem Eintrag (wie das ! seit #262) */
export interface CardGo {
  scope: Scope;
  projectId: ID | null;
  tab: TabId;
  item?: string;
}

export type CardKind = "notice" | "mail" | "task" | "event" | "files" | "downloads" | "project";

export interface CardRow {
  key: string;
  kind: CardKind;
  /** wie viel die Zeile zur Zahl beiträgt (Hinweise: 0) */
  n: number;
  title: string;
  /** Absender (Mail) – ohne Betreff, der steht in `title` */
  from?: string;
  /** Fälligkeit, Beginn bzw. Eingang */
  at?: string;
  overdue?: boolean;
  go: CardGo | null;
  /** !-Eintrag der Glocke (Öffnen über die Benachrichtigungen: gesehen, Ziel) */
  notice?: FeedEntry;
}

export interface CountCard {
  /** Summe der Zeilen (= Zahl am Element) */
  total: number;
  /** ! oben (zählen nicht zur Zahl, außer an der Glocke) */
  notices: CardRow[];
  /** gezählte Einträge, Wichtigstes zuerst */
  rows: CardRow[];
  /** „+n weitere“: Ansicht mit allem */
  more: CardGo | null;
}

const KIND_ORDER: Record<CardKind, number> = { notice: 0, mail: 1, task: 2, event: 3, files: 4, downloads: 5, project: 6 };

function cardOf(rows: CardRow[], notices: CardRow[], more: CardGo | null): CountCard {
  rows.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || Number(!!b.overdue) - Number(!!a.overdue) || order(a, b));
  return { total: rows.reduce((n, r) => n + r.n, 0), notices, rows, more };
}

/** innerhalb einer Art: Mails neueste zuerst, Aufgaben nach Fälligkeit, Termine nach Beginn */
function order(a: CardRow, b: CardRow): number {
  if (a.kind === "mail") return (b.at ?? "").localeCompare(a.at ?? "");
  return (a.at ?? "￿").localeCompare(b.at ?? "￿");
}

function mailRows(items: Map<string, MailMessage[]>, go: (m: MailMessage) => CardGo): CardRow[] {
  const out: CardRow[] = [];
  for (const [key, list] of items) {
    const m = list.reduce((a, b) => (b.date > a.date ? b : a));
    out.push({ key: `m:${key}`, kind: "mail", n: 1, title: m.subject, from: m.from?.name || m.from?.email || "", at: m.date, go: go(m) });
  }
  return out;
}

function taskRow(t: Task, scope: Scope, today: string): CardRow {
  return { key: `t:${t.id}`, kind: "task", n: 1, title: t.title, at: t.due, overdue: !!t.due && t.due.slice(0, 10) < today, go: { scope, projectId: t.projectId, tab: "tasks", item: t.id } };
}

function eventRow(e: CalendarEvent, scope: Scope): CardRow {
  return { key: `e:${e.id}`, kind: "event", n: 1, title: e.title, at: e.start, go: { scope, projectId: e.projectId ?? null, tab: "calendar", item: e.id } };
}

function noticeRow(e: FeedEntry): CardRow {
  return { key: `n:${e.key}`, kind: "notice", n: 0, title: e.title, from: e.fromName, at: e.at, go: null, notice: e };
}

const scopeOf = (circle: Circle): Scope => (circle === "personal" ? "personal" : "company");

/** Projektzeile: ! des Projekts, dann Mails, Aufgaben, Termine – Summe = `openCountOf(...).total` */
export function projectCard(s: State, projectId: ID, circle: Circle, feed: readonly FeedEntry[] = [], now = new Date()): CountCard {
  const scope = scopeOf(circle);
  const items = openItemsOf(s, projectId, circle);
  const today = localDay(now);
  const rows = [
    ...mailRows(items.mails, (m) => ({ scope, projectId, tab: "mail", item: m.conversationId })),
    ...items.tasks.map((t) => taskRow(t, scope, today)),
    ...openEventsOf(s, projectId, circle, now).map((e) => eventRow(e, scope)),
  ];
  const notices = feed.filter((e) => e.state === "open" && e.projectId === projectId).map(noticeRow);
  const first = rows[0];
  return cardOf(rows, notices, { scope, projectId, tab: first ? (first.go?.tab ?? "tasks") : "tasks" });
}

/** Zahl am eigenen Namen (`personalIntakeCount` bzw. „alle offenen“) und am Unternehmen (`companyIntakeCount`) */
export function areaCard(s: State, scope: Scope): CountCard {
  const rows: CardRow[] = [];
  const inbox = (m: MailMessage): CardGo => ({ scope, projectId: null, tab: "mail", item: m.conversationId });
  if (scope === "personal") {
    if (areaCountMode(s) === "all") {
      for (const p of s.projects) {
        if (p.archived) continue;
        const n = openCountOf(s, p.id, "personal").total;
        if (n) rows.push({ key: `p:${p.id}`, kind: "project", n, title: p.name, go: { scope, projectId: p.id, tab: "tasks" } });
      }
    } else {
      const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)?.id;
      if (box) {
        // Mails an die Firmenadresse zählen beim Unternehmen, nicht hier (`personalIntakeCount`)
        const company = companyInboxItems(s);
        const own = new Map([...unsortedMailItems(s, box)].filter(([k]) => !company.has(k)));
        rows.push(...mailRows(own, inbox));
      }
      const files = intakeFileCount(s, intakeFolderIds(s, "personal"));
      if (files) rows.push({ key: "files", kind: "files", n: files, title: "", go: { scope, projectId: null, tab: "files" } });
    }
    const downloads = openDownloadsCount(s);
    if (downloads) rows.push({ key: "downloads", kind: "downloads", n: downloads, title: "", go: { scope, projectId: null, tab: "files" } });
  } else {
    const box = visibleCompanyMailbox(s);
    rows.push(...mailRows(box ? unsortedMailItems(s, box) : companyInboxItems(s), inbox));
    const files = intakeFileCount(s, intakeFolderIds(s, "company"));
    if (files) rows.push({ key: "files", kind: "files", n: files, title: "", go: { scope, projectId: null, tab: "files" } });
  }
  return cardOf(rows, [], { scope, projectId: null, tab: rows.some((r) => r.kind === "mail") ? "mail" : "files" });
}

/** Zahl an einem Reiter (shell/PageHeader.tsx `tabCounts`): Mail, Aufgaben, Termine, Dateien */
export function tabCard(s: State, tab: TabId, scope: Scope, projectId: ID | null, now = new Date(), feed: readonly FeedEntry[] = []): CountCard {
  const more: CardGo = { scope, projectId, tab };
  // ! am Reiter (#262, domain/notice-flags.ts `flaggedAt`): offene Einträge dieser Stelle und Art
  const notices = feed.filter((e) => e.state === "open" && (projectId ? e.projectId === projectId : !e.projectId && (!e.target || e.target.scope === scope)) && AREA_OF[e.what] === tab).map(noticeRow);
  const card = (rows: CardRow[], _n: CardRow[], m: CardGo | null) => cardOf(rows, notices, m);
  const ids = projectId ? [projectId] : s.projects.filter((p) => !p.archived).map((p) => p.id);
  const today = localDay(now);
  if (tab === "mail") return card(mailTabRows(s, scope, projectId), [], more);
  if (tab === "tasks") return card(ids.flatMap((id) => openItemsOf(s, id, scope).tasks.map((t) => taskRow(t, scope, today))), [], more);
  if (tab === "calendar") return card(ids.flatMap((id) => openEventsOf(s, id, scope, now).map((e) => eventRow(e, scope))), [], more);
  if (tab === "files") {
    const rows: CardRow[] = [];
    const files = intakeFileCount(s, intakeFolderIds(s, "personal"));
    if (files) rows.push({ key: "files", kind: "files", n: files, title: "", go: more });
    const downloads = openDownloadsCount(s);
    if (downloads) rows.push({ key: "downloads", kind: "downloads", n: downloads, title: "", go: more });
    return card(rows, [], more);
  }
  return card([], [], more);
}

/** Reiter Mail: wie `mailTabCount` */
function mailTabRows(s: State, scope: Scope, projectId: ID | null): CardRow[] {
  const go = (m: MailMessage): CardGo => ({ scope, projectId, tab: "mail", item: m.conversationId });
  if (projectId) {
    const mails = projectMailsFor(s, projectId, scope);
    if (mailsCountAsOpen(s)) return mailRows(openMailItems(s, mails), go);
    const unread = new Map<string, MailMessage[]>();
    for (const m of mails) if (m.direction === "in" && !m.read && !m.isDraft && !m.folderId.endsWith(":trash")) unread.set(m.id, [m]);
    return mailRows(unread, go);
  }
  if (scope === "company" && !visibleCompanyMailbox(s)) return mailRows(companyInboxItems(s), go);
  const box = scope === "company" ? visibleCompanyMailbox(s) : s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)?.id;
  if (!box) return [];
  if (hideAssignedInInbox(s)) return mailRows(unsortedMailItems(s, box), go);
  return mailRows(inboxUnreadItems(s, box), go);
}

/** Glocke: offene Benachrichtigungen (`openCount` des Feeds) */
export function bellCard(feed: readonly FeedEntry[]): CountCard {
  const rows = feed.filter((e) => e.state === "open").map((e) => ({ ...noticeRow(e), n: 1 }));
  return { total: rows.length, notices: [], rows, more: null };
}

/** Personenkreis → Kreis für die Karte (Hilfe für die Leiste) */
export const circleScope = (circle: Circle): Scope => (circlePerson(circle) ? "company" : scopeOf(circle));
