// Datei-Vorschau (Punkt 41): Formaterkennung, Rückfallkette, eingebettete Vorschaubilder, Leser je Dateiart.
// Testdateien: synthetisch erzeugt bzw. aus Bibliotheksprojekten (tests/fixtures/preview, Lizenzen daneben) –
// keine Bürodaten.

import { beforeAll, describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { previewKindOf, sniffSurvey, MAX_BYTES } from "./formats";
import { dwgThumbnail, embeddedImage, epsPreview, epubCover, firstPng, largestJpeg, psdImage, zipThumbnail } from "./embedded";
import { dxfModel, plainMtext } from "./parse/dxf";
import { geoModel } from "./parse/geo";
import { robustBounds } from "./parse/vector";
import { looksLikeCoordList, parseCoordList, parseGsi, parseJobXml, parseLandXml, surveyModel } from "./parse/survey";
import { sheetData } from "./parse/sheet";
import { emlData, msgData } from "./parse/mailfile";
import { deEncapsulate } from "./parse/rtf";
import { tarListing } from "./parse/tar";
import { tiffData } from "./parse/raster";
import { bytesSource } from "./source";
import { stagesFor } from "./FilePreview";
import { vorschauDe, vorschauEn } from "../../i18n/vorschau";
import { columnName, detectHeader, detectSeparator, highlight, parseDelimited } from "./views/TextView";
import { decode as iconvDecode } from "./iconv-shim";

/** Node-Dateizugriff ohne @types/node (wie overfitting.test.ts) */
let fs: { readFileSync(path: URL): Uint8Array };
beforeAll(async () => {
  fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as typeof fs;
});
const fixture = (name: string) => new Uint8Array(fs.readFileSync(new URL(`../../../tests/fixtures/preview/${name}`, import.meta.url)));

describe("Formaterkennung", () => {
  it("ordnet allgemeine Büroformate und Vermessungsformate zu", () => {
    const cases: [string, string | null][] = [
      ["Plan.PDF", "pdf"], ["logo.ai", "pdf"], ["Foto.HEIC", null], ["scan.tif", "tiff"], ["IMG_1.CR2", "embedded"], ["Mood.psd", "embedded"],
      ["Bericht.docx", "docx"], ["Kalk.xlsx", "sheet"], ["alt.xls", "sheet"], ["Liste.ods", "sheet"], ["Folien.pptx", "embedded"], ["Brief.odt", "embedded"],
      ["Mail.msg", "mailfile"], ["Mail.eml", "mailfile"], ["Termin.ics", "ics"], ["Kontakt.vcf", "vcf"], ["notes.md", "markdown"], ["config.yaml", "text"],
      ["daten.json", "text"], ["liste.csv", "csv"], ["export.tsv", "csv"], ["Dockerfile", "text"], ["archiv.tar.gz", "tar"], ["Schrift.otf", "font"],
      ["buch.epub", "epub"], ["Lageplan.dwg", "dwg"], ["Lageplan.dxf", "dxf"], ["Flurstuecke.shp", "shape"], ["Weg.kmz", "kml"], ["Tour.gpx", "gpx"],
      ["Gebiet.geojson", "geojson"], ["DOP.tif", "tiff"], ["Scan.laz", "pointcloud"], ["Scan.e57", "pointcloud"], ["Punkte.xyz", "pointcloud"],
      ["Messung.gsi", "survey"], ["Projekt.jxl", "survey"], ["Achse.landxml", "survey"], ["Liste.koo", "survey"], ["Video.mp4", "video"], ["Ton.m4a", "audio"],
      ["Modell.skp", "embedded"], ["Visio.vsdx", null], ["alt.doc", null], ["Paket.rar", null],
    ];
    for (const [name, kind] of cases) expect(previewKindOf(name), name).toBe(kind);
    expect(previewKindOf("anhang", "message/rfc822")).toBe("mailfile");
    expect(previewKindOf("bild", "image/tiff")).toBe("tiff");
  });

  it("erkennt Vermessungsdaten unter allgemeinen Endungen am Inhalt", () => {
    expect(sniffSurvey("110001+0000000000001001 81..10+0000000032512345 82..10+0000000005321000\n")).toBe(true);
    expect(sniffSurvey('<?xml version="1.0"?><LandXML version="1.2">')).toBe(true);
    expect(sniffSurvey("Hallo Welt")).toBe(false);
  });

  it("hat Größengrenzen für die schweren Arten", () => {
    expect(MAX_BYTES.dxf).toBeGreaterThan(10e6);
    expect(MAX_BYTES.docx).toBeGreaterThan(1e6);
  });
});

describe("Rückfallkette", () => {
  const src = (name: string, extra: Partial<ReturnType<typeof bytesSource>> = {}) => ({ ...bytesSource(name, new Uint8Array(10)), ...extra });
  const env = (o: Partial<{ graph: boolean; windows: boolean; native: boolean }> = {}) => ({ graph: false, windows: false, native: false, ...o });

  it("eigene Darstellung vor Vorschaubild, Windows und Microsoft 365", () => {
    expect(stagesFor(src("a.docx", { webUrl: "https://x.sharepoint.com/a.docx" }), "docx", env({ graph: true, windows: true }))).toEqual(["own", "windows", "m365", "none"]);
    expect(stagesFor(src("a.dwg"), "dwg", env({ native: true, windows: true }))).toEqual(["own", "embedded", "windows", "none"]);
    expect(stagesFor(src("a.vsdx"), null, env({ windows: true }))).toEqual(["windows", "none"]);
    expect(stagesFor(src("a.pptx"), "embedded", env())).toEqual(["own", "none"]);
  });

  it("Punktwolken und DWG nur mit Rust (Desktop), sonst das Vorschaubild", () => {
    expect(stagesFor(src("a.laz"), "pointcloud", env())).toEqual(["none"]);
    expect(stagesFor(src("a.laz"), "pointcloud", env({ native: true }))).toEqual(["own", "none"]);
    expect(stagesFor(src("a.dwg"), "dwg", env())).toEqual(["embedded", "none"]);
    expect(stagesFor(src("a.dwg"), "dwg", env({ native: true }))).toEqual(["own", "embedded", "none"]);
  });

  it("nur online: nie die Datei, nur kleine Inhalte und Bilder über Microsoft 365", () => {
    const online = (size: number) => src("a.pdf", { onlineOnly: true, size, webUrl: "https://x.sharepoint.com/a.pdf" });
    expect(stagesFor(online(500_000), "pdf", env({ graph: true, windows: true, native: true }))).toEqual(["own", "m365", "none"]);
    expect(stagesFor(online(5_000_000), "pdf", env({ graph: true, windows: true }))).toEqual(["m365", "none"]);
    expect(stagesFor(online(500_000), "pdf", env())).toEqual(["none"]);
    // Punktwolken (#366): nicht über Microsoft 365 lesen, sondern auf Wunsch holen (Karte „Draufsicht laden“) – bis 0.1.88
    // hieß es hier ["m365", "none"], die Ersatzkarte ohne Weg zur Draufsicht (punktwolke-holen.test.ts)
    expect(stagesFor({ ...src("a.laz"), onlineOnly: true, size: 100, webUrl: "https://x" }, "pointcloud", env({ graph: true, native: true }))).toEqual(["own", "m365", "none"]);
    expect(stagesFor({ ...src("a.laz"), onlineOnly: true, size: 100, webUrl: "https://x" }, "pointcloud", env({ graph: true }))).toEqual(["m365", "none"]);
  });

  it("zu große Dateien: Steckbrief/Vorschaubild statt eigener Darstellung", () => {
    expect(stagesFor(src("a.dxf", { size: 900e6 }), "dxf", env())).toEqual(["none"]);
    expect(stagesFor(src("a.log", { size: 900e6 }), "text", env())).toEqual(["own", "none"]);
  });
});

// ---------------------------------------------------------------- eingebettete Bilder

/** Minimales JPEG: SOI, SOF0 (Größe), SOS, Daten, EOI */
function jpeg(w: number, h: number, pad = 10): Uint8Array {
  const sof = [0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0];
  const sos = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0];
  return Uint8Array.from([0xff, 0xd8, ...sof, ...sos, ...Array.from({ length: pad }, (_, i) => (i * 7) & 0x7f), 0xff, 0xd9]);
}

