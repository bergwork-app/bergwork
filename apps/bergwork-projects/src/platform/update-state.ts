// Stand der App-Updates (Desktop) für Dialog und Testschnittstelle; die Titelleiste liest nur den Spiegel im
// UI-Zustand (`appUpdate`, hält den Startpfad klein). Prüfen, Laden und Installieren: `platform/update.ts`,
// Rust: src-tauri/src/update.rs.

import { useSyncExternalStore } from "react";
import { currentLang } from "../i18n";
import { setAppUpdate } from "../store/ui";

export interface UpdateNotes {
  de: string;
  en: string;
}

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  date?: string;
  notes: UpdateNotes;
  /** Datenstände, die diese Version liest (fehlt bei Manifesten vor 0.1.18: die lasen 2 und 3) */
  stateVersions?: number[];
}

/** Datenstände der Versionen bis 0.1.17 (Manifest ohne `stateVersions`) */
const LEGACY_STATE_VERSIONS = [2, 3];

/** Liest `info` den Datenstand `current`? (Rückweg nur dann, sonst begänne die ältere Version leer) */
export function readsState(info: UpdateInfo, current: number | undefined): boolean {
  return current !== undefined && (info.stateVersions ?? LEGACY_STATE_VERSIONS).includes(current);
}

/** Nach dem Neustart: von welcher Version, mit welchen Hinweisen */
export interface UpdateNotice {
  from: string;
  to: string;
  notes: UpdateNotes;
}

export type UpdatePhase = "idle" | "checking" | "downloading" | "ready" | "installing" | "current" | "error";

export interface UpdateState {
  /** Stand der Installation gelesen (`update_status`); vorher sagt `supported` nichts */
  loaded?: boolean;
  /** Diese Installation aktualisiert sich selbst (Windows-Installer, AppImage, Release-Build) */
  supported: boolean;
  /** Warum nicht: `dev` (Entwicklung), `package` (.deb, Paketverwaltung), `platform`, `config` */
  reason?: string;
  channel: string;
  /** Kanal per Umgebungsvariable vorgegeben (nicht umstellbar) */
  channelFixed?: boolean;
  /** Nach dem Rückweg übersprungene Version */
  skip?: string;
  currentVersion: string;
  phase: UpdatePhase;
  info?: UpdateInfo;
  notice?: UpdateNotice;
  progress?: { downloaded: number; total?: number | null };
  error?: string;
}

let state: UpdateState = { supported: false, channel: "", currentVersion: "", phase: "idle" };
const listeners = new Set<() => void>();

export function getUpdateState(): UpdateState {
  return state;
}

export function setUpdateState(patch: Partial<UpdateState>) {
  state = { ...state, ...patch };
  setAppUpdate({ phase: state.phase, version: state.info?.version, current: state.currentVersion, channel: state.channel });
  for (const l of listeners) l();
}

export function useUpdateState(): UpdateState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

/** Versionshinweise in der Sprache der Oberfläche */
export function notesText(notes: UpdateNotes | undefined): string {
  if (!notes) return "";
  return (currentLang() === "en" ? notes.en : notes.de) || notes.de || notes.en;
}

/** Hinweise als Zeilen: `- …`/`* …` = Aufzählung, sonst Absatz (CHANGELOG.md, scripts/release.mjs) */
export function noteLines(text: string): { bullet: boolean; text: string }[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => (/^[-*] /.test(line) ? { bullet: true, text: line.slice(2).trim() } : { bullet: false, text: line }));
}
