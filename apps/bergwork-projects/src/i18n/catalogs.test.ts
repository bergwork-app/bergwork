// Nachgeladene Teilkataloge (Startpfad-Budget): gleiche Schlüssel und Platzhalter in beiden Sprachen, kein Gendern,
// kein Schlüssel doppelt im Hauptkatalog – und jede Datei, die einen Schlüssel eines Teilkatalogs nutzt, lädt diesen
// Katalog selbst. Sonst zeigte sie den rohen Schlüssel, solange niemand anderes den Katalog geladen hat (fällt erst
// auf, wenn ein späterer Zweig den Text in einer Startpfad-Datei verwendet).

import { describe, expect, it } from "vitest";
import { de } from "./de";
import { apiDe, apiEn } from "./api";
import { einstellungenDe, einstellungenEn } from "./einstellungen";
import { downloadsDe, downloadsEn } from "./downloads";
import { laufwerkeDe, laufwerkeEn } from "./laufwerke";
import { sucheDe, sucheEn } from "./suche";
import { mobilDe, mobilEn } from "./mobil";
import { mobil3De, mobil3En } from "./mobil3";
import { vorschauDe, vorschauEn } from "./vorschau";
import { ansichtenDe, ansichtenEn } from "./ansichten";
import { automationReadmesDe, automationReadmesEn } from "./automation-readmes";
import { aboutDe, aboutEn } from "./about";
import { m365De, m365En } from "./m365";
import { ablagenDe, ablagenEn } from "./ablagen";
import { ueberblickDe, ueberblickEn } from "./ueberblick";
import { projektwahlDe, projektwahlEn } from "./projektwahl";
import { auswahlDe, auswahlEn } from "./auswahl";
import { planungDe, planungEn } from "./planung";
import { aufgabenTeamDe, aufgabenTeamEn } from "./aufgaben-team";
import { voraussetzungenDe, voraussetzungenEn } from "./voraussetzungen";
import { aufgabenAnhaengeDe, aufgabenAnhaengeEn } from "./aufgaben-anhaenge";
import { aufgabenBilderDe, aufgabenBilderEn } from "./aufgaben-bilder";
import { projektLoeschenDe, projektLoeschenEn } from "./projekt-loeschen";
import { hinweiseDe, hinweiseEn } from "./hinweise";
import { aufgabeAnlegenDe, aufgabeAnlegenEn } from "./aufgabe-anlegen";
import { aussenDe, aussenEn } from "./aussen";
import { mailortDe, mailortEn } from "./mailort";
import { aktivitaetenDe, aktivitaetenEn } from "./aktivitaeten";
import { verlaufDe, verlaufEn } from "./verlauf";
import { adressenDe, adressenEn } from "./adressen";
import { zahlkarteDe, zahlkarteEn } from "./zahlkarte";
import { ordnerPruefungDe, ordnerPruefungEn } from "./ordner-pruefung";
import { mailBildDe, mailBildEn } from "./mail-bild";

type Entry = string | { one: string; other: string };
const CATALOGS: Record<string, [Record<string, Entry>, Record<string, Entry>]> = {
  api: [apiDe, apiEn],
  einstellungen: [einstellungenDe, einstellungenEn],
  downloads: [downloadsDe, downloadsEn],
  laufwerke: [laufwerkeDe, laufwerkeEn],
  suche: [sucheDe, sucheEn],
  mobil: [mobilDe, mobilEn],
  mobil3: [mobil3De, mobil3En],
  vorschau: [vorschauDe, vorschauEn],
  ansichten: [ansichtenDe, ansichtenEn],
  "automation-readmes": [automationReadmesDe, automationReadmesEn],
  about: [aboutDe, aboutEn],
  m365: [m365De, m365En],
  ablagen: [ablagenDe, ablagenEn],
  ueberblick: [ueberblickDe, ueberblickEn],
  projektwahl: [projektwahlDe, projektwahlEn],
  auswahl: [auswahlDe, auswahlEn],
  planung: [planungDe, planungEn],
  "aufgaben-team": [aufgabenTeamDe, aufgabenTeamEn],
  voraussetzungen: [voraussetzungenDe, voraussetzungenEn],
  "aufgaben-anhaenge": [aufgabenAnhaengeDe, aufgabenAnhaengeEn],
  "aufgaben-bilder": [aufgabenBilderDe, aufgabenBilderEn],
  "projekt-loeschen": [projektLoeschenDe, projektLoeschenEn],
  hinweise: [hinweiseDe, hinweiseEn],
  "aufgabe-anlegen": [aufgabeAnlegenDe, aufgabeAnlegenEn],
  aussen: [aussenDe, aussenEn],
  mailort: [mailortDe, mailortEn],
  aktivitaeten: [aktivitaetenDe, aktivitaetenEn],
  verlauf: [verlaufDe, verlaufEn],
  adressen: [adressenDe, adressenEn],
  zahlkarte: [zahlkarteDe, zahlkarteEn],
  "ordner-pruefung": [ordnerPruefungDe, ordnerPruefungEn],
  "mail-bild": [mailBildDe, mailBildEn],
};

const holes = (v: Entry) => [...JSON.stringify(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");

const sources = import.meta.glob(["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts", "!../**/*.test.tsx", "!../i18n/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("Teilkataloge", () => {
  for (const [name, [deTexts, enTexts]] of Object.entries(CATALOGS)) {
    it(`${name}: Englisch hat dieselben Schlüssel und Platzhalter, kein Gendern, nicht im Hauptkatalog`, () => {
      expect(Object.keys(enTexts).sort()).toEqual(Object.keys(deTexts).sort());
      for (const k of Object.keys(deTexts)) expect(holes(enTexts[k]!), k).toBe(holes(deTexts[k]!));
      expect(JSON.stringify(deTexts)).not.toMatch(/:innen|\*innen|Innen\b/);
      expect(Object.keys(deTexts).filter((k) => k in de)).toEqual([]);
    });

    it(`${name}: jede Datei mit einem seiner Schlüssel lädt ihn selbst`, () => {
      const keys = new Set(Object.keys(deTexts));
      const missing: string[] = [];
      for (const [file, text] of Object.entries(sources)) {
        const used = [...text.matchAll(/["'`]([a-zA-Z0-9]+\.[A-Za-z0-9_.]+)["'`]/g)].map((m) => m[1]!).filter((k) => keys.has(k));
        if (used.length && !new RegExp(`import\\s+["'][./]*i18n/${name}["']`).test(text)) missing.push(`${file} (${used[0]})`);
      }
      expect(missing).toEqual([]);
    });
  }

  it("Hauptkatalog: keine Schnittstellen-Texte mehr (api.off liegt seit 0.1.17 in ansichten.ts)", () => {
    expect(Object.keys(de).filter((k) => k.startsWith("api."))).toEqual([]);
  });
});
