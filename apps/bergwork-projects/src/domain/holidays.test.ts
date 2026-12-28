import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { HolidayRegion, State } from "./types";
import { easterSunday, holidaysOf, holidaySetting, regionFromAddress } from "./holidays";
import { workDays, workSummary } from "./insights";
import { updatePersonalSetup } from "./onboarding";
import { dayKey, fromDayKey } from "./dates";
import { setRegion } from "./regional";

const H = 3_600_000;
const LATER = new Date(2028, 0, 1);

/** Beispielbüro ohne Zeiten und ganztägige Termine; Bundesland fest gewählt (sonst aus der Firmenadresse: BW) */
function world(region?: HolidayRegion): State {
  const s = seed();
  s.work = [];
  s.activities = [];
  s.events = s.events.filter((e) => !e.allDay);
  if (region) s.setup!.holidays = { region };
  return s;
}
const keys = (region: HolidayRegion, year: number) => [...holidaysOf(region, year).keys()].sort();

describe("Feiertage berechnen", () => {
  it("Ostersonntag", () => {
    expect([2019, 2024, 2025, 2026, 2027, 2038].map((y) => dayKey(easterSunday(y)))).toEqual(["2019-04-21", "2024-03-31", "2025-04-20", "2026-04-05", "2027-03-28", "2038-04-25"]);
  });

  it("Baden-Württemberg 2026", () => {
    expect(keys("BW", 2026)).toEqual(["2026-01-01", "2026-01-06", "2026-04-03", "2026-04-06", "2026-05-01", "2026-05-14", "2026-05-25", "2026-06-04", "2026-10-03", "2026-11-01", "2026-12-25", "2026-12-26"]);
  });

  it("Bayern 2026: wie BW plus Mariä Himmelfahrt", () => {
    expect(keys("BY", 2026)).toEqual([...keys("BW", 2026), "2026-08-15"].sort());
  });

  it("Nordrhein-Westfalen 2026: Fronleichnam und Allerheiligen, keine Heiligen Drei Könige", () => {
    const nw = keys("NW", 2026);
    expect(nw).toEqual(["2026-01-01", "2026-04-03", "2026-04-06", "2026-05-01", "2026-05-14", "2026-05-25", "2026-06-04", "2026-10-03", "2026-11-01", "2026-12-25", "2026-12-26"]);
  });

  it("Länderbesonderheiten und Jahre", () => {
    expect(holidaysOf("SN", 2026).get("2026-11-18")).toBe("repentanceDay");
    expect(holidaysOf("SN", 2025).get("2025-11-19")).toBe("repentanceDay");
    expect(holidaysOf("SN", 2024).get("2024-11-20")).toBe("repentanceDay");
    expect(holidaysOf("NI", 2016).has("2016-10-31")).toBe(false);
    expect(holidaysOf("NI", 2017).get("2017-10-31")).toBe("reformationDay");
    expect(holidaysOf("BW", 2017).get("2017-10-31")).toBe("reformationDay");
    expect(holidaysOf("BW", 2018).has("2018-10-31")).toBe(false);
    expect(holidaysOf("HH", 2018).get("2018-10-31")).toBe("reformationDay");
    expect(holidaysOf("BE", 2026).get("2026-03-08")).toBe("womensDay");
    expect(holidaysOf("MV", 2022).has("2022-03-08")).toBe(false);
    expect(holidaysOf("MV", 2023).get("2023-03-08")).toBe("womensDay");
    expect(holidaysOf("BE", 2025).get("2025-05-08")).toBe("liberationDay");
    expect(holidaysOf("BE", 2026).has("2026-05-08")).toBe(false);
    expect(holidaysOf("TH", 2026).get("2026-09-20")).toBe("childrensDay");
    expect(holidaysOf("BB", 2026).get("2026-04-05")).toBe("easterSunday");
    expect(holidaysOf("HE", 2026).get("2026-06-04")).toBe("corpusChristi");
    expect(holidaysOf("NI", 2026).has("2026-06-04")).toBe(false);
    expect(holidaysOf("SL", 2026).get("2026-08-15")).toBe("assumption");
  });
});

