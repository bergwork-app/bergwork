// Systembenachrichtigungen (Meine Einstellungen bzw. Onboarding „Benachrichtigungen“): nur für Neues, das von außen
// kommt (Abgleich mit Microsoft 365) und die Person betrifft – neue Mail im eigenen Posteingang, eine Aufgabe, die
// jemand anderes ihr zuweist, eine Projektmail, die ein Kollege mit dem Projektteam teilt. Eigene Änderungen melden
// nichts. Erinnerungen an Termine/Aufgaben kommen weiter von Outlook bzw. To Do. Seit #250 (Windows-Toasts) auch neue
// Chatnachrichten und Benachrichtigungen von Kollegen (#174) – dieselben Ereignisse wie die Glocke.

import type { ID, MailMessage, Notice, State, Task } from "./types";
import { resolveRef } from "./notice-ref";
import { countsFolder, noticeMailboxes, sameMessageKey, titleOf } from "./notices";
import { linkLabels } from "./chat-links";
import { t } from "../i18n";
import "../i18n/onboarding";

export type NotifyKind = "mail" | "tasks" | "shared" | "chat" | "notices";

export interface NotifyEvent {
  kind: NotifyKind;
  id: ID;
  title: string;
  body: string;
  /** Ziel in der App (Hash-Pfad) */
  href: string;
}

export const notifySettings = (s: State, userId: ID = s.me) => s.personalSetup?.[userId]?.notify ?? {};
/**
 * Neu mit #250 (Windows-Benachrichtigungen): Chat und Benachrichtigungen von Kollegen gelten ohne Eingriff (wie die
 * Glocke, #174/#184); Mail, Aufgaben und geteilte Projektmails bleiben, wie die Person sie im Onboarding gewählt hat
 */
const DEFAULT_ON: readonly NotifyKind[] = ["chat", "notices"];
export const notifyOn = (s: State, k: NotifyKind) => {
  const v = (notifySettings(s) as Partial<Record<NotifyKind, boolean>>)[k];
  return v === undefined ? DEFAULT_ON.includes(k) : !!v;
};
const KINDS: readonly NotifyKind[] = ["mail", "tasks", "shared", "chat", "notices"];
export const notifyAny = (s: State) => KINDS.some((k) => notifyOn(s, k));

/** höchstens so viele Meldungen je Abgleich (danach eine Sammelmeldung) */
const MAX = 3;

export interface NotifyOptions {
  /** Start der Sitzung: was davor eingegangen ist, meldet keine eigene Meldung, nur `earlier` (kein Sturm nach dem Hochfahren) */
  since?: string;
  /** stumme Chats/Kanäle (features/chat/local.ts) */
  muted?: Readonly<Record<ID, unknown>>;
  /** gerade offener Chat/Kanal bei Fenster im Vordergrund: dafür keine Meldung */
  openChannel?: ID | null;
}

/** Was ist zwischen zwei Ständen neu und meldenswert? (rein, für Tests und den Beobachter) */
export function notifyEvents(prev: State, next: State, opts: NotifyOptions = {}): NotifyEvent[] {
  return notifyBatch(prev, next, opts).events;
}

/**
 * Neue Chatnachrichten von anderen in einem Abgleich und was aus ihnen wurde (#278: Protokoll `[meldung] Chat:` – ohne
 * diese Zeile war nicht zu sehen, ob Nachrichten ankamen und warum keine Meldung kam)
 */
export interface ChatTally {
  /** neu von anderen (nicht gelöscht, kein Systemereignis) */
  fresh: number;
  /** davon gemeldet (eine Meldung je Chat) bzw. ausgelassen: stumm, gerade offen, vor dem Start, Meldungen für Chat aus */
  chats: number;
  muted: number;
  open: number;
  earlier: number;
  off: boolean;
  /** erster Abgleich mit Microsoft 365 (alles „neu“) */
  first: boolean;
}

