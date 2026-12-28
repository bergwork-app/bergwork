// Fehlerklassen aus der Handprüfung der Korpora (Runden in interne Notiz mail-zerleger), je Klasse ein
// kleines, erfundenes Beispiel in der Form des Fundes – keine Korpusdaten im Repo.

import { describe, expect, it } from "vitest";
import { kette, zerlege } from "./index";
import { parseAdressen } from "./kopf";
import { nieVerlust } from "./pruef/pruefen";

const z = (text: string) => {
  const r = zerlege({ text });
  expect(nieVerlust({ text }, r)).toEqual({ fehlt: "", zuviel: "" });
  return r;
};

describe("Korpusfunde Runde 1", () => {
  it("R1: Antwort unter dem Zitat ist keine Signatur (nicht trennen)", () => {
    for (const unten of ["Aua, vergesst es, wir haben ja API 0.6: http://example.org/api/0.6\nLeider rendert das nicht.", "+1. This got me thinking.\nWe should add a debugging section to the wiki.\nMark", "Äh... Welche meiner Aussagen willst Du verorten?\nMfG Max\n-- \nMusterstr. 30, D-12345 Musterstadt"]) {
      const r = z(`Max Muster <max@example.com> wrote:\n> Hat jemand eine Datei?\n> Ich würde das gern sehen.\n\n${unten}`);
      expect(r.eingebettet).toBeNull();
    }
    // ein echter Kontaktblock nach dem Zitat bleibt Signatur
    const ok = z("Danke!\n\nMax Muster <max@example.com> wrote:\n> Frage\n> zwei\n\nMax Muster\nMuster GmbH\nTel. +49 30 1234567");
    expect(ok.signatur?.text).toContain("Muster GmbH");
  });

  it("A1: starker Zitatkopf, darunter „[...]“ und Inline-Antworten: nicht trennen", () => {
    const r = z("Hallo Walter,\nAm Mittwoch 05 Oktober 2011 schrieb Walter Beispiel:\n[...]\n> Ganz konkret habe ich das versucht.\nDas geht so nicht.\n> Und dann?\nDann neu starten.\n\nGruß Max");
    expect(r.eingebettet).toBeNull();
    expect(r.eigen.text).toContain("Dann neu starten.");
  });

  it("T1/K2/K3: umbrochene Lotus-Trennzeile, Name und Datum über To:/cc:/Subject:", () => {
    const r = z(
      "FYI\n---------------------- Forwarded by Max Muster/HOU/ORG on 07/06/2000 05:15\nPM ---------------------------\n\n\nEva Beispiel@ORG\n10/21/99 04:00 PM\nTo: Max Muster/HOU/ORG@ORG\ncc: \nSubject: Re: Reise\n\nGerne, bis dann.",
    );
    expect(r.eigen.text).toBe("FYI");
    const e = kette(r)[0]!;
    expect(e.art).toBe("weiterleitung");
    expect(e.stil).toBe("lotus");
    expect(e.kopf.from?.name).toBe("Eva Beispiel"); // Notes-Domäne entfernt (K4c, Runde 9)
    expect(e.kopf.date?.iso).toBe("1999-10-21T16:00");
    expect(e.kopf.subject).toBe("Re: Reise");
    expect(e.inhalt.eigen.text).toBe("Gerne, bis dann.");
  });

  it("K2: „Name <x@y> 03/20/2001 01:19 PM“ in einer Zeile, Firmenzeile davor (K11)", () => {
    const r = z('Siehe unten.\n----- Forwarded by Max Muster/NA/ORG on 03/20/2001 01:45 PM -----\n\nMuster North America Corp.\n\n"Beispiel, Eva" <eva@example.com> 03/20/2001 01:19 PM\nTo: "Max (E-mail)" <max@example.com>\ncc: \nSubject: Termin\n\nText');
    const e = kette(r)[0]!;
    expect(r.eigen.text).toBe("Siehe unten.");
    expect(e.kopf.from).toEqual({ name: "Beispiel, Eva", email: "eva@example.com" });
    expect(e.kopf.date?.iso).toBe("2001-03-20T13:19");
    expect(e.inhalt.eigen.text).toBe("Text");
  });

  it("K10: „From: Name 06/26/2000 01:02 PM“", () => {
    const e = kette(z("Ok.\n\nFrom: Eva Beispiel 06/26/2000 01:02 PM\nTo: Max Muster/HOU/ORG@ORG\ncc: \nSubject: Treffen\n\nWann?"))[0]!;
    expect(e.kopf.from?.name).toBe("Eva Beispiel");
    expect(e.kopf.date?.iso).toBe("2000-06-26T13:02");
  });

  it("K1: lange Empfängerliste über mehrere Zeilen", () => {
    const e = kette(z("Danke.\n\n-----Original Message-----\nFrom: Eva Beispiel [mailto:eva@example.com]\nSent: Friday, March 23, 2001 1:24 PM\nTo: a@example.com; b@example.com; c@example.org;\nd@example.net; e@example.com;\nf@example.com\nSubject: Liste\n\nInhalt"))[0]!;
    expect(e.kopf.to.map((a) => a.email)).toEqual(["a@example.com", "b@example.com", "c@example.org", "d@example.net", "e@example.com", "f@example.com"]);
    expect(e.kopf.subject).toBe("Liste");
    expect(e.inhalt.eigen.text).toBe("Inhalt");
  });

  it("K4/K5/K6: Namen mit Komma vor [mailto:], Exchange-Umschlag, X.500-Adressen", () => {
    expect(parseAdressen("Orr, Robert K. [mailto:rorr@example.ca]")).toEqual([{ name: "Orr, Robert K.", email: "rorr@example.ca" }]);
    expect(parseAdressen('"Beispiel, Eva" <eva@example.com>@ORG [mailto:IMCEANOTES-+22Beispiel+2C+20Eva+22+20+3Ceva+40example+2Ecom+3E+40ORG@ORG.com]')).toEqual([{ name: "Beispiel, Eva", email: "eva@example.com" }]);
    expect(parseAdressen("kevin@example.com@ORG")).toEqual([{ name: "", email: "kevin@example.com" }]);
    expect(parseAdressen("Muster, Max </O=ORG/OU=NA/CN=RECIPIENTS/CN=MMUSTER>, Beispiel, Eva </O=ORG/OU=NA/CN=RECIPIENTS/CN=EBEISP>")).toEqual([{ name: "Muster, Max", email: "" }, { name: "Beispiel, Eva", email: "" }]);
  });

  it("T2: „--------- Inline attachment follows ---------“ ist eine Weiterleitung", () => {
    const r = z("Zur Info\n--------- Inline attachment follows ---------\n\nFrom: Eva Beispiel <eva@example.com>\nTo: max@example.com\nDate: Wednesday, February 6, 2002 3:53:05 GMT\nSubject: Bericht\n\nHallo");
    expect(r.eigen.text).toBe("Zur Info");
    expect(kette(r)[0]!.art).toBe("weiterleitung");
  });

  it("K8/K9/K13: Kurzköpfe ohne Verb, „Name schrieb:“, chinesischer Gmail-Kopf", () => {
    expect(kette(z("Ja.\n\n2013/10/13 Max Muster <max@example.com>\n> eins\n> zwei"))[0]!.kopf.from).toEqual({ name: "Max Muster", email: "max@example.com" });
    expect(kette(z("Ja.\n\nGarry schrieb:\n> eins\n> zwei"))[0]!.kopf.from?.name).toBe("Garry");
    const cn = kette(z("好\n\nYang Li <yang@example.com> 于2023年11月7日周二 22:02写道：\n> eins\n> zwei"))[0]!;
    expect(cn.kopf.from).toEqual({ name: "Yang Li", email: "yang@example.com" });
    expect(cn.kopf.date?.iso).toBe("2023-11-07T22:02");
  });

  it("R2: Anhangzeilen nach dem Zitat verhindern die Trennung nicht", () => {
    const r = z("Bitte prüfen.\n\n> -----Original Message-----\n> From: Eva Beispiel\n> Sent: Monday, May 21, 2001 6:02 PM\n> Subject: Vertrag\n>\n> Anbei.\n> <<VERTRAG.DOC>>\n - VERTRAG.DOC");
    expect(r.eigen.text).toBe("Bitte prüfen.");
    expect(r.eingebettet).not.toBeNull();
  });

  it("G1: GroupWise-Kopf „>>> Name <x@y> 02/07/01 06:41AM >>>“", () => {
    const r = z('Erledigt.\n\n>>> "Eva Beispiel" <eva@example.com> 02/07/01 06:41AM >>>\nBitte den Entwurf ansehen.\nDanke');
    expect(r.eigen.text).toBe("Erledigt.");
    const e = kette(r)[0]!;
    expect(e.kopf.from).toEqual({ name: "Eva Beispiel", email: "eva@example.com" });
    expect(e.kopf.date?.iso).toBe("2001-02-07T06:41");
  });

  it("S1/H1: PGP-Signatur am Ende; Kontaktzeilen und Hinweis im selben Absatz", () => {
    const pgp = z("Text der Antwort.\n\nGruß Max\n-----BEGIN PGP SIGNATURE-----\nVersion: GnuPG v1\n\niD8DBQFabc\n=abcd\n-----END PGP SIGNATURE-----");
    expect(pgp.signatur?.text.startsWith("-----BEGIN PGP SIGNATURE-----")).toBe(true);
    const h = z("Bitte bestätigen.\n\nDanke.\n\nEva Beispiel\nAssistenz\n030/1234567\n======================\nThis e-mail is confidential and intended solely for the addressee. If you have received this e-mail in error, please notify the sender and delete it. Any disclosure is prohibited.");
    expect(h.hinweis?.text.startsWith("====")).toBe(true);
  });
});

