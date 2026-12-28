// Was in termine.json/mails.json als Zuordnung fürs Team zählt und welche Nachrichten gesperrt sind – an einer Stelle für
// Planer, Nachträge, Nachzug, Teilen und Ablage der Anhänge (FUND 92–94, #295). Klein und ohne Abhängigkeiten: liegt im
// Startpfad.
import type { EventLinkCache, EventLinkEntry, ID, ISO } from "./types";

/**
 * Sperre; `origin`: Projekt, aus dem eine übernommene Sperre stammt (#295) – fehlt bei der eigenen und bei alten Kopien;
 * `originModified`: Stand (Server-Zeit) der Herkunftsdatei mit dieser Sperre, wie das übernehmende Gerät sie gelesen hat
 */
export type Lock = { by: ID; at: ISO; origin?: ID; originModified?: ISO };

const memo = new WeakMap<object, ReadonlyMap<string, Lock>>();
const EMPTY: ReadonlyMap<string, Lock> = new Map();

/** Herkunft einer Sperre: bei einer Kopie `origin`, sonst das Projekt, in dem sie steht (auch Kopien von 0.1.65/0.1.66) */
export const lockOrigin = (lock: Lock, projectId: ID): ID => lock.origin ?? projectId;

/**
 * Übernommene Sperre verfallen: ihre Herkunft ist hier gelesen, und zwar eine Fassung, die nachweislich neuer ist als die
 * mit der Sperre (`readModified` > `originModified`, beides Server-Zeit derselben Datei), und hat für diese Nachricht
 * keine Sperre mehr (#295, FUND 109). Ein alter Stand der Herkunft (Lesen gescheitert, vor der Sperre gelesen), eine
 * nicht lesbare Herkunft oder eine Kopie ohne Stand: bleibt (sichere Richtung).
 */
export const lapsed = (links: Record<ID, EventLinkCache>, key: string, lock: Lock, projectId: ID): boolean => {
  const origin = lockOrigin(lock, projectId);
  if (origin === projectId) return false;
  const src = links[origin];
  if (!src?.known || src.private?.[key] || !src.readModified || !lock.originModified) return false;
  return Date.parse(src.readModified) > Date.parse(lock.originModified);
};

/**
 * Alle „nur für mich“-Sperren, die dieses Gerät kennt, aus allen gelesenen mails.json: die Sperre gilt je Nachricht
 * (Message-ID), nicht je Projekt – gesperrt in P1 heißt auch in P2 und überall sonst nicht teilen, keine Zuordnung.
 * Jede mit ihrer Herkunft (`origin`); verfallene Kopien zählen nicht.
 */
export function knownLocks(links: Record<ID, EventLinkCache> | undefined): ReadonlyMap<string, Lock> {
  if (!links) return EMPTY;
  const hit = memo.get(links);
  if (hit) return hit;
  const out = new Map<string, Lock>();
  for (const [projectId, cache] of Object.entries(links))
    for (const [k, v] of Object.entries(cache.private ?? {})) {
      if (lapsed(links, k, v, projectId)) continue;
      // Stand der Herkunft mit dieser Sperre: bei der eigenen die gelesene Fassung hier, bei einer Kopie ihr Vermerk
      const originModified = v.origin ? v.originModified : cache.readModified;
      if (!out.has(k) || v.at < out.get(k)!.at) out.set(k, { by: v.by, at: v.at, origin: lockOrigin(v, projectId), ...(originModified ? { originModified } : {}) });
    }
  memo.set(links, out);
  return out;
}

/**
 * Zuordnungs-Anspruch: Eintrag da, nicht gelöst und die Nachricht nirgends „nur für mich“ gesperrt (`knownLocks`).
 * Ausnahme (FUND 95): hat ein Mitglied sein eigenes persönliches Exemplar ausdrücklich in der App zugeordnet
 * (`entry.personal`), ist das ein Anspruch für persönliche Exemplare anderer Geräte (`personalCopy`) – nie für eines aus
 * dem Firmenpostfach.
 */
export const isClaim = (locks: ReadonlyMap<string, Lock>, key: string, entry: EventLinkEntry | undefined, personalCopy = false): entry is EventLinkEntry =>
  !!entry && !entry.removed && (!locks.has(key) || (!!entry.personal && personalCopy));
