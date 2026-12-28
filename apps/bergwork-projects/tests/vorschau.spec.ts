// Datei-Vorschau (Punkt 41) im Browser: Dateien vieler Arten in die Ablage ziehen, auswählen, Darstellung prüfen.
// Testdateien entstehen hier (synthetisch) bzw. stammen aus Bibliotheksprojekten (tests/fixtures/preview) – keine
// Bürodaten. Mit VORSCHAU_SHOTS=<ordner> legt der Lauf Abnahmebilder ab (hell/dunkel, de/en; ≤ 1000 px breit).
// Lauf: BERGWORK_TEST_URL=http://127.0.0.1:<port>/projects/ npx playwright test tests/vorschau.spec.ts

import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";
import { strToU8, zipSync, gzipSync } from "fflate";
import * as XLSX from "xlsx";
import UTIF from "utif2";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

const FILES = "#/project/p-sonnenhain/files";
const SHOTS = process.env.VORSCHAU_SHOTS;

// ---------------------------------------------------------------- Testdateien

function pngBytes(w: number, h: number, paint: (x: number, y: number) => [number, number, number]): Uint8Array {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x += 1) {
      const [r, g, b] = paint(x, y);
      raw.set([r, g, b, 255], y * (w * 4 + 1) + 1 + x * 4);
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const v of b) c = crcTable[(c ^ v) & 255]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}

const slide = () => pngBytes(320, 180, (x, y) => (y < 40 ? [40, 60, 90] : x > 20 && x < 300 && y > 70 && y < 78 ? [60, 60, 60] : x > 20 && x < 220 && y > 100 && y < 106 ? [150, 150, 150] : [250, 249, 246]));

function dxf(): string {
  const e: string[] = [];
  const line = (l: string, x1: number, y1: number, x2: number, y2: number) => e.push("0", "LINE", "8", l, "10", String(x1), "20", String(y1), "11", String(x2), "21", String(y2));
  const lot = [[0, 0], [42, 3], [45, 38], [4, 35]];
  lot.forEach((p, i) => line("Flurstücke", p[0]!, p[1]!, lot[(i + 1) % 4]![0]!, lot[(i + 1) % 4]![1]!));
  [[10, 10], [30, 11], [31, 27], [11, 26]].forEach((p, i, a) => line("Gebäude", p[0]!, p[1]!, a[(i + 1) % 4]![0]!, a[(i + 1) % 4]![1]!));
  e.push("0", "CIRCLE", "8", "Bäume", "10", "38", "20", "32", "40", "2.5");
  e.push("0", "TEXT", "8", "Beschriftung", "10", "18", "20", "18", "40", "1.6", "1", "Flst. 815/3");
  e.push("0", "LINE", "8", "Straße", "10", "-10", "20", "-6", "11", "60", "21", "-2");
  const head = ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "6", "0", "ENDSEC", "0", "SECTION", "2", "TABLES", "0", "TABLE", "2", "LAYER",
    "0", "LAYER", "2", "Flurstücke", "70", "0", "62", "7", "0", "LAYER", "2", "Gebäude", "70", "0", "62", "1", "0", "LAYER", "2", "Bäume", "70", "0", "62", "3",
    "0", "LAYER", "2", "Beschriftung", "70", "0", "62", "5", "0", "LAYER", "2", "Straße", "70", "0", "62", "8", "0", "ENDTAB", "0", "ENDSEC"];
  return [...head, "0", "SECTION", "2", "ENTITIES", ...e, "0", "ENDSEC", "0", "EOF"].join("\n");
}

function xlsx(): Uint8Array {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ["Pos.", "Leistung", "Menge", "Einheit", "EP €", "GP €"],
    [1, "Grenzpunkte abmarken", 6, "Stk", 85, 510],
    [2, "Gebäudeeinmessung", 1, "psch", 640, 640],
    [3, "Lageplan erstellen", 1, "psch", 380, 380],
    ["", "Summe netto", "", "", "", 1530],
  ]);
  ws["!cols"] = [{ wch: 5 }, { wch: 26 }, { wch: 7 }, { wch: 7 }, { wch: 8 }, { wch: 9 }];
  XLSX.utils.book_append_sheet(wb, ws, "Angebot");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Stunden"], [12.5]]), "Aufwand");
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}

