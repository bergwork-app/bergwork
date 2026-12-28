// Inhalt von Teams-Nachrichten wie in Teams (Rückmeldung 20.11.2026: Vorschauen im Chat funktionieren noch nicht)
import { describe, expect, it } from "vitest";
import { adaptiveText, cardOf, hostedPath, readChatContent, systemOf } from "./chat-content";
import type { GChatMessage } from "./pull";

const msg = (content: string, extra: Partial<GChatMessage> = {}): GChatMessage => ({ id: "1", createdDateTime: "2026-11-20T10:00:00Z", body: { contentType: "html", content }, ...extra });

describe("Teams-Nachrichten lesen", () => {
  it("eingebettete Bilder (hostedContents) als Anlagen, Emojis als Zeichen, Text ohne Platzhalter", () => {
    const src = "https://graph.microsoft.com/v1.0/chats/19:abc@thread.v2/messages/1700/hostedContents/aWQ9eF8w/$value";
    const c = readChatContent(msg(`<p>Foto vom Punkt <emoji alt="👍"></emoji></p><p><img src="${src}" alt="image" width="250"></p><attachment id="x"></attachment>`));
    expect(c.text).toBe("Foto vom Punkt 👍");
    expect(c.images).toEqual([{ id: "aWQ9eF8w", path: "/chats/19:abc@thread.v2/messages/1700/hostedContents/aWQ9eF8w/$value", alt: "image" }]);
    expect(hostedPath("https://graph.microsoft.com/v1.0/teams/t1/channels/19:c@thread.tacv2/messages/1/replies/2/hostedContents/h/$value")).toBe("/teams/t1/channels/19:c@thread.tacv2/messages/1/replies/2/hostedContents/h/$value");
    expect(readChatContent(msg('<img itemtype="http://schema.skype.com/Emoji" alt="😂" src="https://statics.teams.cdn.office.net/x.png">')).text).toBe("😂");
  });

  it("Dateien (Verweise) und Karten von Apps als lesbarer Text", () => {
    const adaptive = JSON.stringify({ type: "AdaptiveCard", body: [{ type: "TextBlock", text: "Freigabe Lageplan" }, { type: "Container", items: [{ type: "FactSet", facts: [{ title: "Projekt", value: "26-014" }] }] }], actions: [{ type: "Action.OpenUrl", title: "Ansehen", url: "https://example.org/a" }, { type: "Action.Submit", title: "Senden" }] });
    const c = readChatContent(
      msg("<p>siehe Anhang</p>", {
        attachments: [
          { id: "f1", contentType: "reference", contentUrl: "https://x.sharepoint.com/sites/A/Freigegebene Dokumente/Plan.pdf", name: "Plan.pdf" },
          { id: "c1", contentType: "application/vnd.microsoft.card.adaptive", content: adaptive },
          { id: "q1", contentType: "messageReference", content: "{}" },
        ],
      }),
    );
    expect(c.files).toEqual([{ id: "f1", name: "Plan.pdf", url: "https://x.sharepoint.com/sites/A/Freigegebene Dokumente/Plan.pdf" }]);
    expect(c.cards).toEqual([{ kind: "card", title: "Freigabe Lageplan", text: "Projekt: 26-014", actions: [{ title: "Ansehen", url: "https://example.org/a" }] }]);
    expect(cardOf("application/vnd.microsoft.card.hero", JSON.stringify({ title: "Wetter", text: "<b>12 °C</b>", buttons: [{ type: "openUrl", title: "Mehr", value: "https://example.org/w" }] }))).toEqual({ kind: "card", title: "Wetter", text: "12 °C", url: undefined, actions: [{ title: "Mehr", url: "https://example.org/w" }] });
    expect(cardOf("application/vnd.microsoft.card.adaptive", "kaputt")).toBeUndefined();
    expect(adaptiveText({ body: [] })).toEqual({ kind: "card", title: undefined, text: undefined, actions: undefined });
  });

  it("Links als Vorschau-Karten (höchstens 3), Teams-Besprechung mit Teilnehmen statt Link", () => {
    const join = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=%7b%7d";
    const c = readChatContent(msg(`<p>Unterlagen: <a href="https://www.geoportal.de/karte">https://www.geoportal.de/karte</a>, Termin: <a href="${join}">Teilnehmen</a></p>`));
    expect(c.cards).toContainEqual({ kind: "meeting", url: join });
    expect(c.cards).toContainEqual({ kind: "link", title: "geoportal.de", text: "https://www.geoportal.de/karte", url: "https://www.geoportal.de/karte" });
    expect(c.cards.filter((x) => x.kind === "link")).toHaveLength(1);
    const many = readChatContent(msg("a https://a.de/1 https://b.de/2 https://c.de/3 https://d.de/4"));
    expect(many.cards.filter((x) => x.kind === "link")).toHaveLength(3);
  });

  it("Links mit eigenem Text behalten ihr Ziel (#282: OneNote-Link nur als Text); fremde Ziele bleiben Text", () => {
    const web = "https://contoso.sharepoint.com/sites/A/_layouts/15/Doc.aspx?sourcedoc={1A}&action=edit";
    const app = "onenote:https://contoso.sharepoint.com/sites/A/SiteAssets/N/S.one#Montag&section-id={1A}&page-id={2B}&end";
    const esc = (u: string) => u.replace(/&/g, "&amp;");
    const c = readChatContent(
      msg(`<p>Seite: <a href="${esc(web)}" title="x"><span>Montag</span></a>, App: <a href="${esc(app)}">in OneNote</a>, <a href="ms-onenote:https://x/S.one">kurz</a>, <a href="javascript:alert(1)">Falle</a>, <a href="https://example.org/a">https://example.org/a</a></p>`),
    );
    expect(c.text).toBe(`Seite: [Montag](${web}), App: [in OneNote](${app}), [kurz](ms-onenote:https://x/S.one), Falle, https://example.org/a`);
    // Vorschaukarte nur für die nackte Adresse (wie bisher)
    expect(c.cards.filter((x) => x.kind === "link").map((x) => x.url)).toEqual(["https://example.org/a"]);
    // berg:work-Verweis mit eigenem Text: nackt, damit er zur Karte wird
    expect(readChatContent(msg('<p><a href="bergwork://o/task?t=1">Aufgabe</a></p>')).text).toBe("bergwork://o/task?t=1");
  });

  it("Systemereignisse: nur Besprechung gestartet/beendet", () => {
    expect(systemOf(msg("", { messageType: "systemEventMessage", eventDetail: { "@odata.type": "#microsoft.graph.callStartedEventMessageDetail" } }))).toBe("callStarted");
    expect(systemOf(msg("", { messageType: "systemEventMessage", eventDetail: { "@odata.type": "#microsoft.graph.callEndedEventMessageDetail" } }))).toBe("callEnded");
    expect(systemOf(msg("", { messageType: "systemEventMessage", eventDetail: { "@odata.type": "#microsoft.graph.membersAddedEventMessageDetail" } }))).toBeUndefined();
  });
});
