// #290: OneNote-Seiten-HTML (Ausgabeformat von Graph) → Blöcke der Notizen-Ansicht und zurück.

import { describe, expect, it } from "vitest";
import { blocksToOneNoteHtml, inkFromInkML, mediaOf, oneNotePage, pageMultipart, parseTree, resourcesOf, splitPageContent } from "./onenote-html";
import type { Block } from "../domain/types";

const RES = "https://graph.microsoft.com/v1.0/users('a1b2')/onenote/resources/0-abc123!1-def/$value";
const FILE = "https://graph.microsoft.com/v1.0/users('a1b2')/onenote/resources/0-file9!1-def/$value";

// so liefert Graph eine Seite mit frei gesetztem Block (Text + Bild), wie im Büro am 30.11.
const PAGE = `<html lang="de-DE"><head><title>Telefonat Musterstraße</title><meta http-equiv="Content-Type" content="text/html; charset=utf-8" /><meta name="created" content="2026-11-30T14:46:00.0000000" /></head>
<body data-absolute-enabled="true" style="font-family:Calibri;font-size:11pt">
<div id="div:{1}{35}" data-id="_default" style="position:absolute;left:48px;top:115px;width:624px">
<p id="p:{1}{40}" style="margin-top:0pt;margin-bottom:0pt;font-size:11pt">Telefonat am 30.11. mit Frau Beispiel: Termin vor Ort --&gt; Punkte <span style="font-weight:bold">abstimmen</span></p>
<img id="img:{1}{41}" alt="Luftbild" width="980" height="652" src="${RES}" data-src-type="image/png" data-fullres-src="${RES}" data-fullres-src-type="image/png" />
</div>
</body></html>`;

