// #191 Code im Chat: Zäune wie Teams, nach Teams als <pre>/<code>, zurück als Zäune
import { describe, expect, it } from "vitest";
import { chatTextToHtml, codeHtmlToFences, insideFence, looksLikeCode, splitCode, splitInline } from "./chat-code";
import { readChatContent } from "../graph/chat-content";
import type { GChatMessage } from "../graph/pull";

const msg = (content: string): GChatMessage => ({ id: "1", createdDateTime: "2026-11-26T10:00:00Z", body: { contentType: "html", content } });

describe("Code in Chatnachrichten", () => {
  it("zerlegt Text und Codeblöcke (mit Sprache, offener Zaun bis zum Ende)", () => {
    expect(splitCode("vorher\n```js\nconst a = 1;\n```\nnachher")).toEqual([
      { kind: "text", text: "vorher" },
      { kind: "code", text: "const a = 1;", lang: "js" },
      { kind: "text", text: "nachher" },
    ]);
    expect(splitCode("```\nx\ny")).toEqual([{ kind: "code", text: "x\ny" }]);
    expect(splitCode("nur ```kurz``` im Satz")).toEqual([{ kind: "text", text: "nur " }, { kind: "code", text: "kurz" }, { kind: "text", text: " im Satz" }]);
    expect(splitCode("ganz normal")).toEqual([{ kind: "text", text: "ganz normal" }]);
    expect(splitInline("Pfad `C:\\Daten` prüfen")).toEqual([{ text: "Pfad ", code: false }, { text: "C:\\Daten", code: true }, { text: " prüfen", code: false }]);
  });

  it("HTML für Teams: Codeblock als <pre>, Code im Satz als <code>, alles maskiert", () => {
    expect(chatTextToHtml("Schau:\n```\nif (a < b) {\n  x();\n}\n```\nund `y` dazu")).toBe("<p>Schau:</p><pre>if (a &lt; b) {\n  x();\n}</pre><p>und <code>y</code> dazu</p>");
    expect(chatTextToHtml("a\n\nb")).toBe("<p>a</p><p>b</p>");
  });

  it("Teams-HTML zurück: <codeblock>/<pre>/<code> werden Zäune, Rundweg bleibt gleich", () => {
    expect(readChatContent(msg('<p>Log:</p><codeblock class="Bash"><code>ls -la<br>&nbsp; cd ..</code></codeblock><p>siehe <code>a&lt;b</code></p>')).text).toBe("Log:\n```\nls -la\n  cd ..\n```\nsiehe `a<b`");
    const text = "Schau:\n```\nif (a < b) {\n  x();\n}\n```\nund `y` dazu";
    const back = readChatContent(msg(chatTextToHtml(text))).text;
    expect(back).toBe(text);
    expect(codeHtmlToFences("<p>kein Code</p>")).toBe("<p>kein Code</p>");
  });

  it("Eingabe: im offenen Block ist Enter eine neue Zeile; eingefügter Code wird erkannt", () => {
    expect(insideFence("```\nabc", 6)).toBe(true);
    expect(insideFence("```\nabc\n```\n", 12)).toBe(false);
    expect(looksLikeCode("function a() {\n  return 1;\n}\n")).toBe(true);
    expect(looksLikeCode("2026-11-25 14:00:01 INFO start\n2026-11-25 14:00:02 WARN x\n2026-11-25 14:00:03 INFO ende")).toBe(true);
    expect(looksLikeCode("Hallo Martin,\nder Plan ist fertig.\nGrüße")).toBe(false);
    expect(looksLikeCode("eine Zeile;")).toBe(false);
  });
});
