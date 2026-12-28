// AI-Slop-Prüfregel (Rückmeldung 21.11.2026: entbehrliche Erklärtexte gehören höchstens in Tooltips). Prüfliste für
// Menschen: docs/AI-SLOP.md. Hier nur, was sich zuverlässig maschinell erkennen lässt – in allen Katalogen, beide Sprachen:
// „Tipp:“/„Hinweis:“-Präfixe, Emojis, Marketing- und Füllwörter, Ausrufezeichen außerhalb von Mail-Entwürfen,
// Mittelpunkt-Anhängsel mit „nur“, Gendern, Versionsgeschichte, Jargon wie „Inbox Zero“. Dazu im Code: Erklärungen in Einstellungszeilen
// stehen im Tooltip (`tip`), nicht sichtbar darunter (`hint`).

import { describe, expect, it } from "vitest";
import { de } from "./de";
import { en } from "./en";
import { anmeldungDe, anmeldungEn } from "./anmeldung";
import { apiDe, apiEn } from "./api";
import { apiOpsDe, apiOpsEn } from "./api-ops";
import { automationsDe, automationsEn } from "./automations";
import { automationReadmesDe, automationReadmesEn } from "./automation-readmes";
import { downloadsDe, downloadsEn } from "./downloads";
import { laufwerkeDe, laufwerkeEn } from "./laufwerke";
import { einrichtungDe, einrichtungEn } from "./einrichtung";
import { einstellungenDe, einstellungenEn } from "./einstellungen";
import { mobilDe, mobilEn } from "./mobil";
import { mobil3De, mobil3En } from "./mobil3";
import { onboardingDe, onboardingEn } from "./onboarding";
import { sucheDe, sucheEn } from "./suche";
import { vorschauDe, vorschauEn } from "./vorschau";
import { ansichtenDe, ansichtenEn } from "./ansichten";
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
import { benachrichtigenDe, benachrichtigenEn } from "./benachrichtigen";
import { mailortDe, mailortEn } from "./mailort";
import { aktivitaetenDe, aktivitaetenEn } from "./aktivitaeten";
import { verlaufDe, verlaufEn } from "./verlauf";
import { adressenDe, adressenEn } from "./adressen";
import { mailBildDe, mailBildEn } from "./mail-bild";
import { ordnerPruefungDe, ordnerPruefungEn } from "./ordner-pruefung";

type Entry = string | { one: string; other: string };
const CATALOGS: Record<string, Record<string, Entry>> = {
  de, en, anmeldungDe, anmeldungEn, apiDe, apiEn, apiOpsDe, apiOpsEn, automationsDe, automationsEn, automationReadmesDe, automationReadmesEn, downloadsDe, downloadsEn, laufwerkeDe, laufwerkeEn,
  einrichtungDe, einrichtungEn, einstellungenDe, einstellungenEn, mobilDe, mobilEn, mobil3De, mobil3En, onboardingDe, onboardingEn,
  sucheDe, sucheEn, vorschauDe, vorschauEn, ansichtenDe, ansichtenEn, aboutDe, aboutEn, m365De, m365En, ablagenDe, ablagenEn, ueberblickDe, ueberblickEn, projektwahlDe, projektwahlEn, auswahlDe, auswahlEn, planungDe, planungEn, aufgabenTeamDe, aufgabenTeamEn, voraussetzungenDe, voraussetzungenEn, aufgabenAnhaengeDe, aufgabenAnhaengeEn, aufgabenBilderDe, aufgabenBilderEn, hinweiseDe, hinweiseEn, projektLoeschenDe, projektLoeschenEn, aussenDe, aussenEn, aufgabeAnlegenDe, aufgabeAnlegenEn, mailortDe, mailortEn, aktivitaetenDe, aktivitaetenEn, benachrichtigenDe, benachrichtigenEn, verlaufDe, verlaufEn, mailBildDe, mailBildEn, adressenDe, adressenEn, ordnerPruefungDe, ordnerPruefungEn,
};

/** Texte, die keine Oberfläche sind: Mail-Entwürfe an Kollegen/IT (dürfen „Danke!“), HTML-Vorlagen */
const NOT_UI = /(Body|^itGuide\.mail|doctypeHtml|articleTable)/;

