// Abbild des geführten Stands im Projektfenster – reine Rechnung (ohne Fenster und Ereignisse, testbar).
//
// Das Projektfenster zeigt eigene Änderungen sofort (wie ohne zweites Fenster) und schickt sie ans Hauptfenster.
// Bis das Hauptfenster sie bestätigt (`acks`), liegen sie „obenauf“: Kommt dazwischen ein Schub des Hauptfensters
// (Abgleich, anderes Fenster), wird er auf den zuletzt bestätigten Stand angewendet und die noch offenen eigenen
// Änderungen darüber neu angewendet (wie Rückgängig: Patches treffen Listeneinträge per ID). Ohne offene eigene
// Änderungen ist das Abbild genau der Stand des Hauptfensters – Unterschiede können sich nicht dauerhaft einschleichen.

import type { State } from "../domain/types";
import { applyPatches, produce, type Patch } from "./patches";

export interface PendingChange {
  id: number;
  patches: Patch[];
}

export interface Mirror {
  /** zuletzt vom Hauptfenster bestätigter Stand */
  confirmed: State;
  /** eigene, noch nicht bestätigte Änderungen (älteste zuerst) */
  pending: PendingChange[];
  /** Nummer des zuletzt übernommenen Schubs */
  rev: number;
}

export const mirrorOf = (state: State, rev: number): Mirror => ({ confirmed: state, pending: [], rev });

const apply = (s: State, patches: Patch[]): State => (patches.length ? produce(s, (d) => applyPatches(d, patches)).next : s);

/** Eigene Änderung vormerken (gezeigt ist sie schon) */
export function addPending(m: Mirror, change: PendingChange): void {
  m.pending.push(change);
}

/**
 * Schub des Hauptfensters übernehmen. Liefert den neu zu zeigenden Stand – oder `gap`, wenn ein Schub fehlt (dann
 * lädt das Fenster neu), bzw. null, wenn der Schub schon übernommen war.
 */
export function applyBatch(m: Mirror, batch: { rev: number; patches: Patch[]; ack: number }): State | "gap" | null {
  if (batch.rev <= m.rev) return null;
  if (batch.rev !== m.rev + 1) return "gap";
  m.rev = batch.rev;
  m.confirmed = apply(m.confirmed, batch.patches);
  m.pending = m.pending.filter((c) => c.id > batch.ack);
  let shown = m.confirmed;
  for (const c of m.pending) shown = apply(shown, c.patches);
  return shown;
}