/** Wie `notifyEvents`; `earlier` = vor dem Start der Sitzung Eingegangenes (für eine einzige Sammelmeldung) */
export function notifyBatch(prev: State, next: State, opts: NotifyOptions = {}): { events: NotifyEvent[]; earlier: number; earlierMails: number; chat?: ChatTally } {
  const on = (k: NotifyKind) => notifyOn(next, k);
  const first = !!next.graph && !prev.graph?.lastSync;
  const tally = prev.chat === next.chat ? undefined : chatTally(prev, next, opts, !on("chat"), first);
  const none = { events: [], earlier: 0, earlierMails: 0, ...(tally ? { chat: tally } : {}) };
  if (!KINDS.some(on)) return none;
  // Erster Abgleich mit Microsoft 365: alles ist „neu“ – nichts melden (sonst Hunderte Meldungen)
  if (first) return none;
  const me = next.me;
  const out: NotifyEvent[] = [];
  let earlier = 0;
  let earlierMails = 0;
  const old = (at: string | undefined) => !!opts.since && !!at && at < opts.since;
  if (on("mail") || on("shared")) {
    const before = prev.mails === next.mails ? null : new Set(prev.mails.map((m) => m.id));
    if (before) {
      // wie die Glocke (#285): eigenes Postfach in jedem Ordner außer Gesendet/Entwürfe/Gelöscht und Firmenpostfächer mit
      // Zugriff; eine Meldung je Nachricht – eine Kopie einer schon bekannten (oder in diesem Abgleich gemeldeten) nicht
      const boxes = noticeMailboxes(next);
      const meMail = next.people.find((p) => p.id === me)?.email.toLowerCase();
      const known = new Set(prev.mails.map(sameMessageKey));
      const emitted = new Set<string>();
      for (const m of next.mails) {
        if (before.has(m.id) || m.isDraft || m.read) continue;
        const k = sameMessageKey(m);
        if (known.has(k) || emitted.has(k)) continue;
        const mine = on("mail") && m.direction === "in" && boxes.has(m.mailboxId) && countsFolder(next, m) && m.from.email.toLowerCase() !== meMail;
        const shared = !mine && on("shared") && !!m.shared && m.shared.by !== me && memberOf(next, m.shared.projectId, me);
        if (!mine && !shared) continue;
        emitted.add(k);
        if (old(m.date)) {
          earlier += 1;
          earlierMails += 1;
          continue;
        }
        if (mine) out.push(mailEvent(m, "mail", `#/${boxes.get(m.mailboxId) === "shared" ? "company" : "personal"}/mail/${m.id}`));
        else out.push(mailEvent(m, "shared", `#/project/${m.shared!.projectId}/mail/${m.id}`, next));
      }
    }
  }
  if (on("tasks") && prev.tasks !== next.tasks) {
    const was = new Map<ID, Task>(prev.tasks.map((x) => [x.id, x]));
    for (const task of next.tasks) {
      // Microsoft To Do kennt nur eigene Aufgaben – zugewiesen hat sie niemand anderes
      if (task.deleted || !task.assigneeIds.includes(me) || task.graph?.extra?.todoListId) continue;
      const old = was.get(task.id);
      if (old && old.assigneeIds.includes(me)) continue;
      out.push({ kind: "tasks", id: task.id, title: t("notify.taskTitle"), body: task.title, href: `#/project/${task.projectId}/tasks/${task.id}` });
    }
  }
  if (on("chat") && prev.chat !== next.chat) {
    // eine Meldung je Chat/Kanal mit der neuesten Nachricht (wie Teams); stumme und der gerade offene nicht
    const before = new Set(prev.chat.map((m) => m.id));
    const last = new Map<ID, (typeof next.chat)[number]>();
    for (const m of next.chat) {
      if (before.has(m.id) || m.authorId === me || m.deleted || m.system || opts.muted?.[m.channelId] || m.channelId === opts.openChannel) continue;
      if (old(m.at)) {
        earlier += 1;
        continue;
      }
      const x = last.get(m.channelId);
      if (!x || m.at > x.at) last.set(m.channelId, m);
    }
    for (const [channelId, m] of last) {
      const c = next.channels.find((x) => x.id === channelId);
      if (!c) continue;
      const author = next.people.find((p) => p.id === m.authorId)?.name ?? "";
      const scope = c.kind === "channel" ? (c.projectId ? `project/${c.projectId}` : "company") : "personal";
      out.push({ kind: "chat", id: m.id, title: c.kind === "channel" ? t("notify.channelTitle", { name: author, channel: c.name }) : author || c.name, body: linkLabels(m.text).slice(0, 140), href: `#/${scope}/chat/${channelId}` });
    }
  }
  if (on("notices") && prev.notices !== next.notices) {
    // ein Kollege hat mich an einem Objekt benachrichtigt (#174, domain/notices.ts)
    const before = new Set((prev.notices ?? []).map((n) => n.id));
    for (const n of next.notices ?? []) {
      if (before.has(n.id) || !n.file || n.to !== me || n.from === me) continue;
      if (old(n.at)) {
        earlier += 1;
        continue;
      }
      const target = resolveRef(next, n.kind, n.link ?? {}, undefined);
      const who = next.people.find((p) => p.id === n.from)?.name ?? "";
      const tab = TAB[n.kind];
      const href = target.id ? (target.projectId ? `#/project/${target.projectId}/${tab}/${target.channelId && n.kind === "chat" ? target.channelId : target.id}` : `#/${target.scope}/${tab}/${target.id}`) : `#/project/${n.projectId}/${tab}`;
      out.push({ kind: "notices", id: n.id, title: t("notify.noticeTitle", { name: who }), body: (target.id ? titleOf(next, target) : "") || t(`notify.kind.${n.kind}` as "notify.kind.task"), href });
    }
  }
  if (tally) tally.chats = out.filter((e) => e.kind === "chat").length;
  if (out.length <= MAX) return { events: out, earlier, earlierMails, ...(tally ? { chat: tally } : {}) };
  const events = [...out.slice(0, MAX - 1), { kind: out[MAX - 1]!.kind, id: "more", title: t("notify.moreTitle"), body: t("notify.more", { count: out.length - MAX + 1 }), href: out.slice(MAX - 1).every((e) => e.kind === "tasks") ? "#/personal/tasks" : "#/personal/mail" }];
  return { events, earlier, earlierMails, ...(tally ? { chat: tally } : {}) };
}

