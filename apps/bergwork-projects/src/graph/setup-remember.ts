// Gemerkte Firmen-Einrichtung (Rückmeldung 23.11.2026): Wer einer Einrichtung beigetreten ist, hat das in seinen
// persönlichen Einstellungen (`einstellungen.json`, Schlüssel `setup.joinedSetup`; 0.1.19 übernimmt `setup.*`-Schlüssel
// unverändert). Jedes Gerät der Person sucht zuerst dort (graph/pull.ts `locateSetup`) – ein neues Gerät bzw. eines, das
// noch die Bibliothek einer früheren eigenen Einrichtung synchronisiert, landet nie still in der alten; die alte zeigt
// höchstens der Hinweis „zweite Einrichtung“ (bzw. gar nicht, solange sie die eigene verlassene ist).
//
// Festgehalten wird nach dem Abgleich, was dieses Gerät gelesen hat – aber nie so, dass ein Gerät mit veraltetem Stand
// eine frühere eigene Einrichtung als gemerkte durchsetzt:
// - gleicher Ort: Kennung (Ursprung) und Name nachtragen
// - über die gemerkte gefunden, aber verlegt: dem neuen Ort folgen
// - Einrichtung einer anderen Person (beigetreten): festhalten
// - eigene an einem anderen Ort: nur über eine bewusste Wahl auf dem Gerät (`rememberChoice`: Firmenordner wählen,
//   Wiederherstellen), nie aus dem Abgleich

import type { JoinedSetup, State } from "../domain/types";
import type { GraphSnapshot } from "./pull";

export function joinedToRecord(s: State, snap: Pick<GraphSnapshot, "setupAnchor" | "joinedSetup" | "setupViaJoined" | "at" | "me">): JoinedSetup | null {
  const anchor = snap.setupAnchor;
  const origin = s.setup?.origin;
  if (!anchor?.includes("/") || !origin?.at || !s.graph?.docs?.setup) return null;
  const r = snap.joinedSetup;
  const myAddress = (snap.me.mail ?? snap.me.userPrincipalName ?? "").toLowerCase();
  const mine = origin.email?.toLowerCase() === myAddress || origin.id === s.me;
  const by = origin.name || origin.email || undefined;
  let next: JoinedSetup | null = null;
  if (r?.anchor === anchor) next = { ...r, originAt: origin.at, ...(by ? { by } : {}) };
  else if (snap.setupViaJoined || !mine) next = { anchor, originAt: origin.at, ...(by ? { by } : {}), at: snap.at };
  if (!next) return null;
  const stored = s.personalSetup?.[s.me]?.joinedSetup;
  return stored && JSON.stringify(stored) === JSON.stringify(next) ? null : next;
}