function png(w: number, h: number): Uint8Array {
  const out = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const chunk = (type: string, data: number[]) => {
    const len = data.length;
    out.push((len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255, ...[...type].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0);
  };
  chunk("IHDR", [0, 0, w >> 8, w & 255, 0, 0, h >> 8, h & 255, 8, 6, 0, 0, 0]);
  chunk("IEND", []);
  return Uint8Array.from(out);
}

describe("Vorschaubilder in der Datei", () => {
  it("Office/OpenDocument/iWork: Bild im ZIP", () => {
    const thumb = jpeg(256, 192);
    const pptx = zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "docProps/thumbnail.jpeg": thumb });
    expect(zipThumbnail(pptx)).toMatchObject({ mime: "image/jpeg", from: "office" });
    const odt = zipSync({ mimetype: strToU8("application/vnd.oasis.opendocument.text"), "Thumbnails/thumbnail.png": png(64, 64) });
    expect(embeddedImage("odt", odt)).toMatchObject({ mime: "image/png", from: "odf" });
    const pages = zipSync({ "preview.jpg": thumb });
    expect(embeddedImage("pages", pages)).toMatchObject({ from: "iwork" });
    expect(zipThumbnail(zipSync({ "word/document.xml": strToU8("<w/>") }))).toBeNull();
  });

  it("DWG: PNG bzw. BMP aus dem Bildbereich", () => {
    const image = png(80, 60);
    const head = new Uint8Array(0x40);
    head.set(strToU8("AC1027"));
    const seek = 0x40;
    new DataView(head.buffer).setUint32(0x0d, seek, true);
    const area = new Uint8Array(21 + 9);
    area[20] = 1;
    area[21] = 6;
    new DataView(area.buffer).setUint32(22, seek + area.length, true);
    new DataView(area.buffer).setUint32(26, image.length, true);
    const dwg = new Uint8Array(head.length + area.length + image.length);
    dwg.set(head);
    dwg.set(area, head.length);
    dwg.set(image, head.length + area.length);
    const r = dwgThumbnail(dwg);
    expect(r?.mime).toBe("image/png");
    expect(r?.data).toEqual(image);
    // echte AutoCAD-2004-Datei ohne Vorschaubild: kein Bild, kein Absturz
    expect(() => dwgThumbnail(fixture("sample.dwg"))).not.toThrow();
  });

  it("RAW: das größte eingebettete JPEG", () => {
    const small = jpeg(160, 120);
    const big = jpeg(1600, 1200, 400);
    const raw = new Uint8Array(100 + small.length + 50 + big.length + 30);
    raw.set(small, 100);
    raw.set(big, 150 + small.length);
    const r = largestJpeg(raw);
    expect(r).toMatchObject({ width: 1600, height: 1200, from: "raw" });
    expect(r!.data.length).toBe(big.length);
  });

  it("PSD: zusammengesetztes Bild (RGB, RLE) bzw. Vorschaubild-Ressource", () => {
    const w = 4;
    const h = 2;
    const u16 = (v: number) => [v >> 8, v & 255];
    const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    const rows: number[][] = [];
    for (let c = 0; c < 3; c += 1) for (let y = 0; y < h; y += 1) rows.push([257 - w, [200, 100, 50][c]!]); // PackBits: w-mal derselbe Wert
    const psd = [...strToU8("8BPS"), ...u16(1), 0, 0, 0, 0, 0, 0, ...u16(3), ...u32(h), ...u32(w), ...u16(8), ...u16(3), ...u32(0), ...u32(0), ...u32(0), ...u16(1), ...rows.flatMap((r) => u16(r.length)), ...rows.flat()];
    const img = psdImage(Uint8Array.from(psd));
    expect(img).toMatchObject({ mime: "image/x-rgba", width: 4, height: 2 });
    expect([...img!.data.subarray(0, 4)]).toEqual([200, 100, 50, 255]);
  });

  it("EPS mit TIFF-Vorschau, SketchUp-PNG, EPUB-Umschlag", () => {
    const tiff = Uint8Array.from([0x49, 0x49, 42, 0, 8, 0, 0, 0, 0, 0]);
    const eps = new Uint8Array(30 + tiff.length);
    eps.set([0xc5, 0xd0, 0xd3, 0xc6]);
    new DataView(eps.buffer).setUint32(20, 30, true);
    new DataView(eps.buffer).setUint32(24, tiff.length, true);
    eps.set(tiff, 30);
    expect(epsPreview(eps)).toMatchObject({ mime: "image/tiff" });
    const skp = new Uint8Array(500);
    skp.set(png(128, 96), 77);
    expect(firstPng(skp)).toMatchObject({ width: 128, height: 96 });
    const epub = zipSync({
      "META-INF/container.xml": strToU8('<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'),
      "OEBPS/content.opf": strToU8('<package><metadata><dc:title>Testbuch</dc:title><dc:creator>A. Autor</dc:creator><meta name="cover" content="c"/></metadata><manifest><item id="c" href="img/cover.png" media-type="image/png"/></manifest></package>'),
      "OEBPS/img/cover.png": png(300, 400),
    });
    expect(epubCover(epub)).toMatchObject({ title: "Testbuch", author: "A. Autor", mime: "image/png" });
  });
});