describe("OneNote-Seite lesen", () => {
  it("Text und Bild aus einem frei gesetzten Block, Bild als Pfad unter der Basis mit Originalgröße", () => {
    const { title, blocks } = oneNotePage(PAGE, "pg", "/me/onenote");
    expect(title).toBe("Telefonat Musterstraße");
    expect(blocks.map((b) => b.type)).toEqual(["p", "image"]);
    expect(blocks[0]!.text).toBe("Telefonat am 30.11. mit Frau Beispiel: Termin vor Ort --> Punkte abstimmen");
    // fett bleibt, Grundgröße 11 pt ist keine Auszeichnung
    expect(blocks[0]!.runs).toEqual([{ text: "Telefonat am 30.11. mit Frau Beispiel: Termin vor Ort --> Punkte " }, { text: "abstimmen", b: true }]);
    expect(blocks[1]!.img).toEqual({ src: "/me/onenote/resources/0-abc123!1-def/$value", mime: "image/png", w: 980, h: 652 });
    expect(blocks[1]!.text).toBe("Luftbild");
  });

  it("Gruppen-Notizbuch: Ressource unter /groups/{id}/onenote", () => {
    const { blocks } = oneNotePage(PAGE, "pg", "/groups/g-1/onenote");
    expect(blocks[1]!.img!.src).toBe("/groups/g-1/onenote/resources/0-abc123!1-def/$value");
  });

  it("verschachtelte Listen, Nummern mit Listenart, Aufgaben und Kennzeichnungen", () => {
    const html = `<body><ul><li>Eins<ul><li>Eins a</li><li data-tag="to-do:completed">Eins b erledigt</li></ul></li><li>Zwei</li></ul>
      <ol start="3"><li>Drei</li><li>Vier<ol style="list-style-type:lower-alpha"><li>Unterpunkt</li></ol></li></ol>
      <p data-tag="to-do">Offen</p><p data-tag="important,question">Wichtig und Frage</p><h2 data-tag="critical">Achtung</h2></body>`;
    const { blocks } = oneNotePage(html, "x");
    expect(blocks.map((b) => [b.type, b.text, b.indent ?? 0, b.num ?? null, b.checked ?? null, b.tags ?? null])).toEqual([
      ["bullet", "Eins", 0, null, null, null],
      ["bullet", "Eins a", 1, null, null, null],
      ["todo", "Eins b erledigt", 1, null, true, null],
      ["bullet", "Zwei", 0, null, null, null],
      ["number", "Drei", 0, "3.", null, null],
      ["number", "Vier", 0, "4.", null, null],
      ["number", "Unterpunkt", 1, "a.", null, null],
      ["todo", "Offen", 0, null, false, null],
      ["p", "Wichtig und Frage", 0, null, null, ["important", "question"]],
      ["h2", "Achtung", 0, null, null, ["critical"]],
    ]);
  });

  it("Liste wie OneNote sie auch schreibt: Unterliste direkt in <ul>", () => {
    const { blocks } = oneNotePage(`<body><ul><li>A</li><ul><li>B</li></ul><li>C</li></ul></body>`, "x");
    expect(blocks.map((b) => [b.text, b.indent ?? 0])).toEqual([
      ["A", 0],
      ["B", 1],
      ["C", 0],
    ]);
  });

  it("Tabelle mit Rahmen, Breiten, Zellfarbe, Inhalt in Zellen (auch Liste)", () => {
    const html = `<body><table style="border:1px solid;border-collapse:collapse"><tr><td style="border:1px solid;width:1.5in;background-color:#FFF2CC">Kopf</td><td style="border:1px solid;width:96px">Wert</td></tr>
      <tr><td style="border:1px solid;width:1.5in">A</td><td style="border:1px solid;width:96px"><ul><li>x</li><li>y</li></ul></td></tr></table></body>`;
    const { blocks } = oneNotePage(html, "x");
    expect(blocks).toHaveLength(1);
    const tb = blocks[0]!.table!;
    expect(tb.borders).toBe(true);
    expect(tb.widths).toEqual([144, 96]);
    expect(tb.rows[0]![0]!.bg).toBe("#fff2cc");
    expect(tb.rows[0]![0]!.blocks.map((b) => b.text)).toEqual(["Kopf"]);
    expect(tb.rows[1]![1]!.blocks.map((b) => [b.type, b.text])).toEqual([
      ["bullet", "x"],
      ["bullet", "y"],
    ]);
  });

  it("Tabelle ohne Rahmen bleibt ohne Rahmen", () => {
    expect(oneNotePage(`<body><table><tr><td>a</td><td>b</td></tr></table></body>`, "x").blocks[0]!.table!.borders).toBe(false);
  });

  it("Schriftfarbe, Hervorhebung, Größe, kursiv, durchgestrichen, Link; Schwarz folgt der Fläche", () => {
    const html = `<body style="font-size:11pt"><p><span style="color:#FF0000">rot</span> <span style="background-color:yellow">gelb</span> <span style="font-size:16pt">groß</span> <i>kursiv</i> <del>weg</del> <a href="https://example.org/x">Link</a> <span style="color:#000000">schwarz</span> <a href="javascript:alert(1)">böse</a></p></body>`;
    const { blocks } = oneNotePage(html, "x");
    const runs = blocks[0]!.runs!;
    expect(runs.find((r) => r.text === "rot")).toEqual({ text: "rot", color: "#ff0000" });
    expect(runs.find((r) => r.text === "gelb")).toEqual({ text: "gelb", bg: "#ffff00" });
    expect(runs.find((r) => r.text === "groß")).toEqual({ text: "groß", size: 16 });
    expect(runs.find((r) => r.text === "kursiv")).toEqual({ text: "kursiv", i: true });
    expect(runs.find((r) => r.text === "weg")).toEqual({ text: "weg", s: true });
    expect(runs.find((r) => r.text === "Link")).toEqual({ text: "Link", href: "https://example.org/x" });
    expect(runs.some((r) => r.color === "#000000")).toBe(false);
    expect(runs.some((r) => r.href?.startsWith("javascript"))).toBe(false);
    expect(blocks[0]!.text).toBe("rot gelb groß kursiv weg Link schwarz böse");
  });

  it("eingebettete Datei als Anlage, eingebettetes Video als Link", () => {
    const html = `<body><object data-attachment="Angebot.pdf" type="application/pdf" data="${FILE}" /><iframe data-original-src="https://www.youtube.com/watch?v=abc" src="https://www.youtube.com/embed/abc"></iframe><p>danach</p></body>`;
    const { blocks } = oneNotePage(html, "x", "/me/onenote");
    expect(blocks.map((b) => b.type)).toEqual(["file", "p", "p"]);
    expect(blocks[0]!.file).toEqual({ name: "Angebot.pdf", src: "/me/onenote/resources/0-file9!1-def/$value", mime: "application/pdf" });
    expect(blocks[1]!.runs).toEqual([{ text: "https://www.youtube.com/watch?v=abc", href: "https://www.youtube.com/watch?v=abc" }]);
  });

  it("mehrere frei gesetzte Blöcke: Lesereihenfolge nach oben/links, Lage bleibt", () => {
    const html = `<body data-absolute-enabled="true"><div style="position:absolute;left:400px;top:120px;width:200px"><p>rechts</p></div>
      <div style="position:absolute;left:48px;top:300px;width:300px"><p>unten</p></div>
      <div style="position:absolute;left:48px;top:115px;width:300px"><p>links</p></div>
      <img style="position:absolute;left:48px;top:500px" width="200" height="100" src="${RES}" /></body>`;
    const { blocks } = oneNotePage(html, "x", "/me/onenote");
    expect(blocks.map((b) => b.type)).toEqual(["box", "box", "box", "box"]);
    expect(blocks.map((b) => b.children!.map((c) => c.text || c.type).join())).toEqual(["links", "rechts", "unten", "image"]);
    expect(blocks[1]!.pos).toEqual({ x: 400, y: 120, w: 200 });
  });

  it("leere Absätze: höchstens einer am Stück, keiner am Rand; &nbsp; ist leer", () => {
    const { blocks } = oneNotePage(`<body><p>&nbsp;</p><p>a</p><p>&nbsp;</p><p></p><p>b</p><p>&nbsp;</p></body>`, "x");
    expect(blocks.map((b) => b.text)).toEqual(["a", "", "b"]);
  });

  it("verzeiht fehlende End-Tags und Kommentare", () => {
    const tree = parseTree(`<ul><li>a<li>b</ul><!-- x --><p>c<p>d`);
    expect(JSON.stringify(tree)).not.toContain("x --");
    const { blocks } = oneNotePage(`<body><ul><li>a<li>b</ul><p>c<p>d</body>`, "x");
    expect(blocks.map((b) => b.text)).toEqual(["a", "b", "c", "d"]);
  });

  it("Freihand aus InkML (himetric → px), Platzhalter bei nicht lesbaren Strichen", () => {
    const inkml = `<inkml:ink xmlns:inkml="http://www.w3.org/2003/InkML"><inkml:definitions><inkml:context xml:id="ctx0"><inkml:inkSource xml:id="inkSrc0"><inkml:traceFormat><inkml:channel name="X" type="integer" max="32767" units="himetric"/><inkml:channel name="Y" type="integer" max="32767" units="himetric"/></inkml:traceFormat></inkml:inkSource></inkml:context><inkml:brush xml:id="br0"><inkml:brushProperty name="width" value="0.05" units="cm"/><inkml:brushProperty name="color" value="#FF0000"/></inkml:brush></inkml:definitions><inkml:trace contextRef="#ctx0" brushRef="#br0">2540 2540, 5080 2540, 5080 5080</inkml:trace></inkml:ink>`;
    const got = inkFromInkML(inkml)!;
    expect(got.pos).toEqual({ x: 96, y: 96, w: got.ink.w });
    expect(got.ink.strokes[0]!.color).toBe("#ff0000");
    expect(got.ink.strokes[0]!.d).toBe("M4 4L100 4L100 100");
    expect(inkFromInkML(`<inkml:ink><inkml:trace>'1 2 "3 4</inkml:trace></inkml:ink>`)!.ink.strokes).toEqual([]);
    expect(inkFromInkML("<inkml:ink></inkml:ink>")).toBeNull();
    // auf der Seite: eigener Block
    const { blocks } = oneNotePage(`<body><p>Text</p></body>`, "x", "/me/onenote", inkml);
    expect(mediaOf(blocks).ink).toHaveLength(1);
    // nicht lesbar (ohne Lage): Platzhalter nach allen Blöcken
    const later = oneNotePage(`<body><div style="position:absolute;left:0;top:10px"><p>a</p></div><div style="position:absolute;left:0;top:500px"><p>b</p></div></body>`, "x", "/me/onenote", `<inkml:ink><inkml:trace>'1 2</inkml:trace></inkml:ink>`).blocks;
    expect(later.map((b) => b.children![0]!.type)).toEqual(["p", "p", "ink"]);
  });

  it("Antwort mit includeInkML: HTML- und InkML-Teil", () => {
    const body = `--b1\r\nContent-Type: text/html\r\n\r\n<html><body><p>a</p></body></html>\r\n--b1\r\nContent-Type: application/inkml+xml\r\n\r\n<inkml:ink/>\r\n--b1--\r\n`;
    expect(splitPageContent(body, "multipart/related; boundary=b1")).toEqual({ html: "<html><body><p>a</p></body></html>", inkml: "<inkml:ink/>" });
    expect(splitPageContent("<html></html>", "text/html")).toEqual({ html: "<html></html>" });
  });
});

