// Regeln der Darstellung „Verlauf“ (docs/MAIL-VERLAUF.md): Thread-Gruppierung, Personen-Index, Grundlage und Empfänger im
// Antwortfeld, Aufgeklappt-Regel, Betreff-Regel. Beispieldaten: Standarddaten plus `?seed=verlauf` (src/demo/verlauf.ts).

import { describe, expect, it } from "vitest";
import { seed } from "../../../domain/seed";
import { withVerlaufDemo } from "../../../demo/verlauf";
import { listConversations } from "../../../domain/mail-actions";
import type { MailMessage, State } from "../../../domain/types";
import type { Eingebettet, VerlaufEintrag } from "../../../domain/mail-zerleger";
import { verlaufVon } from "./zerlegt";
import { alsKarte, leereZaehlung, sichtbareEintraege, trimBlank, zaehle, zerlegerZeile, antwortEntwurf, betreffZeigen, eigeneAdressen, ersteUngelesene, gegenueber, istOffen, nachLetzter, neuesteKarte, personenIndex, personenListe, threadZeile, titel, zwischenMitPerson } from "./logic";

const demo = (): State => withVerlaufDemo(seed("standard", "de"), "de");
const ME = "alex.weber@kerbler-vermessung.example";
const A = "mb-alex";
const mail = (s: State, id: string) => s.mails.find((m) => m.id === id)!;
const msg = (m: MailMessage): VerlaufEintrag => ({ art: "nachricht", mail: m, z: { eigen: { text: m.body }, eingebettet: null, basis: "keine", diag: { stile: [], tiefe: 0, ms: 0 } } });

describe("Thread-Liste", () => {
  it("eine Zeile je Thread mit Nachricht in der Auswahl; Zeile und Anzahl zählen den ganzen Thread (Gesendet und Empfangen verschmolzen)", () => {
    const s = demo();
    const own = eigeneAdressen(s, [A]);
    const inbox = listConversations(s, [A], `${A}:inbox`, null);
    const halle = inbox.find((c) => c.id === "conv-v-halle")!;
    // im Posteingang liegen nur Georgs und Jonas' Nachrichten, die eigene Antwort liegt in „Gesendet“
    expect(halle.mails.map((m) => m.id)).not.toContain("m-v-h2");
    const row = threadZeile(s, halle, [A], own);
    expect(row.anzahl).toBe(5);
    expect(row.titel).toBe("Neue Halle – wo genau abstecken?");
    expect(row.letzte.id).toBe("m-v-h5");
    expect(row.anhang).toBe(true);
    expect(row.ungelesen).toBe(true);
    expect(row.meine).toBe(false);
    // Gegenüber ohne mich: Absender der neuesten fremden Nachricht zuerst
    expect(row.gegenueber.map((a) => a.name)).toEqual(["Georg Maier", "Jonas Ruf"]);
  });

  it("eigene letzte Nachricht: „Du“, und ein gesendeter Thread rückt nach oben, auch wenn der Ordner nur ältere Eingänge hat", () => {
    const s = demo();
    const own = eigeneAdressen(s, [A]);
    const inbox = listConversations(s, [A], `${A}:inbox`, null);
    const rows = nachLetzter(inbox.map((c) => threadZeile(s, c, [A], own)));
    const statik = rows.find((r) => r.id === "conv-v-statik")!;
    expect(statik.meine).toBe(true);
    expect(statik.letzte.id).toBe("m-v-f3");
    // sortiert nach der neuesten Nachricht des ganzen Threads
    for (let i = 1; i < rows.length; i += 1) expect(rows[i - 1]!.letzte.date >= rows[i]!.letzte.date).toBe(true);
  });

  it("Gegenüber: ich und eigene Postfächer zählen nie, Gruppenmail zeigt alle anderen", () => {
    const s = demo();
    const own = eigeneAdressen(s, [A]);
    expect(own.has(ME)).toBe(true);
    expect(own.has("info@kerbler-vermessung.example")).toBe(false);
    const thread = s.mails.filter((m) => m.conversationId === "conv-v-gruppe").sort((a, b) => a.date.localeCompare(b.date));
    expect(gegenueber(thread, own).map((a) => a.name)).toEqual(["Markus Feld", "Clara Lenz", "Stefan Huber", "Jana Hoffmann"]);
  });

  it("Titel ohne AW:/WG: in Deutsch und Englisch, mehrfach", () => {
    expect(titel("AW: WG: AW: Sonnenhain – Höhe")).toBe("Sonnenhain – Höhe");
    expect(titel("RE: FW: Fwd: Halle")).toBe("Halle");
  });
});