describe("Korpusfunde Runde 2", () => {
  it("K3b: Lotus-Spaltensatz mit „From:“ mitten in der Zeile, Datum am Ende bzw. in der Folgezeile", () => {
    const r = z("Siehe unten.\n\n   \n\tMuster Services  From:  Max Muster                           10/23/2001 07:21 PM\t\n\t\t\n\n\nTo:\tEva Beispiel/HOU/ORG@ORG\ncc:\tJan Probe/ORG@ORG\nSubject:\tRe: Index\n\nWarum so?");
    expect(r.eigen.text).toBe("Siehe unten.");
    const e = kette(r)[0]!;
    expect(e.kopf.from?.name).toBe("Max Muster");
    expect(e.kopf.date?.iso).toBe("2001-10-23T19:21");
    expect(e.kopf.subject).toBe("Re: Index");
    const r2 = z('Einwände?\n\n\tMuster Corp.\n\t\n\tFrom:  "Beispiel, Eva" <eva@example.com>                           \n01/03/2001 06:37 AM\n\t\n\nTo: "\'Muster, Max\'" <max@example.com>\ncc:  \nSubject: FW: Verfahren\n\nText');
    const e2 = kette(r2)[0]!;
    expect(r2.eigen.text).toBe("Einwände?");
    expect(e2.kopf.from).toEqual({ name: "Beispiel, Eva", email: "eva@example.com" });
    expect(e2.kopf.date?.iso).toBe("2001-01-03T06:37");
  });

  it("D1: Zahlendatum in französischen/deutschen Zitatköpfen ist Tag/Monat", () => {
    expect(kette(z("Ok\n\nLe 10/03/2018 à 06:06, Max Muster a écrit :\n> eins\n> zwei"))[0]!.kopf.date?.iso).toBe("2018-03-10T06:06");
    expect(kette(z("Ok\n\nOn 10/03/2018 06:06, Max Muster wrote:\n> eins\n> zwei"))[0]!.kopf.date?.iso).toBeUndefined();
  });

  it("K9b/K13b/K14/K5b: „hat geschrieben“, chinesischer Thunderbird-Kopf, „Subj:“, Exchange-Umschlag", () => {
    expect(kette(z("Ja.\n\nMax Muster <max@example.com> hat geschrieben:\n> eins\n> zwei"))[0]!.kopf.from).toEqual({ name: "Max Muster", email: "max@example.com" });
    const cn = kette(z("好\n\n在 2019/6/5 下午6:49, Max Muster 写道:\n> eins\n> zwei"))[0]!;
    expect(cn.kopf.from?.name).toBe("Max Muster");
    expect(cn.kopf.date?.iso).toBe("2019-06-05T18:49");
    expect(kette(z("Ok\n\n----Original Message-----\nFrom: Max Muster/Corp/ORG\nTo: Eva Beispiel\nSubj: Bericht\nSent: Friday, December 15, 2000 11:39 AM\n\nText"))[0]!.kopf.subject).toBe("Bericht");
    expect(parseAdressen("navigator@example.com@ORG [mailto:IMCEANOTES-navigator+40example+2Ecom+40ORG@ORG.com]")).toEqual([{ name: "", email: "navigator@example.com" }]);
  });
});

