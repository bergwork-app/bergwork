// Chat-Stand je Person: Gelesen-Stand, Stummschalten, zugeklappte Abschnitte, Entwürfe je Kanal/Thread – folgt dem
// Microsoft-Konto (chat.json im OneDrive-App-Ordner, domain/account-prefs.ts; Chats zusätzlich Teams' eigener
// Gelesen-Stand, graph/prefs-sync.ts). Am Gerät bleiben Anhänge von Entwürfen (Inhalt liegt nur hier) und „schreibt
// gerade“ der simulierten Kollegen.

import { useSyncExternalStore } from "react";
import type { Attachment, ChatMessage, ID, State } from "../../domain/types";
import type { ChatRef } from "../../domain/chat-refs";
import { addDays, pastBase, startOfDay, workday } from "../../domain/dates";
import { prefMap } from "../../ui/useAccountPref";

function localStore<T extends object>(key: string | null, initial: T) {
  let value: T = initial;
  if (key)
    try {
      value = { ...initial, ...(JSON.parse(localStorage.getItem(key) ?? "{}") as T) };
    } catch {
      /* privat oder beschädigt */
    }
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const persist = () => {
    if (!key) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {
        /* privat */
      }
    }, 250);
  };
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  };
  return {
    get: () => value,
    set(next: T) {
      if (next === value) return;
      value = next;
      persist();
      for (const l of listeners) l();
    },
    use: () => useSyncExternalStore(subscribe, () => value, () => value),
  };
}

// ---------------------------------------------------------------- Gelesen

export const reads = prefMap<string>("chat.read.");

export function markRead(channelId: ID, at: string) {
  const map = reads.get();
  if ((map[channelId] ?? "") >= at) return;
  reads.set({ ...map, [channelId]: at });
}

/** Ab dieser Nachricht ungelesen (Teams/Slack „Als ungelesen markieren“) */
export function markUnreadFrom(channelId: ID, at: string) {
  reads.set({ ...reads.get(), [channelId]: new Date(new Date(at).getTime() - 1).toISOString() });
}

/**
 * Ohne gespeicherten Stand gilt alles vor dem letzten Werktag als gelesen – früh morgens alles vor dem Werktag davor
 * (wie die Beispieldaten, W(0)). Am Wochenende also ab Freitag ungelesen; vorher galt ab 09:30 der Samstag und alles vom
 * Freitag stillschweigend als gelesen (chat.spec.ts rot, Beispieldaten ohne Neu).
 */
export function readBaseline(now = new Date()): string {
  const base = pastBase(now);
  return startOfDay(addDays(base, workday(0, base))).toISOString();
}
const BASELINE = readBaseline();

/** Gelesen bis: gespeicherter Stand bzw. die eigene letzte Nachricht (wer antwortet, hat gelesen) */
export function readSince(chat: readonly ChatMessage[], me: ID, read: Record<ID, string>, channelId: ID): string {
  let since = read[channelId] ?? BASELINE;
  for (const m of chat) if (m.channelId === channelId && m.authorId === me && m.at > since) since = m.at;
  return since;
}

export interface Unread {
  count: number;
  mentions: number;
}

/** Ungelesene je Kanal in einem Durchlauf (statt je Zeile über alle Nachrichten) */
export function unreadByChannel(s: State, read: Record<ID, string>): Map<ID, Unread> {
  const since = new Map<ID, string>();
  for (const c of s.channels) since.set(c.id, read[c.id] ?? BASELINE);
  for (const m of s.chat) if (m.authorId === s.me && m.at > (since.get(m.channelId) ?? "")) since.set(m.channelId, m.at);
  const me = s.people.find((p) => p.id === s.me);
  const first = me?.name.split(" ")[0]?.toLowerCase();
  const out = new Map<ID, Unread>();
  for (const m of s.chat) {
    if (m.authorId === s.me || m.deleted || m.at <= (since.get(m.channelId) ?? "")) continue;
    const u = out.get(m.channelId) ?? { count: 0, mentions: 0 };
    u.count += 1;
    const t = m.text.toLowerCase();
    if (first && (t.includes(`@${first}`) || t.includes(`@${me!.name.toLowerCase()}`))) u.mentions += 1;
    out.set(m.channelId, u);
  }
  return out;
}

// ---------------------------------------------------------------- Stummschalten

export const muted = prefMap<true>("chat.muted.");

/** Zugeklappte Abschnitte der Chat-Liste („chats“, „team:<id>“) – bleibt gemerkt */
export const closedSections = prefMap<boolean>("chat.closed.");

export function setMuted(channelId: ID, on: boolean) {
  const next = { ...muted.get() };
  if (on) next[channelId] = true;
  else delete next[channelId];
  muted.set(next);
}

// ---------------------------------------------------------------- Entwürfe

export interface Draft {
  text: string;
  attachments?: Attachment[];
  refs?: ChatRef[];
  replyTo?: ID;
}

/** Text, Bezüge und Antwort folgen dem Konto; die Anhänge bleiben am Gerät (ihr Inhalt liegt nur hier) */
export const drafts = prefMap<Omit<Draft, "attachments">>("chat.draft.");
const draftFiles = localStore<Record<string, Attachment[]>>("bergwork-projects:chat-draft-files", {});

/** Entwurf samt der Anhänge auf diesem Gerät */
export function draftOf(key: string): Draft | undefined {
  const d = drafts.get()[key];
  const files = draftFiles.get()[key];
  return d || files ? { ...d, text: d?.text ?? "", ...(files ? { attachments: files } : {}) } : undefined;
}

export function saveDraft(key: string, d: Draft) {
  const map = drafts.get();
  const empty = !d.text.trim() && !d.attachments?.length && !d.refs?.length && !d.replyTo;
  if (empty && !map[key] && !draftFiles.get()[key]) return;
  const { attachments, ...rest } = d;
  const next = { ...map };
  if (empty) delete next[key];
  else next[key] = rest;
  drafts.set(next);
  const files = { ...draftFiles.get() };
  if (attachments?.length && !empty) files[key] = attachments;
  else delete files[key];
  draftFiles.set(files);
}

// ---------------------------------------------------------------- Schreibt gerade …

export const typing = localStore<Record<ID, ID[]>>(null, {});

export function setTyping(channelId: ID, personId: ID, on: boolean) {
  const map = typing.get();
  const list = map[channelId] ?? [];
  if (on === list.includes(personId)) return;
  typing.set({ ...map, [channelId]: on ? [...list, personId] : list.filter((x) => x !== personId) });
}
