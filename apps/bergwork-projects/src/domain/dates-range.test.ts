import { describe, expect, it } from "vitest";
import { editRange, shiftClock } from "./dates";

const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m);

describe("Zeitraum bearbeiten wie Outlook (Rückmeldung 20.11.: Ende liegt vor dem Beginn beim Verschieben)", () => {
  const old = { start: at(20, 9), end: at(20, 10, 30) };
  it("Tag ändern verschiebt das Ende mit", () => {
    const r = editRange(old, { start: at(24, 9), end: old.end }, "start");
    expect(r).toEqual({ start: at(24, 9), end: at(24, 10, 30), corrected: false });
  });
  it("Beginn hinter das alte Ende verschiebt das Ende mit, Dauer bleibt", () => {
    const r = editRange(old, { start: at(20, 14), end: old.end }, "start");
    expect(r.end).toEqual(at(20, 15, 30));
    expect(r.corrected).toBe(false);
  });
  it("nur das Ende ändern ändert die Dauer", () => {
    expect(editRange(old, { start: old.start, end: at(20, 12) }, "end").end).toEqual(at(20, 12));
  });
  it("Ende vor dem Beginn → Beginn + alte Dauer statt Fehler", () => {
    const r = editRange(old, { start: old.start, end: at(20, 8) }, "end");
    expect(r).toEqual({ start: old.start, end: at(20, 10, 30), corrected: true });
  });
  it("leere alte Dauer → 30 Minuten", () => {
    expect(editRange({ start: at(20, 9), end: at(20, 9) }, { start: at(20, 11), end: at(20, 9) }, "start").end).toEqual(at(20, 11, 30));
  });
  it("Von/Bis-Felder: neues Von schiebt Bis mit, höchstens 23:59", () => {
    expect(shiftClock("09:00", "10:00", "13:15")).toBe("14:15");
    expect(shiftClock("09:00", "08:00", "13:00")).toBe("13:30");
    expect(shiftClock("09:00", "12:00", "22:30")).toBe("23:59");
  });
});
