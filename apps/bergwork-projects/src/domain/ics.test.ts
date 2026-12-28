// .ics-Anhänge lesen („In Kalender übernehmen“)

import { describe, expect, it } from "vitest";
import { isIcsName, isVcfName, parseIcs } from "./ics";

const OUTLOOK = [
  "BEGIN:VCALENDAR",
  "METHOD:REQUEST",
  "PRODID:Microsoft Exchange Server 2010",
  "BEGIN:VTIMEZONE",
  "TZID:W. Europe Standard Time",
  "BEGIN:STANDARD",
  "DTSTART:16010101T030000",
  "END:STANDARD",
  "END:VTIMEZONE",
  "BEGIN:VEVENT",
  "ORGANIZER;CN=Kunde Meier:mailto:meier@extern.example",
  "DESCRIPTION;LANGUAGE=de-DE:Bitte Unterlagen mitbringen\\nTeams: https://teams.microsoft.com/l/meetup-join/19%3a",
  " meeting_x%40thread.v2/0",
  "UID:040000008200E00074C5B7101A82E008",
  "SUMMARY;LANGUAGE=de-DE:Ortstermin Neubau\\, Abschnitt 2",
  "DTSTART;TZID=W. Europe Standard Time:20261124T100000",
  "DTEND;TZID=W. Europe Standard Time:20261124T113000",
  "LOCATION;LANGUAGE=de-DE:Baustelle Uferbogen",
  "BEGIN:VALARM",
  "TRIGGER:-PT15M",
  "END:VALARM",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("parseIcs", () => {
  it("liest Outlook-Einladungen mit Windows-Zeitzone, Faltung und Erinnerung", () => {
    const [e] = parseIcs(OUTLOOK);
    expect(e).toMatchObject({ title: "Ortstermin Neubau, Abschnitt 2", location: "Baustelle Uferbogen", allDay: false, recurring: false, cancelled: false, organizer: { name: "Kunde Meier", email: "meier@extern.example" } });
    // 10:00 MEZ = 09:00 UTC
    expect(e!.start).toBe("2026-11-24T09:00:00.000Z");
    expect(e!.end).toBe("2026-11-24T10:30:00.000Z");
    expect(e!.description).toContain("meeting_x%40thread.v2/0");
  });

  it("Sommerzeit, UTC, ganztägig, Dauer, Serie und Absage", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "METHOD:CANCEL",
      "BEGIN:VEVENT",
      "SUMMARY:Sommer",
      "DTSTART;TZID=Europe/Berlin:20260701T090000",
      "DURATION:PT2H",
      "RRULE:FREQ=WEEKLY",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "SUMMARY:UTC",
      "DTSTART:20261201T120000Z",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "SUMMARY:Urlaub",
      "DTSTART;VALUE=DATE:20261224",
      "DTEND;VALUE=DATE:20261227",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");
    const [summer, utc, holiday] = parseIcs(ics);
    expect(summer!.start).toBe("2026-07-01T07:00:00.000Z");
    expect(summer!.end).toBe("2026-07-01T09:00:00.000Z");
    expect(summer!.recurring).toBe(true);
    expect(summer!.cancelled).toBe(true);
    expect(utc!.start).toBe("2026-12-01T12:00:00.000Z");
    expect(utc!.end).toBe("2026-12-01T13:00:00.000Z");
    expect(holiday!.allDay).toBe(true);
    expect(new Date(holiday!.start).getDate()).toBe(24);
    expect(new Date(holiday!.end).getDate()).toBe(27);
  });

  it("erkennt Dateitypen am Namen oder Typ", () => {
    expect(isIcsName("einladung.ICS")).toBe(true);
    expect(isIcsName("x.bin", "text/calendar")).toBe(true);
    expect(isVcfName("Meier.vcf")).toBe(true);
    expect(isVcfName("x", "text/x-vcard")).toBe(true);
    expect(isVcfName("plan.pdf", "application/pdf")).toBe(false);
  });
});