describe("Bundesland aus der Firmenadresse", () => {
  it("Postleitzahl", () => {
    const cases: [string, HolidayRegion][] = [
      ["88212", "BW"], ["70173", "BW"], ["80331", "BY"], ["87435", "BY"], ["88131", "BY"], ["89231", "BY"], ["97980", "BW"],
      ["50667", "NW"], ["53474", "RP"], ["10115", "BE"], ["14467", "BB"], ["01067", "SN"], ["04109", "SN"], ["06108", "ST"],
      ["07743", "TH"], ["99084", "TH"], ["20095", "HH"], ["22844", "SH"], ["24103", "SH"], ["28195", "HB"], ["27568", "HB"],
      ["30159", "NI"], ["19053", "MV"], ["39104", "ST"], ["60311", "HE"], ["55116", "RP"], ["66111", "SL"], ["68159", "BW"],
    ];
    for (const [postalCode, region] of cases) expect([postalCode, regionFromAddress({ postalCode, country: "DE" })]).toEqual([postalCode, region]);
  });

  it("Land als Text geht vor; andere Länder und Unvollständiges ergeben nichts", () => {
    expect(regionFromAddress({ state: "Bavaria", postalCode: "88212" })).toBe("BY");
    expect(regionFromAddress({ state: "Nordrhein-Westfalen" })).toBe("NW");
    expect(regionFromAddress({ state: "DE-HE" })).toBe("HE");
    expect(regionFromAddress({ postalCode: "D-88212" })).toBe("BW");
    expect(regionFromAddress({ postalCode: "1010", country: "AT" })).toBeUndefined();
    expect(regionFromAddress({ postalCode: "AS1 4RT", country: "GB" })).toBeUndefined();
    expect(regionFromAddress({ city: "Talheim" })).toBeUndefined();
    expect(regionFromAddress(undefined)).toBeUndefined();
  });

  it("Herkunft sichtbar: erkannt, selbst gewählt, keine; nur bei deutschem Landesprofil erkannt", () => {
    const s = world();
    expect(holidaySetting(s)).toMatchObject({ region: "BW", source: "address", detected: "BW", halfDays: false });
    s.setup!.holidays = { region: "NW", halfDays: true };
    expect(holidaySetting(s)).toMatchObject({ region: "NW", source: "chosen", detected: "BW", halfDays: true });
    s.setup!.holidays = { region: "none" };
    expect(holidaySetting(s)).toMatchObject({ region: null, source: "chosen" });
    delete s.setup!.holidays;
    setRegion(s, "AT");
    expect(holidaySetting(s)).toMatchObject({ region: null, source: "none" });
    delete s.company.address;
    setRegion(s, "DE");
    expect(holidaySetting(s)).toMatchObject({ region: null, source: "none" });
  });
});

