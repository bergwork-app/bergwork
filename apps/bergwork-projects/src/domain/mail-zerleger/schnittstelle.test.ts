import { describe, expect, it } from "vitest";
import { baueVerlauf, kette, ordneZu, splitQuoted, statistik, threadTitel, zerlege, zerlegeMail } from "./index";
import type { MailMessage } from "../types";

const mail = (id: string, date: string): MailMessage => ({
  id, mailboxId: "mb", folderId: "f", conversationId: "c", direction: "in",
  from: { name: "A", email: "a@x.de" }, to: [], cc: [], subject: "AW: Test", body: "Hallo", date,
  read: true, done: false, flagged: false, attachments: [],
});

describe("Schnittstelle (fest für Spur V)", () => {
  it("wirft nie und liefert die Grundform", () => {
    const z = zerlege({ text: "Hallo" });
    expect(z.eigen.text).toContain("Hallo");
    expect(["struktur", "muster", "keine"]).toContain(z.basis);
    expect(Array.isArray(kette(z))).toBe(true);
    expect(zerlege({})).toBeTruthy();
    expect(zerlege(undefined as never)).toBeTruthy();
    expect(typeof splitQuoted({ text: "x" }).own).toBe("string");
    expect(typeof threadTitel("AW: x")).toBe("string");
    const m = mail("1", "2026-11-24T10:00:00Z");
    expect(zerlegeMail(m).eigen.text).toContain("Hallo");
    const v = baueVerlauf([mail("2", "2026-11-25T10:00:00Z"), m], [], zerlegeMail);
    expect(v[0]!.art).toBe("nachricht");
    expect(ordneZu === undefined).toBe(false);
    expect(statistik([z]).n).toBe(1);
  });
});

describe("zerlegeMail: in berg:work geschriebene Antwort (Wunsch Spur V 07:52)", () => {
  // `html` = nur der eigene Teil (Editor + Signatur), `body` = eigener Text + Outlook-Kopf + Verlauf (mail-compose quoteHeader)
  const antwort = (quoted: boolean): MailMessage =>
    ({
      ...mail("bw1", "2026-11-24T09:00:00Z"),
      direction: "out",
      html: '<p>Danke, passt so. <a href="https://example.com/plan">Plan</a></p><p>Gruß<br>Max</p>',
      quoted,
      body: "Danke, passt so. Plan\n\nGruß\nMax\n\nVon: Anna Albers <anna@example.com>\nGesendet: Montag, 23. November 2026 10:02\nAn: Max Muster\nBetreff: AW: Test\n\nHallo Max, anbei der Plan.",
    }) as MailMessage;

  it("Kette aus dem Klartext, eigener Teil bleibt HTML", () => {
    const z = zerlegeMail(antwort(true));
    expect(z.eingebettet?.kopf.from?.email).toBe("anna@example.com");
    expect(z.eingebettet?.inhalt.eigen.text).toContain("anbei der Plan");
    expect(z.eigen.html).toContain('<a href="https://example.com/plan">');
    expect(z.eigen.text).toContain("Danke, passt so.");
    expect(z.eigen.text).not.toContain("Anna");
    expect(z.basis).toBe("muster");
    expect(z.diag.tiefe).toBe(1);
  });

  it("ohne `quoted` gilt das HTML allein (dort steht kein Verlauf)", () => {
    const z = zerlegeMail({ ...antwort(false), id: "bw2" } as MailMessage);
    expect(z.eingebettet).toBeNull();
  });

  it("Zwischenmail aus der eigenen gesendeten Antwort", () => {
    const m1 = { ...mail("m1", "2026-11-20T08:00:00Z"), from: { name: "Max Muster", email: "max@example.org" }, subject: "Test", body: "Erste Frage." };
    const m3 = { ...antwort(true), id: "m3" } as MailMessage;
    const v = baueVerlauf([m1, m3], [m1, m3], zerlegeMail);
    expect(v.map((e) => (e.art === "nachricht" ? `N:${e.mail.id}` : e.art === "zwischen" ? `Z:${e.e.kopf.from?.name}` : "S"))).toEqual(["N:m1", "Z:Anna Albers", "N:m3"]);
  });
});
