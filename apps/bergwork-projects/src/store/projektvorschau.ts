// Nur für die Anzeige während des ersten Lesens. Weder Projekte im Store noch Aufträge.
import { useSyncExternalStore } from "react";
import type { Project, State } from "../domain/types";
import { accountKey, type AccountId } from "../graph/konto";

export type VorschauZeile = Pick<Project, "id" | "number" | "name" | "icon" | "iconColor" | "emoji"> & {
  driveId: string;
  folderId: string;
  gruppe?: string;
  pin?: number;
};

type Stand = {
  konto: string;
  zeilen: readonly VorschauZeile[];
  done: number;
  total: number;
  wahl?: { zeile: VorschauZeile; oeffnen: (id: string) => void };
};

let stand: Stand | undefined;
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function setze(neu?: Stand) {
  stand = neu;
  for (const fn of listeners) fn();
}

export const getVorschau = () => stand;
export function useVorschau(s: State) {
  const v = useSyncExternalStore(subscribe, getVorschau, () => undefined);
  return v && !s.projects.length && s.graph?.account && accountKey(s.graph.account) === v.konto ? v : undefined;
}

export function vormerken(zeile: VorschauZeile, oeffnen: (id: string) => void) {
  if (stand?.zeilen.includes(zeile)) setze({ ...stand, wahl: { zeile, oeffnen } });
}

// Pro Durchgang eine eigene Gültigkeit. Späte Antworten dürfen auch nach erneutem Anmelden
// mit demselben Konto weder die neue Liste ergänzen noch ihre Auswahl öffnen oder löschen.
let aktuell: symbol | undefined;
export function beginneVorschau(account: AccountId) {
  const lauf = aktuell = Symbol();
  const konto = accountKey(account);
  if (stand) setze();
  function verwerfen() {
    if (aktuell !== lauf) return;
    aktuell = undefined;
    if (stand) setze();
  }
  return {
    verwerfen,
    zeige(zeile: VorschauZeile | undefined, done: number, total: number) {
      if (aktuell !== lauf) return;
      const bisher = stand?.zeilen ?? [];
      if (!zeile && !bisher.length) return;
      const zeilen = zeile && !bisher.some((p) => p.id === zeile.id) ? [...bisher, zeile] : bisher;
      setze({ ...stand, konto, zeilen, done, total });
    },
    uebernehmen(s: State) {
      if (aktuell !== lauf) return;
      const wahl = stand?.wahl;
      verwerfen();
      if (!wahl || !s.graph?.account || accountKey(s.graph.account) !== konto) return;
      const z = wahl.zeile;
      const p = s.projects.find((p) => p.id === z.id);
      if (p && !p.archived && p.graph?.extra?.driveId === z.driveId && p.graph.extra.folderId === z.folderId) wahl.oeffnen(p.id);
    },
  };
}
