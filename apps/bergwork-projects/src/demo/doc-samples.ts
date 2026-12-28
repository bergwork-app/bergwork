// Beispiel-Dokumentvorlagen (DOCX mit f{}-Platzhaltern) für „Neu aus Vorlage …“ in den Beispielmandanten. Der Inhalt
// entsteht erst beim Lesen (`blobs.ts`, Schlüssel `sample:docx:<name>`), damit die Beispieldaten synchron bleiben.
// Daten wie domain/seed*.ts, Platzhalter absichtlich teils über mehrere Läufe verteilt (wie Word sie speichert). Englisch
// und das allgemeine Büro haben eigene Vorlagen (`.en`, `.allgemein`, `.allgemein.en`; Schlüssel aus seed-texts).

import { buildDocx } from "../domain/docx-fill";

// i18n-ignore-start – Beispieldaten (Nutzerdaten)
const SAMPLES: Record<string, Parameters<typeof buildDocx>[0]> = {
  anschreiben: [
    "f{unternehmen.name}",
    "",
    "f{rollen.auftraggeber.name}",
    "f{rollen.auftraggeber.anschrift}",
    "",
    { runs: ["Projekt ", "f{projekt.", "nummer}", " – f{projekt.name}"], bold: true },
    "",
    "Sehr geehrte Damen und Herren,",
    { runs: ["vielen Dank für Ihre Anfrage zum Objekt ", "f{variablen.", "adresse}", "."] },
    "Mit freundlichen Grüßen",
    "f{ich.name}",
    "f{heute}",
  ],
  auftragsbestaetigung: [
    { runs: ["Auftragsbestätigung ", "f{projekt.titel}"], bold: true },
    "",
    "Auftraggeber: f{rollen.auftraggeber.name}",
    { runs: ["Gemarkung f{variablen.gemarkung}, Flurstück ", "f{variablen.flu", "rstueck}"] },
    "Auftragswert: f{variablen.auftragswert}",
    "Voraussichtliche Abgabe: f{variablen.abgabe}",
    "",
    "Bearbeitung: f{rollen.lead.name}, f{rollen.lead.email}",
    "f{unternehmen.name}, f{heute}",
  ],
  briefing: [
    { runs: ["Briefing ", "f{projekt.name}"], bold: true },
    "Kunde: f{rollen.kunde.organisation}",
    "Ansprechpartner: f{rollen.kunde.name}",
    "Projektleitung: f{rollen.lead.name}",
    "Stand: f{heute}",
  ],
  "anschreiben.en": [
    "f{company.name}",
    "",
    "f{roles.auftraggeber.name}",
    "f{roles.auftraggeber.address}",
    "",
    { runs: ["Project ", "f{project.", "number}", " – f{project.name}"], bold: true },
    "",
    "Dear Sir or Madam,",
    { runs: ["Thank you for your enquiry about the property at ", "f{variables.", "adresse}", "."] },
    "Kind regards",
    "f{me.name}",
    "f{today}",
  ],
  "auftragsbestaetigung.en": [
    { runs: ["Order confirmation ", "f{project.title}"], bold: true },
    "",
    "Client: f{roles.auftraggeber.name}",
    { runs: ["District f{variables.gemarkung}, parcel ", "f{variables.flu", "rstueck}"] },
    "Order value: f{variables.auftragswert}",
    "Expected delivery: f{variables.abgabe}",
    "",
    "Handled by: f{roles.lead.name}, f{roles.lead.email}",
    "f{company.name}, f{today}",
  ],
  "anschreiben.allgemein": [
    "f{unternehmen.name}",
    "",
    "f{rollen.auftraggeber.name}",
    "f{rollen.auftraggeber.anschrift}",
    "",
    { runs: ["Projekt ", "f{projekt.", "nummer}", " – f{projekt.name}"], bold: true },
    "",
    "Sehr geehrte Damen und Herren,",
    { runs: ["vielen Dank für Ihre Anfrage zu ", "f{projekt.", "name}", "."] },
    "Mit freundlichen Grüßen",
    "f{ich.name}",
    "f{heute}",
  ],
  "auftragsbestaetigung.allgemein": [
    { runs: ["Auftragsbestätigung ", "f{projekt.titel}"], bold: true },
    "",
    "Auftraggeber: f{rollen.auftraggeber.name}",
    { runs: ["Standort f{variablen.standort}, Bestellnummer ", "f{variablen.bestell", "nummer}"] },
    "Budget: f{variablen.budget}",
    "Termin: f{variablen.termin}",
    "",
    "Ansprechpartner: f{rollen.lead.name}, f{rollen.lead.email}",
    "f{unternehmen.name}, f{heute}",
  ],
  "anschreiben.allgemein.en": [
    "f{company.name}",
    "",
    "f{roles.auftraggeber.name}",
    "f{roles.auftraggeber.address}",
    "",
    { runs: ["Project ", "f{project.", "number}", " – f{project.name}"], bold: true },
    "",
    "Dear Sir or Madam,",
    { runs: ["Thank you for your enquiry about ", "f{project.", "name}", "."] },
    "Kind regards",
    "f{me.name}",
    "f{today}",
  ],
  "auftragsbestaetigung.allgemein.en": [
    { runs: ["Order confirmation ", "f{project.title}"], bold: true },
    "",
    "Client: f{roles.auftraggeber.name}",
    { runs: ["Location f{variables.standort}, PO number ", "f{variables.bestell", "nummer}"] },
    "Budget: f{variables.budget}",
    "Date: f{variables.termin}",
    "",
    "Your contact: f{roles.lead.name}, f{roles.lead.email}",
    "f{company.name}, f{today}",
  ],
};
// i18n-ignore-end

export function sampleBlob(key: string): Blob | undefined {
  const name = key.replace(/^sample:docx:/, "");
  const data = SAMPLES[name];
  return data ? new Blob([buildDocx(data) as BlobPart], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }) : undefined;
}