describe("Korpusfunde Runde 3", () => {
  it("K2c/K15/D2: „Please respond to“, „Im Auftrag von“, ctime-Datum", () => {
    const l = kette(z('FYI\n---------------------- Forwarded by Max Muster/HOU/ORG on 06/29/2000 04:25 PM ---------------------------\n\n"Eva Beispiel" <eva@example.com> on 06/29/2000 02:57:58 PM\nPlease respond to eva@example.com\nTo: max@example.com\ncc: \nSubject: Urlaub\n\nText'))[0]!;
    expect(l.kopf.from).toEqual({ name: "Eva Beispiel", email: "eva@example.com" });
    expect(l.kopf.date?.iso).toBe("2000-06-29T14:57:58");
    const a = kette(z("Ja.\n\nVon: liste-bounces@example.org [mailto:liste-bounces@example.org] Im Auftrag von Max Muster\nGesendet: Dienstag, 9. Juni 2009 21:55\nAn: Liste\nBetreff: Re: Frage\n\nText"))[0]!;
    expect(a.kopf.from).toEqual({ name: "Max Muster", email: "" });
    const c = kette(z("Ok\n\n-----Original Message-----\nFrom: Muster, Max <max@example.com>\nTo: Beispiel, Eva <eva@example.com>\nSent: Tue Feb 12 14:45:29 2002\nSubject: Modell\n\nText"))[0]!;
    expect(c.kopf.date?.iso).toBe("2002-02-12T14:45:29");
  });
});

