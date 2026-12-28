// Fachinhalte der generierten Beispieldateien je Beispielmandant (`State.demoFlavor`): Absatzzeilen der Berichte,
// Positionen der Tabellen, Straßen/Gebiete der Pläne, Inhalte simulierter lokaler Ordner. Das sind Daten wie
// `domain/seed*.ts` – die App selbst kennt keine Branche. In der Sprache der Beispieldaten (`State.demoLang`):
// Standardbüro und allgemeines Büro deutsch und englisch, die Werbeagentur (Prüfmandant) nur deutsch.

import type { DemoFlavor, FileContent, State } from "../domain/types";
import { t } from "../i18n";

export interface DemoSample {
  name: string;
  mime: string;
  size: number;
  content: FileContent;
  /** Alter in Tagen (negativ) */
  days: number;
}

/** Vorlagen-Ordner unter „Meine Dateien“ (siehe `domain/files-roots.ts`) */
export type DemoSamples = Record<"downloads" | "desktop" | "documents" | "pictures" | "custom", DemoSample[]>;

export interface DemoProfile {
  flavor: DemoFlavor;
  /** Formate für Zahlen und Daten in den Vorschauen */
  locale: string;
  /** Spaltenköpfe der Tabellen (Leistung, Menge, Einheit, Einzel-/Gesamtpreis) */
  sheetHead: string[];
  /** Zweite Zeile unter dem Firmennamen im Kopf generierter Dokumente */
  tagline: string;
  /** Plan: Standardtitel, Beschriftung des Gebiets im Schriftfeld, Gebiete, Straßennamen */
  plan: { title: string; areaLabel: string; areas: string[]; streets: string[] };
  /** Sätze, aus denen Berichte und Dokumente zusammengesetzt werden */
  sentences: string[];
  /** Tabellenpositionen (Leistung, Menge, Einheit, Einzel-/Gesamtpreis) */
  positions: string[];
  units: string[];
  /** Kleine Tabelle in Dokumenten: Spaltenköpfe und Zeile `r` (1–4) */
  docTable: { head: () => string[]; row: (seed: number, r: number) => string[] };
  samples: () => DemoSamples;
}

const gen = (preview: Extract<FileContent, { type: "generated" }>["preview"], seed: number, title?: string): FileContent => ({ type: "generated", preview, seed, title });
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** In beiden Mandanten gleich: Notiz und Briefvorlage (übersetzt, weil der Nutzer sie selbst anlegt) */
const callNotes = (): DemoSample => ({ name: t("files.callNotesTxt"), mime: "text/plain", size: 214, content: { type: "text", text: t("files.callBackClientMeetingNextWeek") }, days: 0 });
const coverLetter = (): DemoSample => ({ name: t("files.coverLetterTemplateDocx"), mime: DOCX, size: 31_204, content: gen("doc", 321), days: -30 });

// ---------------------------------------------------------------- Standardbüro

const DE_SHEET = ["Position", "Menge", "Einheit", "EP €", "GP €"];
const EN_SHEET = ["Item", "Qty", "Unit", "Rate €", "Total €"];
/** Allgemeines Büro englisch: sitzt in England, rechnet in Pfund */
const GB_SHEET = ["Item", "Qty", "Unit", "Rate £", "Total £"];

/** Koordinatenliste (Punkt, Rechts-, Hochwert, Höhe) mit dem Dezimalzeichen der Beispielsprache, ohne Tausenderpunkte */
const surveyRow = (locale: string) => (seed: number, r: number) => {
  const n = (v: number, digits: number) => v.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false });
  return [String(1000 + seed * 3 + r), n(32881.214 + r * 7.31, 3), n(97104.882 - r * 4.12, 3), n(512.34 - r * 0.21, 2)];
};

