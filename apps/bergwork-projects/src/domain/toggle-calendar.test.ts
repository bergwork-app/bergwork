// Kollegenkalender einblenden, wenn der persönliche Eintrag noch keine Kalenderliste hat (E2E ms-pruefen 24.11.2026:
// toggleCalendar warf, der Kalender wurde nie eingebunden, die Leiste blieb bei „wird beim nächsten Abgleich geladen“)
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { toggleCalendar } from "./onboarding-setup";
import { personalSetupOf } from "./personal-setup";

describe("toggleCalendar", () => {
  it("persönlicher Eintrag ohne calendarIds: Einblenden bindet ein", () => {
    const s = seed();
    const other = s.people.find((p) => p.id !== s.me)!;
    const entry = { ...personalSetupOf(s) } as Partial<ReturnType<typeof personalSetupOf>>;
    delete entry.calendarIds;
    s.personalSetup = { ...(s.personalSetup ?? {}), [s.me]: entry as ReturnType<typeof personalSetupOf> };
    expect(() => toggleCalendar(s, other.id, true)).not.toThrow();
    expect(personalSetupOf(s).calendarIds).toContain(other.id);
  });

  it("Eintrag aus einstellungen.json ohne Listen: Standardwerte statt Absturz", () => {
    const s = seed();
    s.personalSetup = { [s.me]: { oneDriveConfirmed: true } as unknown as ReturnType<typeof personalSetupOf> };
    expect(personalSetupOf(s).calendarIds).toEqual([s.me]);
    expect(Array.isArray(personalSetupOf(s).mailboxIds)).toBe(true);
    expect(personalSetupOf(s).oneDriveConfirmed).toBe(true);
  });
});