describe("Karten", () => {
  it("Betreff-Regel: auf der ersten Karte und nur bei Änderung (ohne Präfixe)", () => {
    const s = demo();
    const e = ["m-v-h1", "m-v-h2", "m-v-h3"].map((id) => msg(mail(s, id)));
    expect([...betreffZeigen(e)]).toEqual([0]);
    const other = { ...mail(s, "m-v-h3"), subject: "AW: Andere Frage" };
    expect([...betreffZeigen([...e, msg(other)])]).toEqual([0, 3]);
  });

  it("Aufgeklappt-Regel: nur die neueste immer offen, sonst nur, was man aufklappt", () => {
    const s = demo();
    const e = ["m-v-h1", "m-v-h2", "m-v-h3", "m-v-h4", "m-v-h5"].map((id) => msg(mail(s, id)));
    const newest = neuesteKarte(e);
    expect(newest).toBe("m-v-h5");
    expect(istOffen("m-v-h5", newest, new Set())).toBe(true);
    expect(istOffen("m-v-h3", newest, new Set())).toBe(false);
    expect(istOffen("m-v-h3", newest, new Set(["m-v-h3"]))).toBe(true);
    // die neueste lässt sich nicht zuklappen
    expect(istOffen("m-v-h5", newest, new Set(["m-v-h5"]))).toBe(true);
    // Ungelesen-Linie vor der ersten ungelesenen eingehenden Nachricht
    expect(ersteUngelesene(e)).toBe("m-v-h4");
  });
});

describe("Antwortfeld: Grundlage und Empfänger", () => {
  it("Antworten an einer älteren Karte: an den Absender; Allen antworten: An und Cc ohne mich", () => {
    const s = demo();
    const own = eigeneAdressen(s, [A]);
    const h3 = mail(s, "m-v-h3");
    const reply = antwortEntwurf(s, h3, "reply", [A], own);
    expect(reply.to.map((a) => a.name)).toEqual(["Georg Maier"]);
    expect(reply.cc).toEqual([]);
    expect(reply.inReplyTo).toBe("m-v-h3");
    expect(reply.quoted).toBe(true);
    expect(reply.subject).toBe("AW: Neue Halle – wo genau abstecken?");
    const all = antwortEntwurf(s, h3, "replyAll", [A], own);
    expect(all.to.map((a) => a.name)).toEqual(["Georg Maier"]);
    expect(all.cc.map((a) => a.name)).toEqual(["Jonas Ruf"]);
    expect([...all.to, ...all.cc].some((a) => a.email === ME)).toBe(false);
  });

  it("auf die eigene Nachricht: Antworten an deren An, Allen antworten an An+Cc (wie Outlook), nie Bcc", () => {
    const s = demo();
    const own = eigeneAdressen(s, [A]);
    const base = mail(s, "m-v-w4");
    const w4 = { ...base, to: [base.to[0]!, base.cc[0]!], cc: base.cc.slice(1), bcc: [{ name: "Tobias Kerbler", email: "tobias.kerbler@kerbler-vermessung.example" }] };
    const reply = antwortEntwurf(s, w4, "reply", [A], own);
    expect(reply.to.map((a) => a.name)).toEqual(["Markus Feld", "Clara Lenz"]);
    expect(reply.cc).toEqual([]);
    const all = antwortEntwurf(s, w4, "replyAll", [A], own);
    expect(all.to.map((a) => a.name)).toEqual(["Markus Feld", "Clara Lenz"]);
    expect(all.cc.map((a) => a.name)).toEqual(["Stefan Huber", "Jana Hoffmann"]);
    expect(all.bcc).toEqual([]);
  });

  it("Weiterleiten: „an“ leer, Betreff WG:, Anhänge gehen mit, Verlauf hängt an", () => {
    const s = demo();
    const own = eigeneAdressen(s, [A]);
    const fwd = antwortEntwurf(s, mail(s, "m-v-h4"), "forward", [A], own);
    expect(fwd.to).toEqual([]);
    expect(fwd.subject).toBe("WG: Neue Halle – wo genau abstecken?");
    expect(fwd.attachments.map((a) => a.name)).toEqual(["Fundamentplan_F-02.pdf"]);
    expect(fwd.quoted).toBe(true);
  });
});