const STANDARD: DemoProfile = {
  flavor: "standard",
  locale: "de-DE",
  sheetHead: DE_SHEET,
  tagline: "Öffentlich bestellter Vermessungsingenieur",
  plan: {
    title: "Lageplan",
    areaLabel: "Gemarkung",
    areas: ["Oberried", "Talheim", "Grünau", "Kirchberg", "Mühlhausen", "Lindach"],
    streets: ["Sonnenhalde", "Uferweg", "Am Mühlbach", "Lindenweg", "Kirchplatz", "Waldstraße", "Am Hang", "Talblick"],
  },
  sentences: [
    "Die Vermessung wurde mit einem Tachymeter und GNSS-Empfänger im Lagestatus ETRS89/UTM durchgeführt.",
    "Die Grenzpunkte wurden örtlich aufgesucht und mit den Nachweisen des Liegenschaftskatasters verglichen.",
    "Abweichungen innerhalb der zulässigen Fehlergrenzen wurden nicht festgestellt.",
    "Der Höhenbezug erfolgte über den Kanaldeckel im Gehweg, Höhe im System DHHN2016.",
    "Die Ergebnisse sind im beigefügten Lageplan dargestellt.",
    "Für Rückfragen stehen wir Ihnen gerne zur Verfügung.",
    "Die Gebäudeecken wurden polar aufgenommen und zweifach kontrolliert.",
    "Bäume mit einem Stammumfang über 80 cm sind mit Kronendurchmesser erfasst.",
    "Die Abstandsflächen nach Landesbauordnung sind eingehalten.",
    "Die Unterlagen werden nach Prüfung an das Vermessungsamt übermittelt.",
    "Die Absteckung erfolgte auf Grundlage des genehmigten Lageplans.",
    "Der Auftraggeber wurde über das Ergebnis vor Ort informiert.",
  ],
  positions: ["Bestandsaufnahme Gelände", "Lageplan zum Bauantrag", "Absteckung Schnurgerüst", "Höhenaufnahme Kanal", "Gebühren Katasteramt", "Fahrtkosten Außendienst", "Grenzfeststellung", "Fortführungsriss", "Gebäudeeinmessung", "Kopien und Auszüge", "Nebenkosten pauschal"],
  units: ["Std", "Psch", "Stk", "km", "m²"],
  docTable: {
    head: () => ["Punkt", "Rechtswert", "Hochwert", t("files.height")],
    row: surveyRow("de-DE"),
  },
  samples: () => ({
    downloads: [
      { name: "Lageplan_Entwurf_v3.pdf", mime: "application/pdf", size: 1_842_331, content: gen("plan", 301, "Lageplan"), days: -1 },
      { name: "Angebot_Bauamt_Gebuehren.pdf", mime: "application/pdf", size: 412_009, content: gen("pdf", 302, "Gebühren"), days: -2 },
      { name: "Koordinatenliste_Export.csv", mime: "text/csv", size: 18_220, content: { type: "text", text: "Punkt;Rechtswert;Hochwert;Höhe\n1001;4468211.32;5333120.88;512.40\n1002;4468230.10;5333101.45;511.92\n" }, days: -3 },
      { name: "Baustelle_Nordseite.jpg", mime: "image/jpeg", size: 3_310_552, content: gen("photo", 303), days: -5 },
      { name: "Grundbuchauszug_Flst_412.pdf", mime: "application/pdf", size: 655_104, content: gen("pdf", 304, "Grundbuch"), days: -9 },
    ],
    desktop: [callNotes(), { name: "Messprotokoll_Entwurf.xlsx", mime: XLSX, size: 48_311, content: gen("sheet", 311), days: -1 }],
    documents: [coverLetter(), { name: "Preisliste 2026.pdf", mime: "application/pdf", size: 220_118, content: gen("pdf", 322, "Preisliste"), days: -60 }],
    pictures: [
      { name: "IMG_5120.jpg", mime: "image/jpeg", size: 4_012_330, content: gen("photo", 331), days: -4 },
      { name: "IMG_5121.jpg", mime: "image/jpeg", size: 3_887_102, content: gen("photo", 332), days: -4 },
    ],
    custom: [],
  }),
};

