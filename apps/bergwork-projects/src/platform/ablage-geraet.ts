// Merker je Gerät für die Ablagen (#334), nur auf diesem Gerät (Browser-Speicher des Fensters, nie in
// einstellungen.json – die Gerätedaten dort führt prefs-sync, ein älterer Stand überschriebe sie):
//  - Ablagen, die dieses Gerät auf „online lesen“ gestellt hat (lesen und schreiben über Microsoft 365, auch wenn ein
//    lokaler Ordner abzuleiten wäre),
//  - was berg:work zuletzt selbst angelegt hat (lokal bzw. online): Kennung, Ablage, Zeit, Auslöser – keine Namen,
//  - wann berg:work statt auf die Platte online ablegen musste (Schreibschutz #334; Zahl je Ablage, für den
//    Gerätebericht fürs Team #340),
//  - seit wann eine Ablage auf diesem Gerät auf ihren lokalen Ordner zeigt (Überblick, #355; Pfade bleiben im Fenster).
// Klein und ohne Abhängigkeiten: platform/localfs.ts liest `onlineGestellt` bei jeder Zuordnung.

import type { ID } from "../domain/types";

/** Wodurch berg:work etwas angelegt hat */
export type Ausloeser = "mail" | "eml" | "upload" | "kopie" | "vorlage" | "aufgabe" | "projektordner" | "einlesen" | "änderung";

export interface Angelegt {
  /** Knoten-ID (lokal) bzw. Graph-ID (online) */
  ziel: string;
  ablage: ID;
  wo: "lokal" | "online";
  art: "ordner" | "datei";
  ausloeser: Ausloeser;
  /** Zeitpunkt (ms) */
  at: number;
  /** Pfad in der Ablage, gekürzt auf Ordnertiefe (nur Zahl, keine Namen) */
  tiefe?: number;
}

/** Online statt lokal abgelegt (Schreibschutz): Ablage, Zeit, Zahl der Einträge */
export interface Ausweich {
  ablage: ID;
  at: number;
  n: number;
}

interface Stand {
  online: ID[];
  angelegt: Angelegt[];
  ausweich?: Ausweich[];
  /** Ablage („main“ = Hauptablage) → lokaler Ordner und seit wann (ms) */
  zuordnung?: Record<string, { pfad: string; seit: number }>;
}

/** So lange zählen Online-Ausweichablagen */
const AUSWEICH_MS = 24 * 3600_000;

/** So viele angelegte Orte je Gerät (die jüngsten) */
export const ANGELEGT_MAX = 300;
const SPEICHER = "bergwork.ablage-geraet.v1";

let stand: Stand | null = null;
const listeners = new Set<() => void>();
let version = 0;

function laden(): Stand {
  if (stand) return stand;
  let next: Stand = { online: [], angelegt: [] };
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(SPEICHER) : null;
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Stand>;
      next = { online: Array.isArray(parsed.online) ? parsed.online.filter((x) => typeof x === "string") : [], angelegt: Array.isArray(parsed.angelegt) ? parsed.angelegt.slice(-ANGELEGT_MAX) : [], ausweich: Array.isArray(parsed.ausweich) ? parsed.ausweich.filter((x) => typeof x?.at === "number" && typeof x?.n === "number").slice(-ANGELEGT_MAX) : [], zuordnung: parsed.zuordnung && typeof parsed.zuordnung === "object" ? parsed.zuordnung : {} };
    }
  } catch {
    /* Speicher nicht lesbar: leer beginnen */
  }
  stand = next;
  return next;
}

function speichern() {
  version += 1;
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(SPEICHER, JSON.stringify(stand));
  } catch {
    /* voll bzw. gesperrt: gilt bis zum Neustart */
  }
  for (const l of listeners) l();
}

/** Ablage auf diesem Gerät auf „online lesen“ gestellt? */
export const onlineGestellt = (rootId: ID): boolean => laden().online.includes(rootId);
export const onlineGestellte = (): readonly ID[] => laden().online;

/** „Online lesen“ an bzw. aus; true = geändert */
export function setOnlineGestellt(rootId: ID, an: boolean): boolean {
  const s = laden();
  const has = s.online.includes(rootId);
  if (has === an) return false;
  s.online = an ? [...s.online, rootId] : s.online.filter((x) => x !== rootId);
  speichern();
  return true;
}

/** Von berg:work angelegte Orte merken (älteste fallen über ANGELEGT_MAX weg) */
export function merkeAngelegt(list: Omit<Angelegt, "at">[], now = Date.now()): void {
  if (!list.length) return;
  const s = laden();
  const seen = new Set(list.map((x) => `${x.wo}|${x.ziel}`));
  s.angelegt = [...s.angelegt.filter((x) => !seen.has(`${x.wo}|${x.ziel}`)), ...list.map((x) => ({ ...x, at: now }))].slice(-ANGELEGT_MAX);
  speichern();
}

/** Online statt lokal abgelegt merken (Schreibschutz, platform/filesync.ts `onlineAblegen`) */
export function merkeAusweich(rootId: ID, n: number, now = Date.now()): void {
  if (n <= 0) return;
  const s = laden();
  s.ausweich = [...(s.ausweich ?? []).filter((x) => now - x.at < AUSWEICH_MS), { ablage: rootId, at: now, n }].slice(-ANGELEGT_MAX);
  speichern();
}

/** Online-Ausweichablagen der letzten 24 h je Ablage */
export function ausweichJeAblage(now = Date.now()): Map<ID, number> {
  const out = new Map<ID, number>();
  for (const x of laden().ausweich ?? []) if (now - x.at < AUSWEICH_MS) out.set(x.ablage, (out.get(x.ablage) ?? 0) + x.n);
  return out;
}

/** Angelegte Orte, jüngste zuerst; `rootId` = nur diese Ablage */
export function angelegt(rootId?: ID): Angelegt[] {
  const all = laden().angelegt;
  return (rootId ? all.filter((x) => x.ablage === rootId) : all).slice().reverse();
}

const gleicherPfad = (a: string, b: string) => a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

/** Lokaler Ordner einer Ablage auf diesem Gerät: ab jetzt, wenn er neu bzw. ein anderer ist (platform/filesync.ts) */
export function merkeZuordnung(list: Iterable<readonly [string, string]>, now = Date.now()): void {
  const s = laden();
  let neu: Stand["zuordnung"] | undefined;
  for (const [id, pfad] of list) {
    const war = s.zuordnung?.[id];
    if (war && gleicherPfad(war.pfad, pfad)) continue;
    neu ??= { ...s.zuordnung };
    neu[id] = { pfad, seit: now };
  }
  if (!neu) return;
  s.zuordnung = neu;
  speichern();
}

/** Seit wann die Ablage auf diesen Ordner zeigt (ms); undefined = unbekannt bzw. ein anderer Ordner */
export function zugeordnetSeit(id: string, pfad: string): number | undefined {
  const z = laden().zuordnung?.[id];
  return z && gleicherPfad(z.pfad, pfad) ? z.seit : undefined;
}

/** Für die Oberfläche (#335, useSyncExternalStore) */
export const ablageGeraetVersion = () => version;
export function onAblageGeraet(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Für Tests */
export function resetAblageGeraet(): void {
  stand = { online: [], angelegt: [], ausweich: [], zuordnung: {} };
  speichern();
}
