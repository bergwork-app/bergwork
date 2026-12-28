// Frühere Sync-Orte dieses Geräts (#346, Prüfung „Doppelte und verwaiste Ordner“): Sync-Einträge des OneDrive-Clients,
// die er nicht mehr führt (umgestellt, Synchronisierung beendet, Verknüpfung statt Sync – Rückmeldung 17.12.2026). Was berg:work
// dort früher schrieb, bleibt nur auf diesem PC. Nur auf diesem Gerät (Browser-Speicher des Fensters), nie in einer
// geteilten Datei; Pfade verlassen das Gerät nicht und stehen nie im Protokoll.

import type { SyncRoot } from "./types";
import { normScopeUrl } from "../domain/sync-scope";

/** Ein Sync-Eintrag, wie ihn der Abgleich nach der Zuordnung kennt (Adresse, lokaler Ordner, abgebildeter Ordner) */
export interface SyncOrt {
  url: string;
  localPath: string;
  scope?: string | null;
  /** seit wann nicht mehr eingetragen (ms); fehlt = aktuell */
  bis?: number;
}

interface Stand {
  zuletzt: SyncOrt[];
  frueher: SyncOrt[];
}

/** So viele frühere Orte (die jüngsten) */
export const FRUEHER_MAX = 20;
const SPEICHER = "bergwork.fruehere-orte.v1";

let stand: Stand | null = null;

const schluessel = (o: Pick<SyncOrt, "url" | "localPath">) => `${normScopeUrl(o.url)}|${o.localPath.replace(/[\\/]+$/, "").toLowerCase()}`;

function laden(): Stand {
  if (stand) return stand;
  let next: Stand = { zuletzt: [], frueher: [] };
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(SPEICHER) : null;
    if (raw) {
      const p = JSON.parse(raw) as Partial<Stand>;
      const ok = (x: unknown): x is SyncOrt => !!x && typeof (x as SyncOrt).url === "string" && typeof (x as SyncOrt).localPath === "string";
      next = { zuletzt: Array.isArray(p.zuletzt) ? p.zuletzt.filter(ok) : [], frueher: Array.isArray(p.frueher) ? p.frueher.filter(ok).slice(-FRUEHER_MAX) : [] };
    }
  } catch {
    /* Speicher nicht lesbar: leer beginnen */
  }
  stand = next;
  return next;
}

function speichern() {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(SPEICHER, JSON.stringify(stand));
  } catch {
    /* voll bzw. gesperrt: gilt bis zum Neustart */
  }
}

/**
 * Aktuelle Sync-Einträge merken (beim Start und bei jeder Änderung, platform/filesync.ts): was zuletzt eingetragen war und
 * jetzt fehlt, wird ein früherer Ort; kommt er wieder, ist er kein früherer mehr. Liefert die Zahl neu früherer Orte.
 */
export function merkeSyncOrte(aktuell: readonly SyncRoot[], now = Date.now()): number {
  const s = laden();
  const jetzt = aktuell.filter((r) => r.url && r.path).map((r) => ({ url: r.url!, localPath: r.path, ...(r.scope !== undefined ? { scope: r.scope } : {}) }));
  const da = new Set(jetzt.map(schluessel));
  const weg = s.zuletzt.filter((o) => !da.has(schluessel(o)));
  const vorher = s.frueher.filter((o) => !da.has(schluessel(o)) && !weg.some((w) => schluessel(w) === schluessel(o)));
  const geaendert = weg.length > 0 || vorher.length !== s.frueher.length || JSON.stringify(jetzt) !== JSON.stringify(s.zuletzt);
  s.frueher = [...vorher, ...weg.map((o) => ({ ...o, bis: now }))].slice(-FRUEHER_MAX);
  s.zuletzt = jetzt;
  if (geaendert) speichern();
  return weg.length;
}

/** Frühere Sync-Orte, jüngste zuerst */
export const fruehereOrte = (): SyncOrt[] => laden().frueher.slice().reverse();

/** Für Tests */
export function resetFruehereOrte(): void {
  stand = { zuletzt: [], frueher: [] };
  speichern();
}
