// Offene Projekte im Explorer-Schnellzugriff (#192, Rückmeldung 25.11.2026: offene Projekte auf Wunsch einseitig als
// angeheftete Ordner in den Explorer übernehmen). Je Gerät eingeschaltet (Standard aus,
// „Dieser PC“ in den Einstellungen); nur Windows. Offen heißt wie in der Projektleiste unter „Meine“: aktiv, geplant,
// wartet. „Nichts offen“, von Hand erledigt und archiviert fallen heraus und werden gelöst. Nur Projekte mit Ordner auf
// diesem Gerät (synchronisiert bzw. lokal gewählt). Anheften/Lösen und das Merken der eigenen Anheftungen macht Rust
// (src-tauri/src/quickaccess.rs) – von Hand Angeheftetes bleibt unberührt.
//
// Reihenfolge wie in der Projektleiste unter „Meine“ (Rückmeldung 27.11.: angeheftete Ordner im Explorer so sortieren
// wie in der App). Der Explorer kennt keine andere Reihenfolge als die des Anheftens; umordnen heißt lösen
// und neu anheften (Rust verschiebt so wenige wie möglich). Darum wird eine reine Umstellung erst geschickt, wenn sie
// ORDER_QUIET_MS lang unverändert blieb – Aufgaben abhaken oder Status hin und her schalten heftet nicht jedes Mal um.

import type { State } from "../domain/types";
import { personalGroup } from "../domain/selectors";
import type { ID } from "../domain/types";
import { sidebarOrder } from "../shell/projectGroups";
import { getState, onStateChange } from "../store/store";
import { appLog } from "./applog";
import { platform } from "./index";
import { localRoots } from "./localfs";
import type { QuickAccessStatus } from "./types";

const OPEN = new Set(["active", "planned", "waiting"]);
/** Nach Änderungen warten (Abgleich, Tippen) bzw. spätestens so oft neu rechnen (Tageswechsel, Termine) */
const SETTLE_MS = 3000;
const EVERY_MS = 30 * 60_000;
/** Nur die Reihenfolge geändert: so lange muss sie stehen, bevor umgeheftet wird */
export const ORDER_QUIET_MS = 30_000;

/**
 * Lokale Ordner der offenen Projekte auf diesem Gerät, in der Reihenfolge `order` (ohne Doppelte). `order` = Leiste
 * unter „Meine“ (`sidebarOrder` aus shell/projectGroups.ts). Diese Datei lädt App.tsx nach (nicht der Dateiabgleich):
 * dann ist die Leiste schon geladen und nichts rückt in den Startpfad.
 */
export function openProjectFolders(s: State, deviceId: string, order: readonly ID[], now = new Date()): string[] {
  const local = localRoots(s, deviceId);
  const byId = new Map(s.projects.map((p) => [p.id, p]));
  const folder = new Map<string, string>();
  for (const r of s.fileRoots) {
    // nur der Projektordner selbst, nicht weitere verknüpfte Ordner (NAS, CAD)
    if (r.kind !== "project" || !r.projectId || r.linked || folder.has(r.projectId)) continue;
    const p = byId.get(r.projectId);
    if (!p || p.archived || p.manualDone?.on) continue;
    const path = local.get(r.id);
    if (path) folder.set(p.id, path);
  }
  if (!folder.size) return [];
  const out = new Set<string>();
  const seen = new Set<string>();
  const add = (id: string) => {
    const path = folder.get(id);
    seen.add(id);
    if (path && OPEN.has(personalGroup(s, id, now))) out.add(path);
  };
  for (const id of order) add(id);
  // in der Leiste nicht gezeichnet (Ablage unbekannt): trotzdem offen, hinten
  for (const id of folder.keys()) if (!seen.has(id)) add(id);
  return [...out];
}

