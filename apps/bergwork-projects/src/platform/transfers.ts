// Übertragungen (Rückmeldung 20.11.: beim Herunterladen ist nirgends zu sehen, wie weit die Datei ist):
// Herunterladen, OneDrive lädt eine Datei „nur online“, Mail-Anhänge aus Microsoft 365, große Anhänge hochladen.
// Eine gemeinsame Liste für das Symbol oben (shell/Transfers.tsx, wie Browser-Downloads) und den Fortschritt an der
// Datei (features/files/FileList.tsx). Klein und ohne Abhängigkeiten: Graph-Schicht und Oberfläche melden hierher.

import { useSyncExternalStore } from "react";

export type TransferKind =
  /** Herunterladen aus der App (eine Datei oder ZIP) */
  | "download"
  /** OneDrive lädt eine Datei „nur online“ auf dieses Gerät */
  | "cloud"
  /** Mail-Anhang aus Microsoft 365 */
  | "attachment"
  /** Hochladen (große Mail-Anhänge) */
  | "upload"
  /** Kopieren bzw. Verschieben in eine andere Ablage bzw. auf ein anderes Laufwerk (Dateiabgleich, platform/filesync) */
  | "copy"
  | "move";

export interface Transfer {
  id: string;
  name: string;
  kind: TransferKind;
  state: "running" | "done" | "error" | "canceled";
  /** Bytes übertragen / gesamt; ohne `total` ist der Fortschritt unbekannt (Balken läuft unbestimmt) */
  loaded: number;
  total?: number;
  /** `loaded`/`total` zählen Elemente statt Bytes (Größen unbekannt, z. B. Ordner nie geöffnet) */
  unit?: "items";
  /** Fertige Datei auf diesem Gerät (Download-Ordner) → „Öffnen“, „Im Ordner zeigen“ */
  path?: string;
  /** Datei in der Ablage, an der der Fortschritt erscheint */
  nodeId?: string;
  /** Elemente in der Ablage, an deren Zeilen der Fortschritt erscheint (Kopieren, Verschieben, Hineinziehen, #296) */
  nodes?: string[];
  /** Anteil je Element (0…1); ein fertiges Element zeigt keinen Balken mehr, ein fehlendes den Gesamtanteil */
  parts?: Record<string, number>;
  /** Grund bei Fehler */
  error?: string;
  /** Nur im Symbol mitzählen, die Liste nicht aufklappen: Laden für eine Vorschau ist kein Download (Abnahme 0.1.15) */
  quiet?: boolean;
  /** Hinausziehen in ein anderes Programm (Explorer): kein Download-Hinweis unten, nur das Zeichen am Knopf (#298) */
  outbound?: true;
  /** Läuft und lässt sich abbrechen („Abbrechen“ in der Liste) */
  cancelable?: boolean;
  /** Läuft im Hauptfenster, hier nur gespiegelt (eigene Fenster, store/fenster-folger.ts) */
  mirrored?: true;
  startedAt: number;
  endedAt?: number;
}

export interface TransferHandle {
  readonly id: string;
  progress(loaded: number, total?: number): void;
  /** Anteil eines Elements (`nodes`) für den Balken an seiner Zeile */
  part(nodeId: string, fraction: number): void;
  done(extra?: { path?: string; name?: string }): void;
  fail(error: unknown): void;
  /** Wurde „Abbrechen“ gewählt? (die Arbeit prüft das zwischen ihren Schritten) */
  readonly canceled: boolean;
}

/** Fehler, mit dem eine abgebrochene Übertragung endet (keine Fehlermeldung, nichts wurde fertig abgelegt) */
export class TransferCanceled extends Error {
  constructor() {
    super("canceled");
    this.name = "TransferCanceled";
  }
}
export const isCanceled = (error: unknown) => error instanceof TransferCanceled;

/** Ab hier klappt die Liste bei Kopieren/Verschieben/Hineinziehen auf; darunter zählt nur das Symbol mit (wie kurze
 * Explorer-Kopien ohne Dialog) */
export const LOUD_BYTES = 20 * 1024 * 1024;
export const LOUD_ITEMS = 20;

/** Abbruchwünsche der laufenden Übertragungen */
const cancelers = new Map<string, () => void>();

/** Höchstens so viele Einträge behalten (laufende immer) */
const KEEP = 30;
/** Fortschritt höchstens so oft melden (ms) */
const EMIT_MS = 120;

let list: Transfer[] = [];
const listeners = new Set<() => void>();
const startListeners = new Set<(t: Transfer) => void>();
let emitTimer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;

function emitNow() {
  clearTimeout(emitTimer);
  emitTimer = undefined;
  list = [...list];
  for (const l of [...listeners]) l();
}
function emitSoon() {
  emitTimer ??= setTimeout(emitNow, EMIT_MS);
}

function patch(id: string, change: Partial<Transfer>, now = false) {
  const i = list.findIndex((t) => t.id === id);
  if (i < 0) return;
  list[i] = { ...list[i]!, ...change };
  if (now) emitNow();
  else emitSoon();
}

