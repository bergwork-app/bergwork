// Wer legt die Anhänge einer Projektmail ab, wenn mehrere im Team dieselbe Mail haben? (Folgen-Durchsicht 0.1.20:
// übernahm man die Zuordnung eines Kollegen, legten bei späteren Antworten beide ab – „Plan (2).pdf“.)
//
// Entschieden wird je Nachricht aus Daten, die jede Kopie gleich hat, also auf jedem Rechner gleich und ohne weitere
// Schreibzugriffe: aus der Zuordnung in den Projektdaten (`.bergwork/mails.json`, früheste Zuordnung je Unterhaltung)
// und den Empfängern der Mail (An/CC – Kopf der Mail, in allen Postfächern gleich).
// - Ohne Team-Zuordnung (nur ich): ich.
// - Wer zuerst zugeordnet hat (`firstBy`, sonst `by`), legt ab, wenn er die Nachricht selbst bekommen hat (An/CC).
// - Sonst das Projektmitglied unter den Empfängern mit der kleinsten ID; bin ich das bzw. ist keiner da: ich.
// So legt genau einer ab, und niemand verlässt sich auf jemanden, der die Nachricht nicht hat.

import type { EventLinkEntry, ID, MailMessage, State } from "./types";
import { rawItems } from "./draft";
import { isClaim, knownLocks } from "./link-claim";

/** Früheste gültige Zuordnung zu diesen Schlüsseln über alle Projekte */
function assignment(s: Pick<State, "mailLinks">, keys: string[], personalCopy = false): { projectId: ID; entry: EventLinkEntry } | undefined {
  let best: { projectId: ID; entry: EventLinkEntry } | undefined;
  const locks = knownLocks(s.mailLinks);
  for (const [projectId, cache] of Object.entries(s.mailLinks ?? {}))
    for (const k of keys) {
      const entry = cache.entries[k];
      if (!isClaim(locks, k, entry, personalCopy)) continue;
      if (!best || entry.at < best.entry.at || (entry.at === best.entry.at && projectId < best.projectId)) best = { projectId, entry };
    }
  return best;
}

/** Wer legt die Anhänge dieser (eingehenden) Nachricht ab? */
export function filerOf(s: State, m: MailMessage): ID {
  if (!s.mailLinks || !m.internetMessageId) return s.me;
  const conv = rawItems(s.mails).filter((x) => x.conversationId === m.conversationId && !x.shared && x.internetMessageId);
  const keys = [...new Set([m.internetMessageId, ...(m.references ?? []), ...conv.flatMap((x) => [x.internetMessageId!, ...(x.references ?? [])])])];
  const found = assignment(s, keys, s.mailboxes.find((b) => b.id === m.mailboxId)?.kind === "personal");
  // wer zuerst zugeordnet hat (bleibt über Lösen und neu Zuordnen), legt ab
  const assigner = found?.entry.firstBy ?? found?.entry.by;
  if (!found || assigner === s.me) return s.me;
  const recipients = new Set([...m.to, ...m.cc].map((a) => a.email.toLowerCase()));
  const received = (id: ID) => {
    const email = s.people.find((p) => p.id === id)?.email?.toLowerCase();
    return !!email && recipients.has(email);
  };
  if (received(assigner!)) return assigner!;
  const p = s.projects.find((x) => x.id === found.projectId);
  const members = [...new Set([p?.ownerId, ...(p?.memberIds ?? [])].filter((x): x is ID => !!x))].filter((id) => id === s.me || received(id)).sort();
  return members[0] ?? s.me;
}

/** Lege ich die Anhänge dieser Nachricht ab? (eingehend, keine geteilte Kopie) */
export const filesHere = (s: State, m: MailMessage) => filerOf(s, m) === s.me;
