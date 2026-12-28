import { describe, expect, it } from "vitest";
import { mentionsAttachment, ownText } from "./attachment-hint";

const SIG = "Viele Grüße\nAnna Berg\nVermessung Berg · Anlage 4";

describe("vergessener Anhang", () => {
  it("findet die üblichen Wörter in beiden Sprachen", () => {
    expect(mentionsAttachment("Hallo Herr Roth,\nanbei die Pläne.")).toBe("anbei");
    expect(mentionsAttachment("Die Pläne finden Sie im  Anhang.")).toBe("im Anhang");
    expect(mentionsAttachment("In der Anlage erhalten Sie das Angebot.")).toBe("In der Anlage");
    expect(mentionsAttachment("Ich habe die Datei angehängt.")).toBe("angehängt");
    expect(mentionsAttachment("Please see the attached plan.")).toBe("attached");
    expect(mentionsAttachment("Enclosed is the invoice.")).toBe("Enclosed");
    expect(mentionsAttachment("Ich hänge Ihnen die Pläne an.")).toBe("hänge Ihnen die Pläne an");
    expect(mentionsAttachment("Hänge sie an. Passt Mittwoch?")).toBe("Hänge sie an");
  });

  it("ohne solche Wörter (auch nicht als Wortteil) keine Rückfrage", () => {
    expect(mentionsAttachment("Danke, der Termin passt.")).toBeNull();
    expect(mentionsAttachment("Die Anlage am Mühlenhof ist fertig vermessen.")).toBeNull();
    expect(mentionsAttachment("Unattached roof sections are fine.")).toBeNull();
  });

  it("zitierte Vormail zählt nicht (Antwortkopf, > Zeilen, Original Message, schrieb)", () => {
    const reply = "Danke, passt so.\n\n\nVon: Daniel Roth <daniel.roth@example.com>\nGesendet: Mo 23.11.2026 09:00\nAn: Anna\nBetreff: Pläne\n\n> anbei die Pläne";
    expect(mentionsAttachment(reply)).toBeNull();
    expect(mentionsAttachment("Danke.\n> Attached you find the plan")).toBeNull();
    expect(mentionsAttachment("Ok.\n-----Original Message-----\nattached")).toBeNull();
    expect(mentionsAttachment("Ok.\nAm 22.11.2026 um 10:00 schrieb Daniel Roth:\nanbei")).toBeNull();
    expect(mentionsAttachment("Anbei meine Antwort.\n\n> Danke")).toBe("Anbei");
  });

  it("Signatur zählt nicht", () => {
    expect(ownText(`Danke.\n\n${SIG}`, SIG).trim()).toBe("Danke.");
    expect(mentionsAttachment(`Danke.\n\n${SIG}\nattached`, `${SIG}\nattached`)).toBeNull();
  });
});