describe("Personen-Index", () => {
  it("Gruppenmail steht bei jeder Person einzeln; ich komme nicht vor", () => {
    const s = demo();
    const index = personenIndex(s, [A]);
    const people = personenListe(index);
    expect(people.some((p) => p.adressen.includes(ME))).toBe(false);
    const has = (name: string, id: string) => people.find((p) => p.name === name)!.mails.some((m) => m.id === id);
    // Markus Feld an mich, Clara, Stefan, cc Jana
    for (const name of ["Markus Feld", "Clara Lenz", "Stefan Huber", "Jana Hoffmann"]) expect(has(name, "m-v-w1")).toBe(true);
    // Stefan antwortet nur mir: nur bei Stefan
    expect(has("Stefan Huber", "m-v-w3")).toBe(true);
    expect(has("Clara Lenz", "m-v-w3")).toBe(false);
    // Clara über drei Threads
    const clara = people.find((p) => p.name === "Clara Lenz")!;
    expect(new Set(clara.mails.map((m) => m.conversationId))).toEqual(new Set(["conv-lenz-abstand", "conv-v-keller", "conv-v-gruppe"]));
    // chronologisch, letzte Nachricht zuletzt
    expect(clara.mails.map((m) => m.date)).toEqual([...clara.mails.map((m) => m.date)].sort());
    expect(clara.letzte).toBe(clara.mails.at(-1));
  });

  it("Kontakt mit zwei Adressen ist eine Person; Bcc zählt nur bei eigenen Nachrichten", () => {
    const s = demo();
    const c = s.contacts.find((x) => x.id === "c-lenz")!;
    c.emails = [...c.emails, "clara@lenz-privat.example"];
    s.mails = [...s.mails, { ...s.mails.find((m) => m.id === "m-v-w2")!, id: "m-x1", from: { name: "Clara", email: "clara@lenz-privat.example" }, date: "2026-11-27T08:00:00.000Z" }];
    // eingehende Nachricht mit Bcc-Angabe (kommt so nie vor): zählt nicht
    s.mails.push({ ...s.mails.find((m) => m.id === "m-v-h1")!, id: "m-x2", bcc: [{ name: "Nina Sauter", email: "n.sauter@ib-sauter.example" }] });
    const index = personenIndex(s, [A]);
    const claras = [...index.values()].filter((p) => p.name.startsWith("Clara"));
    expect(claras).toHaveLength(1);
    expect(claras[0]!.mails.some((m) => m.id === "m-x1")).toBe(true);
    expect(claras[0]!.adressen).toContain("clara@lenz-privat.example");
    const nina = [...index.values()].find((p) => p.name === "Nina Sauter")!;
    expect(nina.mails.some((m) => m.id === "m-x2")).toBe(false);
  });

  it("wird nur bei geänderten Mails neu aufgebaut", () => {
    const s = demo();
    const a = personenIndex(s, [A]);
    expect(personenIndex(s, [A])).toBe(a);
    const t = { ...s, mails: [...s.mails] };
    expect(personenIndex(t, [A])).not.toBe(a);
  });

  it("Zwischenmail gehört zur Person, wenn sie in Von, An oder Cc des Zitatkopfs steht", () => {
    expect(zwischenMitPerson({ from: { name: "Nina", email: "N.Sauter@ib-sauter.example" }, to: [], cc: [] }, ["n.sauter@ib-sauter.example"])).toBe(true);
    expect(zwischenMitPerson({ to: [{ name: "Clara", email: "c.lenz@studio-lenz.example" }], cc: [] }, ["n.sauter@ib-sauter.example"])).toBe(false);
  });
});

describe("Mail-HTML im Verlauf", () => {
  it("leere Absätze am Rand fallen weg, innen bleiben sie", () => {
    expect(trimBlank('<div>Hallo,</div><div><br></div><div>Gruß</div><div><br></div><div><br></div>')).toBe("<div>Hallo,</div><div><br></div><div>Gruß</div>");
    expect(trimBlank('<style>p{}</style><p class="MsoNormal">&nbsp;</p><p class="MsoNormal">Text</p><p class="MsoNormal">&nbsp;</p>')).toBe('<style>p{}</style><p class="MsoNormal">Text</p>');
    expect(trimBlank('<div class="WordSection1"><p>Text</p><p>&nbsp;</p></div>')).toBe('<div class="WordSection1"><p>Text</p></div>');
  });
});