let status: QuickAccessStatus | null = null;
/** zuletzt geschickt (Reihenfolge zählt) bzw. dieselben Ordner sortiert */
let sent: string | null = null;
let sentSet: string | null = null;
/** reine Umstellung, die noch ruhen muss: Reihenfolge und seit wann sie so steht */
let moved: { key: string; since: number } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let started = false;
const listeners = new Set<() => void>();

function setStatus(next: QuickAccessStatus) {
  status = next;
  for (const l of [...listeners]) l();
}

/** Stand dieses Geräts (null = noch nicht gelesen bzw. nicht unter Windows) */
export const quickAccessStatus = (): QuickAccessStatus | null => status;

export function onQuickAccess(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Wann frühestens wieder nachsehen, weil eine Umstellung ruht (ms), sonst null */
const restingFor = (now: number): number | null => (moved ? Math.max(0, moved.since + ORDER_QUIET_MS - now) : null);

async function sync(enabled?: boolean, now = Date.now()): Promise<QuickAccessStatus | null> {
  const api = platform.quickAccess;
  if (!api) return null;
  // ausgeschaltet und nichts mehr angeheftet: nichts zu tun
  if (enabled === undefined && status && !status.enabled && !status.pinned) return status;
  const s = getState();
  const paths = openProjectFolders(s, platform.info.deviceId, sidebarOrder(s, "personal"));
  const key = paths.join("\n");
  const setKey = [...paths].sort().join("\n");
  if (enabled === undefined) {
    if (key === sent) {
      moved = null;
      return status;
    }
    // dieselben Ordner, nur anders geordnet: erst umheften, wenn die Reihenfolge eine Weile steht
    if (setKey === sentSet && !status?.incomplete) {
      if (moved?.key !== key) moved = { key, since: now };
      if (now - moved.since < ORDER_QUIET_MS) return status;
    }
  }
  sent = key;
  sentSet = setKey;
  moved = null;
  try {
    const next = await api.sync(enabled, paths);
    // nicht alles geschafft (Höchstzahl je Abgleich, Explorer hing): beim nächsten Mal weiter
    if (next.incomplete) sent = null;
    setStatus(next);
    return next;
  } catch (error) {
    sent = null;
    sentSet = null;
    // i18n-ignore (Protokoll)
    appLog("warn", "schnellzugriff", `sync failed: ${String(error).slice(0, 200)}`);
    throw error;
  }
}

/** Stand lesen bzw. angleichen, wenn sich die offenen Projekte geändert haben (Einstellungen öffnen) */
export const refreshQuickAccess = (): Promise<QuickAccessStatus | null> => sync();

/** Einstellung „Offene Projekte im Schnellzugriff“ dieses Geräts setzen und gleich angleichen */
export function setQuickAccess(on: boolean): Promise<QuickAccessStatus | null> {
  return sync(on);
}

/** Von App.tsx nach dem ersten Bild gestartet, nur im Hauptfenster */
export function startQuickAccess(): void {
  if (started || !platform.quickAccess) return;
  started = true;
  // höchstens ein Abgleich je Ruhepause: Änderungen in schneller Folge (Abgleich, Tippen) verschieben ihn nicht endlos
  let soon = false;
  const later = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      soon = false;
      void sync()
        .catch(() => undefined)
        .finally(() => {
          if (soon) return;
          // ruhende Umstellung: genau dann wieder nachsehen, wenn sie lange genug stand
          const rest = restingFor(Date.now());
          later(rest === null ? EVERY_MS : rest + 50);
        });
    }, ms);
  };
  soon = true;
  later(SETTLE_MS);
  onStateChange(() => {
    if (soon) return;
    soon = true;
    later(SETTLE_MS);
  });
}

/** Nur für Tests */
export function resetQuickAccess() {
  status = null;
  sent = null;
  sentSet = null;
  moved = null;
  started = false;
  clearTimeout(timer);
}

/** Nur für Tests: Abgleich zu einem bestimmten Zeitpunkt */
export const syncAtForTest = (now: number) => sync(undefined, now);