describe("Korpusfunde Runde 4", () => {
  it("S5/H3: Verweisliste nach dem Gruß ist keine Signatur; Hinweis nach zweitem „--“", () => {
    const v = z("Das geht über die Ansicht.\n\nBest,\nMax\n\n[1] - https://example.org/docs/spec\n[2] - https://example.org/issue/330");
    expect(v.signatur).toBeUndefined();
    const h = z("Danke!\n\n-- \n*Max Muster*\n*DevOps*\n--\nThis email and any files transmitted with it are confidential and intended solely for the use of the individual to whom they are addressed. If you have received this email in error please notify the sender.");
    expect(h.signatur?.text).toContain("Max Muster");
    expect(h.hinweis?.text).toContain("confidential");
  });
});

describe("Korpusfunde Runde 5", () => {
  it("R3: Untenantwort mit Listenfuß ist keine Signatur", () => {
    const r = z("On 11/6/23 20:32, Max Muster wrote:\n> eins\n> zwei\n\nhttps://example.org/presentations.html#split\n\n-chris\n\n---------------------------------------------------------------------\nTo unsubscribe, e-mail: users-unsubscribe@example.org\nFor additional commands, e-mail: users-help@example.org");
    expect(r.eingebettet).toBeNull();
    // ohne Antwort darunter ist der Fuß ein Hinweis
    const f = z("Ja.\n\nOn 11/6/23 20:32, Max Muster wrote:\n> eins\n> zwei\n\n---------------------------------------------------------------------\nTo unsubscribe, e-mail: users-unsubscribe@example.org\nFor additional commands, e-mail: users-help@example.org");
    expect(f.hinweis?.text).toContain("To unsubscribe");
  });

  it("K16/K17/K3d/G2: To-Block im Lotus-Spaltensatz, „Send Time:“, Firmenzeile, GroupWise ohne Jahr", () => {
    const l = kette(z('Bitte entfernen.\n\n   \n\tMuster Corp.\n\t\n\tFrom:  "Eva Beispiel" <eva@example.org>                           \n04/02/2001 07:23 AM\n\t\n\nTo: <a@example.com>, <b@example.com>, \n<c@example.com>\ncc:  \nSubject: Entwurf\n\nText'))[0]!;
    expect(l.kopf.to.map((a) => a.email)).toEqual(["a@example.com", "b@example.com", "c@example.com"]);
    expect(l.kopf.subject).toBe("Entwurf");
    const a = kette(z("Ok\n\n------------------------------------------------------------------\nFrom:Max Muster <max@example.com>\nSend Time:2019年6月14日(星期五) 22:50\nTo:user <user@example.org>\nSubject:Heap\n\nText"))[0]!;
    expect(a.kopf.from).toEqual({ name: "Max Muster", email: "max@example.com" });
    expect(a.kopf.date?.iso).toBe("2019-06-14T22:50");
    const g = kette(z('Ja.\n\n>>> "Max Muster" <max@example.com> 10/21 11:34 AM >>>\nText'))[0]!;
    expect(g.kopf.from).toEqual({ name: "Max Muster", email: "max@example.com" });
  });
});