// ---------------------------------------------------------------- Pläne, Geodaten, Vermessung

const DXF = [
  "0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "6", "0", "ENDSEC",
  "0", "SECTION", "2", "TABLES", "0", "TABLE", "2", "LAYER",
  "0", "LAYER", "2", "Grenzen", "70", "0", "62", "1",
  "0", "LAYER", "2", "Aus", "70", "0", "62", "-3",
  "0", "ENDTAB", "0", "ENDSEC",
  "0", "SECTION", "2", "ENTITIES",
  "0", "LINE", "8", "Grenzen", "10", "0", "20", "0", "11", "10", "21", "0",
  "0", "LINE", "8", "Aus", "10", "0", "20", "0", "11", "0", "21", "10",
  "0", "CIRCLE", "8", "0", "10", "5", "20", "5", "40", "2",
  "0", "TEXT", "8", "0", "10", "1", "20", "1", "40", "0.5", "1", "Flst. 12/3",
  "0", "MTEXT", "8", "0", "10", "2", "20", "2", "40", "0.4", "1", "{\\fArial|b1;Zeile 1}\\PZeile 2",
  "0", "ENDSEC", "0", "EOF",
].join("\n");

describe("DXF", () => {
  it("liest Ebenen, Linien, Kreise und Texte; ausgeschaltete Ebenen bleiben aus", () => {
    const m = dxfModel(DXF);
    expect(m.paths.length).toBe(3);
    expect(m.texts.map((t) => t.t)).toEqual(["Flst. 12/3", "Zeile 1\nZeile 2"]);
    const grenzen = m.layers.find((l) => l.name === "Grenzen")!;
    expect(grenzen.color).toBe("#ff0000");
    expect(m.layers.find((l) => l.name === "Aus")!.visible).toBe(false);
    expect(m.info).toContainEqual(["units", "m"]);
  });

  it("MTEXT-Formatierung wird entfernt", () => {
    expect(plainMtext("\\A1;{\\fArial|b0;Hallo}\\PWelt %%c10")).toBe("Hallo\nWelt ⌀10");
  });

  it("einzelne Ausreißer zerdrücken den Ausschnitt nicht", () => {
    const xs = Array.from({ length: 1000 }, (_, i) => i % 100);
    const ys = Array.from({ length: 1000 }, (_, i) => Math.floor(i / 10));
    xs.push(1e9);
    ys.push(1e9);
    const { bounds, view } = robustBounds(xs, ys);
    expect(bounds[2]).toBe(1e9);
    expect(view[2]).toBeLessThan(200);
  });
});