const RULES: { name: string; re: RegExp; allow?: RegExp }[] = [
  { name: "Präfix „Tipp:/Hinweis:/Info:“", re: /(^|[.!?]\s)(Tipp|Hinweis|Info|Achtung|Wichtig|Tip|Note|Hint|Important|Heads up|Pro tip)\s*:/ },
  { name: "Emoji", re: /\p{Extended_Pictographic}/u },
  { name: "Marketing-Wort", re: /\b(smart|magisch|nahtlos|mühelos|kinderleicht|blitzschnell|seamless(ly)?|magic(al)?|effortless(ly)?|supercharge|powerful|awesome)\b/i },
  { name: "Füllwort", re: /\b(einfach|simply|just|easily)\b(?![- ](before|now|sent|vor))/i },
  { name: "Ausrufezeichen", re: /!(\s|$)/ },
  { name: "Mittelpunkt-Anhängsel mit „nur“", re: /·\s*(nur|only)\b/i, allow: /^files\.onlineOnly2$/ },
  { name: "Gendern", re: /:innen|\*innen|_innen|Innen\b/ },
  // „sofort (wie bisher)“, „… ist jetzt eine Automation“: Versionsgeschichte gehört in die Versionshinweise
  { name: "Versionsgeschichte", re: /\((wie bisher|wie früher|neu|as before|like before|new)\)|\b(ist|sind) jetzt (ein|eine)\b|\b(is|are) now an?\b/i },
  // Schnittstellen-Beschreibungen (api.*) richten sich an Entwickler und KI, dort ist der Begriff erklärt
  { name: "Jargon „Inbox Zero“", re: /inbox zero/i, allow: /^api\./ },
  // Wörter aus unserer Entwicklung, die Kunden nichts sagen („nach dem Bürotest“ – wessen Büro?)
  { name: "Interner Begriff", re: /bürotest|office test/i },
];

const texts = (v: Entry) => (typeof v === "string" ? [v] : [v.one, v.other]);

/** Einleitung eines Schritts oder Dialogs (…lead/…Lead): höchstens ein bis zwei kurze Sätze; Fehlerseite ausgenommen */
const LEAD = /[Ll]ead[A-Za-z]*$/;
const LEAD_MAX = 140;
const LEAD_ALLOW = /^fault\./;

describe("AI-Slop in den Katalogen", () => {
  for (const rule of RULES) {
    it(rule.name, () => {
      const hits: string[] = [];
      for (const [cat, entries] of Object.entries(CATALOGS))
        for (const [key, v] of Object.entries(entries)) {
          if (NOT_UI.test(key) || rule.allow?.test(key)) continue;
          for (const s of texts(v)) if (rule.re.test(s)) hits.push(`${cat} ${key}: ${s.slice(0, 80)}`);
        }
      expect(hits).toEqual([]);
    });
  }
});

describe("AI-Slop: Einleitungen kurz", () => {
  it(`…lead-Texte höchstens ${LEAD_MAX} Zeichen`, () => {
    const hits: string[] = [];
    for (const [cat, entries] of Object.entries(CATALOGS))
      for (const [key, v] of Object.entries(entries)) {
        if (!LEAD.test(key) || LEAD_ALLOW.test(key) || /^api/.test(cat)) continue;
        for (const s of texts(v)) if (s.length > LEAD_MAX) hits.push(`${cat} ${key} (${s.length}): ${s.slice(0, 60)}`);
      }
    expect(hits).toEqual([]);
  });
});

const sources = import.meta.glob(["../**/*.tsx", "!../**/*.test.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("AI-Slop im Code", () => {
  it("Erklärtexte (Schlüssel …Hint) in Einstellungszeilen nur als Tooltip (tip=), nicht sichtbar (hint=)", () => {
    const hits: string[] = [];
    for (const [file, text] of Object.entries(sources))
      for (const m of text.matchAll(/\bhint=\{(?:<Hint>\{)?t?r?\("([a-zA-Z0-9_.]+Hint)"/g)) hits.push(`${file}: ${m[1]}`);
    expect(hits).toEqual([]);
  });
});
