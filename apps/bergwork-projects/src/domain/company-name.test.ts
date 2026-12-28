// Firmenname aus Microsoft 365 statt Platzhalter (Rückmeldung 24.11.2026: es steht noch „Mein Unternehmen“ da statt des
// Firmennamens)
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { applyDocCompanyName, applyOrganizationName, companyNameForDoc, PLACEHOLDER_COMPANY_NAMES, setCompanyName } from "./company-name";
import { onboardingDe, onboardingEn } from "../i18n/onboarding";

const fresh = (name = "Mein Unternehmen") => {
  const s = seed();
  s.company = { ...s.company, name };
  delete s.company.nameSource;
  delete s.company.orgName;
  return s;
};

describe("Firmenname", () => {
  it("Platzhalter beider Sprachen stimmen mit dem Katalog überein", () => {
    expect(PLACEHOLDER_COMPANY_NAMES).toEqual([onboardingDe["localMode.companyName"], onboardingEn["localMode.companyName"]]);
  });

  it("Platzhalter → Name aus Microsoft 365, Herkunft sichtbar, nicht in einrichtung.json", () => {
    const s = fresh();
    applyOrganizationName(s, "Vermessungsbüro Muster");
    expect(s.company.name).toBe("Vermessungsbüro Muster");
    expect(s.company.nameSource).toBe("microsoft");
    expect(companyNameForDoc(s)).toBe("");
  });

  it("Platzhalter aus einer älteren einrichtung.json gewinnt nicht gegen Microsoft 365", () => {
    const s = fresh();
    applyOrganizationName(s, "Vermessungsbüro Muster");
    applyDocCompanyName(s, "Mein Unternehmen");
    applyDocCompanyName(s, "");
    expect(s.company.name).toBe("Vermessungsbüro Muster");
  });

  it("vom Verwalter gesetzter Name gilt für alle und bleibt, auch wenn Microsoft 365 anders heißt", () => {
    const s = fresh();
    applyOrganizationName(s, "Vermessungsbüro Muster");
    setCompanyName(s, "Muster Vermessung");
    expect(s.company.nameSource).toBeUndefined();
    expect(companyNameForDoc(s)).toBe("Muster Vermessung");
    applyOrganizationName(s, "Vermessungsbüro Muster");
    expect(s.company.name).toBe("Muster Vermessung");
    // ein Kollege liest die Einrichtung
    const other = fresh();
    applyOrganizationName(other, "Vermessungsbüro Muster");
    applyDocCompanyName(other, companyNameForDoc(s));
    expect(other.company.name).toBe("Muster Vermessung");
    expect(other.company.nameSource).toBeUndefined();
  });

  it("leer bzw. wie in Microsoft 365 → zurück zum Namen aus Microsoft 365", () => {
    const s = fresh();
    applyOrganizationName(s, "Vermessungsbüro Muster");
    setCompanyName(s, "Muster Vermessung");
    setCompanyName(s, "  ");
    expect(s.company.name).toBe("Vermessungsbüro Muster");
    expect(s.company.nameSource).toBe("microsoft");
  });

  it("ein echter Name (Beispieldaten, ältere Einrichtung) wird nicht vom Organisationsnamen überschrieben", () => {
    const s = fresh("Huber Ingenieure");
    applyOrganizationName(s, "Vermessungsbüro Muster");
    expect(s.company.name).toBe("Huber Ingenieure");
  });
});
