// Laufwerke dieses Rechners, live (Einstecken/Abziehen): Liste für „Dieser PC“ und Abgleich der Laufwerks-Wurzeln im
// Zustand (domain/drives.ts) – nur über `applyExternal`, also nie als Plattenoperation geplant.

import { useSyncExternalStore } from "react";
import type { Drive } from "./types";
import { platform } from "./index";
import { applyExternal, getState, onStateChange } from "../store/store";
import { ortEntscheiden, ortPruefen, substEntscheiden, substVerdacht, syncDrives } from "../domain/drives";
import { appLog } from "./applog";

/** null = noch nicht abgefragt (dann gilt kein Laufwerk als „nicht eingesteckt“) */
let list: Drive[] | null = null;
let started: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: Drive[]) {
  list = next;
  for (const l of [...listeners]) l();
  sync();
  void substPruefen();
}

let pruefend = false;
/**
 * #406: vor dem Verbinden auf der Platte nachsehen (bewegt nichts, domain/drives.ts):
 * - Bestand: angeheftete Ordner, die vor dem Fix über ein `subst`-Laufwerk verwechselt worden sein können (`substVerdacht`)
 * - angeheftete Ordner auf einem fest eingebauten Laufwerk mit neuem Buchstaben (`ortPruefen`) – etwa beim ersten Start
 *   nach dem Update, wenn das Anmeldeskript das subst-Laufwerk noch nicht angelegt hat
 */
async function substPruefen() {
  const api = platform.drives;
  if (pruefend || !api?.ordnerDa || !list) return;
  const dev = platform.info.deviceId;
  const verdacht = substVerdacht(getState(), list, dev, platform.info.sep).slice(0, 24);
  const orte = ortPruefen(getState(), dev).slice(0, 16);
  if (!verdacht.length && !orte.length) return;
  pruefend = true;
  try {
    const da = await api.ordnerDa([...verdacht.flatMap((v) => [v.platte ?? "", v.subst ?? ""]), ...orte.map((o) => o.pfad)]).catch(() => null);
    if (!da) return;
    const befunde = verdacht.map((v, i) => ({ ...v, platteDa: !!v.platte && !!da[2 * i], substDa: !!v.subst && !!da[2 * i + 1] }));
    const gesehen = orte.map((o, i) => ({ ...o, da: !!da[2 * verdacht.length + i] }));
    let zugeordnet = 0;
    let verbunden = 0;
    applyExternal((d) => {
      zugeordnet = substEntscheiden(d, befunde, dev);
      verbunden = ortEntscheiden(d, dev, gesehen);
      return syncDrives(d, list!, dev, platform.info.sep, { mirror: !!platform.files }) || zugeordnet > 0 || verbunden > 0;
    });
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "laufwerke", `Orte nachgesehen (#406): subst-Bestand ${befunde.length} (${zugeordnet} zugeordnet), neuer Buchstabe ${gesehen.length} (${verbunden} verbunden); übrige bleiben nicht verbunden`);
  } finally {
    pruefend = false;
  }
}

const sync = () => list && applyExternal((d) => syncDrives(d, list!, platform.info.deviceId, platform.info.sep, { mirror: !!platform.files }));

/** Einmal: Liste holen und auf Änderungen hören (Desktop: Ereignis `drives-changed`) */
export function startDrives(): Promise<void> {
  const api = platform.drives;
  if (!api) return Promise.resolve();
  started ??= (async () => {
    // neuer Zustand (lokal gestartet, angemeldet, anderes Konto, Beispieldaten): Laufwerke wieder eintragen
    onStateChange((prev, next, source) => {
      if (source === "reset" || next.me !== prev.me) queueMicrotask(sync);
    });
    await api.onChange(set);
    // still: Laufwerksliste: leer bis zur nächsten Änderung (Stick einstecken/abziehen)
    set(await api.list().catch(() => []));
  })();
  return started;
}

/** Neu einlesen (freier Platz nach dem Kopieren) */
export function refreshDrives(): Promise<void> {
  const api = platform.drives;
  return api ? api.list().then(set, () => undefined) : Promise.resolve();
}

export const getDrives = () => list;

function subscribe(l: () => void) {
  listeners.add(l);
  void startDrives();
  return () => listeners.delete(l);
}

export function useDrives(): Drive[] | null {
  return useSyncExternalStore(subscribe, getDrives, getDrives);
}

export async function ejectDrive(path: string): Promise<void> {
  await platform.drives?.eject?.(path);
  await refreshDrives();
}
