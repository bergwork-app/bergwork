// Wer nutzt berg:work in dieser Einrichtung, mit welcher Fassung, auf welchem Gerät, und wer wartet auf die Aufnahme
// ins Firmenteam (Rückmeldung 23.11.2026: die App muss es selbst mitteilen, eine Erklärung außerhalb der App hilft
// niemandem; interne Notiz voraussetzungen).
//
// Neue geteilte Datei `.bergwork/personen.json` an der Hauptablage (0.1.19 kennt sie nicht und fasst sie nicht an):
//   { format: 1, minApp: "0.1.20", people: { <Entra-ID>: { name, email, devices: { <Gerät>: { name, app, synced, seen } },
//     request: { kind: "team", teamId, team, at, notified, done } } } }
// Jedes Gerät schreibt nur seinen eigenen Geräte-Eintrag und die eigene Anfrage; Besitzer bzw. Verwalter setzen nur
// `request.done`. Geschrieben wird immer auf die gerade gelesene Fassung (ETag, 412 → neu lesen), unbekannte Felder
// bleiben – je Eintrag zusammengeführt (graph/personen.ts). Rein (ohne Netz), damit testbar.

import type { ISO, PersonenDevice, PersonenEntry, State, TeamRequest } from "./types";
import { compareVersions } from "./doc-format";

export const PERSONEN_FILE = "personen.json";
export const PERSONEN_FORMAT = 1;
/** älteste Fassung, die die Datei schreiben darf (kennt sie) */
export const PERSONEN_MIN_APP = "0.1.20";
/** eigenen Geräte-Eintrag spätestens so oft auffrischen („zuletzt gesehen“), sonst nur bei Änderung */
export const SEEN_REFRESH_MS = 6 * 3600_000;

