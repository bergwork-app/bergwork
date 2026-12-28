// Eigener Gerätebericht fürs Team (#340, domain/geraete-bericht.ts) aus derselben Quelle wie die Ansicht „Ablagen“
// (quelle.ts): je Ablage die Zustandsklasse, Leseweg, Vergleich lokal ↔ online (nur Zahlen), Online-Ausweichablagen,
// dazu Drosselung und was Bergwork zuletzt angelegt hat (Zahl, Zeit). Keine Pfade, keine Namen von Ordnern und Dateien;
// das persönliche OneDrive und nur hier verknüpfte Ordner gehören nicht dazu. Nachgeladen (graph/boot.ts).

import type { State } from "../../domain/types";
import type { AblageArtB, BerichtAblage, BerichtInhalt, LokalKlasse } from "../../domain/geraete-bericht";
import { BERICHT_ABLAGEN_MAX } from "../../domain/geraete-bericht";
import { myAad } from "../../domain/personen";
import { currentAppVersion } from "../../domain/doc-format";
import type { Ablagen } from "./quelle";
import type { AblageZustand, LokalZustand } from "./schnittstelle";

// i18n-ignore (Zustandscodes in der Datei, nicht für Nutzer)
const KLASSE: Record<LokalZustand, LokalKlasse> = { synced: "sync", chosen: "gewählt", shortcut: "verknüpfung", notSynced: "keiner", missing: "fehlt", otherAccount: "anderes Konto", mismatch: "passt nicht" };

export interface BerichtExtra {
  name?: string;
  app?: string;
  plattform?: string;
  drossel: boolean;
  /** Online-Ausweichablagen der letzten 24 h je Ablage */
  ausweich: Map<string, number>;
  /** Zeiten (ms) der von Bergwork angelegten Orte */
  angelegt: number[];
  now: number;
}

function eintrag(a: AblageZustand, art: AblageArtB, ausweich: Map<string, number>): BerichtAblage {
  const v = a.vergleich;
  const n = ausweich.get(a.id);
  return {
    id: a.id,
    art,
    lokal: a.lokal ? KLASSE[a.lokal.zustand] : null,
    liest: a.liest.weg === "local" ? "lokal" : "online",
    ...(v ? { vergleich: { lokal: v.lokal, online: v.online, gross: v.gross } } : {}),
    ...(n ? { ausweich: n } : {}),
  };
}

/** Bericht aus dem Zustand der Ablagen (rein, Tests in bericht.test.ts) */
export function berichtAus(s: State, data: Ablagen, x: BerichtExtra): BerichtInhalt | null {
  const aad = myAad(s);
  if (!aad) return null;
  const person = s.people.find((p) => p.id === s.me);
  const shared = new Set(s.fileRoots.filter((r) => r.linked && r.team === "shared").map((r) => r.id));
  const ablagen: BerichtAblage[] = [
    ...(data.main ? [eintrag(data.main, "main", x.ausweich)] : []),
    ...data.weitere.filter((a) => a.art === "company").map((a) => eintrag(a, "company", x.ausweich)),
    ...data.projekte.map((a) => eintrag(a, "project", x.ausweich)),
    ...data.verknuepft.filter((a) => shared.has(a.id)).map((a) => eintrag(a, "other", x.ausweich)),
  ].slice(0, BERICHT_ABLAGEN_MAX);
  // Ausweichablagen in Ablagen, die nicht im Bericht stehen (z. B. persönliches OneDrive), zählen nicht fürs Team
  const ids = new Set(ablagen.map((a) => a.id));
  const ausweich24h = [...x.ausweich].reduce((sum, [id, n]) => sum + (ids.has(id) ? n : 0), 0);
  const tag = x.angelegt.filter((at) => x.now - at < 24 * 3600_000);
  const zuletzt = x.angelegt.length ? Math.max(...x.angelegt) : 0;
  return {
    geraet: "",
    person: { aad, ...(person?.name ? { name: person.name } : {}) },
    ...(x.name ? { name: x.name } : {}),
    ...(x.app ? { app: x.app } : {}),
    ...(x.plattform ? { plattform: x.plattform } : {}),
    drossel: x.drossel,
    ausweich24h,
    angelegt: { n24h: tag.length, ...(zuletzt ? { zuletzt: new Date(zuletzt).toISOString() } : {}) },
    ablagen,
  };
}

/** Bericht dieses Geräts jetzt (Abgleich, graph/sync.ts `geraeteBericht`) */
export async function eigenerBericht(geraet: string): Promise<BerichtInhalt | null> {
  const [{ getState }, { getHinweise }, { platform }, quelle, geraetMod, { throttleState }] = await Promise.all([import("../../store/store"), import("../../platform/hinweise"), import("../../platform"), import("./quelle"), import("../../platform/ablage-geraet"), import("../../graph/throttle")]);
  const s = getState();
  const now = Date.now();
  const data = quelle.ablagen(s, getHinweise(), now, true);
  const b = berichtAus(s, data, {
    name: platform.info.hostName || undefined,
    app: platform.info.version || currentAppVersion() || undefined,
    plattform: platform.info.platform,
    drossel: Object.keys(throttleState(now)).length > 0,
    ausweich: geraetMod.ausweichJeAblage(now),
    angelegt: geraetMod.angelegt().map((a) => a.at),
    now,
  });
  return b && { ...b, geraet };
}
