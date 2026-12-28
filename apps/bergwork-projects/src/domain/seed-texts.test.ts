import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { seedFirstStart } from "./seed-onboarding";
import { recordSeedTexts } from "./seed-texts";
import { initLocale, loadSeedTexts } from "../i18n";
import { demoProfile } from "../demo/profiles";
import standardEn from "./seed-texts/standard.en.json?raw";
import generalDe from "./seed-texts/allgemein.de.json?raw";
import generalEn from "./seed-texts/allgemein.en.json?raw";

const used = recordSeedTexts(() => {
  seed("standard", "de");
  seedFirstStart("neu");
});
/** Schlüssel, die ein Katalog übersetzen muss (Eigenschafts-/Rollenschlüssel, Symbole und Ortsgebundenes nur, wo sie sich ändern) */
const needed = [...used].filter((k) => !k.startsWith("key|") && !k.startsWith("icon|") && !k.startsWith("local|"));

describe("Texte der Beispieldaten", () => {
  for (const [name, raw] of [["standard.en", standardEn], ["allgemein.de", generalDe], ["allgemein.en", generalEn]] as const) {
    it(`${name}: jeder Quelltext übersetzt, keiner zu viel`, () => {
      const c = JSON.parse(raw) as Record<string, string>;
      expect(needed.filter((k) => !(k in c))).toEqual([]);
      expect(Object.keys(c).filter((k) => !used.has(k))).toEqual([]);
    });
  }

  it("gleicher Aufbau in jeder Sprache, englisch ohne Deutsch, allgemeines Büro ohne Vermessung", async () => {
    await initLocale(["en-US"]);
    await Promise.all([loadSeedTexts("standard", "en"), loadSeedTexts("allgemein", "en"), loadSeedTexts("allgemein", "de")]);
    const de = seed("standard", "de");
    const en = seed("standard", "en");
    const general = seed("allgemein", "en");
    // IDs aus uid() (Aufgaben, Entwürfe) sind zufällig, daher nur die festen IDs und Anzahlen
    const fixed = (ids: string[]) => ids.filter((id) => /^[a-z]+-\d+$|^p-/.test(id));
    const shape = (s: ReturnType<typeof seed>) => [s.projects.map((p) => p.id), fixed(s.mails.map((m) => m.id)), s.mails.length, s.events.map((e) => e.id), s.tasks.length, s.contacts.length];
    expect(shape(en)).toEqual(shape(de));
    expect(shape(general)).toEqual(shape(de));
    expect(en.files.length).toBe(de.files.length);
    expect(en.demoLang).toBe("en");
    expect(general.demoFlavor).toBe("allgemein");
    const text = (s: ReturnType<typeof seed>) => JSON.stringify([s.projects, s.tasks, s.files.map((f) => f.name), s.mails.map((m) => [m.subject, m.body]), s.chat, s.events, s.pages, s.templates]);
    expect(text(general)).not.toMatch(/Vermessung|Flurstück|Gemarkung|Lageplan erstellen|Absteckung|Kataster|Messung|survey/i);
    expect(text(seed("allgemein", "de"))).not.toMatch(/Vermessung|Flurstück|Gemarkung|Absteckung|Kataster|Messung/);
    expect(text(en)).not.toMatch(/\b(?:und|der|die|das|mit|für|Grüße)\b/);
    expect(text(general)).not.toMatch(/\b(?:und|der|die|das|mit|für|Grüße)\b/);
    await initLocale(["de-DE"]);
  });

  it("allgemeines Büro englisch: englische Namen, Orte, Adressen und Währung, keine deutschen aus dem DE-Katalog", async () => {
    await initLocale(["en-US"]);
    await Promise.all([loadSeedTexts("allgemein", "en"), loadSeedTexts("allgemein", "de")]);
    const de = seed("allgemein", "de");
    const en = seed("allgemein", "en");
    // Namen und Orte des deutschen Büros: Personen, Kontakte, Firmen, Anschriften, Standorte, Mailadressen, Firmenname
    const sources = [
      de.company.name,
      ...de.people.map((p) => p.name),
      ...de.contacts.flatMap((c) => [c.name, c.organization ?? "", c.address ?? ""]),
      ...de.projects.flatMap((p) => [p.name, ...Object.values(p.variables ?? {}).map((v) => (typeof v === "string" ? v : v.value))]),
      ...de.events.map((e) => e.location ?? ""),
    ];
    // Wörter, die auch englisch passen (Vornamen, Fachwörter, Mail-Anbieter abgeleiteter Kontakte)
    const generic = new Set(["Partner", "Alex", "Daniel", "Nina", "Studio", "Dr", "Catering", "Mailbox"]);
    const words = [...new Set(sources.join(" ").match(/\p{Lu}[\p{L}]{2,}/gu) ?? [])].filter((w) => !generic.has(w));
    expect(words).toEqual(expect.arrayContaining(["Kerbler", "Weber", "Hoffmann", "Sommer", "Roth", "Huber", "Maier", "Engel", "Talheim", "Seefelden", "Sonnenhalde", "Marktstraße", "Seeblick", "GmbH"]));
    const shown = JSON.stringify(en);
    const found = words.filter((w) => new RegExp(`(?<![\\p{L}])${w}(?![\\p{L}])`, "u").test(shown));
    expect(found).toEqual([]);
    // Mailadressen, Domain, Pfade: auch klein geschrieben kein deutscher Name oder Ort
    const lower = words.map((w) => w.toLowerCase());
    const addresses = [en.company.domain, ...en.people.map((p) => p.email), ...en.contacts.flatMap((c) => c.emails), ...en.mails.flatMap((m) => [m.from.email, ...m.to.map((t) => t.email)]), ...(en.devices ?? []).flatMap((d) => d.syncs.map((x) => x.localPath))];
    const parts = (a: string) => a.toLowerCase().split(/[^\p{L}]+/u);
    expect(addresses.filter((a) => parts(a).some((x) => lower.includes(x)))).toEqual([]);
    // Kürzel und Mailadresse passen zum Namen, Postleitzahlen britisch, Pfund
    for (const p of en.people) {
      expect(p.initials).toBe(p.name.split(" ").map((w) => w[0]).join(""));
      expect(p.email).toBe(`${p.name.toLowerCase().replace(" ", ".")}@${en.company.domain}`);
    }
    expect(en.contacts.filter((c) => c.address).every((c) => /[A-Z]{2}\d \d[A-Z]{2}$/.test(c.address!))).toBe(true);
    expect(en.setup?.currency).toBe("GBP");
    expect(de.setup?.currency).toBe("EUR");
    // Generierte Vorschauen (Pläne, Tabellen, Gästeliste)
    const profile = JSON.stringify({ ...demoProfile("allgemein", "en"), samples: demoProfile("allgemein", "en").samples() });
    expect(words.filter((w) => new RegExp(`(?<![\\p{L}])${w}(?![\\p{L}])`, "u").test(profile))).toEqual([]);
    expect(profile).not.toContain("€");
    await initLocale(["de-DE"]);
  });
});