// ---------------------------------------------------------------- Werbeagentur (`?seed=agentur`)

const AGENTUR: DemoProfile = {
  flavor: "agentur",
  locale: "de-DE",
  sheetHead: DE_SHEET,
  tagline: "Kommunikation und Gestaltung",
  plan: {
    title: "Standortplan",
    areaLabel: "Standort",
    areas: ["München", "Kempten", "Augsburg", "Rosenheim", "Landshut", "Ingolstadt"],
    streets: ["Leopoldstraße", "Sendlinger Straße", "Bahnhofplatz", "Marienplatz", "Isartorplatz", "Rindermarkt"],
  },
  sentences: [
    "Die Kampagne richtet sich an junge Familien in der Region und setzt auf einen warmen, nahbaren Ton.",
    "Das Key Visual verbindet Produktfoto und Handschrift; die Farbwelt folgt dem Herbstlaub.",
    "Für Social Media entstehen Varianten im Format 4:5 und 9:16, jeweils mit und ohne Text.",
    "Die Abstimmung mit dem Kunden erfolgt in zwei Korrekturschleifen.",
    "Druckdaten werden als PDF/X-4 mit 3 mm Beschnitt geliefert.",
    "Bildrechte sind für zwölf Monate in Deutschland, Österreich und der Schweiz lizenziert.",
    "Der Claim wird in zwei Varianten getestet; die Entscheidung trifft der Vorstand.",
    "Die Mediaplanung sieht drei Flights zwischen Oktober und Dezember vor.",
    "Für Rückfragen stehen wir Ihnen gerne zur Verfügung.",
    "Fremdleistungen werden mit einem Handlingaufschlag von zehn Prozent weiterberechnet.",
    "Die Reinzeichnung erfolgt nach Freigabe des finalen Layouts.",
    "Alle offenen Dateien werden nach Projektabschluss übergeben.",
  ],
  positions: ["Konzeption und Strategie", "Gestaltung Key Visual", "Reinzeichnung Plakat", "Text und Claim", "Bildrechte Fotografie", "Druck (Fremdleistung)", "Projektmanagement", "Korrekturschleife", "Social-Ads-Einrichtung", "Animation 15 s", "Reporting"],
  units: ["Std", "Psch", "Stk", "Tag"],
  docTable: {
    head: () => ["Format", "Breite", "Höhe", "Auflage"],
    row: (seed, r) => [["Plakat 18/1", "Anzeige 1/1", "Post 4:5", "Story 9:16"][(seed + r) % 4]!, `${[356, 210, 1080, 1080][(seed + r) % 4]}`, `${[252, 297, 1350, 1920][(seed + r) % 4]}`, `${(r * 250 + seed % 7 * 50).toLocaleString("de-DE")}`],
  },
  samples: () => ({
    downloads: [
      { name: "Briefing_Kunde_v2.pdf", mime: "application/pdf", size: 612_004, content: gen("pdf", 341, "Briefing"), days: -1 },
      { name: "Stockfoto_Bergwiese.jpg", mime: "image/jpeg", size: 7_210_118, content: gen("photo", 342), days: -2 },
      { name: "Schriftlizenz_Rechnung.pdf", mime: "application/pdf", size: 88_204, content: gen("pdf", 343, "Rechnung Schriftlizenz"), days: -6 },
    ],
    desktop: [callNotes(), { name: "Timing_Kampagnen.xlsx", mime: XLSX, size: 28_014, content: gen("sheet", 344, "Timing"), days: -1 }],
    documents: [coverLetter(), { name: "Agenturpreisliste 2026.pdf", mime: "application/pdf", size: 180_420, content: gen("pdf", 345, "Agenturpreisliste"), days: -45 }],
    pictures: [
      { name: "Moodboard_Scan_01.jpg", mime: "image/jpeg", size: 2_412_330, content: gen("photo", 346), days: -3 },
      { name: "Moodboard_Scan_02.jpg", mime: "image/jpeg", size: 2_287_102, content: gen("photo", 347), days: -3 },
    ],
    custom: [],
  }),
};