describe("Geodaten", () => {
  it("GeoJSON mit Flächen, Linien, Punkten und Attributen", () => {
    const fc = {
      type: "FeatureCollection",
      features: [
        { type: "Feature", properties: { name: "A", flaeche: 12 }, geometry: { type: "Polygon", coordinates: [[[10, 48], [10.01, 48], [10.01, 48.01], [10, 48]]] } },
        { type: "Feature", properties: { name: "Weg" }, geometry: { type: "LineString", coordinates: [[10, 48], [10.02, 48.02]] } },
        { type: "Feature", properties: { name: "P1" }, geometry: { type: "Point", coordinates: [10.005, 48.005] } },
      ],
    };
    const m = geoModel(fc, "GeoJSON");
    expect(m.geographic).toBe(true);
    expect(m.paths.length).toBe(2);
    expect(m.points[0]!.label).toBe("P1");
    expect(m.table!.columns).toEqual(["name", "flaeche"]);
    expect(m.info).toContainEqual(["features", "3"]);
  });
});

describe("Vermessung", () => {
  it("Leica GSI-8 und GSI-16", () => {
    const gsi8 = "110001+00001001 81..10+32512345 82..10+05321000 83..10+00048012 71....+0000BAUM\n";
    const p8 = parseGsi(gsi8);
    expect(p8[0]).toMatchObject({ id: "1001", e: 32512.345, n: 5321, h: 48.012, code: "BAUM" });
    const gsi16 = "*110001+0000000000001002 81..10+0000032512345678 82..10+0000005321000000 83..10+0000000000480120\n";
    expect(parseGsi(gsi16)[0]).toMatchObject({ id: "1002", e: 32512345.678, n: 5321000 });
  });

  it("LandXML (Nord Ost Höhe) und Trimble JobXML", () => {
    const lx = parseLandXml('<LandXML><CgPoints><CgPoint name="7" code="GR">5321000.5 32512000.25 480.1</CgPoint></CgPoints><Surfaces><Surface><Definition><Faces><F>1 2 3</F></Faces></Definition></Surface></Surfaces></LandXML>');
    expect(lx.points[0]).toMatchObject({ id: "7", n: 5321000.5, e: 32512000.25, h: 480.1, code: "GR" });
    expect(lx.faces).toBe(1);
    const jx = parseJobXml("<JOBFile><Reductions><PointRecord><Name>11</Name><Code>GP</Code><Grid><North>100.5</North><East>200.25</East><Elevation>3.5</Elevation></Grid></PointRecord><PointRecord><Name>12</Name><Deleted>true</Deleted></PointRecord></Reductions></JOBFile>");
    expect(jx).toEqual([{ id: "11", n: 100.5, e: 200.25, h: 3.5, code: "GP" }]);
  });

  it("Koordinatenlisten (Komma als Dezimaltrenner, Tab/Semikolon)", () => {
    const text = "1;32512000,123;5321000,456;480,1\n2;32512010;5321005;481\n3;32512020;5321010;482\n";
    expect(looksLikeCoordList(text)).toBe(true);
    expect(parseCoordList(text)[0]).toMatchObject({ id: "1", e: 32512000.123, n: 5321000.456, h: 480.1 });
    const m = surveyModel(text, "koo");
    expect(m.points.length).toBe(3);
    expect(m.table!.rows.length).toBe(3);
    expect(looksLikeCoordList("Sehr geehrte Damen und Herren,\nanbei\nGrüße")).toBe(false);
  });
});