describe("Korpusfunde Runde 6 (talk-it, Italienisch)", () => {
  it("K18: „Ogg:“ (Oggetto) ist der Betreff", () => {
    const e = kette(z("Prova così.\n\n----Messaggio originale----\nDa: max@example.com\nData: 1-mar-2014 9.51\nA: <lista@example.org>\nOgg: [Lista] Correzione errori\n\nTesto"))[0]!;
    expect(e.kopf.subject).toBe("[Lista] Correzione errori");
    expect(e.inhalt.eigen.text).toBe("Testo");
  });

  it("K1b: umbrochene To-Zeile als letztes Feld, Fortsetzung mitten in einer Adresse", () => {
    const e = kette(z('FYI\n\n---------- Forwarded message ----------\nFrom: Max Muster <max@example.com>\nDate: 2014-10-29 13:32 GMT+02:00\nSubject: Re: Bilder\nTo: Eva Beispiel <eva@example.org>, Liste <\nliste@example.org>, Otto Probe <otto@example.net>,\n" team a example.org" <team@example.org>\n\nHello, I have been talking.'))[0]!;
    expect(e.kopf.to.map((a) => a.email)).toEqual(["eva@example.org", "liste@example.org", "otto@example.net", "team@example.org"]);
    expect(e.inhalt.eigen.text).toBe("Hello, I have been talking.");
    // ohne Leerzeile danach bleibt die Folgezeile Inhalt
    const f = kette(z("FYI\n\n---------- Forwarded message ----------\nFrom: Max Muster <max@example.com>\nSubject: Re: Bilder\nTo: Eva Beispiel <eva@example.org>\nBitte an otto@example.net weitergeben, danke.\nZweite Zeile."))[0]!;
    expect(f.inhalt.eigen.text).toContain("Bitte an otto@example.net");
  });

  it("S6: „- -- “ (Signaturtrenner in einer PGP-signierten Mail) trennt die Signatur ab", () => {
    const r = z("-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA1\n\nNon vedo link.\n\n- -- \nMax Muster\n-----BEGIN PGP SIGNATURE-----\nVersion: GnuPG v1\n\niF4EAREIAAYFAlMW6ugACgkQoVS0hKoD3PPH5gEA\n=abcd\n-----END PGP SIGNATURE-----");
    expect(r.eigen.text).not.toContain("Max Muster");
    expect(r.signatur?.text).toContain("Max Muster");
  });

  it("H2: Forums-Fuß („-----“ Gruß, „--“ View this message in context): der Gruß ist kein Hinweis", () => {
    const fuss = "--\nView this message in context: http://forum.example.org/Thema-tp5791.html\nSent from the Italy General mailing list archive at Example.com.";
    const r = z(`Potrebbero liberare i dati.\n:)\n\n-----\nCiao, Max\n${fuss}`);
    expect(r.hinweis?.text).toMatch(/^--\s*View this message/);
    expect(r.signatur?.text).toBe("-----\nCiao, Max");
    expect(r.eigen.text).toBe("Potrebbero liberare i dati.\n:)");
    // mit eigener Signatur dazwischen: Signatur bleibt Signatur
    const s = z(`Testo.\n\n-----\n-- \nexample.org\ntwitter.com/max\n${fuss}`);
    expect(s.hinweis?.text).toMatch(/^--\s*View this message/);
    expect(s.signatur?.text).toMatch(/^-----\n-- ?\nexample\.org\ntwitter\.com\/max$/);
    expect(s.eigen.text).toBe("Testo.");
    // ohne Fuß bleibt eine Strichzeile im eigenen Text, was sie ist
    expect(z("Erster Teil.\n\n-----\nZweiter Teil mit Inhalt.").signatur).toBeUndefined();
  });
});