// ---------------------------------------------------------------- Standardbüro englisch

const STANDARD_EN: DemoProfile = {
  ...STANDARD,
  locale: "en-US",
  sheetHead: EN_SHEET,
  tagline: "Publicly appointed surveyor",
  // Englische Beispieldaten: englische Orte und Straßen wie Kendall & Partners (Ashcombe), keine deutschen Gemarkungen
  plan: {
    title: "Site plan",
    areaLabel: "District",
    areas: ["Ashcombe", "Merefield", "Reedon", "Kirkby Vale", "Greenhow", "Thornbury"],
    streets: ["Sunnyside Road", "Waterside", "Mill Lane", "Lime Grove", "Church Square", "Market Street", "Station Road", "Valley View"],
  },
  sentences: [
    "The survey was carried out with a total station and a GNSS receiver in ETRS89/UTM.",
    "The boundary points were located on site and compared with the records of the land register.",
    "No deviations beyond the permitted tolerances were found.",
    "Heights refer to the manhole cover in the pavement, DHHN2016 height system.",
    "The results are shown in the enclosed site plan.",
    "Please do not hesitate to contact us with any questions.",
    "The building corners were surveyed by polar method and checked twice.",
    "Trees with a girth above 80 cm are recorded with their crown diameter.",
    "The setback areas required by the building code are met.",
    "After review, the documents will be sent to the survey office.",
    "The setting-out was based on the approved site plan.",
    "The client was informed of the result on site.",
  ],
  positions: ["Site survey", "Site plan for planning application", "Setting out profile boards", "Sewer height survey", "Land registry fees", "Field travel costs", "Boundary determination", "Survey sketch", "Building survey", "Copies and extracts", "Expenses, flat rate"],
  units: ["h", "flat", "pc", "km", "m²"],
  docTable: { row: surveyRow("en-US"), head: () => ["Point", "Easting", "Northing", t("files.height")] },
  samples: () => ({
    downloads: [
      { name: "Site_plan_draft_v3.pdf", mime: "application/pdf", size: 1_842_331, content: gen("plan", 301, "Site plan"), days: -1 },
      { name: "Quote_building_authority_fees.pdf", mime: "application/pdf", size: 412_009, content: gen("pdf", 302, "Fees"), days: -2 },
      { name: "Coordinate_list_export.csv", mime: "text/csv", size: 18_220, content: { type: "text", text: "Point;Easting;Northing;Height\n1001;4468211.32;5333120.88;512.40\n1002;4468230.10;5333101.45;511.92\n" }, days: -3 },
      { name: "Site_north_side.jpg", mime: "image/jpeg", size: 3_310_552, content: gen("photo", 303), days: -5 },
      { name: "Land_register_extract_plot_412.pdf", mime: "application/pdf", size: 655_104, content: gen("pdf", 304, "Land register"), days: -9 },
    ],
    desktop: [callNotes(), { name: "Survey_log_draft.xlsx", mime: XLSX, size: 48_311, content: gen("sheet", 311), days: -1 }],
    documents: [coverLetter(), { name: "Price list 2026.pdf", mime: "application/pdf", size: 220_118, content: gen("pdf", 322, "Price list"), days: -60 }],
    pictures: STANDARD.samples().pictures,
    custom: [],
  }),
};

// ---------------------------------------------------------------- Allgemeines Büro (`?seed=allgemein`, Webseite)

