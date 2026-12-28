// Der eine Link-Finder (#297): jede Adresse ganz und byte-gleich, OneNote-Links mit Leerzeichen, Klammern, |, {} und #.
import { describe, expect, it } from "vitest";
import { hasLink, linksIn, splitLinks } from "./link-text";
import { ONENOTE_ALL, ONENOTE_APP, ONENOTE_APP_PERSONAL, ONENOTE_PASTE, ONENOTE_WEB, ONENOTE_WEB_LIVE } from "../testing/onenote-links";

describe("OneNote-Links", () => {
  it.each(ONENOTE_ALL.map((l) => [l.slice(0, 50), l]))("allein: %s…", (_, l) => {
    expect(linksIn(l)).toEqual([l]);
    expect(splitLinks(l)).toEqual([{ text: l, link: true }]);
  });
  it.each(ONENOTE_ALL.map((l) => [l.slice(0, 50), l]))("im Satz mit Satzzeichen: %s…", (_, l) => {
    const text = `Bitte ansehen: ${l}, danke.`;
    expect(linksIn(text)).toEqual([l]);
    expect(splitLinks(text).map((p) => p.text).join("")).toBe(text);
  });
  it.each(ONENOTE_ALL.map((l) => [l.slice(0, 50), l]))("in Klammern: %s…", (_, l) => {
    expect(linksIn(`(Seite: ${l}).`)).toEqual([l]);
  });
  it("Einfügen nach „Link zu Seite kopieren“: zwei Zeilen sind zwei Links, nicht einer", () => {
    expect(linksIn(ONENOTE_PASTE)).toEqual([ONENOTE_WEB, ONENOTE_APP]);
    expect(linksIn(`Protokoll:\n${ONENOTE_PASTE}\nGruß`)).toEqual([ONENOTE_WEB, ONENOTE_APP]);
  });
  it("zwei Links in einer Zeile bleiben getrennt", () => {
    expect(linksIn(`${ONENOTE_WEB_LIVE} oder ${ONENOTE_APP_PERSONAL}`)).toEqual([ONENOTE_WEB_LIVE, ONENOTE_APP_PERSONAL]);
    expect(linksIn(`${ONENOTE_APP} ${ONENOTE_WEB}`)).toEqual([ONENOTE_APP, ONENOTE_WEB]);
  });
  it("ohne &end: bis zum Leerzeichen (wie bisher)", () => {
    expect(linksIn("onenote:https://x/S.one#Seite mehr Text")).toEqual(["onenote:https://x/S.one#Seite"]);
    expect(linksIn("ms-onenote:https://x/S.one")).toEqual(["ms-onenote:https://x/S.one"]);
  });
  it("Klammer, die im Link nicht schließt: bis zum Leerzeichen", () => {
    expect(linksIn("https://x.de/Doc.aspx?wd=target(A.one|1/ offen")).toEqual(["https://x.de/Doc.aspx?wd=target(A.one|1/"]);
  });
});

describe("gewöhnliche Adressen", () => {
  it.each([
    ["Plan: https://example.org/a?b=1#c.", ["https://example.org/a?b=1#c"]],
    ["(siehe https://example.org/a)", ["https://example.org/a"]],
    ["https://de.wikipedia.org/wiki/Gauß-Krüger_(Koordinatensystem)", ["https://de.wikipedia.org/wiki/Gauß-Krüger_(Koordinatensystem)"]],
    ["„https://example.org/x“", ["https://example.org/x"]],
    ["bergwork://o/task?p=1&g=2 und weiter", ["bergwork://o/task?p=1&g=2"]],
    ["kein Link: xhttps://example.org", []],
    ["nur https:// allein", []],
    // fremder Inhalt: Office-, Teams- und OneDrive-Schemata sind kein Link, auch nicht die Adresse darin (Rückmeldung 03.12.)
    ["Rechnung: ms-word:ofe|u|https://fremd.example/x.docm bitte öffnen", []],
    ["odopen://sync/?siteId=1&webUrl=https://fremd.example", []],
    ["msteams:/l/chat/0/0?users=x@fremd.example", []],
    ["a\nhttps://example.org/1\nhttps://example.org/2", ["https://example.org/1", "https://example.org/2"]],
  ])("%s", (text, want) => expect(linksIn(text)).toEqual(want));
  it("hasLink", () => {
    expect(hasLink(`x ${ONENOTE_APP}`)).toBe(true);
    expect(hasLink("nichts")).toBe(false);
  });
});