describe("Korpusfunde Runde 9", () => {
  it("R4: Zitatkopf ganz oben, Zitat ohne „>“, Antwort unten: nicht trennen (Grenze unbestimmbar)", () => {
    const r = z("\nAm 21.10.2011 18:59, schrieb Max Muster:\n\n\nNormalerweise mappen wir das so.\n...\n\nWas sollte man stattdessen nehmen?\n\nMax\n\nDas gilt beides unabhängig davon.\n\nEva");
    expect(r.eingebettet).toBeNull();
    expect(r.eigen.text).toContain("Das gilt beides");
    // mit eigenem Text darüber bleibt es eine Antwort
    const t = z("Ja, genau.\n\nAm 21.10.2011 18:59, schrieb Max Muster:\n\nNormalerweise mappen wir das so.");
    expect(t.eingebettet?.kopf.from?.name).toBe("Max Muster");
  });

  it("K1c: Empfängerliste über mehr als 40 Zeilen", () => {
    const liste = Array.from({ length: 60 }, (_, i) => `p${i}@example.org; q${i}@example.net;`).join("\n");
    const e = kette(z(`Gut.\n\n-----Original Message-----\nFrom: Max Muster [mailto:max@example.com]\nSent: Friday, March 23, 2001 10:24 AM\nTo: a@example.com;\n${liste}\nSubject: Termine\n\nText`))[0]!;
    expect(e.kopf.to.length).toBe(121);
    expect(e.kopf.subject).toBe("Termine");
    expect(e.inhalt.eigen.text).toBe("Text");
  });

  it("K4c/K4d: Lotus-Namen ohne Notes-Domäne, „[SMTP:…]“ wie „[mailto:…]“", () => {
    for (const [roh, name] of [["Max Muster @ MUSTERCORP", "Max Muster"], ["Eva Beispiel@ECT", "Eva Beispiel"], ["Otto Probe/HOU/ECT@ECT", "Otto Probe"], ["Max Muster - Office of the Chairman@MUSTERCORP", "Max Muster - Office of the Chairman"]] as const) {
      const e = kette(z(`Danke.\n\nFrom: ${roh} 02/14/2001 02:58 PM\nTo: Eva Beispiel/HOU/ECT@ECT\ncc:\nSubject: Re: Termin\n\nText`))[0]!;
      expect(e.kopf.from, roh).toEqual({ name, email: "" });
    }
    expect(parseAdressen("Max.Muster [SMTP:Max.Muster@example.com]")).toEqual([{ name: "Max.Muster", email: "Max.Muster@example.com" }]);
    // echte Adressen bleiben
    expect(parseAdressen("Max Muster <max@example.com>")).toEqual([{ name: "Max Muster", email: "max@example.com" }]);
  });

  it("S7: „Sent from my BlackBerry Wireless Handheld (www.BlackBerry.net)“ mit Strichzeile davor", () => {
    const r = z("Thanks.\n--------------------------\nSent from my BlackBerry Wireless Handheld (www.BlackBerry.net)\n\n-----Original Message-----\nFrom: Max Muster <max@example.com>\nSent: Tuesday, February 12, 2002 1:54 PM\nTo: Eva <eva@example.org>\nSubject: RE: Bewertung\n\nText");
    expect(r.eigen.text).toBe("Thanks.");
    expect(r.signatur?.text).toMatch(/^-+\nSent from my BlackBerry/);
  });
});

