// Symbol und Standardprogramm je Dateiendung (Windows, src-tauri/src/openwith.rs), je Endung zwischengespeichert.
// Eigene, leichte Datei: `FileIcon` liegt im Startpfad und soll den Dateiabgleich (filesync) nicht mitziehen
// (scripts/bundle-budget.mjs). „Öffnen mit“, Drucken & Co. stehen in openWith.tsx.

import { useSyncExternalStore } from "react";
import type { FilesApi, FileTypeInfo } from "../../platform/types";
import { platform } from "../../platform";
import { refreshOpenMenus } from "../../ui/menu";

/** Endung klein, ohne Punkt; leer = keine */
export function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 && i < name.length - 1 ? name.slice(i + 1).toLowerCase() : "";
}

export const api = (): FilesApi | undefined => platform.files;

// ---------------------------------------------------------------- Zwischenspeicher

/** Endung → Infos; `null` = wird geladen oder Windows kennt nichts */
const types = new Map<string, FileTypeInfo | null>();
const listeners = new Set<() => void>();
let version = 0;
let queued = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;

/** Abonnenten und offene Menüs neu zeichnen */
export function changed() {
  version += 1;
  for (const l of [...listeners]) l();
  refreshOpenMenus();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Auf der Platte gemerkt (platform/diskcache.ts) – so lange gilt ein Symbol ohne neue Windows-Abfrage */
const DISK_DAYS = 7;
/** Nach „Immer diese App verwenden“: in dieser Sitzung nur frisch von Windows */
let skipDisk = false;

/** Gesammelt abfragen: eine sichtbare Liste fragt einmal für alle Endungen statt je Zeile */
function flush() {
  flushTimer = undefined;
  const exts = [...queued];
  queued = new Set();
  const call = api()?.typeInfo;
  if (!exts.length || !call) return;
  void (async () => {
    // Platte zuerst (nachgeladen, damit der Startpfad leicht bleibt); nur Fehlendes/Altes fragt Windows
    const disk = skipDisk || typeof indexedDB === "undefined" ? undefined : await import("../../platform/diskcache").catch(() => undefined);
    const missing: string[] = [];
    for (const ext of exts) {
      // still: Zwischenspeicher der Dateitypen; ohne ihn fragt die App Windows direkt
      const hit = disk && (await disk.cacheGet<string>("filetype", ext).catch(() => undefined));
      const entry = hit ? (JSON.parse(hit) as { info: FileTypeInfo; at: number }) : undefined;
      if (entry && Date.now() - entry.at < DISK_DAYS * 86_400_000) types.set(ext, entry.info);
      else missing.push(ext);
    }
    if (missing.length < exts.length) changed();
    if (!missing.length) return;
    try {
      const list = await call(missing);
      // still: Zwischenspeicher der Dateitypen; ohne ihn fragt die App Windows direkt
      const store = typeof indexedDB === "undefined" ? undefined : await import("../../platform/diskcache").catch(() => undefined);
      for (const info of list) {
        types.set(info.ext, info);
        void store?.cachePut("filetype", info.ext, JSON.stringify({ info, at: Date.now() }));
      }
    } catch {
      /* Unbekanntes bleibt `null` (kein zweiter Versuch je Endung in dieser Sitzung) */
    }
    changed();
  })();
}

/** Infos zur Endung des Namens; lädt im Hintergrund nach (undefined = unbekannt/lädt/nicht Windows) */
export function typeInfoOf(name: string): FileTypeInfo | undefined {
  if (!api()?.typeInfo) return undefined;
  const ext = extOf(name);
  if (!ext) return undefined;
  const known = types.get(ext);
  if (known !== undefined) return known ?? undefined;
  types.set(ext, null);
  queued.add(ext);
  flushTimer ??= setTimeout(flush, 0);
  return undefined;
}

/** Wie `typeInfoOf`, zeichnet neu, sobald die Infos da sind; `name` null = nichts abfragen */
export function useTypeInfo(name: string | null): FileTypeInfo | undefined {
  useSyncExternalStore(subscribe, () => version, () => version);
  return name ? typeInfoOf(name) : undefined;
}

/** Zwischenspeicher der Typen leeren (nach „Immer diese App verwenden“) */
export function clearTypes() {
  types.clear();
  skipDisk = true;
}

/** Nur für Tests */
export function resetTypes() {
  types.clear();
  skipDisk = false;
  queued = new Set();
  clearTimeout(flushTimer);
  flushTimer = undefined;
  version = 0;
}

/**
 * Symbol für die Dateiliste: das Programm, mit dem die Datei geöffnet wird (Rückmeldung 20.11.), sonst das Dateityp-Symbol;
 * ohne zugeordnetes Programm keines (dann das eigene Symbol je Dateiart, Windows hätte nur ein leeres Blatt).
 */
export function listIconOf(info: Pick<FileTypeInfo, "appName" | "appIcon" | "typeIcon"> | undefined): string | undefined {
  return info?.appName ? (info.appIcon ?? info.typeIcon) : undefined;
}