const GENERAL: DemoProfile = {
  flavor: "allgemein",
  locale: "de-DE",
  sheetHead: DE_SHEET,
  tagline: "Projekt- und Eventmanagement",
  plan: {
    title: "Raumplan",
    areaLabel: "Standort",
    areas: ["Talheim", "Seefelden", "Oberried", "Kirchberg", "Grünau", "Lindach"],
    streets: ["Sonnenhalde", "Uferweg", "Am Mühlbach", "Lindenweg", "Kirchplatz", "Marktstraße", "Bahnhofstraße", "Talblick"],
  },
  sentences: [
    "Der Umzug erfolgt in zwei Abschnitten, damit der Betrieb ohne Unterbrechung weiterläuft.",
    "Die Arbeitsplätze werden nach dem abgestimmten Raumplan eingerichtet.",
    "Abweichungen vom vereinbarten Zeitplan haben sich nicht ergeben.",
    "Netzwerk und Telefon werden vor dem Einzug geprüft.",
    "Die Ergebnisse sind im beigefügten Plan dargestellt.",
    "Für Rückfragen stehen wir Ihnen gerne zur Verfügung.",
    "Die Angebote von drei Anbietern wurden verglichen und bewertet.",
    "Die Gästeliste wird zwei Wochen vor der Veranstaltung abgeschlossen.",
    "Das Budget wird eingehalten; Mehrkosten entstehen nur nach Freigabe.",
    "Die Unterlagen gehen nach Prüfung an den Auftraggeber.",
    "Die Umsetzung erfolgt auf Grundlage des freigegebenen Konzepts.",
    "Der Auftraggeber wurde vor Ort über den Stand informiert.",
  ],
  positions: ["Projektleitung", "Konzept und Planung", "Organisation vor Ort", "Abstimmung mit Dienstleistern", "Catering (Fremdleistung)", "Fahrtkosten", "Raummiete", "Technik und Aufbau", "Druck und Material", "Dokumentation", "Nebenkosten pauschal"],
  units: ["Std", "Psch", "Stk", "km", "Tag"],
  docTable: {
    head: () => ["Pos.", "Leistung", "Menge", "Betrag €"],
    row: (seed, r) => [String(r), ["Konzept", "Organisation", "Technik", "Material"][(seed + r) % 4]!, String(1 + ((seed + r) % 5)), (180 + ((seed * 7 + r * 13) % 40) * 25).toLocaleString("de-DE")],
  },
  samples: () => ({
    downloads: [
      { name: "Angebot_Umzugsfirma_v2.pdf", mime: "application/pdf", size: 612_004, content: gen("pdf", 351, "Angebot Umzug"), days: -1 },
      { name: "Raumplan_Entwurf.pdf", mime: "application/pdf", size: 1_842_331, content: gen("plan", 352, "Raumplan"), days: -2 },
      { name: "Teilnehmerliste_Export.csv", mime: "text/csv", size: 6_220, content: { type: "text", text: "Name;Firma;Zusage\nSandra Engel;Engel & Söhne;ja\nKlaus Wendler;Holzbau Wendler;offen\n" }, days: -3 },
      { name: "Messestand_Entwurf.jpg", mime: "image/jpeg", size: 3_310_552, content: gen("photo", 353), days: -5 },
      { name: "Mietvertrag_Entwurf.pdf", mime: "application/pdf", size: 655_104, content: gen("pdf", 354, "Mietvertrag"), days: -9 },
    ],
    desktop: [callNotes(), { name: "Budget_Entwurf.xlsx", mime: XLSX, size: 48_311, content: gen("sheet", 355), days: -1 }],
    documents: [coverLetter(), { name: "Preisliste 2026.pdf", mime: "application/pdf", size: 220_118, content: gen("pdf", 356, "Preisliste"), days: -60 }],
    pictures: [
      { name: "IMG_5120.jpg", mime: "image/jpeg", size: 4_012_330, content: gen("photo", 357), days: -4 },
      { name: "IMG_5121.jpg", mime: "image/jpeg", size: 3_887_102, content: gen("photo", 358), days: -4 },
    ],
    custom: [],
  }),
};

