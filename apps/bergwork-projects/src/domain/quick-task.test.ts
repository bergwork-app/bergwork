import { describe, expect, it } from "vitest";
import { parseQuickTask } from "./quick-task";

const people = [
  { id: "u-lukas", name: "Lukas Brandt" },
  { id: "u-jana", name: "Jana Hoffmann" },
  { id: "u-jan", name: "Jan Berger" },
];
// Montag, 23.11.2026
const NOW = new Date(2026, 10, 23, 10, 12);

describe("Schnelleingabe: Erkanntes aus dem Text", () => {
  it("erkennt „morgen“ und „@Lukas“, Titel ohne die Stellen", () => {
    const r = parseQuickTask("Teilungsplan ans Amt schicken morgen @Lukas", people, new Set(), NOW);
    expect(r.title).toBe("Teilungsplan ans Amt schicken");
    expect(r.due).toMatchObject({ key: "2026-11-24", token: "morgen" });
    expect(r.person).toMatchObject({ id: "u-lukas", token: "@Lukas" });
  });

  it("Wochentag ausgeschrieben = nächster dieser Tag (heute gesagt: der kommende)", () => {
    expect(parseQuickTask("Abgabe freitag", people, new Set(), NOW).due?.key).toBe("2026-11-27");
    expect(parseQuickTask("Abgabe Montag", people, new Set(), NOW).due?.key).toBe("2026-11-30");
    expect(parseQuickTask("Call friday", people, new Set(), NOW).due?.key).toBe("2026-11-27");
  });

  it("Datum „28.11.“, mit Jahr, und vergangene Daten ohne Jahr im nächsten Jahr", () => {
    expect(parseQuickTask("Messung 28.11.", people, new Set(), NOW).due?.key).toBe("2026-11-28");
    expect(parseQuickTask("Messung 3.2.2027", people, new Set(), NOW).due?.key).toBe("2027-02-03");
    expect(parseQuickTask("Messung 1.3.", people, new Set(), NOW).due?.key).toBe("2027-03-01");
    expect(parseQuickTask("Messung 31.2.", people, new Set(), NOW).due).toBeUndefined();
  });

  it("rät nicht: Teilwörter, Abkürzungen und mehrdeutige Namen bleiben Text", () => {
    const r = parseQuickTask("Morgenrunde so vorbereiten mit @Ja", people, new Set(), NOW);
    expect(r.due).toBeUndefined();
    expect(r.person).toBeUndefined();
    expect(r.title).toBe("Morgenrunde so vorbereiten mit @Ja");
  });

  it("ganzer Name eindeutig, auch bei ähnlichen Vornamen", () => {
    expect(parseQuickTask("Plan an @Jan Berger", people, new Set(), NOW).person?.id).toBe("u-jan");
    expect(parseQuickTask("Plan an @Jana", people, new Set(), NOW).person?.id).toBe("u-jana");
  });

  it("verworfene Stelle (×) bleibt im Titel und wird nicht mehr erkannt", () => {
    const r = parseQuickTask("Bericht morgen fertig", people, new Set(["morgen"]), NOW);
    expect(r.due).toBeUndefined();
    expect(r.title).toBe("Bericht morgen fertig");
  });
});

describe("Schnelleingabe: Projekt aus dem Text („#…“)", () => {
  const projects = [
    { id: "p-sonnenhain", name: "Neubau Sonnenhain", number: "26-014" },
    { id: "p-riedweg", name: "Teilung Riedweg", number: "26-021" },
    { id: "p-ried", name: "Grenzfeststellung Riedel", number: "" },
    { id: "p-alt", name: "Lageplan Uferbogen", number: "25-014" },
  ];

  it("„Grenzpunkte morgen @Lukas #25-014“: Datum, Person und Projekt, Titel ohne die Stellen", () => {
    const r = parseQuickTask("Grenzpunkte morgen @Lukas #25-014", people, new Set(), NOW, projects);
    expect(r.title).toBe("Grenzpunkte");
    expect(r.due?.key).toBe("2026-11-24");
    expect(r.person?.id).toBe("u-lukas");
    expect(r.project).toMatchObject({ id: "p-alt", token: "#25-014" });
  });

  it("Nummer auch ohne Trennzeichen, Name über einen Wortanfang", () => {
    expect(parseQuickTask("Plan #26014", people, new Set(), NOW, projects).project?.id).toBe("p-sonnenhain");
    expect(parseQuickTask("Plan #sonnen.", people, new Set(), NOW, projects).project?.id).toBe("p-sonnenhain");
  });

  it("Suchform der App: Umlaute in beiden Schreibweisen, ß = ss", () => {
    const more = [...projects, { id: "p-muehle", name: "Vermessung Mühlenstraße", number: "" }];
    expect(parseQuickTask("Plan #muehlen", people, new Set(), NOW, more).project?.id).toBe("p-muehle");
    expect(parseQuickTask("Plan #muhlenstrasse", people, new Set(), NOW, more).project?.id).toBe("p-muehle");
  });

  it("Nummer vorn im Namen ohne Nummernfeld („25-002 Testprojekt Beta“)", () => {
    const folders = [
      { id: "p-a", name: "25-001 Testprojekt Alpha", number: "" },
      { id: "p-b", name: "25-002 Testprojekt Beta", number: "" },
    ];
    const r = parseQuickTask("Grenzpunkte morgen @Lukas #25-002", people, new Set(), NOW, folders);
    expect(r.project?.id).toBe("p-b");
    expect(r.title).toBe("Grenzpunkte");
    expect(parseQuickTask("Plan #25-00", people, new Set(), NOW, folders).project).toBeUndefined();
  });

  it("rät nicht: mehrdeutig („#Ried“), unbekannt, ohne Projektliste oder verworfen bleibt es Text", () => {
    expect(parseQuickTask("Plan #Ried", people, new Set(), NOW, projects).project).toBeUndefined();
    expect(parseQuickTask("Plan #99-999", people, new Set(), NOW, projects).title).toBe("Plan #99-999");
    expect(parseQuickTask("Plan #26-014", people, new Set(), NOW).project).toBeUndefined();
    const r = parseQuickTask("Plan #26-014", people, new Set(["#26-014"]), NOW, projects);
    expect(r.project).toBeUndefined();
    expect(r.title).toBe("Plan #26-014");
  });
});
