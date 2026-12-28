// Geräteberichte fürs Team (#340, domain/geraete-bericht.ts) über den Speicher aus #344 (graph/geraete-berichte.ts,
// Bibliothek „berg:work-Daten“, `geraete/<Gerät>.json`; Tests: graph/geraete-speicher.ts). Den eigenen Bericht schreiben
// (nur bei Änderung, höchstens alle 30 min, sonst einmal am Tag als Lebenszeichen) und die Berichte aller Geräte
// höchstens alle 15 min lesen (eine Liste; Inhalte nur bei neuem ETag) und in den Zustand übernehmen. Der Überblick
// liest sie dort (features/ueberblick/team-quelle.ts).

import type { State } from "../domain/types";
import { berichtDoc, berichtFaellig, berichtSig, parseBericht, type BerichtInhalt, type GeraeteBericht } from "../domain/geraete-bericht";
import type { KeyValueStore } from "./types";
import type { GeraeteBericht as Roh, GeraeteBerichtSpeicher } from "./geraete-berichte";
import { appLog } from "../platform/applog";

const KV = "geraete.bericht";
const KV_GELESEN = "geraete.gelesen";
/** Berichte der anderen höchstens so oft lesen */
export const LESEN_ABSTAND_MS = 15 * 60_000;

interface Letzter {
  sig: string;
  at: number;
}

export interface GeraeteHost {
  speicher: GeraeteBerichtSpeicher;
  kv: KeyValueStore;
  getState(): State;
  apply(fn: (d: State) => void): void;
  now(): number;
}

export type GeraeteErgebnis = "geschrieben" | "unverändert" | "warten" | "fehler" | "ohne";

/** Ein Durchgang nach dem Abgleich: eigenen Bericht schreiben, wenn fällig; Berichte lesen, wenn fällig */
export async function geraeteTick(h: GeraeteHost, geraet: string, inhalt: BerichtInhalt | null): Promise<GeraeteErgebnis> {
  const ergebnis = await schreiben(h, geraet, inhalt);
  const now = h.now();
  const gelesen = (await h.kv.get<number>(KV_GELESEN)) ?? 0;
  if (now - gelesen >= LESEN_ABSTAND_MS || !h.getState().graph?.geraete) {
    const roh = await h.speicher.leseBerichte().catch(() => null);
    if (roh) {
      await h.kv.set(KV_GELESEN, now);
      h.apply((d) => applyBerichte(d, roh, geraet, new Date(now).toISOString()));
    }
  }
  return ergebnis;
}

async function schreiben(h: GeraeteHost, geraet: string, inhalt: BerichtInhalt | null): Promise<GeraeteErgebnis> {
  // i18n-ignore (Ergebniscode, nicht für Nutzer)
  if (!inhalt) return "ohne";
  const now = h.now();
  const last = await h.kv.get<Letzter>(KV);
  const sig = berichtSig(inhalt);
  // i18n-ignore (Ergebniscode, nicht für Nutzer)
  if (!berichtFaellig(last, sig, now)) return last?.sig === sig ? "unverändert" : "warten";
  // außenwirkung: eigener Gerätebericht in der Bibliothek „berg:work-Daten“ (nur Zahlen und Zustandsklassen, kein Pfad)
  const ok = await h.speicher.schreibeBericht(geraet, berichtDoc({ ...inhalt, geraet }, now) as unknown as Record<string, unknown>).catch(() => false);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog(ok ? "info" : "warn", "datei", `Gerätebericht ${ok ? "geschrieben" : "nicht geschrieben"} (${inhalt.ablagen.length} Ablagen, ${last ? (last.sig === sig ? "Lebenszeichen" : "geändert") : "erstmals"})`);
  if (!ok) return "fehler";
  await h.kv.set(KV, { sig, at: now } satisfies Letzter);
  return "geschrieben";
}

/**
 * Gelesene Berichte übernehmen: geprüft (kaputte bzw. unbekannte Bauart fallen still weg), je Gerät der neueste, das
 * eigene Gerät gemerkt (der Überblick zeigt es aus dem eigenen Zustand). Nur bei Änderung.
 */
export function applyBerichte(s: State, roh: readonly Roh[], selbst: string, at: string): void {
  const berichte: Record<string, GeraeteBericht> = {};
  let kaputt = 0;
  for (const x of roh) {
    const b = parseBericht(x.bericht);
    if (!b) {
      kaputt += 1;
      continue;
    }
    const vorher = berichte[b.geraet];
    if (!vorher || Date.parse(b.seen) > Date.parse(vorher.seen)) berichte[b.geraet] = b;
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (kaputt) appLog("info", "abgleich", `Geräteberichte: ${kaputt} unbekannt bzw. kaputt – ausgelassen`);
  const before = s.graph?.geraete;
  if (before?.selbst === selbst && JSON.stringify(before.berichte) === JSON.stringify(berichte)) return;
  s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, geraete: { at, berichte, selbst } };
}
