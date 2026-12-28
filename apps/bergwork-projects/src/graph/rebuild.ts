// „Neu aus Microsoft 365 laden“ (Rückmeldung 23.11.2026: dem Nutzer immer einen Weg geben, es selbst zu beheben). Der
// Zustand (`state.json`) ist für Microsoft-365-Inhalte nur Zwischenspeicher (interne Notiz wahrheitsquellen).
//
// Bis 0.1.63 verwarf das Neuladen erst alle Mails, Termine, Aufgaben, Kontakte, Chatnachrichten und Notizseiten und las
// dann neu. Zwei Folgen (Rückmeldung 30.11.2026, #291): die Oberfläche stand bis zum Ende des Abrufs leer bzw. halb gefüllt,
// und was der Abruf reihum oder gar nicht las (Pläne reihum, gedrosselte Bereiche), fehlte danach ganz – 97 → 14
// Aufgaben. Wieder eingelesene Mails im Posteingang galten außerdem als neu und wurden in den Projektordner verschoben.
//
// Seit #291: nichts verwerfen. Ein eigener, vollständiger Durchgang (graph/sync.ts `rebuild`: ohne Delta, ohne
// Reihum, alle Details und Notizinhalte) liest alles neu; übernommen wird wie bei jedem Abgleich in einem Schritt.
// Was der Abruf vollständig gelesen hat, ersetzt den bisherigen Stand und entfernt dort, was es nicht mehr gibt
// (graph/map.ts je Bereich). Was er nicht gelesen hat, bleibt unverändert sichtbar. Dazu hier, was der normale
// Abgleich nicht tut: Chatnachrichten im gelesenen Bereich, die Teams nicht mehr liefert, entfernen, und Marken
// „älterer Stand“ an Einträgen ohne wartenden Auftrag löschen.
//
// Was bleibt: alles, worauf ein wartender Auftrag zeigt; alles ohne Microsoft-365-Kennung; Behälter und Gerätesachen.

import type { ID, State } from "../domain/types";
import type { GChatMessage, GraphSnapshot } from "./pull";

/** Sammlungen, deren Einträge eine Marke „älterer Stand“ (`graph.conflict`) tragen können */
const MARKED = ["projects", "buckets", "tasks", "mailFolders", "mails", "events", "contacts", "channels", "chat", "notebooks", "sections", "pages", "files"] as const;

type WithGraph = { id: ID; graph?: { id?: string; conflict?: unknown } | null };

/** Marken „älterer Stand“ nach dem vollständigen Neulesen löschen (nicht an Einträgen mit wartendem Auftrag) */
export function clearMarks(d: State, pending: ReadonlySet<ID>): number {
  let n = 0;
  for (const key of MARKED)
    for (const x of d[key] as unknown as WithGraph[])
      if (x.graph?.conflict && !pending.has(x.id)) {
        delete x.graph.conflict;
        n += 1;
      }
  // Fehlermarke der Firmen-/Projektdateien gilt dem alten Stand
  if (d.graph?.error && !d.graph.paused) delete d.graph.error;
  return n;
}

/**
 * Chatnachrichten, die Teams im gelesenen Bereich nicht mehr liefert, entfernen. Je Chat bzw. Kanal mit gelesenen
 * Nachrichten gilt als gelesen: ab der ältesten gelesenen Nachricht. Ältere (früher per „Ältere laden“ gekommen, der
 * Abruf liest je Chat die letzten 50) bleiben, ebenso Chats ohne gelesene Nachrichten und Einträge mit wartendem Auftrag.
 */
export function sweepChat(d: State, snap: GraphSnapshot, pending: ReadonlySet<ID>): number {
  const read = new Map<string, { ids: Set<string>; oldest: string }>();
  const take = (graphId: string, list: GChatMessage[] | undefined) => {
    if (!list?.length) return;
    const ids = new Set<string>();
    let oldest = "";
    for (const m of list)
      for (const x of [m, ...(m.replies ?? [])]) {
        ids.add(x.id);
        if (x.createdDateTime && (!oldest || x.createdDateTime < oldest)) oldest = x.createdDateTime;
      }
    read.set(graphId, { ids, oldest });
  };
  for (const c of snap.channels ?? []) take(c.id, c.messages);
  for (const c of snap.chats ?? []) take(c.id, c.messages);
  if (!read.size) return 0;
  const channelOf = new Map(d.channels.filter((c) => c.graph?.id && read.has(c.graph.id)).map((c) => [c.id, read.get(c.graph!.id)!]));
  const before = d.chat.length;
  d.chat = d.chat.filter((m) => {
    const r = channelOf.get(m.channelId);
    if (!r || !m.graph?.id || pending.has(m.id) || r.ids.has(m.graph.id)) return true;
    return m.at < r.oldest;
  });
  return before - d.chat.length;
}