/** Zählt neue Chatnachrichten von anderen nach Grund (gleiche Auswahl wie oben) */
function chatTally(prev: State, next: State, opts: NotifyOptions, off: boolean, first: boolean): ChatTally {
  const before = new Set(prev.chat.map((m) => m.id));
  const t: ChatTally = { fresh: 0, chats: 0, muted: 0, open: 0, earlier: 0, off, first };
  for (const m of next.chat) {
    if (before.has(m.id) || m.authorId === next.me || m.deleted || m.system) continue;
    t.fresh += 1;
    if (opts.muted?.[m.channelId]) t.muted += 1;
    else if (m.channelId === opts.openChannel) t.open += 1;
    else if (opts.since && m.at < opts.since) t.earlier += 1;
  }
  return t;
}

/** Sammelmeldung für das vor dem Start Eingegangene (höchstens eine je Sitzung) */
export function earlierEvent(earlier: number, earlierMails: number): NotifyEvent | null {
  if (!earlier) return null;
  return { kind: "mail", id: "earlier", title: t("notify.moreTitle"), body: earlier === earlierMails ? t("notify.earlierMails", { count: earlier }) : t("notify.earlier", { count: earlier }), href: earlierMails ? "#/personal/mail" : "#/personal/chat" };
}

const TAB: Record<Notice["kind"], string> = { task: "tasks", mail: "mail", event: "calendar", file: "files", note: "notes", chat: "chat", contact: "contacts" };

function mailEvent(m: MailMessage, kind: NotifyKind, href: string, s?: State): NotifyEvent {
  const project = s && m.shared ? s.projects.find((p) => p.id === m.shared!.projectId)?.name : undefined;
  return { kind, id: m.id, title: project ? t("notify.sharedTitle", { project }) : m.from.name || m.from.email, body: m.subject || t("common.noSubject"), href };
}

function memberOf(s: State, projectId: ID, me: ID): boolean {
  const p = s.projects.find((x) => x.id === projectId);
  return !!p && (p.ownerId === me || p.memberIds.includes(me));
}
