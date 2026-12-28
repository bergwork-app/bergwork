// Chat mit Gästen (Nachauftrag #282, Regel aus #283): Verweise gehen an Kollegen als App-Link, in einem Chat mit
// Mitgliedern außerhalb des Unternehmens nur als Titel; Weiterleiten dorthin ohne App-Links.
import { describe, expect, it } from "vitest";
import { chatBodyFor, chatOutsiders, chatTextFor } from "./app-links-aussen";
import type { Person, State } from "./types";

const person = (id: string, email: string): Person => ({ id, name: id, email }) as Person;
const s = {
  me: "u-me",
  company: { domain: "firma.de" },
  mailboxes: [{ address: "info@firma.de" }],
  people: [person("u-me", "ich@firma.de"), person("u-kollege", "k@firma.de"), person("u-gast", "g@partner.example")],
} as unknown as State;

const LINK = "bergwork://o/task?g=abc&pn=Muster";
const refs = [{ title: "Unterlagen prüfen", link: LINK }];

describe("App-Links im Chat mit Gästen", () => {
  it("Gäste erkennen: fremde Domain und Mitglieder ohne bekannte Person", () => {
    expect(chatOutsiders(s, { memberIds: ["u-me", "u-kollege"] })).toEqual([]);
    expect(chatOutsiders(s, { memberIds: ["u-me", "u-kollege", "u-gast"] }).map((a) => a.email)).toEqual(["g@partner.example"]);
    expect(chatOutsiders(s, { memberIds: ["u-me", "u-unbekannt"] })).toHaveLength(1);
  });

  it("an Kollegen: Verweis als Link; mit Gast: nur der Titel", () => {
    expect(chatBodyFor(s, { memberIds: ["u-me", "u-kollege"] }, "Bitte ansehen", refs)).toBe(`Bitte ansehen\n${LINK}`);
    const guest = chatBodyFor(s, { memberIds: ["u-me", "u-kollege", "u-gast"] }, `Bitte ansehen, auch ${LINK}`, refs);
    expect(guest).toBe("Bitte ansehen, auch \nUnterlagen prüfen");
    expect(guest).not.toContain("bergwork:");
    expect(chatBodyFor(s, { memberIds: ["u-me", "u-gast"] }, "", refs)).toBe("Unterlagen prüfen");
  });

  it("Weiterleiten: mit Gast ohne App-Links, sonst unverändert", () => {
    const text = `Siehe Unterlagen prüfen: ${LINK}`;
    expect(chatTextFor(s, { memberIds: ["u-me", "u-gast"] }, text)).toBe("Siehe Unterlagen prüfen");
    expect(chatTextFor(s, { memberIds: ["u-me", "u-kollege"] }, text)).toBe(text);
  });
});
