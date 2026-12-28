// Prüfdaten der Web-Vorschau: `?seed=edge` (Extremfälle), `?seed=empty` (keine Projekte), `?seed=agentur` (zweiter
// Beispielmandant, Werbeagentur), `?seed=allgemein` (allgemeines Büro der Webseite, Aufbau wie die Standarddaten, Texte
// aus domain/seed-texts), `?seed=gross` (großer Prüfmandant für Performance-Messungen) bzw. `?seed=neu` /
// `?seed=beitritt` (erster Start: Chef ohne Einrichtung bzw. Mitarbeiterin tritt bei, Onboarding). Der Erzeuger wird
// in main.tsx vor dem Store nachgeladen (eigener Chunk) – im normalen Start lädt ihn niemand.

import type { State } from "../domain/types";
import { hasBootState, platform } from "../platform";
import { currentLang, type SeedFlavor } from "../i18n";

export type Variant = "edge" | "empty" | "agentur" | "allgemein" | "gross" | "neu" | "beitritt" | "verlauf";

const param = typeof location !== "undefined" && platform.kind === "web" ? new URLSearchParams(location.search).get("seed") : null;
export const variant: Variant | null = param === "edge" || param === "empty" || param === "agentur" || param === "allgemein" || param === "gross" || param === "neu" || param === "beitritt" || param === "verlauf" ? param : null;

/**
 * Beispielmandant der Standarddaten (seed.ts). In der installierten App (Desktop und Handy) das allgemeine Büro: berg:work
 * ist für jede Branche, nie für eine bestimmte (Rückmeldung 26.12.2026, Regel in interne Notiz).
 * Die Web-Vorschau ohne Parameter und `seed()` als Testgrundlage bleiben beim Standard, `?seed=allgemein` zeigt dort das
 * allgemeine Büro. Ausgewertet beim ersten Laden dieses Moduls, in main.tsx nach `initPlatform`
 */
export const seedFlavor: SeedFlavor = variant === "allgemein" || platform.kind !== "web" ? "allgemein" : "standard";

let make: (() => State) | null = null;
let standard: ((flavor: SeedFlavor) => State) | null = null;

/** Standarddaten (domain/seed.ts, gut 18 kB) nachladen – nicht im Startpfad, nur wenn sie gebraucht werden */
export async function loadStandardSeed(): Promise<void> {
  // wie im echten Betrieb: vorhandene Ordner sind Projekte (seed.ts seedForApp) – ein einziger Import, siehe dort
  standard ??= (await import("../domain/seed")).seedForApp;
}

/** Beispieldaten sofort verfügbar (Prüfvariante oder geladene Standarddaten)? */
export const seedReady = () => !!make || !!standard;

export async function loadVariant(): Promise<void> {
  if (variant === "agentur") make = (await import("../domain/seed-agentur")).seedAgenturForApp;
  else if (variant === "gross") make = (await import("../domain/seed-gross")).seedGross;
  // Darstellung „Verlauf“ (Mail als Chat): Standarddaten plus Threads mit Zitaten, Weiterleitungen und Zwischenmails
  else if (variant === "verlauf") {
    // beides zugleich (#264: nacheinander war es eine Stufe mehr bis zur ersten Mail)
    const [, { withVerlaufDemo }] = await Promise.all([loadStandardSeed(), import("../demo/verlauf")]);
    make = () => withVerlaufDemo(standardSeed(), currentLang());
  }
  else if (variant === "neu" || variant === "beitritt") {
    const { seedFirstStart } = await import("../domain/seed-onboarding");
    const v = variant;
    make = () => seedFirstStart(v);
  }
  else if (variant && variant !== "allgemein") {
    const { seedVariant } = await import("../domain/seed-edge");
    const v = variant;
    make = () => seedVariant(v);
  }
  // Erster Start (kein gespeicherter Stand) oder allgemeines Büro: Standarddaten gleich mitladen
  if (!make && (variant === "allgemein" || !hasBootState())) await loadStandardSeed();
}

/** Beispieldaten der Prüfvariante (nach `loadVariant`), sonst null */
export const variantSeed = (): State | null => (make ? make() : null);

/** Standarddaten in der App-Sprache (nach `loadStandardSeed`) */
export function standardSeed(): State {
  if (!standard) throw new Error("Beispieldaten nicht geladen (loadStandardSeed)"); // i18n-ignore – Entwicklerfehler
  return standard(seedFlavor);
}
