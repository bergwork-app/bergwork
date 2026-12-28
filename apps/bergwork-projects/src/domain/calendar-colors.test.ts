// Kalenderfarbe je Person (Rückmeldung 20.11.: im Kalender bekommt jede Person eine eigene Farbe)

import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { calendarColors, fromOutlookColor, personCalendarColor, setPersonColor } from "./calendar-colors";

describe("Kalenderfarben je Person", () => {
  it("jeder eine andere Farbe, unabhängig von der Reihenfolge der Personenliste", () => {
    const s = seed();
    const a = calendarColors(s);
    const colors = s.people.map((p) => a.get(p.id)!.color);
    expect(new Set(colors).size).toBe(Math.min(8, s.people.length));
    expect(colors).not.toContain("grey");
    const t = seed();
    t.people.reverse();
    const b = calendarColors(t);
    for (const p of s.people) expect(b.get(p.id)!.color).toBe(a.get(p.id)!.color);
  });
  it("Outlook-Farbe als Startwert, eigene Wahl hat Vorrang und wird persönlich gespeichert", () => {
    const s = seed();
    const other = s.people.find((p) => p.id !== s.me)!;
    other.calendarColor = "pink";
    expect(calendarColors(s).get(other.id)).toEqual({ color: "pink", source: "outlook" });
    setPersonColor(s, other.id, "green");
    expect(s.personalSetup![s.me]!.personColors).toEqual({ [other.id]: "green" });
    expect(calendarColors(s).get(other.id)).toEqual({ color: "green", source: "chosen" });
    expect(personCalendarColor(s, other.id)).toBe("green");
    // Wahl gilt; wer dieselbe Farbe automatisch hätte, weicht aus
    expect(s.people.filter((p) => p.id !== other.id).some((p) => calendarColors(s).get(p.id)!.color === "green")).toBe(false);
    setPersonColor(s, other.id, undefined);
    expect(s.personalSetup![s.me]!.personColors).toBeUndefined();
    expect(calendarColors(s).get(other.id)!.source).toBe("outlook");
  });
  it("Outlook-Farbnamen und Hex-Farben", () => {
    expect(fromOutlookColor("lightBlue")).toBe("blue");
    expect(fromOutlookColor("auto")).toBeUndefined();
    expect(fromOutlookColor("lightGray")).toBeUndefined();
    expect(fromOutlookColor(undefined, "#E74856")).toBe("red");
    expect(fromOutlookColor(undefined, "#4CAF50")).toBe("green");
    expect(fromOutlookColor(undefined, "#808080")).toBeUndefined();
  });
});
