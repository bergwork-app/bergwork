import { describe, expect, it } from "vitest";
import { parseZeit } from "./zeit";

const iso = (s: string) => parseZeit(s)?.iso;

describe("Datum aus Zitatköpfen", () => {
  it("Outlook, Gmail, Apple, Thunderbird, Samsung, Yahoo, GMX, RFC 5322", () => {
    expect(parseZeit("Montag, 23. November 2026 10:02")).toEqual({ text: "Montag, 23. November 2026 10:02", iso: "2026-11-23T10:02", genau: "minute", zone: false });
    expect(iso("Montag, 23. November 2026 10:02:03")).toBe("2026-11-23T10:02:03");
    expect(iso("Monday, November 23, 2026 10:02 AM")).toBe("2026-11-23T10:02");
    expect(iso("Monday, November 23, 2026 12:05 PM")).toBe("2026-11-23T12:05");
    expect(iso("Monday, November 23, 2026 12:05 AM")).toBe("2026-11-23T00:05");
    expect(iso("Mon, Nov 23, 2026 at 3:02 PM")).toBe("2026-11-23T15:02");
    expect(iso("Mo., 23. Nov. 2026 um 10:02 Uhr")).toBe("2026-11-23T10:02");
    expect(iso("23.11.2026 um 10:02")).toBe("2026-11-23T10:02");
    expect(iso("23.11.26 um 10:02")).toBe("2026-11-23T10:02");
    expect(parseZeit("23. November 2026 um 10:02:03 MEZ")).toEqual({ text: "23. November 2026 um 10:02:03 MEZ", iso: "2026-11-23T10:02:03+01:00", genau: "sekunde", zone: true });
    expect(iso("Mon, 23 Nov 2026 10:02:03 +0100")).toBe("2026-11-23T10:02:03+01:00");
    expect(iso("11/23/26 10:02 (GMT+01:00)")).toBe("2026-11-23T10:02+01:00");
    expect(iso("Monday, November 23, 2026, 10:02:03 AM GMT+1")).toBe("2026-11-23T10:02:03+01:00");
    expect(iso("Montag, 23. November 2026 um 10:02 Uhr")).toBe("2026-11-23T10:02");
    expect(iso("2026-11-23T10:02:03+0100")).toBe("2026-11-23T10:02:03+01:00");
    expect(iso("November 23, 2026 at 10:02:03 AM PST")).toBe("2026-11-23T10:02:03-08:00");
    expect(iso("10/16/2000 01:42 PM")).toBe("2000-10-16T13:42");
  });

  it("andere Sprachen", () => {
    expect(iso("lundi 23 novembre 2026 10:02")).toBe("2026-11-23T10:02");
    expect(iso("lun. 23 nov. 2026 à 10:02")).toBe("2026-11-23T10:02");
    expect(iso("lunedì 23 novembre 2026 10:02")).toBe("2026-11-23T10:02");
    expect(iso("lunes, 23 de noviembre de 2026 10:02")).toBe("2026-11-23T10:02");
    expect(iso("maandag 23 november 2026 10:02")).toBe("2026-11-23T10:02");
    expect(iso("poniedziałek, 23 listopada 2026 10:02")).toBe("2026-11-23T10:02");
    expect(iso("23 Kasım 2026 Pazartesi 10:02")).toBe("2026-11-23T10:02");
    expect(iso("pondělí 23. listopadu 2026 10:02")).toBe("2026-11-23T10:02");
    expect(iso("den 23 november 2026 10:02")).toBe("2026-11-23T10:02");
    expect(iso("maanantai 23. marraskuuta 2026 klo 10.02")).toBe("2026-11-23T10:02");
    expect(iso("2026. november 23., hétfő 10:02")).toBe("2026-11-23T10:02");
  });

  it("nie raten: mehrdeutig ohne Hinweis, Unsinn, nur Tag", () => {
    expect(parseZeit("05/11/2026 10:02")).toEqual({ text: "05/11/2026 10:02", genau: "unbekannt", zone: false });
    expect(iso("05/11/2026 10:02 AM")).toBe("2026-05-11T10:02");
    expect(iso("Thu 05/11/2026 10:02")).toBe("2026-11-05T10:02");
    expect(iso("31.02.2026 10:02")).toBeUndefined();
    expect(iso("gestern")).toBeUndefined();
    expect(parseZeit("23.11.2026")).toEqual({ text: "23.11.2026", iso: "2026-11-23", genau: "tag", zone: false });
    expect(parseZeit("")).toBeUndefined();
    expect(iso("13:61 23.11.2026")).toBeUndefined();
  });
});