// Englisch ein Büro in England (Kendall & Partners, Ashcombe): englische Orte und Straßen, Pfund, britische Formate
const GENERAL_EN: DemoProfile = {
  ...GENERAL,
  locale: "en-GB",
  sheetHead: GB_SHEET,
  tagline: "Project and event management",
  plan: {
    title: "Room plan",
    areaLabel: "Location",
    areas: ["Ashcombe", "Merefield", "Reedon", "Kirkby Vale", "Greenhow", "Thornbury"],
    streets: ["Sunnyside Road", "Waterside", "Mill Lane", "Lime Grove", "Church Square", "Market Street", "Station Road", "Valley View"],
  },
  sentences: [
    "The move takes place in two stages so that work can go on without interruption.",
    "The workstations are set up according to the agreed room plan.",
    "There have been no deviations from the agreed schedule.",
    "Network and phones are tested before moving in.",
    "The results are shown in the enclosed plan.",
    "Please do not hesitate to contact us with any questions.",
    "Quotes from three suppliers were compared and assessed.",
    "The guest list closes two weeks before the event.",
    "The budget is kept; extra costs arise only after approval.",
    "After review, the documents go to the client.",
    "Implementation follows the approved concept.",
    "The client was briefed on progress on site.",
  ],
  positions: ["Project management", "Concept and planning", "On-site organisation", "Coordination with suppliers", "Catering (third party)", "Travel costs", "Room hire", "Equipment and set-up", "Print and materials", "Documentation", "Expenses, flat rate"],
  units: ["h", "flat", "pc", "km", "day"],
  docTable: {
    head: () => ["No.", "Service", "Qty", "Amount £"],
    row: (seed, r) => [String(r), ["Concept", "Organisation", "Equipment", "Materials"][(seed + r) % 4]!, String(1 + ((seed + r) % 5)), (180 + ((seed * 7 + r * 13) % 40) * 25).toLocaleString("en-GB")],
  },
  samples: () => ({
    downloads: [
      { name: "Quote_movers_v2.pdf", mime: "application/pdf", size: 612_004, content: gen("pdf", 351, "Quote for the move"), days: -1 },
      { name: "Room_plan_draft.pdf", mime: "application/pdf", size: 1_842_331, content: gen("plan", 352, "Room plan"), days: -2 },
      { name: "Guest_list_export.csv", mime: "text/csv", size: 6_220, content: { type: "text", text: "Name;Company;Reply\nSandra Ellis;Ellis & Sons;yes\nKevin Wendell;Wendell Timber;open\n" }, days: -3 },
      { name: "Trade_fair_stand_draft.jpg", mime: "image/jpeg", size: 3_310_552, content: gen("photo", 353), days: -5 },
      { name: "Lease_draft.pdf", mime: "application/pdf", size: 655_104, content: gen("pdf", 354, "Lease"), days: -9 },
    ],
    desktop: [callNotes(), { name: "Budget_draft.xlsx", mime: XLSX, size: 48_311, content: gen("sheet", 355), days: -1 }],
    documents: [coverLetter(), { name: "Price list 2026.pdf", mime: "application/pdf", size: 220_118, content: gen("pdf", 356, "Price list"), days: -60 }],
    pictures: GENERAL.samples().pictures,
    custom: [],
  }),
};

const PROFILES: Record<DemoFlavor, Record<"de" | "en", DemoProfile>> = {
  standard: { de: STANDARD, en: STANDARD_EN },
  agentur: { de: AGENTUR, en: AGENTUR },
  allgemein: { de: GENERAL, en: GENERAL_EN },
};

export function demoProfile(flavor: DemoFlavor | undefined, lang: State["demoLang"] = "de"): DemoProfile {
  return (PROFILES[flavor ?? "standard"] ?? PROFILES.standard)[lang ?? "de"];
}