function docx(): Uint8Array {
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="36"/></w:rPr><w:t>Baubeschreibung Sonnenhain</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Das Grundstück liegt am Ortsrand. Die Absteckung erfolgt nach dem genehmigten Lageplan.</w:t></w:r></w:p>
<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Hinweis: Grenzabstände sind einzuhalten.</w:t></w:r></w:p>
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1134" w:left="1417"/></w:sectPr></w:body></w:document>`;
  return zipSync({
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/document.xml": strToU8(doc),
  });
}

function tiff(): Uint8Array {
  const w = 240;
  const h = 160;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) rgba.set([80 + (x % 120), 120 + (y % 80), 160, 255], (y * w + x) * 4);
  return new Uint8Array(UTIF.encodeImage(rgba, w, h));
}

const EML = [
  "From: Anna Muster <anna@example.com>",
  "To: Büro <info@example.com>",
  "Subject: =?utf-8?q?Absteckung_Gr=C3=BCnweg_=E2=80=93_Unterlagen?=",
  "Date: Fri, 20 Nov 2026 10:00:00 +0100",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="b1"',
  "",
  "--b1",
  "Content-Type: text/html; charset=utf-8",
  "",
  "<p>Hallo zusammen,</p><p>anbei der <b>Lageplan</b> und die Punktliste für Montag.</p><p>Viele Grüße<br>Anna</p>",
  "--b1",
  'Content-Type: text/csv; name="Punkte.csv"',
  'Content-Disposition: attachment; filename="Punkte.csv"',
  "",
  "PNr;Rechtswert;Hochwert;Höhe\r\n1001;32512000,12;5321000,45;480,10\r\n1002;32512010,50;5321004,20;480,35\r\n1003;32512021,30;5321012,80;480,62",
  "--b1--",
  "",
].join("\r\n");

const GSI = [
  "*110001+0000000000001001 81..10+0000032512000120 82..10+0000005321000450 83..10+0000000000480100 71....+00000000000GRENZ ",
  "*110002+0000000000001002 81..10+0000032512010500 82..10+0000005321004200 83..10+0000000000480350 71....+00000000000GRENZ ",
  "*110003+0000000000001003 81..10+0000032512021300 82..10+0000005321012800 83..10+0000000000480620 71....+000000000000BAUM ",
  "*110004+0000000000001004 81..10+0000032512004000 82..10+0000005321015500 83..10+0000000000480910 71....+00000000000GRENZ ",
].join("\r\n");

const GEOJSON = JSON.stringify({
  type: "FeatureCollection",
  features: [
    { type: "Feature", properties: { Flurstueck: "815/3", Flaeche: 1520 }, geometry: { type: "Polygon", coordinates: [[[10.0, 47.7], [10.0012, 47.7001], [10.0013, 47.7009], [10.0001, 47.7008], [10.0, 47.7]]] } },
    { type: "Feature", properties: { Flurstueck: "815/4", Flaeche: 980 }, geometry: { type: "Polygon", coordinates: [[[10.0012, 47.7001], [10.002, 47.7002], [10.0021, 47.701], [10.0013, 47.7009], [10.0012, 47.7001]]] } },
    { type: "Feature", properties: { Flurstueck: "Weg" }, geometry: { type: "LineString", coordinates: [[9.9995, 47.6995], [10.0025, 47.6999]] } },
  ],
});

const MD = "# Projektnotizen\n\n- Absteckung **Montag 8:00**\n- Lageplan an Bauherrn\n\n| Punkt | Status |\n|---|---|\n| 1001 | abgemarkt |\n\n<script>alert(1)</script>\n";
const JSONTXT = JSON.stringify({ projekt: "Sonnenhain", punkte: [1001, 1002], aktiv: true, notiz: null }, null, 2);

function zipArchive(): Uint8Array {
  return zipSync({ "Plan/Lageplan.dxf": strToU8(dxf()), "Notizen.md": strToU8(MD) });
}

