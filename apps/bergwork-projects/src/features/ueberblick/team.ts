// Team im Überblick (#343, Entwurf #342): Personen × Ablagen aus den Geräteberichten (team-quelle.ts) und dem eigenen
// Zustand. Je Person die Geräte (das zuletzt gesehene zuerst), je Gerät Version, Lage je Ablage (Hauptablage,
// Projektordner, Unternehmen), Dateikonflikte und „zuletzt abgeglichen“. Personen mit Problem stehen oben.
// Rein, ohne Oberfläche (Tests in modell.test.ts).

import type { State } from "../../domain/types";
import { compareVersions } from "../../domain/doc-format";
import type { AblageZustand, LokalZustand } from "../ablagen/schnittstelle";
import type { BerichtAblage, BerichtKonflikt, GeraeteBericht, LokalKlasse } from "./team-quelle";
import { AUSWEICH_VIEL } from "../../domain/geraete-bericht";

/** Lage einer Ablage bei einem Gerät (gleiche Namen wie ablagen/modell.ts `Lage`) */
export type TeamLage = "ordnerFehlt" | "falscherOrt" | "anderesKonto" | "lokalUngleich" | "ausweich" | "verknuepft" | "nurOnline" | "ok";
const RANG: TeamLage[] = ["falscherOrt", "anderesKonto", "ordnerFehlt", "lokalUngleich", "ausweich", "verknuepft", "nurOnline", "ok"];
const rang = (l: TeamLage) => RANG.indexOf(l);
/** Lagen, die beim Kollegen ein Problem sind (Abgleich stockt bzw. Inhalte fehlen) */
export const TEAM_PROBLEM: ReadonlySet<TeamLage> = new Set(["falscherOrt", "anderesKonto", "ordnerFehlt", "lokalUngleich", "ausweich"]);

/** Abgleich älter: „Abgeglichen“ rot */
export const VERALTET_MS = 24 * 3600_000;
/** Berichte älter: nicht mehr gezeigt (Gerät außer Betrieb) */
export const ALT_MS = 30 * 86_400_000;

export function teamLage(a: BerichtAblage): TeamLage {
  // i18n-ignore-start (Zustandsklassen des Berichts, kein Anzeigetext)
  if (a.lokal === "fehlt") return "ordnerFehlt";
  if (a.lokal === "passt nicht") return "falscherOrt";
  if (a.lokal === "anderes Konto") return "anderesKonto";
  const v = a.vergleich;
  if (v?.gross && v.lokal !== null && (a.liest === "lokal" ? v.online > v.lokal : v.lokal > v.online)) return "lokalUngleich";
  if (a.lokal === "verknüpfung") return "verknuepft";
  // i18n-ignore-end
  if (a.liest === "online" && a.lokal !== null) return "nurOnline";
  return "ok";
}

export type ZellTon = "ok" | "warn" | "bad" | "none";
/** Zelle der Matrix: Ton und Text-Schlüssel (Oberfläche übersetzt) mit Zahl */
export interface Zelle {
  ton: ZellTon;
  text: "online" | "lokal" | "fehlt" | "passtNicht" | "anderesKonto" | "ungleich" | "verknuepft" | "nLokal" | "nFehlt" | "nPasstNicht" | "keiner";
  n?: number;
}

export interface TeamGeraet {
  geraet: string;
  name: string;
  plattform?: string;
  app?: string;
  /** ältere Fassung als die neueste im Team */
  alt: boolean;
  seen: number | null;
  veraltet: boolean;
  zellen: { main?: Zelle; project?: Zelle; company?: Zelle };
  /** schlechteste Lage und deren Ablage-Art */
  lage: TeamLage;
  lageArt?: BerichtAblage["art"];
  konflikte: BerichtKonflikt[];
  konto?: string;
  /** Online-Ausweichablagen der letzten 24 h (#340; ab AUSWEICH_VIEL Lage „ausweich“) */
  ausweich: number;
}

export interface TeamPerson {
  /** Entra-ID bzw. „me“ */
  id: string;
  name: string;
  email?: string;
  ich: boolean;
  geraete: TeamGeraet[];
  /** Problem beim Kollegen (nicht bei mir: das zeigen die Ablagen) */
  problem: { lage: TeamLage | "konflikte"; art?: BerichtAblage["art"]; geraet: TeamGeraet; seit: number | null; konflikte: number } | null;
  konflikte: number;
}