describe("Sicherung: keine leeren Zwischenmails als Karte", () => {
  const zw = (from: { name: string; email: string } | undefined, text: string): VerlaufEintrag => {
    const e: Eingebettet = { art: "weiterleitung", stil: "apple", kopf: { from, to: [], cc: [] }, kopfRoh: "Anfang der weitergeleiteten Nachricht:", inhalt: { eigen: { text }, eingebettet: null, basis: "keine", diag: { stile: [], tiefe: 1, ms: 0 } } };
    return { art: "zwischen", e, aus: "m-1", auchIn: [] };
  };
  it("ohne Absender oder ohne eigenen Text bleibt sie im Zitat; mit beidem wird sie Karte", () => {
    expect(alsKarte(zw(undefined, "Anfang der weitergeleiteten Nachricht:"))).toBe(false);
    expect(alsKarte(zw(undefined, "↪"))).toBe(false);
    expect(alsKarte(zw({ name: "", email: "" }, "Hallo"))).toBe(false);
    expect(alsKarte(zw({ name: "Stefan Huber", email: "bauleitung@bau-huber.example" }, "> \n> ↪"))).toBe(false);
    expect(alsKarte(zw({ name: "Stefan Huber", email: "bauleitung@bau-huber.example" }, "Hallo Herr Brandt,"))).toBe(true);
    const s = demo();
    const nachricht = msg(mail(s, "m-v-i2"));
    expect(sichtbareEintraege([zw(undefined, "↪"), nachricht]).map((e) => e.art)).toEqual(["nachricht"]);
  });

  it("Verlauf der Beispieldaten: jede Zwischenmail hat Absender und Text (iPhone- und Outlook-Weiterleitung, Florians Beispiel)", () => {
    const s = demo();
    for (const conv of ["conv-v-ios", "conv-v-xr", "conv-v-keller", "conv-v-halle", "conv-v-gruppe"]) {
      const { eintraege } = verlaufVon(s, conv, [A]);
      for (const e of eintraege) if (e.art === "zwischen") expect(alsKarte(e), conv).toBe(true);
    }
    expect(verlaufVon(s, "conv-v-keller", [A]).eintraege.filter((e) => e.art === "zwischen")).toHaveLength(2);
  });
});

describe("Protokollzeile Zerleger: nur Zahlen", () => {
  it("Verlauf aller Beispiel-Threads gezählt: Zeile ohne Namen, Adressen, Betreffe oder Texte, jede Nachricht einmal", () => {
    const s = demo();
    const z = leereZaehlung();
    const seen = new Set<string>();
    const convs = [...new Set(s.mails.filter((m) => m.mailboxId === A && !m.isDraft).map((m) => m.conversationId))];
    for (const c of convs) {
      const { eintraege } = verlaufVon(s, c, [A]);
      zaehle(z, eintraege, seen);
      zaehle(z, eintraege, seen); // zweimal geöffnet: zählt nicht doppelt
    }
    const line = zerlegerZeile(z);
    expect(line).toMatch(/^messages=\d+; basis struktur=\d+ muster=\d+ keine=\d+; stile [a-z=\d -]+; eigen-leer muster=\d+ struktur=\d+; zwischen=\d+ zwischen-leer=\d+; spruenge=\d+$/);
    expect(z.n).toBe(new Set(convs.flatMap((c) => verlaufVon(s, c, [A]).thread.map((m) => m.id))).size);
    expect(z.zwischen).toBeGreaterThanOrEqual(3);
    expect(z.spruenge).toBeGreaterThanOrEqual(2);
    // kein Inhalt: Namen, Adressen, Betreffe, Wörter aus den Texten
    const words = new Set<string>();
    for (const m of s.mails) for (const w of [m.from.name, m.from.email, m.subject, ...m.to.map((a) => a.email), ...m.body.split(/\s+/)]) if (w && /\p{L}{4,}/u.test(w)) words.add(w);
    const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const leaked = [...words].filter((w) => new RegExp(`(^|[^\\p{L}])${esc(w)}([^\\p{L}]|$)`, "u").test(line) && !["basis", "struktur", "muster", "keine", "stile", "messages", "zwischen", "spruenge"].includes(w));
    expect(leaked).toEqual([]);
  });

  it("fremde Stil-Bezeichner mit Inhalt kommen nie in die Zeile", () => {
    const z = leereZaehlung();
    z.stile["Georg Maier <maier@x.example>"] = 3;
    z.stile.gmail = 2;
    expect(zerlegerZeile(z)).not.toContain("Maier");
    expect(zerlegerZeile(z)).toContain("gmail=2");
  });
});
