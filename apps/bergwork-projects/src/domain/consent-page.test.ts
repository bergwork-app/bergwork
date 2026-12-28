// Freigabe-Seite nach Admin-Zustimmung (Punkt 63): eine Konstante je Sprache, beide müssen gleich stehen.
import { describe, expect, it } from "vitest";
import { BERGWORK_CLIENT_ID, CONSENT_PAGE_LIVE, CONSENT_PAGE_URL, adminConsentUrl, consentRedirect } from "./access";

describe("Rücksprung nach der Admin-Zustimmung", () => {
  it("IT-Link nutzt die Freigabe-Seite genau dann, wenn sie freigeschaltet ist", () => {
    const url = new URL(adminConsentUrl({ clientId: BERGWORK_CLIENT_ID, tenant: "contoso.example" }));
    expect(url.searchParams.get("redirect_uri")).toBe(CONSENT_PAGE_LIVE ? CONSENT_PAGE_URL : "http://localhost");
    expect(consentRedirect()).toBe(url.searchParams.get("redirect_uri"));
  });
});

describe("Freigabe-Seite ist an (0.1.17)", () => {
  it("der IT-Link führt nach der Zustimmung auf https://bergwork.app/freigabe", () => {
    expect(CONSENT_PAGE_LIVE).toBe(true);
    const url = new URL(adminConsentUrl({ clientId: BERGWORK_CLIENT_ID, tenant: "contoso.example" }));
    expect(url.searchParams.get("redirect_uri")).toBe("https://bergwork.app/freigabe");
    expect(url.pathname).toBe("/contoso.example/v2.0/adminconsent");
  });

  it("eigene App-Registrierung der Firma bleibt bei localhost (kennt die Seite nicht, sonst AADSTS50011)", () => {
    const url = new URL(adminConsentUrl({ clientId: "11111111-2222-3333-4444-555555555555", tenant: "contoso.example" }));
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost");
  });
});