describe("OneNote-Seite schreiben (neue bzw. duplizierte Seite)", () => {
  const blocks = (): Block[] => oneNotePage(
    `<body><p>Text <b>fett</b></p><img width="200" height="100" src="${RES}" data-fullres-src="${RES}" /><table style="border:1px solid"><tr><td style="border:1px solid">a</td><td>b</td></tr></table><ul><li>x<ul><li>y</li></ul></li></ul><p data-tag="to-do">t</p><object data-attachment="A.pdf" type="application/pdf" data="${FILE}" /></body>`,
    "x",
    "/me/onenote",
  ).blocks;

  it("Bilder und Dateien als Teile, Tabelle, Liste, Aufgabe bleiben – und lesen sich gleich zurück", () => {
    const b = blocks();
    const res = resourcesOf(b);
    expect(res.map((r) => r.src)).toEqual(["/me/onenote/resources/0-abc123!1-def/$value", "/me/onenote/resources/0-file9!1-def/$value"]);
    const parts = new Map(res.map((r, i) => [r.src, `name:teil${i + 1}`]));
    const html = blocksToOneNoteHtml("T", b, parts);
    expect(html).toContain('<img src="name:teil1" alt="" width="200" height="100" />');
    expect(html).toContain('<object data-attachment="A.pdf" data="name:teil2" type="application/pdf" />');
    expect(html).toContain("<table");
    expect(html).toContain("<ul><li>x</li><ul><li>y</li></ul></ul>");
    const back = oneNotePage(html.replace("name:teil1", RES).replace("name:teil2", FILE), "y", "/me/onenote").blocks;
    const shape = (bs: Block[]) => bs.map((x) => [x.type, x.text, x.indent ?? 0, x.checked ?? null, x.img?.src ?? null, x.file?.name ?? null, x.table?.rows.length ?? null]);
    expect(shape(back)).toEqual(shape(b));
  });

  it("multipart: Presentation-Teil mit HTML, Binärteile unverändert", () => {
    const { contentType, bodyBase64 } = pageMultipart("<html></html>", [{ name: "teil1", mime: "image/png", base64: btoa("\x89PNG\x00\xff") }], "B");
    expect(contentType).toBe("multipart/form-data; boundary=B");
    const text = atob(bodyBase64);
    expect(text).toContain('--B\r\nContent-Disposition: form-data; name="Presentation"\r\nContent-Type: text/html\r\n\r\n<html></html>\r\n');
    expect(text).toContain('name="teil1"\r\nContent-Type: image/png\r\n\r\n\x89PNG\x00\xff\r\n--B--');
  });
});
