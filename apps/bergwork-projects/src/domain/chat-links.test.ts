// #282 (Rückmeldung 30.11.2026: ein OneNote-Link im Chat erscheint nur als Text, nicht anklickbar): Links mit eigenem Text
// im Chat als `[Text](Ziel)`, nur erlaubte Ziele, Rundweg nach Teams als `<a href>`.
import { describe, expect, it } from "vitest";
import { APP_SCHEME, chatLink, linkLabels, linksSpelledOut, safeLink, splitChatLinks } from "./chat-links";
import { chatTextToHtml } from "./chat-code";
import { ONENOTE_ALL, ONENOTE_APP, ONENOTE_WEB } from "../testing/onenote-links";

const ONENOTE = "onenote:https://contoso.sharepoint.com/sites/A/SiteAssets/Notizen/Termine.one#Montag&section-id={1A}&page-id={2B}&end";

describe("Links mit eigenem Text im Chat", () => {
  it("nur Web, Mail, Telefon und OneNote; javascript:, data:, vbscript: bleiben Text", () => {
    expect(safeLink("https://contoso.sharepoint.com/:o:/r/sites/A/Doc.aspx?x=1")).toBe("https://contoso.sharepoint.com/:o:/r/sites/A/Doc.aspx?x=1");
    expect(safeLink(ONENOTE)).toBe(ONENOTE);
    expect(safeLink("ms-onenote:https://x/y.one")).toBe("ms-onenote:https://x/y.one");
    expect(safeLink("mailto:a@b.de")).toBe("mailto:a@b.de");
    for (const bad of ["ms-word:ofe|u|https://fremd.example/x.docm", "odopen://sync/?siteId=1", "msteams:/l/chat/0/0", "javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "vbscript:x", "file:///c:/x", "onenote-x:y", "https://x/\"><script>"]) expect(safeLink(bad)).toBeNull();
    // byte-gleich (#297): nichts wird kodiert – vorher kam „A B (1)“ als „A%20B%20%281%29“ an
    expect(safeLink("onenote:https://x/A B (1).one")).toBe("onenote:https://x/A B (1).one");
    expect(APP_SCHEME.test(ONENOTE) && APP_SCHEME.test("ms-onenote:x") && !APP_SCHEME.test("https://x")).toBe(true);
  });

  it("Text und Ziel; gleicher oder leerer Text ergibt die nackte Adresse", () => {
    expect(chatLink("In OneNote öffnen", ONENOTE)).toBe(`[In OneNote öffnen](${ONENOTE})`);
    expect(chatLink("https://example.org/a", "https://example.org/a")).toBe("https://example.org/a");
    expect(chatLink("  ", "https://example.org/a")).toBe("https://example.org/a");
    expect(chatLink("Falle", "javascript:alert(1)")).toBe("Falle");
    expect(chatLink("a [b] c", "https://x/")).toBe("[a \\[b\\] c](https://x/)");
  });

  it("zerlegen, nur Text, ausgeschrieben", () => {
    const text = `Siehe [Montag](${ONENOTE}) und [a \\[b\\]](https://x/) sowie [nein](javascript:alert(1))`;
    expect(splitChatLinks(text)).toEqual([{ text: "Siehe " }, { label: "Montag", url: ONENOTE }, { text: " und " }, { label: "a [b]", url: "https://x/" }, { text: " sowie [nein](javascript:alert(1))" }]);
    expect(linkLabels(text)).toBe("Siehe Montag und a [b] sowie [nein](javascript:alert(1))");
    expect(linksSpelledOut(`[Montag](${ONENOTE})`)).toBe(`Montag ${ONENOTE}`);
  });

  it("nach Teams als <a href>, im Code nicht", () => {
    expect(chatTextToHtml(`Hier: [Montag](${ONENOTE})`)).toBe(`<p>Hier: <a href="${ONENOTE.replace(/&/g, "&amp;")}">Montag</a></p>`);
    expect(chatTextToHtml("`[a](https://x/)`")).toBe("<p><code>[a](https://x/)</code></p>");
    expect(chatTextToHtml('[x"><b>](https://x/)')).toBe('<p><a href="https://x/">x&quot;&gt;&lt;b&gt;</a></p>');
  });
});

// #297 (Rückmeldung 03.12.2026 nach Rückmeldung: OneNote-Links funktionieren nicht): Ziele mit Leerzeichen, Klammern, |, {}, # –
// gespeichert als `[Text](<Ziel>)`, zurück byte-gleich; alte gespeicherte Form (%20) liest sich weiter
describe("OneNote-Links mit Leerzeichen und Klammern (#297)", () => {
  it.each(ONENOTE_ALL.map((l) => [l.slice(0, 50), l]))("Rundweg mit eigenem Text: %s…", (_, l) => {
    const stored = chatLink("Ortstermin", l);
    expect(stored).toBe(`[Ortstermin](<${l}>)`);
    expect(splitChatLinks(`Hier ${stored} bitte`)).toEqual([{ text: "Hier " }, { label: "Ortstermin", url: l }, { text: " bitte" }]);
  });
  it.each(ONENOTE_ALL.map((l) => [l.slice(0, 50), l]))("nackte Adresse mit Leerzeichen bleibt ein Link: %s…", (_, l) => {
    expect(splitChatLinks(chatLink(l, l))).toEqual([{ label: l, url: l }]);
  });
  it("nach Teams als <a href> mit genau dem Ziel", () => {
    expect(chatTextToHtml(`[Seite](<${ONENOTE_APP}>)`)).toBe(`<p><a href="${ONENOTE_APP.replace(/&/g, "&amp;")}">Seite</a></p>`);
    expect(chatTextToHtml(`[Web](<${ONENOTE_WEB}>)`)).toContain(`href="${ONENOTE_WEB.replace(/&/g, "&amp;")}"`);
  });
  it("alte Form bleibt lesbar", () => {
    expect(splitChatLinks("[a](onenote:https://x/A%20B%20%281%29.one)")).toEqual([{ label: "a", url: "onenote:https://x/A%20B%20%281%29.one" }]);
  });
});