// ---------------------------------------------------------------- Office, Mails, Archive, Raster

describe("Tabellen (SheetJS 0.20.3)", () => {
  it("formatierte Zellen, mehrere Blätter, verbundene Zellen", async () => {
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([["Position", "Menge", "Preis"], ["Absteckung", 2, 450.5], ["Summe", null, { t: "n", v: 901, z: "#,##0.00" }]]);
    ws["!merges"] = [{ s: { r: 2, c: 0 }, e: { r: 2, c: 1 } }];
    XLSX.utils.book_append_sheet(wb, ws, "Kalkulation");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["leer"]]), "Zweites");
    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
    const d = sheetData(bytes);
    expect(d.sheets.map((s) => s.name)).toEqual(["Kalkulation", "Zweites"]);
    expect(d.sheets[0]!.rows[1]).toEqual(["Absteckung", "2", "450.5"]);
    expect(d.sheets[0]!.rows[2]![2]).toBe("901.00");
    expect(d.sheets[0]!.numeric[1]![1]).toBe(true);
    expect(d.sheets[0]!.merges).toEqual([{ r: 2, c: 0, rs: 1, cs: 2 }]);
  });
});

describe("Gespeicherte Mails", () => {
  it("EML mit HTML, Anhang und eingebettetem Bild", async () => {
    const eml = [
      "From: Anna Muster <anna@example.com>",
      "To: Bernd <bernd@example.com>",
      "Subject: =?utf-8?q?Absteckung_Gr=C3=BCnweg?=",
      "Date: Fri, 20 Nov 2026 10:00:00 +0100",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="b1"',
      "",
      "--b1",
      "Content-Type: text/html; charset=utf-8",
      "",
      '<p>Hallo <img src="cid:logo@x"></p>',
      "--b1",
      "Content-Type: image/png",
      "Content-ID: <logo@x>",
      "Content-Disposition: inline",
      "Content-Transfer-Encoding: base64",
      "",
      "iVBORw0KGgo=",
      "--b1",
      'Content-Type: application/pdf; name="Plan.pdf"',
      'Content-Disposition: attachment; filename="Plan.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      "JVBERi0xLjQK",
      "--b1--",
      "",
    ].join("\r\n");
    const d = await emlData(strToU8(eml));
    expect(d.subject).toBe("Absteckung Grünweg");
    expect(d.from).toEqual({ name: "Anna Muster", address: "anna@example.com" });
    expect(d.html).toContain("cid:logo@x");
    expect(d.attachments.map((a) => [a.name, a.cid ?? null, !!a.inline])).toEqual([
      ["1.png", "logo@x", true],
      ["Plan.pdf", null, false],
    ]);
  });

  it("MSG aus Outlook: Kopf, Anhänge, HTML aus dem komprimierten RTF", async () => {
    const d = await msgData(fixture("attach-inline.msg"));
    expect(d.subject).toBe("Attach and inline");
    expect(d.attachments.map((a) => a.name)).toEqual(["attach.png", "image001.png"]);
    expect(d.attachments[1]!.cid).toBe("image001.png@01d78380.ef6dc500");
    expect(d.html).toMatch(/<html/i);
    expect(d.html).toContain("cid:image001.png@01D78380.EF6DC500");
    // eingebettetes Bild landet als data:-URL im bereinigten HTML (wie MailFileView)
    const { sanitizeMailHtml } = await import("../../domain/mail-html");
    const a = d.attachments[1]!;
    let bin = "";
    for (const b of a.data) bin += String.fromCharCode(b);
    const clean = sanitizeMailHtml(d.html!, { inline: new Map([[a.cid!, `data:image/png;base64,${btoa(bin)}`]]) });
    expect(clean.html).toContain("data:image/png;base64,");
    expect(clean.missing).toEqual([]);
    const ansi = await msgData(fixture("non-unicode.msg"));
    expect(ansi.subject).toBe("Non Unicode mail subject");
    expect(ansi.text).toContain("Non Unicode mail body!");
  });

  it("RTF-Entkapselung: HTML-Tags, \\htmlrtf-Abschnitte, Sonderzeichen", () => {
    const rtf = "{\\rtf1\\ansi\\ansicpg1252\\fromhtml1 {\\*\\htmltag19 <html>}{\\*\\htmltag64 <p>}Gr\\'fc\\'dfe\\htmlrtf {\\b nicht}\\htmlrtf0  und \\u8364?{\\*\\htmltag72 </p>}\\par}";
    expect(deEncapsulate(rtf)).toEqual({ html: "<html><p>Grüße und €</p>\r\n" });
    expect(deEncapsulate("{\\rtf1\\ansi Word-Text}")).toBeNull();
  });

  it("Codepages über den TextDecoder (Ersatz für iconv-lite)", () => {
    expect(iconvDecode(Uint8Array.from([0x47, 0x72, 0xfc, 0xdf, 0x80]), "windows-1252")).toBe("Grüß€");
    expect(iconvDecode(Uint8Array.from([0x41]), "cp1252")).toBe("A");
  });
});