// i18n-ignore (Zustandsklassen des Berichts, kein Anzeigetext)
const KLASSE: Record<LokalZustand, LokalKlasse> = { synced: "sync", chosen: "gewählt", shortcut: "verknüpfung", notSynced: "keiner", missing: "fehlt", otherAccount: "anderes Konto", mismatch: "passt nicht" };

/** Eigene Ablagen in der Form eines Berichts (gleiche Zellen für „Ich“ wie für die Kollegen) */
export function eigeneAblagen(list: readonly AblageZustand[]): BerichtAblage[] {
  return list
    .filter((a) => a.art !== "onedrive")
    .map((a) => ({
      id: a.id,
      art: a.art === "main" ? "main" : a.art === "company" ? "company" : a.art === "project" ? "project" : "other",
      lokal: a.lokal ? KLASSE[a.lokal.zustand] : null,
      liest: a.liest.weg === "local" ? "lokal" : "online",
      ...(a.vergleich ? { vergleich: { lokal: a.vergleich.lokal, online: a.vergleich.online, gross: a.vergleich.gross } } : {}),
    }));
}

function zelle(a: BerichtAblage | undefined): Zelle | undefined {
  if (!a) return undefined;
  const l = teamLage(a);
  // i18n-ignore (Textschlüssel der Zelle, Oberfläche übersetzt)
  if (l === "ordnerFehlt") return { ton: "warn", text: "fehlt" };
  if (l === "falscherOrt") return { ton: "bad", text: "passtNicht" };
  if (l === "anderesKonto") return { ton: "bad", text: "anderesKonto" };
  if (l === "lokalUngleich") return { ton: "warn", text: "ungleich" };
  if (l === "verknuepft") return { ton: "warn", text: "verknuepft" };
  if (a.liest === "keiner") return { ton: "none", text: "keiner" };
  return { ton: "ok", text: a.liest === "lokal" ? "lokal" : "online" };
}

function projektZelle(list: BerichtAblage[]): Zelle | undefined {
  if (!list.length) return undefined;
  let fehlt = 0;
  let schlecht = 0;
  let lokal = 0;
  for (const a of list) {
    const l = teamLage(a);
    if (l === "ordnerFehlt") fehlt += 1;
    else if (l === "falscherOrt" || l === "anderesKonto") schlecht += 1;
    if (a.liest === "lokal") lokal += 1;
  }
  if (schlecht) return { ton: "bad", text: "nPasstNicht", n: schlecht };
  if (fehlt) return { ton: "warn", text: "nFehlt", n: fehlt };
  if (lokal) return { ton: "ok", text: "nLokal", n: lokal };
  return { ton: "ok", text: "online" };
}

interface GeraetIn {
  geraet: string;
  name: string;
  plattform?: string;
  app?: string;
  seen: number | null;
  ablagen: BerichtAblage[];
  konflikte?: BerichtKonflikt[];
  konto?: string;
  ausweich?: number;
}

function geraetZeile(g: GeraetIn, neueste: string, now: number): TeamGeraet {
  let lage: TeamLage = "ok";
  let lageArt: BerichtAblage["art"] | undefined;
  for (const a of g.ablagen) {
    const l = teamLage(a);
    if (rang(l) < rang(lage)) {
      lage = l;
      lageArt = a.art;
    }
  }
  // viel online statt lokal abgelegt (Schreibschutz #334): Verdacht auf falsche Sync-Einrichtung, auch ohne Lage je Ablage
  const ausweich = g.ausweich ?? 0;
  if (ausweich >= AUSWEICH_VIEL && rang("ausweich") < rang(lage)) {
    lage = "ausweich";
    lageArt = undefined;
  }
  return {
    geraet: g.geraet,
    name: g.name,
    ...(g.plattform ? { plattform: g.plattform } : {}),
    ...(g.app ? { app: g.app } : {}),
    alt: !!g.app && !!neueste && compareVersions(g.app, neueste) < 0,
    seen: g.seen,
    veraltet: g.seen !== null && now - g.seen > VERALTET_MS,
    zellen: {
      main: zelle(g.ablagen.find((a) => a.art === "main")),
      project: projektZelle(g.ablagen.filter((a) => a.art === "project")),
      company: zelle(g.ablagen.find((a) => a.art === "company")),
    },
    lage,
    ...(lageArt ? { lageArt } : {}),
    konflikte: g.konflikte ?? [],
    ...(g.konto ? { konto: g.konto } : {}),
    ausweich,
  };
}

