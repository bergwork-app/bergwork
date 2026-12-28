// Zahl am Chat-Reiter (Handy-Etappe 2, Rückmeldung 21.11.: Chat als fester Reiter mit Zahl). Das Chat-Modul
// (features/chat/badge.ts, nachgeladen) meldet die Ungelesenen je Chat/Kanal ohne stumme; hier nur Ablage und Summe –
// liegt im Startpfad, darum klein.
import { useSyncExternalStore } from "react";

let unread: Record<string, { n: number; p?: string }> = {};
const ls = new Set<() => void>();

export function setChatUnread(next: typeof unread) {
  unread = next;
  for (const l of ls) l();
}

/** Ungelesene Chats/Kanäle: im Projekt nur dessen Kanal, sonst alle */
export function useChatUnread(projectId: string | null): number {
  return useSyncExternalStore(
    (l) => (ls.add(l), () => void ls.delete(l)),
    () => {
      let n = 0;
      for (const k in unread) if (!projectId || unread[k]!.p === projectId) n += unread[k]!.n;
      return n;
    },
  );
}
