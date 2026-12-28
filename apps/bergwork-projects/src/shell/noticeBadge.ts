// Zahl der Benachrichtigungen oben und ! in der Projektleiste (#174/#184). Das Modul der Benachrichtigungen
// (features/notices/live.ts, nachgeladen) rechnet und meldet hier; Titelleiste und Projektleiste lesen nur. Liegt im
// Startpfad, darum klein (wie shell/chatBadge.ts).
import { useSyncExternalStore } from "react";
import type { OpenRef } from "../domain/notice-flags";

let count = 0;
let flagged: ReadonlySet<string> = new Set();
/** offene Einträge mit Ziel: ! an Reitern, Fenster-Tabs und Zeilen (#262, domain/notice-flags.ts) */
let refs: readonly OpenRef[] = [];
let refsKey = "";
const ls = new Set<() => void>();
const sub = (l: () => void) => (ls.add(l), () => void ls.delete(l));

export function setNoticeBadge(next: { count: number; flagged: ReadonlySet<string>; refs?: readonly OpenRef[] }) {
  const nextRefs = next.refs ?? [];
  const key = nextRefs.map((r) => r.key).join("\n");
  const same = next.count === count && next.flagged.size === flagged.size && [...next.flagged].every((x) => flagged.has(x)) && key === refsKey;
  if (same) return;
  count = next.count;
  flagged = next.flagged;
  refs = nextRefs;
  refsKey = key;
  for (const l of ls) l();
}

/** offene Benachrichtigungen (Zahl oben) */
export const useNoticeCount = () => useSyncExternalStore(sub, () => count);
/** Projekte mit offener Benachrichtigung eines Kollegen (stabil bis zur nächsten Änderung) */
export const useNoticeFlagged = () => useSyncExternalStore(sub, () => flagged);
export const noticeFlagged = () => flagged;
/** offene Einträge mit Ziel (stabil bis zur nächsten Änderung) – Reiter, Fenster-Tabs, Zeilen (#262) */
export const useNoticeRefs = () => useSyncExternalStore(sub, () => refs);