export interface PersonenDoc {
  format: number;
  minApp?: string;
  people: Record<string, PersonenEntry & Record<string, unknown>>;
  [key: string]: unknown;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Gelesene Datei prüfen: unbekannte Bauart bzw. kaputter Inhalt = nicht vorhanden (null) */
export function parsePersonen(json: unknown): PersonenDoc | null {
  if (!isObj(json) || json.format !== PERSONEN_FORMAT || !isObj(json.people)) return null;
  const people: PersonenDoc["people"] = {};
  for (const [aad, raw] of Object.entries(json.people)) {
    if (!isObj(raw)) continue;
    const devices: Record<string, PersonenDevice> = {};
    if (isObj(raw.devices))
      for (const [id, d] of Object.entries(raw.devices)) if (isObj(d) && typeof d.seen === "string") devices[id] = d as unknown as PersonenDevice;
    const request = isObj(raw.request) && raw.request.kind === "team" && typeof raw.request.teamId === "string" && typeof raw.request.at === "string" ? (raw.request as unknown as TeamRequest) : undefined;
    // unbekannte Felder bleiben (eine neuere Fassung kann mehr schreiben); Kaputtes an devices/request fällt weg
    const { devices: _d, request: _r, ...rest } = raw;
    void _d;
    void _r;
    people[aad] = { ...rest, ...(Object.keys(devices).length ? { devices } : {}), ...(request ? { request } : {}) };
  }
  return { ...json, format: PERSONEN_FORMAT, people } as PersonenDoc;
}

/** Leere Datei (noch niemand eingetragen) */
export const emptyPersonen = (): PersonenDoc => ({ format: PERSONEN_FORMAT, minApp: PERSONEN_MIN_APP, people: {} });

/**
 * Änderung je Eintrag auf die gelesene Fassung anwenden (die eines anderen Geräts bleibt, unbekannte Felder auch).
 * `fn` bekommt den Eintrag der Person (angelegt, falls neu) und ändert ihn; `false` = nichts zu schreiben.
 */
export function patchPersonen(remote: PersonenDoc | null, aad: string, fn: (entry: PersonenEntry & Record<string, unknown>) => boolean | void): PersonenDoc | null {
  const doc: PersonenDoc = remote ? (JSON.parse(JSON.stringify(remote)) as PersonenDoc) : emptyPersonen();
  // nie herabsetzen: eine neuere Fassung kann `minApp` höher gesetzt haben
  if (!doc.minApp || compareVersions(doc.minApp, PERSONEN_MIN_APP) < 0) doc.minApp = PERSONEN_MIN_APP;
  const entry = (doc.people[aad] ??= {});
  const before = JSON.stringify(entry);
  if (fn(entry) === false) return null;
  if (!remote || JSON.stringify(entry) !== before) return doc;
  return null;
}

export interface OwnDevice {
  id: string;
  name?: string;
  app?: string;
  /** Hauptablage hier synchronisiert; undefined = gibt es auf diesem Gerät nicht (Handy, Netzlaufwerk, Browser) */
  synced?: boolean;
  /** kennt die Datenbibliothek „berg:work-Daten“ (#344; Phase 2 erst, wenn alle aktiven Geräte sie kennen) */
  daten?: boolean;
}

/** Eigener Geräte-Eintrag: neu, geändert oder „zuletzt gesehen“ älter als `SEEN_REFRESH_MS` → schreiben */
export function deviceStale(entry: PersonenEntry | undefined, device: OwnDevice, now: number): boolean {
  const d = entry?.devices?.[device.id];
  if (!d) return true;
  if ((d.app ?? "") !== (device.app ?? "") || d.synced !== device.synced || (device.name && d.name !== device.name) || (device.daten && !d.daten)) return true;
  return now - Date.parse(d.seen) > SEEN_REFRESH_MS;
}

/** Eigenen Eintrag setzen (Name, Adresse, Gerät) */
export function setOwnDevice(entry: PersonenEntry, me: { name?: string; email?: string }, device: OwnDevice, at: ISO) {
  if (me.name) entry.name = me.name;
  if (me.email) entry.email = me.email.toLowerCase();
  const before: Record<string, unknown> = { ...(entry.devices?.[device.id] ?? {}) };
  const next: PersonenDevice & Record<string, unknown> = { ...before, ...(device.name ? { name: device.name } : {}), ...(device.app ? { app: device.app } : {}), seen: at };
  if (device.synced === undefined) delete next.synced;
  else next.synced = device.synced;
  if (device.daten) next.daten = true;
  entry.devices = { ...(entry.devices ?? {}), [device.id]: next };
}

// ---------------------------------------------------------------- Auswertung

/** Neueste App-Fassung einer Person über alle ihre Geräte (leer = unbekannt) */
export function newestApp(entry: PersonenEntry | undefined): string {
  return Object.values(entry?.devices ?? {}).reduce((best, d) => (d.app && (!best || compareVersions(d.app, best) > 0) ? d.app : best), "");
}

/** Älteste App-Fassung einer Person über alle Geräte, die in den letzten 30 Tagen gesehen wurden */
export function oldestApp(entry: PersonenEntry | undefined, now: number): string {
  const recent = Object.values(entry?.devices ?? {}).filter((d) => d.app && now - Date.parse(d.seen) < 30 * 86_400_000);
  return recent.reduce((worst, d) => (!worst || compareVersions(d.app!, worst) < 0 ? d.app! : worst), "");
}

/** Zuletzt gesehen (über alle Geräte) */
export function lastSeen(entry: PersonenEntry | undefined): ISO | undefined {
  return Object.values(entry?.devices ?? {})
    .map((d) => d.seen)
    .sort()
    .at(-1);
}

/** Offene Anfrage „ins Firmenteam aufnehmen“ für dieses Team */
export function openRequest(entry: PersonenEntry | undefined, teamId: string | undefined): TeamRequest | null {
  const r = entry?.request;
  return r && !r.done && (!teamId || r.teamId === teamId) ? r : null;
}

/** Entra-ID der angemeldeten Person */
export function myAad(s: State): string | undefined {
  return s.people.find((p) => p.id === s.me)?.graph?.id ?? s.graph?.account?.userId;
}