describe("Sollzeit an Feiertagen", () => {
  it("Monat mit Feiertagen: Dezember 2026 in BW, 40 h Mo–Fr; mit halben Tagen am 24. und 31.12.", () => {
    const s = world();
    const dec = (state: State) => workSummary(workDays(state, "u-alex", new Date(2026, 11, 1), new Date(2027, 0, 1), LATER));
    // 23 Werktage, 25.12. (Fr) frei, 26.12. ist Samstag
    expect(dec(s).target).toBe(22 * 8 * H);
    expect(dec(s).holidays).toBe(1);
    s.setup!.holidays = { halfDays: true };
    expect(dec(s).target).toBe(21 * 8 * H);
    // ohne Feiertage wie früher
    s.setup!.holidays = { region: "none" };
    expect(dec(s).target).toBe(23 * 8 * H);
  });

  it("Jahreswechsel: Neujahr in allen Ländern, Heilige Drei Könige nur in BW/BY/ST", () => {
    const from = new Date(2026, 11, 28);
    const to = new Date(2027, 0, 9);
    const target = (region: HolidayRegion) => workSummary(workDays(world(region), "u-alex", from, to, LATER)).target;
    // Mo 28.12. – Fr 8.1.: 10 Werktage, 1.1. (Fr) frei, 6.1. (Mi) nur in BW/BY
    expect(target("BW")).toBe(8 * 8 * H);
    expect(target("BY")).toBe(8 * 8 * H);
    expect(target("NW")).toBe(9 * 8 * H);
    const days = workDays(world("BW"), "u-alex", from, to, LATER);
    expect(days.find((d) => d.day === "2027-01-01")!.holiday).toBe("newYear");
    expect(days.find((d) => d.day === "2027-01-06")!.holiday).toBe("epiphany");
  });

  it("Bundesländer unterscheiden sich: Fronleichnam 2026 und Mariä Himmelfahrt 2025", () => {
    const day = (region: HolidayRegion, d: Date) => workDays(world(region), "u-alex", d, new Date(d.getTime() + 86_400_000), LATER)[0]!;
    const corpus = new Date(2026, 5, 4);
    expect(day("BW", corpus).target).toBe(0);
    expect(day("NW", corpus).target).toBe(0);
    expect(day("BY", corpus).target).toBe(0);
    expect(day("NI", corpus).target).toBe(8 * H);
    const assumption = new Date(2025, 7, 15);
    expect(day("BY", assumption)).toMatchObject({ target: 0, holiday: "assumption" });
    expect(day("BW", assumption)).toMatchObject({ target: 8 * H, holiday: undefined });
  });

  it("Teilzeit: Feiertag am freien Wochentag ändert nichts, am Arbeitstag ist das Soll 0", () => {
    const s = world("BW");
    updatePersonalSetup(s, { weekHours: 20, workDays: [1, 2, 3] }, "u-alex");
    // Mi 1.4. – Fr 10.4.2026: Karfreitag (3.4.) ist kein Arbeitstag, Ostermontag (6.4.) schon
    const days = workDays(s, "u-alex", new Date(2026, 3, 1), new Date(2026, 3, 11), LATER);
    const per = (20 / 3) * H;
    expect(days.find((d) => d.day === "2026-04-03")).toMatchObject({ target: 0, holiday: undefined });
    expect(days.find((d) => d.day === "2026-04-06")).toMatchObject({ target: 0, holiday: "easterMonday" });
    const sum = workSummary(days);
    // Mi 1., Di 7., Mi 8.
    expect(sum.target).toBeCloseTo(3 * per, -3);
    expect(sum.holidays).toBe(1);
  });

  it("Eingetragene Abwesenheit am Feiertag zählt nicht doppelt; Urlaub über Weihnachten zählt die Feiertage nicht als Urlaub", () => {
    const s = world("BW");
    const allDay = (id: string, title: string, from: Date, to: Date) => s.events.push({ id, ownerId: "u-alex", title, start: from.toISOString(), end: to.toISOString(), allDay: true, attendeeIds: [], showAs: "oof" });
    allDay("ev-ft", "Feiertag", new Date(2026, 11, 25), new Date(2026, 11, 26));
    let days = workDays(s, "u-alex", new Date(2026, 11, 21), new Date(2026, 11, 28), LATER);
    expect(days.find((d) => d.day === "2026-12-25")).toMatchObject({ target: 0, holiday: "christmas1", absent: undefined });
    let sum = workSummary(days);
    expect(sum).toMatchObject({ target: 4 * 8 * H, absent: 0, holidays: 1 });
    // Urlaub Mo 21.12. – Fr 1.1.: 25.12. und 1.1. sind Feiertage, keine Urlaubstage
    s.events = s.events.filter((e) => e.id !== "ev-ft");
    allDay("ev-u", "Urlaub", new Date(2026, 11, 21), new Date(2027, 0, 2));
    days = workDays(s, "u-alex", new Date(2026, 11, 21), new Date(2027, 0, 2), LATER);
    sum = workSummary(days);
    expect(sum.target).toBe(0);
    expect(sum.holidays).toBe(2);
    expect(days.filter((d) => d.absent && fromDayKey(d.day).getDay() % 6 !== 0)).toHaveLength(8);
  });

  it("Gearbeitet am Feiertag: alles ist Plus", () => {
    const s = world("BW");
    s.work.push({ id: "w-ft", userId: "u-alex", start: new Date(2026, 9, 3, 9).toISOString(), end: new Date(2026, 9, 3, 12).toISOString(), closedBy: "out" });
    // 3.10.2026 ist ein Samstag: gearbeitet, Feiertag sichtbar, Soll 0
    const [d] = workDays(s, "u-alex", new Date(2026, 9, 3), new Date(2026, 9, 4), LATER);
    expect(d).toMatchObject({ work: 3 * H, target: 0, holiday: "unityDay" });
  });
});
