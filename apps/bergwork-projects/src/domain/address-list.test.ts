import { describe, expect, it } from "vitest";
import { formatAddress, formatAddressList, looksLikeAddressList, parseAddress, parseAddressList } from "./address-list";

describe("eingefügte Empfängerlisten", () => {
  it("zerlegt Namen mit Adresse, Anführungszeichen schützen das Komma", () => {
    expect(parseAddressList('Anna Berg <anna.berg@example.com>; "Roth, Daniel" <daniel.roth@example.com>')).toEqual([
      { name: "Anna Berg", email: "anna.berg@example.com" },
      { name: "Roth, Daniel", email: "daniel.roth@example.com" },
    ]);
  });

  it("Outlook-Format „Nachname, Vorname <mail>“ ohne Anführungszeichen bleibt ein Empfänger, auch mit Komma getrennt", () => {
    expect(parseAddressList("Roth, Daniel <daniel.roth@example.com>, Müller, Eva <eva.mueller@example.com>; Berg, Anna <anna.berg@example.com>")).toEqual([
      { name: "Roth, Daniel", email: "daniel.roth@example.com" },
      { name: "Müller, Eva", email: "eva.mueller@example.com" },
      { name: "Berg, Anna", email: "anna.berg@example.com" },
    ]);
  });

  it("nackte Adressen mit Komma, Semikolon und Zeilen; Doppelte fallen weg (Groß/Klein egal)", () => {
    expect(parseAddressList("a@example.com, b@example.com;c@example.com\r\nA@Example.com\n\nb@example.com").map((a) => a.email)).toEqual(["a@example.com", "b@example.com", "c@example.com"]);
  });

  it("Excel-Zeilen mit Tabulator, Klammer-Name, mailto und einfache Anführungszeichen", () => {
    expect(parseAddressList("Daniel Roth\tdaniel.roth@example.com\neva@example.com (Müller, Eva)\nmailto:info@example.com\n'Anna Berg' <anna@example.com>")).toEqual([
      { name: "Daniel Roth", email: "daniel.roth@example.com" },
      { name: "Müller, Eva", email: "eva@example.com" },
      { name: "info@example.com", email: "info@example.com" },
      { name: "Anna Berg", email: "anna@example.com" },
    ]);
  });

  it("Excel-Zeile mit mehreren Adressen in Spalten: je Adresse ein Empfänger, Namensspalte davor gehört dazu", () => {
    expect(parseAddressList('"Huber; Karl" <karl@example.com>\tlisa@example.com\nRoth, Daniel\tdaniel@example.com\tBerg, Anna\tanna@example.com\neva@example.com\tEva Müller')).toEqual([
      { name: "Huber; Karl", email: "karl@example.com" },
      { name: "lisa@example.com", email: "lisa@example.com" },
      { name: "Roth, Daniel", email: "daniel@example.com" },
      { name: "Berg, Anna", email: "anna@example.com" },
      { name: "Eva Müller", email: "eva@example.com" },
    ]);
  });

  it("schon im Feld stehende Adressen kommen nicht doppelt dazu", () => {
    expect(parseAddressList("a@example.com; b@example.com", ["A@example.com"]).map((a) => a.email)).toEqual(["b@example.com"]);
  });

  it("Text ohne Adresse bleibt als Eintrag stehen (rot markiert), leere Stücke fallen weg", () => {
    expect(parseAddressList("Daniel;; ;b@example.com")).toEqual([
      { name: "Daniel", email: "Daniel" },
      { name: "b@example.com", email: "b@example.com" },
    ]);
    expect(parseAddress("  ")).toBeNull();
  });

  it("erkennt Listen, eine einzelne nackte Adresse wird normal eingefügt", () => {
    expect(looksLikeAddressList("a@example.com")).toBe(false);
    expect(looksLikeAddressList("Anna <a@example.com>")).toBe(true);
    expect(looksLikeAddressList("a@example.com; b@example.com")).toBe(true);
    expect(looksLikeAddressList("Hallo, Welt")).toBe(false);
  });
});

// #301: Kopieren wie Outlook, Einfügen liest es wieder zu denselben Empfängern
describe("formatAddress (#301)", () => {
  it("Name <adresse>, Komma im Namen in Anführungszeichen, ohne Namen nur die Adresse", () => {
    expect(formatAddress({ name: "Erika Mustermann", email: "erika@example.org" })).toBe("Erika Mustermann <erika@example.org>");
    expect(formatAddress({ name: "Roth, Daniel", email: "d@example.org" })).toBe('"Roth, Daniel" <d@example.org>');
    expect(formatAddress({ name: "d@example.org", email: "d@example.org" })).toBe("d@example.org");
    expect(formatAddress({ name: "", email: "d@example.org" })).toBe("d@example.org");
  });
  it("Rundweg über parseAddressList", () => {
    const list = [{ name: "Erika Mustermann", email: "erika@example.org" }, { name: "Roth, Daniel", email: "d@example.org" }, { name: "x@example.org", email: "x@example.org" }];
    const text = formatAddressList(list);
    expect(text).toBe('Erika Mustermann <erika@example.org>; "Roth, Daniel" <d@example.org>; x@example.org');
    expect(parseAddressList(text).map((a) => [a.name, a.email])).toEqual(list.map((a) => [a.name, a.email]));
  });
});

it.each(["\t", " ", "  ", "\u00a0"])("trennt zwei Adressen mit %j auch beim Einfügen", (gap) => {
  const text = "a@wald.example" + gap + "b@wald.example";
  expect(looksLikeAddressList(text)).toBe(true);
  expect(parseAddressList(text)).toEqual(["a@wald.example", "b@wald.example"].map((email) => ({ email, name: email })));
});

it("nimmt einfache Anführungszeichen um die Adresse weg, nicht den Apostroph darin", () => {
  expect(parseAddressList("'ida@tal.example'; 'till@tal.example'")).toEqual(["ida@tal.example", "till@tal.example"].map((email) => ({ email, name: email })));
  expect(parseAddress("'ida@tal.example'")).toEqual({ email: "ida@tal.example", name: "ida@tal.example" });
  expect(parseAddress("o'moos@tal.example")).toEqual({ email: "o'moos@tal.example", name: "o'moos@tal.example" });
});

it("zeigt bei abweichender Adresse im Namen nur das echte Ziel", () => {
  expect(parseAddress('"a@wald.example" <b@wald.example>')).toEqual({ email: "b@wald.example", name: "b@wald.example" });
});

it("lässt ein unvollständiges zweites Ziel zur Prüfung stehen", () => {
  expect(parseAddressList("Ida Moos ida@tal.example till@").map((a) => a.email)).toEqual(["ida@tal.example", "till@"]);
  expect(parseAddress("a@@tal.example")?.email).toBe("a@@tal.example");
});