function tarGz(): Uint8Array {
  const header = (name: string, size: number) => {
    const h = new Uint8Array(512);
    h.set(strToU8(name));
    h.set(strToU8("0000644\0"), 100);
    h.set(strToU8(size.toString(8).padStart(11, "0")), 124);
    h[156] = 0x30;
    h.set(strToU8("ustar\x0000"), 257);
    return h;
  };
  const body = strToU8(JSONTXT);
  const tar = new Uint8Array(512 + Math.ceil(body.length / 512) * 512 + 1024);
  tar.set(header("export/projekt.json", body.length));
  tar.set(body, 512);
  return gzipSync(tar);
}

const pptx = () => zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "docProps/thumbnail.png": slide() });

interface Case {
  name: string;
  data: () => Uint8Array;
  mime?: string;
  /** erwartete Art (data-kind) und Stufe (data-stage) */
  kind: string;
  stage?: string;
  /** Element, das die Darstellung zeigt */
  sees: string;
  /** Textdatei der Ablage: bearbeitbar (Textfeld mit Umschalter Ansicht/Bearbeiten), nicht im Vorschau-Baustein */
  editable?: boolean;
}

const CASES: Case[] = [
  { name: "Lageplan.dxf", data: () => strToU8(dxf()), kind: "dxf", sees: ".pv-vector-canvas" },
  { name: "Flurstuecke.geojson", data: () => strToU8(GEOJSON), kind: "geojson", sees: ".pv-vector-canvas" },
  { name: "Messung.gsi", data: () => strToU8(GSI), kind: "survey", sees: ".pv-vector-canvas" },
  { name: "Angebot.xlsx", data: xlsx, kind: "sheet", sees: ".pv-grid td" },
  { name: "Baubeschreibung.docx", data: docx, kind: "docx", sees: "iframe.pv-doc" },
  { name: "Absteckung.eml", data: () => strToU8(EML), mime: "message/rfc822", kind: "mailfile", sees: "iframe.pv-mail-frame" },
  { name: "Outlook-Mail.msg", data: () => new Uint8Array(readFileSync(new URL("./fixtures/preview/attach-inline.msg", import.meta.url))), kind: "mailfile", sees: ".pv-mail-head" },
  { name: "Scan.tif", data: tiff, kind: "tiff", sees: "canvas.pv-canvas" },
  { name: "Praesentation.pptx", data: pptx, kind: "embedded", sees: "img.pv-img" },
  { name: "Projektnotizen.md", data: () => strToU8(MD), kind: "markdown", sees: ".pv-md h1", editable: true },
  { name: "Export.tar.gz", data: tarGz, kind: "tar", sees: ".pv-archive-row" },
];

// ---------------------------------------------------------------- Ablauf