describe("Archive und Raster", () => {
  it("TAR: Einträge mit Größe und Daten", () => {
    const header = (name: string, size: number) => {
      const h = new Uint8Array(512);
      h.set(strToU8(name));
      h.set(strToU8(size.toString(8).padStart(11, "0")), 124);
      h[156] = 0x30;
      h.set(strToU8("ustar"), 257);
      return h;
    };
    const body = strToU8("Inhalt");
    const tar = new Uint8Array(512 + 512 + 1024);
    tar.set(header("ordner/datei.txt", body.length));
    tar.set(body, 512);
    const l = tarListing(tar, "a.tar");
    expect(l.entries).toEqual([{ path: "ordner/datei.txt", size: 6, mtime: 0, folder: false, offset: 512 }]);
    expect(new TextDecoder().decode(l.data.subarray(512, 518))).toBe("Inhalt");
  });

  it("TIFF (utif2): RGBA in Originalgröße", async () => {
    const UTIF = (await import("utif2")).default;
    const rgba = new Uint8Array(4 * 3 * 4).fill(255);
    rgba.set([10, 20, 30, 255]);
    const tiff = new Uint8Array(UTIF.encodeImage(rgba, 4, 3));
    const d = await tiffData(tiff);
    expect([d.width, d.height, d.pages]).toEqual([4, 3, 1]);
    expect([...d.rgba.subarray(0, 4)]).toEqual([10, 20, 30, 255]);
  });
});

