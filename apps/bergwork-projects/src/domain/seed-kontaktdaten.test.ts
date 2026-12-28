// #403: Die Beispieldaten stehen öffentlich (Demo, Clips, App). Telefonnummern darin dürfen niemandem gehören: nur die für
// Film und Fernsehen reservierten Rufnummernblöcke (Bundesnetzagentur) bzw. die britischen Gegenstücke (Ofcom).
// Mailadressen nur unter `.example` (RFC 2606). Geprüft werden die fertigen Beispielstände und alle ihre Quelltexte.
import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { State } from "./types";
import { seed } from "./seed";
import { seedAgentur } from "./seed-agentur";
import { edgeSeed } from "./seed-edge";
import { seedFirstStart } from "./seed-onboarding";
import { seedGross } from "./seed-gross";
import { withVerlaufDemo } from "../demo/verlauf";
import { initLocale, loadSeedTexts } from "../i18n";

const RESERVIERT = [
  /^0(?:3023125|6990009|4066969|2214710|8999998)\d{3}$/, // Berlin, Frankfurt, Hamburg, Köln, München
  /^01713920\d{3}$/,
  /^0176040690\d{2}$/,
  /^(?:01632960|07700900|02079460)\d{3}$/, // Vereinigtes Königreich: ohne Ort, Mobil, London
];
/** Nur Ziffern, mit führender 0 statt Landesvorwahl (+49, +44, auch „+49 (0) …“) */
const ziffern = (n: string) => n.replace(/^\+(?:49|44)\s*(?:\(0\))?/, "0").replace(/\D/g, "");
const reserviert = (n: string) => RESERVIERT.some((r) => r.test(ziffern(n)));

/** Was in einem Text wie eine Telefonnummer aussieht: +49 …, 0… mit Vorwahl, getrennt durch Leerzeichen, /, – oder - */
const NUMMER = /(?<![\w.,:/+-])(?:\+\d{2}[\d\s()/–-]{6,}\d|0[1-9]\d{1,4}(?:[ /–-]{0,3}\d){5,})(?![\w.,:]*\d)/g;
const fremde = (text: string) => (text.match(NUMMER) ?? []).filter((n) => ziffern(n).length <= 15 && !reserviert(n)); // länger ist keine Rufnummer (E.164)

const wurzel = path.resolve(__dirname, "..");
const quellen = ["domain", "domain/seed-texts", "demo", "graph/mock"].flatMap((d) =>
  fs
    .readdirSync(path.join(wurzel, d))
    .filter((f) => (d === "domain" ? /^seed.*\.ts$/ : d === "graph/mock" ? /^data\.ts$/ : /\.(ts|json)$/).test(f) && !f.endsWith(".test.ts"))
    .map((f) => path.join(d, f)),
);

describe("Kontaktdaten der Beispieldaten", () => {
  let staende: [string, State][];
  beforeAll(async () => {
    await Promise.all([loadSeedTexts("standard", "en"), loadSeedTexts("allgemein", "en"), loadSeedTexts("allgemein", "de")]);
    await initLocale(["de-DE"]);
    staende = [
      ...(["standard", "allgemein"] as const).flatMap((f) => (["de", "en"] as const).map((l): [string, State] => [`${f}.${l}`, withVerlaufDemo(seed(f, l), l)])),
      ["agentur", seedAgentur()],
      ["edge", edgeSeed()],
      ["neu", seedFirstStart("neu")],
      ["beitritt", seedFirstStart("beitritt")],
      ["gross", seedGross()],
    ];
  });

  it("die Prüfung erkennt Nummern in jeder Schreibweise und lässt nur reservierte durch", () => {
    for (const n of ["0999 000000", "0999 000-12", "0999/000000", "0999000000", "+49 999 000000", "+49 (0) 999 / 00 00 – 00", "+4999900000", "01999 0000000"]) expect(fremde(`Tel. ${n}`), n).toEqual([n]);
    for (const n of ["030 23125 014", "+49 30 23125 014", "+49 (0) 30 / 231 25 – 056", "03023125014", "0171 3920 023", "0176 0406 9044", "01632 960114", "07700 900387", "+44 20 7946 0321"]) {
      expect(reserviert(n), n).toBe(true);
      expect(fremde(`Tel. ${n}\n`), n).toEqual([]);
    }
  });

  it("Telefonnummern von Personen und Kontakten sind reserviert", () => {
    for (const [name, s] of staende) {
      const nummern = [...s.people.map((p) => p.phone ?? ""), ...s.contacts.flatMap((c) => c.phones)].filter(Boolean);
      expect([...new Set(nummern.filter((n) => !reserviert(n)))].slice(0, 20), name).toEqual([]);
    }
    // sonst prüfte der Test nichts
    expect(staende.filter(([, s]) => s.contacts.some((c) => c.phones.length)).map(([n]) => n)).toEqual(expect.arrayContaining(["standard.de", "standard.en", "allgemein.de", "allgemein.en", "agentur", "edge", "gross"]));
  });

  it("Mailadressen von Personen und Kontakten liegen unter .example", () => {
    for (const [name, s] of staende) {
      const adressen = [...s.people.map((p) => p.email), ...s.contacts.flatMap((c) => c.emails), ...s.mailboxes.map((m) => m.address)].filter(Boolean);
      expect([...new Set(adressen.filter((a) => !/\.example$/i.test(a)))].slice(0, 20), name).toEqual([]);
    }
  });

  it("Mails, Signaturen und Chat nennen nur reservierte Nummern", () => {
    for (const [name, s] of staende) {
      // im großen Mandanten entstehen die Texte aus festen Bausteinen (Quelltext-Prüfung unten)
      if (name === "gross") continue;
      const texte = [...s.mails.flatMap((m) => [m.subject, m.body ?? "", m.html ?? ""]), ...s.chat.map((c) => c.text), ...s.tasks.map((t) => t.notes), ...s.events.map((e) => JSON.stringify(e.location ?? ""))];
      expect([...new Set(texte.flatMap(fremde))], name).toEqual([]);
    }
  });

  it("die Quelltexte der Beispieldaten auch", () => {
    expect(quellen).toEqual(expect.arrayContaining(["domain/seed.ts", "domain/seed-agentur.ts", "domain/seed-gross.ts", "domain/seed-texts/allgemein.en.json", "demo/verlauf.ts", "graph/mock/data.ts"]));
    expect(quellen.flatMap((f) => fremde(fs.readFileSync(path.join(wurzel, f), "utf8")).map((n) => `${f}: ${n}`))).toEqual([]);
  });
});
