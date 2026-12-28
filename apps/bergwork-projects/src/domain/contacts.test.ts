import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { projectContacts } from "./selectors";
import { resolve } from "./templates";
import {
  assignToProject,
  confirmContact,
  contactReferences,
  createContact,
  deleteContact,
  dismissSuggestion,
  mailsWith,
  mergeCandidates,
  mergeContacts,
  removeFromProject,
  rolesOf,
  setContactRole,
  visibleContacts,
} from "./contacts";

describe("Kontakte", () => {
  it("Vorschläge aus Mails sind ungeprüft und lassen sich bestätigen oder verwerfen", () => {
    const s = seed();
    const suggested = s.contacts.filter((c) => c.status === "suggested");
    expect(suggested.length).toBeGreaterThan(0);
    const [a, b] = suggested;
    confirmContact(s, a!.id);
    expect(s.contacts.find((c) => c.id === a!.id)!.status).toBe("confirmed");
    dismissSuggestion(s, b!.id);
    expect(s.contacts.some((c) => c.id === b!.id)).toBe(false);
    // bestätigte Kontakte werden nicht über „verwerfen“ gelöscht
    dismissSuggestion(s, "c-roth");
    expect(s.contacts.some((c) => c.id === "c-roth")).toBe(true);
  });

  it("führt zusammen und übernimmt Rollen", () => {
    const s = seed();
    const buchhaltung = s.contacts.find((c) => c.emails.includes("buchhaltung@wohnbau-seeblick.example"))!;
    expect(mergeCandidates(s, buchhaltung.id)[0]!.id).toBe("c-feld");
    setContactRole(s, "p-waldterrassen", buchhaltung.id, "rechnungsempfaenger");
    mergeContacts(s, "c-feld", buchhaltung.id);
    const feld = s.contacts.find((c) => c.id === "c-feld")!;
    expect(feld.emails).toContain("buchhaltung@wohnbau-seeblick.example");
    expect(s.contacts.some((c) => c.id === buchhaltung.id)).toBe(false);
    expect(rolesOf(s, "p-waldterrassen", "c-feld").map((r) => r.key).sort()).toEqual(["auftraggeber", "rechnungsempfaenger"]);
  });

  it("Rollen setzen wirkt auf f{rollen…}", () => {
    const s = seed();
    const id = createContact(s, { name: "Bea Neumann", organization: "Neumann Planung", emails: ["b.neumann@neumann-planung.example"], projectId: "p-uferbogen", roleKey: "architekt" });
    const p = s.projects.find((x) => x.id === "p-uferbogen")!;
    // Rolle existiert in der Vorlage nicht zwingend – dann nur Projektkontakt
    if (p.roles.some((r) => r.key === "architekt")) expect(resolve("f{rollen.architekt.name}", { project: p, state: s }).text).toBe("Bea Neumann");
    setContactRole(s, "p-uferbogen", id, "auftraggeber");
    expect(resolve("f{rollen.auftraggeber.name}", { project: p, state: s }).text).toBe("Bea Neumann");
    // bisherige Auftraggeberin bleibt Projektkontakt
    expect(projectContacts(s, "p-uferbogen").map((c) => c.id)).toContain("c-sommer");
  });

  it("Projekt entfernen löscht den Kontakt nicht; Löschen löst Rollen", () => {
    const s = seed();
    expect(contactReferences(s, "c-amt").length).toBeGreaterThan(1);
    removeFromProject(s, "c-roth", "p-sonnenhain");
    expect(s.contacts.some((c) => c.id === "c-roth")).toBe(true);
    expect(projectContacts(s, "p-sonnenhain").some((c) => c.id === "c-roth")).toBe(false);
    assignToProject(s, "c-roth", "p-sonnenhain");
    expect(projectContacts(s, "p-sonnenhain").some((c) => c.id === "c-roth")).toBe(true);
    deleteContact(s, "c-amt");
    expect(s.projects.every((p) => p.roles.every((r) => !r.contactIds.includes("c-amt")))).toBe(true);
  });

  it("Sichtbarkeit und Mails mit Kontakt", () => {
    const s = seed();
    expect(visibleContacts(s, "personal").some((c) => c.id === "c-sauter")).toBe(true);
    expect(visibleContacts(s, "company").some((c) => c.id === "c-sauter")).toBe(false);
    const mails = mailsWith(s, ["c.lenz@studio-lenz.example"], ["mb-alex"]);
    expect(mails.length).toBe(3);
    expect(mails[0]!.date >= mails[1]!.date).toBe(true);
  });
});