describe("Korpusfunde Runde 10", () => {
  it("D4: „vorm./nachm.“ ist AM/PM und gehört nicht zum Namen", () => {
    const e = kette(z("Hifi.\n\nOn Dez. 11, 2016, 2:04 nachm., Max Muster wrote:\n> Text"))[0]!;
    expect(e.kopf.from?.name).toBe("Max Muster");
    expect(e.kopf.date?.iso).toBe("2016-12-11T14:04");
    expect(kette(z("Ja.\n\nOn Dez. 11, 2016, 9:15 vorm., Max Muster wrote:\n> Text"))[0]!.kopf.date?.iso).toBe("2016-12-11T09:15");
  });

  it("D3: „Am Dienstag 30 März 2010 schrieb X:“ (Datum ohne Uhrzeit)", () => {
    const e = kette(z("Danke.\n\nAm Dienstag 30 März 2010 schrieb Max:\n> Text"))[0]!;
    expect(e.kopf.date?.iso).toBe("2010-03-30");
    expect(e.kopf.date?.genau).toBe("tag");
  });

  it("K10b: Lotus „From: Name <x@y> 01/12/2001 04:15 PM“", () => {
    const e = kette(z('Gut.\n\nMuster Corp.\nFrom: "Muster, Max" <max@example.com> 01/12/2001 04:15 PM\nTo: "Eva" <eva@example.org>\ncc:\nSubject: RE: Danke\n\nText'))[0]!;
    expect(e.kopf.from).toEqual({ name: "Muster, Max", email: "max@example.com" });
    expect(e.kopf.date?.iso).toBe("2001-01-12T16:15");
  });

  it("K20: zitierter Kopf nach „-------- Original-Nachricht --------“ gehört nicht zum Inhalt", () => {
    const e = kette(z("Ok.\n\n-------- Original-Nachricht --------\n> Datum: Mon, 29 Jun 2009 11:58:35 +0200\n> Von: Max <max@example.com>\n> An: Liste <liste@example.org>\n> Betreff: Re: Vorschlag\n\n> Inhalt der Nachricht."))[0]!;
    expect(e.kopf.from).toEqual({ name: "Max", email: "max@example.com" });
    expect(e.inhalt.eigen.text).toBe("Inhalt der Nachricht.");
  });

  it("R5: GMX-Verlauf ganz in „>“ (Trennzeile, zitierter Kopf), Antwort darunter: nicht trennen", () => {
    const verlauf = "-------- Original-Nachricht --------\n> Datum: Mon, 29 Jun 2009 11:58:35 +0200\n> Von: Max <max@example.com>\n> An: Liste <liste@example.org>\n> Betreff: Re: Vorschlag\n\n   \n> Inhalt der Nachricht.\n\n";
    const r = z(`${verlauf}Antwort unten.\n\nGruß Eva`);
    expect(r.eingebettet).toBeNull();
    expect(r.eigen.text).toContain("Antwort unten.");
    // ohne Antwort darunter bleibt es ein eingebetteter Verlauf
    expect(kette(z(`Oben.\n\n${verlauf}`))[0]!.inhalt.eigen.text).toBe("Inhalt der Nachricht.");
  });

  it("K4c: „Name<x@y>@DOMÄNE“ – Notes-Domäne auch neben einer Adresse weg", () => {
    expect(parseAdressen("iPayit<ipayit@example.com>@CORP")).toEqual([{ name: "iPayit", email: "ipayit@example.com" }]);
  });

  it("Z2: „Name <x@y> hat am 7. September 2012 um 09:24“ / „geschrieben:“", () => {
    const r = z("Grüße\nThomas\n\n[1] http://example.org/a\n\nMax Muster <max@example.com> hat am 7. September 2012 um 09:24\ngeschrieben:\n> Text");
    const e = kette(r)[0]!;
    expect(e.kopf.from).toEqual({ name: "Max Muster", email: "max@example.com" });
    expect(e.kopf.date?.iso).toBe("2012-09-07T09:24");
    expect(r.eigen.text).toContain("[1] http://example.org/a");
  });
});