async function dropFiles(page: Page, cases: Case[]) {
  const payload = cases.map((c) => ({ name: c.name, mime: c.mime ?? "", b64: Buffer.from(c.data()).toString("base64") }));
  await page.evaluate((files) => {
    const dt = new DataTransfer();
    for (const f of files) {
      const bin = atob(f.b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      dt.items.add(new File([bytes], f.name, { type: f.mime }));
    }
    const target = document.querySelector(".fx-body")!;
    target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, payload);
  for (const c of cases) await expect(page.locator(".fx-item .fx-name", { hasText: c.name }).first()).toBeVisible({ timeout: 15000 });
}

async function select(page: Page, name: string, editable = false) {
  await page.keyboard.press("Escape");
  await page.locator(".fx-item .fx-name", { hasText: name }).first().click({ position: { x: 4, y: 6 } });
  return page.locator(editable ? ".fx-peek .fx-text" : ".fx-peek .pv").first();
}

test.describe("Datei-Vorschau", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(FILES);
    await page.locator(".fx-body").waitFor();
  });

  test("Kacheln zeigen das Vorschaubild aus der Datei (PPTX, DWG), sonst das Symbol", async ({ page }) => {
    // Ansicht über „Weitere Aktionen“ (ruhige Werkzeugleiste zeigt den Umschalter nicht)
    await page.getByRole("button", { name: "Weitere Aktionen" }).first().click();
    await page.getByRole("menuitem", { name: "Ansicht" }).click();
    await page.locator(".ui-menu [role^=menuitem]", { hasText: "Kacheln" }).first().click();
    await page.locator(".fx-tiles").waitFor();
    const dwg = () => new Uint8Array(readFileSync(new URL("./fixtures/preview/sample.dwg", import.meta.url)));
    await dropFiles(page, [CASES.find((c) => c.name === "Praesentation.pptx")!, { name: "Bestand.dwg", data: dwg, kind: "dwg", sees: "" }, { name: "Projektnotizen.md", data: () => strToU8(MD), kind: "markdown", sees: "" }, { name: "Leer.pdf", data: () => strToU8("%PDF-1.4"), kind: "pdf", sees: "" }]);
    const tile = (name: string) => page.locator(".fx-item", { has: page.locator(".fx-name", { hasText: name }) }).first();
    for (const name of ["Praesentation.pptx", "Bestand.dwg"]) {
      const img = tile(name).locator(".fx-thumb.is-shot img");
      await expect(img, name).toBeVisible({ timeout: 15000 });
      expect(await img.evaluate((i: HTMLImageElement) => i.naturalWidth), name).toBeGreaterThan(10);
    }
    await expect(tile("Leer.pdf").locator(".fx-thumb.is-icon")).toBeVisible();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/kacheln.png` });
  });

  test("eigene Darstellung für Pläne, Geodaten, Vermessung, Office, Mails, Bilder, Text und Archive", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await dropFiles(page, CASES);
    for (const c of CASES) {
      const pv = await select(page, c.name, c.editable);
      if (!c.editable) {
        await expect(pv, c.name).toHaveAttribute("data-kind", c.kind);
        await expect(pv, c.name).toHaveAttribute("data-stage", c.stage ?? "own");
      }
      await expect(pv.locator(c.sees).first(), c.name).toBeVisible({ timeout: 15000 });
    }
    expect(errors).toEqual([]);
  });

  test("Inhalte sind gelesen: Tabelle, Mail, Markdown ohne Skript, Archiv öffnet Einträge", async ({ page }) => {
    await dropFiles(page, CASES.filter((c) => /xlsx|eml|md$|tar|msg/.test(c.name)));
    let pv = await select(page, "Angebot.xlsx");
    await expect(pv.locator(".pv-grid")).toContainText("Grenzpunkte abmarken");
    await expect(pv.locator(".pv-sheet-tab")).toHaveText(["Angebot", "Aufwand"]);
    pv = await select(page, "Absteckung.eml");
    await expect(pv.locator(".pv-mail-subject")).toHaveText("Absteckung Grünweg – Unterlagen");
    await expect(pv.frameLocator("iframe.pv-mail-frame").locator("b")).toHaveText("Lageplan");
    await pv.locator(".pv-att", { hasText: "Punkte.csv" }).click();
    await expect(pv.locator(".pv-nested .pv-table-wrap td").first()).toBeVisible();
    pv = await select(page, "Outlook-Mail.msg");
    await expect(pv.locator(".pv-mail-subject")).toHaveText("Attach and inline");
    await expect(pv.locator(".pv-att")).toContainText("attach.png");
    pv = await select(page, "Projektnotizen.md", true);
    await expect(pv.locator(".pv-md h1")).toHaveText("Projektnotizen");
    await expect(pv.locator(".pv-md td").first()).toHaveText("1001");
    expect(await page.locator(".fx-peek script").count()).toBe(0);
    // Umschalter: Bearbeiten im Textfeld
    await pv.locator(".app-segments button, [role=radio]").nth(1).click();
    await expect(pv.locator("textarea.fx-textarea")).toHaveValue(/# Projektnotizen/);
    pv = await select(page, "Export.tar.gz");
    await pv.locator(".pv-archive-row", { hasText: "projekt.json" }).click();
    await expect(pv.locator(".pv-code")).toContainText("Sonnenhain");
  });

  test("Vollansicht im kleinen Fenster (800 × 552, virtueller Windows-Bildschirm): nichts ragt rechts hinaus", async ({ page }) => {
    const cases = CASES.filter((c) => /dxf|xlsx|pptx|tif|msg/.test(c.name));
    await dropFiles(page, cases);
    await page.setViewportSize({ width: 800, height: 552 });
    for (const c of cases) {
      await page.keyboard.press("Escape");
      await page.locator(".fx-item .fx-name", { hasText: c.name }).first().click({ position: { x: 4, y: 6 } });
      await page.keyboard.press(" ");
      const full = page.locator(".fx-full");
      await expect(full.locator(".pv").first(), c.name).toBeVisible({ timeout: 15000 });
      await page.waitForTimeout(300);
      const outside = await full.evaluate((root) => {
        const w = window.innerWidth;
        const scrollers = [root, ...root.querySelectorAll<HTMLElement>("*")].filter((e) => !e.matches(".app-segments, .pv-grid-wrap, .pv-table-wrap, .pv-code, .pv-sheet-tabs") && ["auto", "scroll"].includes(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1);
        const past = [...root.querySelectorAll<HTMLElement>(".pv-origin, .pv-origin *, .fx-full-bar *")].filter((e) => e.getBoundingClientRect().right > w + 1);
        return [...scrollers, ...past].map((e) => e.className);
      });
      expect(outside, c.name).toEqual([]);
      await page.keyboard.press("Escape");
    }
  });

  test("Herkunft sichtbar; ohne eigene Darstellung Symbol und Art", async ({ page }) => {
    await dropFiles(page, [{ name: "Zeichnung.vsdx", data: () => strToU8("x"), kind: "", sees: "" }]);
    const pv = await select(page, "Zeichnung.vsdx");
    await expect(pv).toHaveAttribute("data-stage", "none");
    await expect(pv.locator(".pv-none")).toContainText("VSDX");
  });

  test("Abnahmebilder", async ({ page, browser }) => {
    test.skip(!SHOTS, "nur mit VORSCHAU_SHOTS");
    test.setTimeout(240_000);
    for (const [theme, locale] of [["light", "de-DE"], ["dark", "de-DE"], ["light", "en-US"], ["dark", "en-US"]] as const) {
      const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 }, locale, colorScheme: theme });
      await ctx.addInitScript((t) => {
        try {
          localStorage.setItem("bergwork-projects:theme", t);
        } catch {
          // ohne Speicher: Standard
        }
      }, theme);
      const p = await ctx.newPage();
      await p.goto(new URL(FILES, page.url()).href);
      await p.locator(".fx-body").waitFor();
      await dropFiles(p, CASES);
      for (const c of CASES) {
        const pv = await select(p, c.name, c.editable);
        await pv.locator(c.sees).first().waitFor({ timeout: 15000 });
        await p.waitForTimeout(500);
        // Meldungen vom Hochladen nicht mit aufs Bild
        await p.locator(".app-toast").first().waitFor({ state: "detached", timeout: 10000 }).catch(() => undefined);
        await p.screenshot({ path: `${SHOTS}/${locale.slice(0, 2)}-${theme}-${c.name.replace(/\W+/g, "_")}.png` });
      }
      await ctx.close();
    }
  });
});

// #230 (Rückmeldung 27.11. ~08:15: die PDF-Vorschau im Popup hat zwei Scrollleisten, eine im Popup und eine in der Vorschau): in jedem Vorschau-Popup scrollt höchstens
// ein Element. Gezählt wird jedes Element mit overflow auto/scroll und scrollHeight > clientHeight; ein eingebetteter
// Betrachter (PDF, Office, Mail im iframe) zählt als eigener Bildlauf, sobald er überläuft bzw. nicht einsehbar ist
// (PDF-Betrachter des Browsers scrollt immer in sich).
const POPUP_SIZES = [
  [1600, 900],
  [1280, 720],
  [1024, 600],
  [800, 552],
  [1100, 480],
] as const;

async function scrollersIn(page: Page, selector: string): Promise<string[]> {
  return page.locator(selector).first().evaluate((root) => {
    const out: string[] = [];
    for (const e of [root as HTMLElement, ...root.querySelectorAll<HTMLElement>("*")]) {
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (e instanceof HTMLIFrameElement || e.matches("embed, object")) {
        let doc: Document | null = null;
        try {
          doc = (e as HTMLIFrameElement).contentDocument;
        } catch {
          doc = null;
        }
        const se = doc?.scrollingElement;
        const viewer = e.matches(".fx-pdf, embed, object") || !doc || !!doc.querySelector("embed");
        if (viewer || (se && se.scrollHeight > se.clientHeight + 1)) out.push(`${e.tagName.toLowerCase()}.${e.className}`);
        continue;
      }
      const oy = getComputedStyle(e).overflowY;
      if ((oy === "auto" || oy === "scroll") && e.scrollHeight > e.clientHeight + 1) out.push(`${e.tagName.toLowerCase()}.${e.className}`);
    }
    return out;
  });
}

// kleines einseitiges PDF (synthetisch, hoch: im Popup überläuft es bei jeder Fenstergröße)
function pdf(): Uint8Array {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 1684] /Contents 4 0 R >>"];
  const stream = "0 0 1 rg 50 50 495 1584 re f";
  objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  let body = "%PDF-1.4\n";
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(body.length);
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return strToU8(body);
}

test("#230: Vollansicht der Dateien – höchstens ein Bildlauf, in jeder Fenstergröße", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(FILES);
  await page.locator(".fx-body").waitFor();
  const long = Array.from({ length: 400 }, (_, i) => `Zeile ${i + 1}: Punkt ${1000 + i} abgemarkt`).join("\n");
  const cases: Case[] = [
    { name: "Plan-hoch.pdf", data: pdf, kind: "pdf", sees: "iframe.fx-pdf, .pv" },
    { name: "Foto-hoch.png", data: () => pngBytes(300, 1400, (x, y) => [(x * 7) % 255, (y * 3) % 255, 120]), kind: "image", sees: ".pv" },
    { name: "Protokoll-lang.txt", data: () => strToU8(long), kind: "text", sees: ".pv, .fx-text" },
    ...CASES.filter((c) => /docx|xlsx|eml|msg|md$|tar|dxf|pptx/.test(c.name)),
  ];
  await dropFiles(page, cases);
  const problems: string[] = [];
  for (const [w, h] of POPUP_SIZES) {
    await page.setViewportSize({ width: w, height: h });
    for (const c of cases) {
      await page.keyboard.press("Escape");
      await page.locator(".fx-item .fx-name", { hasText: c.name }).first().click({ position: { x: 4, y: 6 } });
      await page.keyboard.press(" ");
      const full = page.locator(".fx-full");
      await expect(full, c.name).toBeVisible({ timeout: 15000 });
      await page.waitForTimeout(400);
      const sc = await scrollersIn(page, ".fx-full");
      if (sc.length > 1) problems.push(`${c.name} bei ${w}×${h}: ${sc.join(" + ")}`);
      await page.keyboard.press("Escape");
      await expect(full).toHaveCount(0);
    }
  }
  // bei offener Vollansicht ziehen („je nachdem wie man größer kleiner zieht“): bei 1440×900 öffnen, dann jede Größe
  for (const c of cases) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.keyboard.press("Escape");
    await page.locator(".fx-item .fx-name", { hasText: c.name }).first().click({ position: { x: 4, y: 6 } });
    await page.keyboard.press(" ");
    const full = page.locator(".fx-full");
    await expect(full, c.name).toBeVisible({ timeout: 15000 });
    for (const [w, h] of [...POPUP_SIZES, [1440, 900] as const]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(300);
      await expect(full, `${c.name} offen bei ${w}×${h}`).toBeVisible();
      const sc = await scrollersIn(page, ".fx-full");
      if (sc.length > 1) problems.push(`${c.name} offen gezogen auf ${w}×${h}: ${sc.join(" + ")}`);
    }
    await page.keyboard.press("Escape");
    await expect(full).toHaveCount(0);
  }
  expect(problems).toEqual([]);
});

/** Neue Mail mit echtem PDF (hochgeladen): die Anhang-Vorschau zeigt den PDF-Betrachter wie bei echten Mails */
async function composerWithPdf(page: Page) {
  await page.goto("#/personal/mail");
  await page.locator(".tabbar").waitFor();
  await page.getByRole("button", { name: "Neu", exact: true }).first().click();
  const comp = page.locator("[data-composer]").first();
  await comp.getByRole("button", { name: "Anhängen", exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Vom Computer hochladen" }).click();
  await (await chooser).setFiles({ name: "Plan-hoch.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf()) });
  const chip = comp.locator(".ml-att", { hasText: "Plan-hoch.pdf" }).first();
  await expect(chip).toBeVisible();
  return chip;
}
const openChip = async (page: Page, chip: ReturnType<Page["locator"]>) => {
  await chip.locator(".ml-att-main").click();
  const dlg = page.locator(".ml-preview-dialog");
  await expect(dlg).toBeVisible();
  await expect(dlg.locator("iframe.fx-pdf")).toBeVisible({ timeout: 15000 });
  return dlg;
};

test("#230: Anhang-Vorschau (Mail, PDF) – höchstens ein Bildlauf: frisch geöffnet und offen gezogen", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const chip = await composerWithPdf(page);
  const problems: string[] = [];
  // offen gezogen: bei 1440×900 öffnen, dann jede Größe
  let dlg = await openChip(page, chip);
  for (const [w, h] of [...POPUP_SIZES, [1440, 900] as const]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(400);
    const sc = await scrollersIn(page, ".ml-preview-dialog");
    if (sc.length !== 1) problems.push(`offen gezogen auf ${w}×${h}: ${sc.join(" + ") || "kein Bildlauf"}`);
  }
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  // frisch geöffnet in jeder Größe
  for (const [w, h] of POPUP_SIZES) {
    await page.setViewportSize({ width: w, height: h });
    dlg = await openChip(page, chip);
    await page.waitForTimeout(400);
    const sc = await scrollersIn(page, ".ml-preview-dialog");
    if (sc.length !== 1) problems.push(`geöffnet bei ${w}×${h}: ${sc.join(" + ") || "kein Bildlauf"}`);
    await page.keyboard.press("Escape");
    await expect(dlg).toHaveCount(0);
  }
  expect(problems).toEqual([]);
});

// Rückmeldung 27.11. zu #230: ein Vorschau-Popup schloss sich beim Ziehen über die Handy-Grenze (760 px) von selbst – die
// Mail-Ansicht baut dort einen neuen Baum, Leser und Entwurf hängten neu ein und der Entwurf verlor Ungespeichertes
// (jetzt an fester Stelle, features/mail/MailView.tsx `rightNode`). Popup offen, in Schritten über 760 px und zurück:
// bleibt offen, genau ein Bildlauf, der Anhang bleibt im Entwurf.
const ACROSS_760 = [1100, 900, 820, 780, 761, 760, 740, 700, 740, 760, 761, 800, 900, 1100];

test("#230: Anhang-Vorschau bleibt offen beim Ziehen über 760 px und zurück (Entwurf mit PDF)", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  const chip = await composerWithPdf(page);
  const dlg = await openChip(page, chip);
  for (const w of ACROSS_760) {
    await page.setViewportSize({ width: w, height: 800 });
    await page.waitForTimeout(250);
    await expect(dlg, `offen bei ${w} px`).toBeVisible();
    expect(await scrollersIn(page, ".ml-preview-dialog"), `ein Bildlauf bei ${w} px`).toHaveLength(1);
  }
  // der Entwurf hat beim Umbau nichts verloren: der Anhang steht noch darin
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await expect(chip).toBeVisible();
});

test("#230: Anhang-Vorschau bleibt offen beim Ziehen über 760 px und zurück (gelesene Mail)", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto("#/personal/mail");
  const rows = page.locator(".ml-row");
  await rows.first().waitFor();
  const chips = page.locator(".ml-reader .ml-att");
  for (let i = 0; i < Math.min(20, await rows.count()) && !(await chips.count()); i += 1) {
    await rows.nth(i).click();
    await page.waitForTimeout(120);
  }
  expect(await chips.count(), "Mail mit Anhang in den Beispieldaten").toBeGreaterThan(0);
  await chips.first().locator(".ml-att-main").click();
  const dlg = page.locator(".ml-preview-dialog");
  await expect(dlg).toBeVisible();
  for (const w of ACROSS_760) {
    await page.setViewportSize({ width: w, height: 800 });
    await page.waitForTimeout(250);
    await expect(dlg, `offen bei ${w} px`).toBeVisible();
    expect((await scrollersIn(page, ".ml-preview-dialog")).length, `höchstens ein Bildlauf bei ${w} px`).toBeLessThanOrEqual(1);
  }
});