describe("Text", () => {
  it("CSV-Trennzeichen erkennen (; , Tab |) und Anführungszeichen beachten", () => {
    expect(detectSeparator("a;b;c\n1;2;3\n")).toBe(";");
    expect(detectSeparator("a\tb\tc\n1\t2\t3\n")).toBe("\t");
    expect(detectSeparator('a,b,"c;d"\n1,2,3\n')).toBe(",");
    expect(parseDelimited('Name;Text\nA;"mit ; drin"\n', ";")).toEqual([["Name", "Text"], ["A", "mit ; drin"]]);
  });

  it("#183 Kopfzeile nur, wenn die erste Zeile sich von den Werten abhebt", () => {
    const rows = (t: string) => parseDelimited(t, ";");
    // Punktliste ohne Kopf (Messdaten): erste Zeile ist ein Punkt
    expect(detectHeader(rows("1001;4512345,12;5412345,67;312,40\n1002;4512350,01;5412349,99;312,55\n1003;4512360,00;5412355,10;312,61"))).toBe(false);
    expect(detectHeader(rows("Pkt;Rechts;Hoch;Höhe\n1001;4512345,12;5412345,67;312,40\n1002;4512350,01;5412349,99;312,55"))).toBe(true);
    // nur Text ohne Muster: im Zweifel keine Kopfzeile
    expect(detectHeader(rows("Müller;Bauamt\nMaier;Vermessung\nHuber;Planung"))).toBe(false);
    expect(detectHeader(rows("Name;PLZ\nMüller;83022\nMaier;83024"))).toBe(true);
    expect(detectHeader(rows("Datum;Ort\n2026-11-25;Rosenheim\n2026-11-26;Kolbermoor"))).toBe(true);
    expect(detectHeader(rows("1;2;3"))).toBe(false);
    expect([0, 1, 25, 26, 27, 701, 702].map(columnName)).toEqual(["A", "B", "Z", "AA", "AB", "ZZ", "AAA"]);
  });

  it("Hervorhebung escaped HTML im Inhalt", async () => {
    const html = await highlight('{"a": "<script>alert(1)</script>"}', "x.json");
    expect(html).toContain("hljs-");
    expect(html).not.toContain("<script>");
  });
});

