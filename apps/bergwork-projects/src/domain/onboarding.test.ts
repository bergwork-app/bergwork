import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { canManageCompany, confirmOneDrive, hasRight, personalSetupOf, timeTrackingEnabled } from "./onboarding";
import { availableMailboxes, canConsent, companySteps, completeCompanySetup, completePersonalSetup, grantConsent, includedMailboxIds, needsOnboarding, personalSteps, revokeConsent, rightHolders, setRightPolicy, toggleCalendar, toggleMailbox, toggleRightPerson } from "./onboarding-setup";
import { companySetup } from "./workspace";

const person = (s: ReturnType<typeof seed>, id: string) => s.people.find((p) => p.id === id);

describe("Rollen aus Microsoft", () => {
  it("Zustimmung nur Global-Admin, Einrichtung auch Team-Besitzer", () => {
    const s = seed();
    expect(canConsent(person(s, "u-tobias"))).toBe(true);
    expect(canConsent(person(s, "u-alex"))).toBe(false);
    expect(canManageCompany(person(s, "u-alex"))).toBe(true);
    expect(canManageCompany(person(s, "u-jana"))).toBe(false);
  });

  it("Bergwork-Rechte folgen der Richtlinie des Chefs", () => {
    const s = seed();
    expect(rightHolders(s, "createProjects").length).toBe(5);
    expect(rightHolders(s, "editTemplates").map((p) => p.id).sort()).toEqual(["u-alex", "u-tobias"]);
    setRightPolicy(s, "createProjects", "selected");
    expect(hasRight(s, "createProjects", "u-jana")).toBe(false);
    expect(hasRight(s, "createProjects", "u-tobias")).toBe(true); // Global-Admin immer
    toggleRightPerson(s, "createProjects", "u-jana", true);
    expect(hasRight(s, "createProjects", "u-jana")).toBe(true);
    toggleRightPerson(s, "createProjects", "u-jana", false);
    expect(hasRight(s, "createProjects", "u-jana")).toBe(false);
    setRightPolicy(s, "createProjects", "owners");
    expect(rightHolders(s, "createProjects").map((p) => p.id).sort()).toEqual(["u-alex", "u-tobias"]);
  });
});

describe("Einrichtung Unternehmen", () => {
  it("Beispieldaten gelten als eingerichtet", () => {
    const s = seed();
    expect(companySetup(s).completedAt).toBeTruthy();
    expect(companySteps(s).every((x) => x.state === "done")).toBe(true);
    expect(needsOnboarding(s)).toBeNull();
  });

  it("ohne Zustimmung bleibt alles einrichtbar (Zustimmung optional); Zustimmung braucht Global-Admin", () => {
    const s = seed();
    revokeConsent(s);
    expect(companySteps(s)[0]!.state).toBe("open");
    expect(companySteps(s).some((x) => x.state === "blocked")).toBe(false);
    expect(needsOnboarding(s)).toBe("company");
    expect(grantConsent(s, "u-alex")).toMatch(/Globaler Administrator/);
    expect(grantConsent(s, "u-tobias", new Date("2026-11-11T08:00:00Z"))).toBeNull();
    expect(companySetup(s).consentBy).toBe("u-tobias");
    expect(completeCompanySetup(s, "u-alex")).toBeNull();
    expect(needsOnboarding(s)).toBeNull();
  });

  it("Standardwerte, solange nichts gespeichert ist (ältere Stände)", () => {
    const s = seed();
    delete s.setup;
    expect(companySetup(s).projectsStorage.library).toBe("Dokumente");
    expect(companySetup(s).attachmentRule.path).toBe("*Eingang*/{Datum} - {Absender}");
    expect(hasRight(s, "createProjects", "u-lukas")).toBe(true);
  });
});

describe("Einrichtung persönlich", () => {
  it("OneDrive bestätigen, Postfächer und Kalender, Stempeluhr", () => {
    const s = seed();
    delete s.personalSetup;
    expect(needsOnboarding(s)).toBe("personal");
    // ohne Einrichtung: dieselben Werte, die gezeigt werden und beim Anlegen gespeichert würden (domain/personal-setup.ts)
    expect(personalSetupOf(s).mailboxIds).toEqual(["mb-alex", "mb-info"]);
    expect(includedMailboxIds(s)).toEqual(["mb-alex", "mb-info"]);
    expect(availableMailboxes(s, "u-lukas").map((m) => m.id)).toEqual(["mb-lukas"]);
    toggleMailbox(s, "mb-info", true);
    toggleMailbox(s, "mb-alex", false); // eigenes bleibt
    expect(personalSetupOf(s).mailboxIds.sort()).toEqual(["mb-alex", "mb-info"]);
    toggleMailbox(s, "mb-info", false);
    expect(includedMailboxIds(s)).toEqual(["mb-alex"]);
    toggleCalendar(s, "u-jana", true);
    toggleCalendar(s, "u-alex", false);
    expect(personalSetupOf(s).calendarIds).toEqual(["u-alex", "u-jana"]);
    // Anlegen über Postfach/Kalender schaltet die Stempeluhr nicht still aus (bis 0.1.19: false; Rückmeldung 23.11.2026)
    expect(timeTrackingEnabled(s)).toBe(true);
    confirmOneDrive(s);
    expect(personalSteps(s, false).find((x) => x.key === "onedrive")!.state).toBe("done");
    completePersonalSetup(s);
    expect(needsOnboarding(s)).toBeNull();
  });

  it("Synchronisieren nur am Desktop offen, mobil online", () => {
    const s = seed();
    expect(personalSteps(s, false).find((x) => x.key === "sync")!.state).toBe("done");
    expect(personalSteps(s, true).find((x) => x.key === "sync")!.state).toBe("done");
    s.devices = s.devices!.map((d) => ({ ...d, syncs: [] }));
    expect(personalSteps(s, false).find((x) => x.key === "sync")!.state).toBe("open");
    expect(timeTrackingEnabled(s, "u-alex")).toBe(true);
    expect(timeTrackingEnabled(s, "u-mira")).toBe(false);
  });
});