export interface TeamInput {
  s: Pick<State, "people" | "me">;
  berichte: readonly GeraeteBericht[];
  now: number;
  /** Entra-ID dieses Kontos (eigene weitere Geräte); fehlt = unbekannt */
  meinAad?: string;
  /** dieses Gerät, aus dem eigenen Zustand; null = keins zu zeigen (Web, Handy) */
  ich: { geraet: string; name: string; plattform?: string; app?: string; seen: number | null; ablagen: BerichtAblage[] } | null;
}

/**
 * Zeilen der Team-Matrix. Leer, wenn es keine Berichte von anderen Geräten gibt (dann ist der Bereich ausgeblendet).
 * Reihenfolge: Personen mit Problem (schlechteste zuerst), dann ich, dann nach „zuletzt gesehen“.
 */
export function teamZeilen(x: TeamInput): TeamPerson[] {
  const frisch = x.berichte.filter((b) => b.geraet !== x.ich?.geraet && x.now - Date.parse(b.seen) <= ALT_MS);
  if (!frisch.length) return [];
  const neueste = [x.ich?.app ?? "", ...frisch.map((b) => b.app ?? "")].filter(Boolean).reduce((best, v) => (!best || compareVersions(v, best) > 0 ? v : best), "");
  const me = x.s.people.find((p) => p.id === x.s.me);
  const byPerson = new Map<string, { name: string; email?: string; ich: boolean; geraete: GeraetIn[] }>();
  if (x.ich) byPerson.set("me", { name: me?.name ?? "", ...(me?.email ? { email: me.email } : {}), ich: true, geraete: [{ ...x.ich }] });
  for (const b of frisch) {
    const ich = !!x.meinAad && b.person.aad === x.meinAad;
    const key = ich ? "me" : b.person.aad;
    const p = x.s.people.find((q) => q.graph?.id === b.person.aad || q.id === b.person.aad);
    const entry = byPerson.get(key) ?? { name: (ich ? me?.name : p?.name) || b.person.name || "", ...((ich ? me?.email : p?.email) ? { email: (ich ? me?.email : p?.email)! } : {}), ich, geraete: [] };
    entry.geraete.push({ geraet: b.geraet, name: b.name ?? "", ...(b.plattform ? { plattform: b.plattform } : {}), ...(b.app ? { app: b.app } : {}), seen: Date.parse(b.seen), ablagen: b.ablagen, ...(b.konflikte ? { konflikte: b.konflikte } : {}), ...(b.konto ? { konto: b.konto } : {}), ...(b.ausweich24h ? { ausweich: b.ausweich24h } : {}) });
    byPerson.set(key, entry);
  }
  const out: TeamPerson[] = [];
  for (const [id, e] of byPerson) {
    // dieses Gerät zuerst, sonst das zuletzt gesehene
    const geraete = e.geraete
      .map((g) => geraetZeile(g, neueste, x.now))
      .sort((a, b) => (a.geraet === x.ich?.geraet ? -1 : b.geraet === x.ich?.geraet ? 1 : (b.seen ?? 0) - (a.seen ?? 0)));
    const konflikte = geraete.reduce((n, g) => n + g.konflikte.length, 0);
    let problem: TeamPerson["problem"] = null;
    if (!e.ich) {
      const schlimm = geraete.filter((g) => TEAM_PROBLEM.has(g.lage)).sort((a, b) => rang(a.lage) - rang(b.lage))[0];
      const mitKonflikt = geraete.find((g) => g.konflikte.length);
      const g = schlimm ?? mitKonflikt;
      if (g) problem = { lage: schlimm ? schlimm.lage : "konflikte", ...(schlimm?.lageArt ? { art: schlimm.lageArt } : {}), geraet: g, seit: g.seen, konflikte };
    }
    out.push({ id, name: e.name, ...(e.email ? { email: e.email } : {}), ich: e.ich, geraete, problem, konflikte });
  }
  const probRang = (p: TeamPerson) => (p.problem ? (p.problem.lage === "konflikte" ? RANG.length : rang(p.problem.lage)) : RANG.length + 1);
  const seen = (p: TeamPerson) => p.geraete[0]?.seen ?? 0;
  return out.sort((a, b) => probRang(a) - probRang(b) || (a.ich ? -1 : b.ich ? 1 : 0) || seen(b) - seen(a));
}

/** Zusammenfassung für Kopf und Bereichs-Chip */
export function teamStand(list: readonly TeamPerson[]): { personen: number; geraete: number; aktuell: number } {
  return { personen: list.length, geraete: list.reduce((n, p) => n + p.geraete.length, 0), aktuell: list.filter((p) => !p.problem).length };
}