describe("Sprachkataloge", () => {
  it("Englisch hat dieselben Schlüssel und Platzhalter", () => {
    const holes = (v: unknown) => JSON.stringify(v).match(/\{\w+\}/g)?.sort().join() ?? "";
    expect(Object.keys(vorschauEn).sort()).toEqual(Object.keys(vorschauDe).sort());
    for (const k of Object.keys(vorschauDe) as (keyof typeof vorschauDe)[]) expect(holes(vorschauEn[k]), k).toBe(holes(vorschauDe[k]));
  });

  it("kein Gendern", () => {
    expect(JSON.stringify(vorschauDe)).not.toMatch(/:innen|\*innen|Innen\b/);
  });

  // dieselben Regeln wie src/i18n/slop.test.ts (Zweig fix/projects-ai-slop, docs/AI-SLOP.md)
  it("kein AI-Slop: Präfixe, Emojis, Marketing-/Füllwörter, !, Mittelpunkt-Anhängsel, Technikwerte, Klammer-Zusätze", () => {
    const rules: [string, RegExp][] = [
      ["Präfix", /(^|[.!?]\s)(Tipp|Hinweis|Info|Achtung|Wichtig|Tip|Note|Hint|Important)\s*:/],
      ["Emoji", /\p{Extended_Pictographic}/u],
      ["Marketing", /\b(smart|magisch|nahtlos|mühelos|kinderleicht|blitzschnell|seamless(ly)?|magic(al)?|effortless(ly)?|powerful|awesome)\b/i],
      ["Füllwort", /\b(einfach|simply|just|easily)\b/i],
      ["Ausrufezeichen", /!(\s|$)/],
      ["Mittelpunkt", /·/],
      ["Millisekunden", /\bms\b/],
    ];
    const hits: string[] = [];
    for (const [cat, entries] of Object.entries({ vorschauDe, vorschauEn }))
      for (const [key, v] of Object.entries(entries as Record<string, string | { one: string; other: string }>))
        for (const s of typeof v === "string" ? [v] : [v.one, v.other])
          for (const [name, re] of rules) if (re.test(s)) hits.push(`${cat} ${key} [${name}]: ${s}`);
    // Klammer-Zusätze nur in Steckbrief-Bezeichnungen und kurzen Knöpfen verboten
    for (const [key, s] of Object.entries(vorschauDe)) if (/^vorschau\.(info|stage|layer|col)\.|^vorschau\.(fit|live|layers|drawing|openInProgram)$/.test(key) && typeof s === "string" && /\(/.test(s)) hits.push(`${key} [Klammer]: ${s}`);
    expect(hits).toEqual([]);
  });
});
