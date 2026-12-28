// Texte der Beispieldaten in der App-Sprache. Quelle sind die deutschen Texte des Standardbüros direkt im Code
// (seed.ts, insights-seed.ts); `L("…")` schlägt jeden im gerade gültigen Katalog nach. Ein Katalog ist ein Wörterbuch
// deutscher Quelltext → angezeigter Text (seed-texts/*.json), je Beispielmandant und Sprache:
//   standard.en     – Standardbüro englisch
//   allgemein.de/en – allgemeines Büro (Webseite, `?seed=allgemein`): gleicher Aufbau und gleiche IDs, andere Inhalte
// Ein Quelltext, der in zwei Rollen vorkommt (Ordner und Aufgabe „Bestandsaufnahme“), bekommt einen Zusatz:
// `L("Bestandsaufnahme", "folder")` steht im Katalog als „folder|Bestandsaufnahme“. Schlüssel von Eigenschaften und
// Rollen (`key`) und Symbolnamen (`icon`) bleiben ohne Eintrag gleich (stabile IDs), ebenso Ortsgebundenes (`local`:
// Namen, Anschriften, Telefonnummern, Mailadressen, Land und Währung) – das englische allgemeine Büro sitzt in England
// und hat dafür eigene Einträge, das Standardbüro bleibt auch englisch ein deutsches Büro.
// Geladen werden die Kataloge in i18n/index.ts (`loadSeedTexts`, vor dem Store), nicht im Startpfad. Das deutsche
// Standardbüro braucht keinen. seed-texts.test.ts prüft, dass jeder Katalog jeden Quelltext enthält.

import type { SeedCatalog } from "../i18n";

export type { SeedCatalog, SeedFlavor } from "../i18n";

/** Katalogeintrag für „weglassen“ (Ordner, Datei, Anhang ohne Gegenstück im allgemeinen Büro) */
export const SKIP = "-";

let current: SeedCatalog | null = null;
let recorded: Set<string> | null = null;

/** Text der Beispieldaten im gültigen Katalog (ohne Katalog: der deutsche Quelltext) */
export function L(de: string, context?: string): string {
  const k = context ? `${context}|${de}` : de;
  recorded?.add(k);
  return current?.[k] ?? de;
}

/** Schlüssel einer Projekteigenschaft oder Rolle (nur das allgemeine Büro hat eigene) */
export const key = (name: string) => L(name, "key");
/** Symbolname (nur das allgemeine Büro hat eigene) */
export const icon = (name: string) => L(name, "icon");
/** Name, Anschrift, Telefonnummer, Mailadresse, Land oder Währung (eigene nur, wo das Büro in einem anderen Land sitzt) */
export const local = (de: string) => L(de, "local");

/** `fn` mit einem Katalog ausführen (synchron, wie `inLang`) */
export function withSeedTexts<T>(catalog: SeedCatalog | null, fn: () => T): T {
  const saved = current;
  current = catalog;
  try {
    return fn();
  } finally {
    current = saved;
  }
}

/** Für Tests: alle Katalogschlüssel, die `fn` nachschlägt */
export function recordSeedTexts(fn: () => void): Set<string> {
  const saved = recorded;
  const keys = new Set<string>();
  recorded = keys;
  try {
    fn();
  } finally {
    recorded = saved;
  }
  return keys;
}
