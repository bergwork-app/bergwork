// Ungelesene je Chat/Kanal für die Zahl am Chat-Reiter (shell/chatBadge.ts): läuft, sobald das Chat-Modul geladen ist
// (nach dem Start im Leerlauf vorgeladen, features/registry.tsx warmViews), und rechnet bei jeder Änderung von Zustand
// oder Gelesen-Stand nach. Gezählt werden Chats/Kanäle mit Ungelesenem (wie Teams), stumme nicht.
import { getState, onStateChange } from "../../store/store";
import { setChatUnread } from "../../shell/chatBadge";
import { accountPrefs } from "../../domain/account-prefs";
import { muted, reads, unreadByChannel } from "./local";

let last = "";
function publish() {
  const s = getState();
  const mute = muted.get();
  const out: Record<string, { n: number; p?: string }> = {};
  for (const [id, u] of unreadByChannel(s, reads.get())) {
    if (!u.count || mute[id]) continue;
    out[id] = { n: 1, p: s.channels.find((c) => c.id === id)?.projectId };
  }
  const key = JSON.stringify(out);
  if (key === last) return;
  last = key;
  setChatUnread(out);
}

if (typeof window !== "undefined") {
  publish();
  onStateChange((prev, next) => void ((prev.chat !== next.chat || prev.channels !== next.channels) && publish()));
  // nur, wenn sich Gelesen-Stand oder Stummschalten ändern (gleiche Objekte bis dahin, domain/account-prefs.ts) – nicht
  // bei jeder Einstellung, z. B. „Zuletzt“ bei jedem Projektwechsel
  let seen: [unknown, unknown] = [reads.get(), muted.get()];
  accountPrefs().subscribe(() => {
    const now: [unknown, unknown] = [reads.get(), muted.get()];
    if (now[0] === seen[0] && now[1] === seen[1]) return;
    seen = now;
    publish();
  });
}
