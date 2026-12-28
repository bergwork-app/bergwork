import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { importVCards, parseVCards, toVCard, vCardFile } from "./vcard";

describe("vCard", () => {
  it("schreibt und liest einen Kontakt verlustfrei", () => {
    const c = { name: "Erika Sommer", organization: "Sommer; Partner", jobTitle: "Eigentümerin", emails: ["erika.sommer@mailbox.example"], phones: ["+49 7000 12345", "0171 3920012"], address: "Uferbogen 12, 88000 Seefelden", notes: "Zweite Zeile\nfolgt" };
    const text = toVCard(c);
    expect(text).toMatch(/^BEGIN:VCARD\r\nVERSION:3.0/);
    expect(text).toContain("N:Sommer;Erika;;;");
    const [back] = parseVCards(text);
    expect(back).toMatchObject({ name: c.name, organization: c.organization, jobTitle: c.jobTitle, emails: c.emails, phones: c.phones, address: c.address, notes: c.notes });
  });

  it("liest mehrere Karten, gefaltete Zeilen und Namen nur aus N", () => {
    const text = "BEGIN:VCARD\nVERSION:3.0\nN:Maier;Georg;;;\nEMAIL:Maier@Landpost.example\nEND:VCARD\nBEGIN:VCARD\nFN:Sehr langer Na\n me\nEND:VCARD\nBEGIN:VCARD\nNOTE:leer\nEND:VCARD";
    const cards = parseVCards(text);
    expect(cards.map((c) => c.name)).toEqual(["Georg Maier", "Sehr langer Name"]);
    expect(cards[0]!.emails).toEqual(["maier@landpost.example"]);
  });

  it("importiert ohne Doppelte und ordnet dem Projekt zu", () => {
    const s = seed();
    const existing = s.contacts.find((c) => c.emails.length)!;
    const text = [toVCard({ ...existing, phones: ["+49 1 2345"] }), toVCard({ name: "Neue Person", emails: ["neu@firma.example"], phones: [] })].join("\r\n");
    const before = s.contacts.length;
    const r = importVCards(s, text, { projectId: "p-uferbogen" });
    expect(r.updated).toEqual([existing.id]);
    expect(r.created).toHaveLength(1);
    expect(s.contacts.length).toBe(before + 1);
    expect(existing.phones).toContain("+49 1 2345");
    expect(existing.projectIds).toContain("p-uferbogen");
    expect(s.contacts.find((c) => c.id === r.created[0])!.projectIds).toContain("p-uferbogen");
  });

  it("verpackt Karten als .vcf-Anlage", () => {
    const f = vCardFile("Kontakte: Projekt", [toVCard({ name: "A B", emails: [], phones: [] })]);
    expect(f.name).toBe("Kontakte  Projekt.vcf");
    expect(f.mime).toBe("text/vcard");
  });
});