function trim() {
  const done = list.filter((t) => t.state !== "running");
  if (done.length <= KEEP) return;
  const drop = new Set(done.slice(KEEP).map((t) => t.id));
  list = list.filter((t) => !drop.has(t.id));
}

/** Text eines Fehlers für die Liste (ohne Stapel) */
export function reason(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : JSON.stringify(error);
  return (text ?? "").replace(/^Error:\s*/, "").slice(0, 300) || "?";
}

/** Neue Übertragung (neueste oben) */
export function startTransfer(init: { name: string; kind: TransferKind; total?: number; unit?: "items"; nodeId?: string; nodes?: string[]; quiet?: boolean; outbound?: boolean; cancel?: () => void }): TransferHandle {
  seq += 1;
  const t: Transfer = { id: `tr${Date.now().toString(36)}${seq}`, name: init.name, kind: init.kind, state: "running", loaded: 0, total: init.total && init.total > 0 ? init.total : undefined, nodeId: init.nodeId, ...(init.nodes?.length ? { nodes: [...init.nodes] } : {}), ...(init.unit ? { unit: init.unit } : {}), ...(init.quiet ? { quiet: true } : {}), ...(init.outbound ? { outbound: true as const } : {}), ...(init.cancel ? { cancelable: true } : {}), startedAt: Date.now() };
  list = [t, ...list];
  trim();
  emitNow();
  for (const l of [...startListeners]) l(t);
  let finished = false;
  let canceled = false;
  if (init.cancel) {
    const stop = init.cancel;
    cancelers.set(t.id, () => {
      if (finished) return;
      canceled = true;
      finished = true;
      cancelers.delete(t.id);
      patch(t.id, { state: "canceled", endedAt: Date.now(), cancelable: false });
      trim();
      emitNow();
      stop();
    });
  }
  return {
    id: t.id,
    get canceled() {
      return canceled;
    },
    progress(loaded, total) {
      if (finished) return;
      patch(t.id, { loaded: Math.max(0, loaded), ...(total && total > 0 ? { total } : {}) });
    },
    part(nodeId, f) {
      if (finished) return;
      const cur = list.find((x) => x.id === t.id);
      if (!cur) return;
      patch(t.id, { parts: { ...cur.parts, [nodeId]: Math.min(1, Math.max(0, f)) }, ...(cur.nodes?.includes(nodeId) ? {} : { nodes: [...(cur.nodes ?? []), nodeId] }) });
    },
    done(extra) {
      if (finished) return;
      finished = true;
      cancelers.delete(t.id);
      const cur = list.find((x) => x.id === t.id);
      patch(t.id, { state: "done", endedAt: Date.now(), loaded: cur?.total ?? cur?.loaded ?? 0, ...(extra?.path ? { path: extra.path } : {}), ...(extra?.name ? { name: extra.name } : {}) });
      trim();
      emitNow();
    },
    fail(error) {
      if (finished) return;
      finished = true;
      cancelers.delete(t.id);
      patch(t.id, { state: "error", endedAt: Date.now(), error: reason(error) });
      trim();
      emitNow();
    },
  };
}

/** Läuft `run` und meldet Ende/Fehler an die Übertragung (Fehler werden weitergeworfen) */
export async function tracked<T>(handle: TransferHandle, run: () => Promise<T>, extra?: (value: T) => { path?: string; name?: string } | undefined): Promise<T> {
  try {
    const value = await run();
    handle.done(extra?.(value));
    return value;
  } catch (error) {
    handle.fail(error);
    throw error;
  }
}

export const getTransfers = () => list;

/** „Abbrechen“ einer laufenden Übertragung */
export function cancelTransfer(id: string) {
  cancelers.get(id)?.();
}

export function removeTransfer(id: string) {
  if (list.some((t) => t.id === id && t.mirrored)) hidden.add(id);
  list = list.filter((t) => t.id !== id || t.state === "running");
  emitNow();
}

// ---------------------------------------------------------------- Zwischen Fenstern
// Kopieren und Verschieben auf der Platte führt allein das Hauptfenster aus (Dateiabgleich). Damit man den Fortschritt
// auch im Fenster sieht, in das man gezogen hat, schickt das Hauptfenster diese Einträge an die eigenen Fenster
// (store/fenster-leiter.ts), die sie hier gespiegelt zeigen.

/** Im Fenster entfernte gespiegelte Einträge (kommen nicht wieder) */
const hidden = new Set<string>();

/** Einträge, die das Hauptfenster an die anderen Fenster weitergibt */
export const sharedTransfers = (): Transfer[] => list.filter((t) => !t.mirrored && (t.kind === "copy" || t.kind === "move"));

/** Gespiegelte Einträge aus dem Hauptfenster übernehmen (ersetzt die bisherigen) */
export function setMirrored(entries: Transfer[]): void {
  const known = new Set(list.map((t) => t.id));
  // eigene Kennung: die Nummern zählt jedes Fenster für sich
  const fresh = entries.map((t): Transfer => ({ ...t, id: `fenster:${t.id}`, mirrored: true })).filter((t) => !hidden.has(t.id));
  list = [...fresh, ...list.filter((t) => !t.mirrored)].sort((a, b) => b.startedAt - a.startedAt);
  emitNow();
  for (const t of fresh) if (!known.has(t.id)) for (const l of [...startListeners]) l(t);
}

/** Bei jeder Änderung der Liste (Weitergabe an andere Fenster) */
export const onTransfersChange = (listener: () => void): (() => void) => subscribe(listener);

/** Fertige und fehlgeschlagene aus der Liste nehmen */
export function clearFinished() {
  list = list.filter((t) => t.state === "running");
  emitNow();
}

/**
 * Öffnet ein Fehler dieser Übertragung die Liste von selbst? Nur bei echten Downloads, Uploads, Kopien (#298: sonst
 * öffnet die Liste nur auf Klick, wie Browser und Explorer). OneDrive „nur online“ und das Laden eines Anhangs für die
 * Vorschau laufen still im Symbol mit – sonst lag die Liste über dem Vorschau-Dialog (Abnahme 0.1.15).
 */
export function opensList(x: Pick<Transfer, "kind" | "quiet">): boolean {
  return !x.quiet && (x.kind === "download" || x.kind === "attachment" || x.kind === "upload" || x.kind === "copy" || x.kind === "move");
}

/**
 * Ausdrücklich angestoßener Download (Herunterladen, Anhang speichern, Chat-Anhang): meldet sich fertig unten mit
 * Dateiname, „Öffnen“, „Im Ordner zeigen“ – wie Edge/Chrome, ohne die Liste aufzuklappen (#298, Wache 03.12.: ein
 * schneller Download war sonst unsichtbar; Rückmeldung 20.11.: beim Herunterladen ist kein Fortschritt zu sehen)
 */
export function announcesDone(x: Pick<Transfer, "kind" | "quiet" | "outbound">): boolean {
  return !x.quiet && !x.outbound && (x.kind === "download" || x.kind === "attachment");
}

/** Wird eine Übertragung gestartet (z. B. Liste kurz aufklappen wie im Browser) */
export function onTransferStart(listener: (t: Transfer) => void): () => void {
  startListeners.add(listener);
  return () => startListeners.delete(listener);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTransfers(): Transfer[] {
  return useSyncExternalStore(subscribe, getTransfers, getTransfers);
}

/** Laufende Übertragung an einem Element der Ablage, deren Teil für dieses Element noch nicht fertig ist */
export function nodeTransfer(all: Transfer[], nodeId: string): Transfer | undefined {
  return all.find((t) => t.state === "running" && (t.nodeId === nodeId || !!t.nodes?.includes(nodeId)) && (t.parts?.[nodeId] ?? 0) < 1);
}

/** Laufende Übertragung einer Datei bzw. eines Ordners der Ablage (Fortschritt an der Zeile) */
export function useNodeTransfer(nodeId: string | undefined): Transfer | undefined {
  const all = useTransfers();
  return nodeId ? nodeTransfer(all, nodeId) : undefined;
}

/** Anteil an der Zeile eines Elements: sein eigener, sonst der der ganzen Übertragung */
export function nodeFraction(t: Transfer, nodeId: string): number | null {
  const own = t.parts?.[nodeId];
  return own !== undefined ? own : fraction(t);
}

/** Anteil 0…1, `null` = unbekannt */
export function fraction(t: Pick<Transfer, "loaded" | "total" | "state">): number | null {
  if (t.state === "done") return 1;
  if (!t.total) return null;
  return Math.min(1, Math.max(0, t.loaded / t.total));
}

/** Nur für Tests */
/**
 * Wann die Liste zuletzt offen war: Fertiges danach gilt als „neu fertig“ (Punkt am Aktivitäten-Knopf, #298). Hier im
 * Modul, nicht im erst bei Bedarf nachgeladenen Knopf – sonst verschluckte ein langsames Nachladen (> 3 s nach dem
 * Fertigwerden) den Punkt (#304). Eigene Fenster spiegeln die Liste des Hauptfensters: store/fenster-folger.ts setzt
 * beim Start `markTransfersSeen()`, dort zählt nur, was nach dem Öffnen des Fensters fertig wird. Bewusst ohne Import
 * aus platform/index (Testersatz der Plattform, Oracle 03.12.).
 */
let listSeenAt = 0;

/** Liste angesehen (offen): alles bis jetzt Fertige ist nicht mehr neu */
export function markTransfersSeen(): void {
  listSeenAt = Date.now();
  emitNow();
}

/** Fertig und seit dem letzten Öffnen der Liste nicht angesehen (sichtbare Übertragungen, opensList) */
export function isUnseenDone(x: Pick<Transfer, "state" | "kind" | "quiet" | "endedAt">): boolean {
  return x.state === "done" && opensList(x) && (x.endedAt ?? 0) > listSeenAt;
}

export function resetTransfers() {
  clearTimeout(emitTimer);
  emitTimer = undefined;
  list = [];
  seq = 0;
  listSeenAt = 0;
  cancelers.clear();
}
