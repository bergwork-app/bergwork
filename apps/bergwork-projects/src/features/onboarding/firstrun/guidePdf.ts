// Anleitung für die IT als PDF (A4, eine Seite, bei Überlänge mehr; Skriptzeilen ohne Umbruch, it-guide.ts CODE_WIDTH): Text mit der Schrift der App auf ein Canvas
// gesetzt, Freigabe-Link als anklickbare Fläche (PDF-Link-Annotation).
// Ohne Abhängigkeiten – dieselbe Bauart wie die PDF-Downloads in features/files/download.ts.

import type { ItGuide } from "../../../domain/it-guide";
import { t } from "../../../i18n";

const W = 1240; // A4 bei 150 dpi
const H = 1754;
const M = 96; // Rand
const PT = 595.28 / W; // Pixel → PDF-Punkt

/** Unsichtbarer Text über einer Befehlszeile: im PDF markier- und kopierbar (das Bild selbst ist nur ein Foto) */
interface CodeText {
  page: number;
  x: number;
  y: number;
  size: number;
  width: number;
  text: string;
}

interface Link {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  url: string;
}

const INK = "#1c1b19";
const SECOND = "#4b4945";
const THIRD = "#6b6964";
const LINE = "#e3e1dc";
const ACCENT = "#2b62b8";

export async function guidePdf(g: ItGuide): Promise<Blob> {
  await document.fonts?.ready;
  const family = getComputedStyle(document.body).fontFamily || "sans-serif";
  const mono = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  const pages: HTMLCanvasElement[] = [];
  const links: Link[] = [];
  const codeText: CodeText[] = [];
  let ctx!: CanvasRenderingContext2D;
  let y = 0;
  const newPage = () => {
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = "top";
    pages.push(c);
    y = M;
  };
  const ensure = (h: number) => {
    if (y + h > H - M - 40) newPage();
  };
  const font = (size: number, weight = 400, fam = family) => (ctx.font = `${weight} ${size}px ${fam}`);
  /** Text umbrechen; gibt die Zeilen zurück */
  const wrap = (text: string, width: number): string[] => {
    const out: string[] = [];
    for (const para of text.split("\n")) {
      let line = "";
      for (const word of para.split(/(\s+)/)) {
        const next = line + word;
        if (ctx.measureText(next).width > width && line.trim()) {
          out.push(line.trimEnd());
          line = word.trimStart();
          // sehr lange Wörter (Adressen) hart umbrechen
          while (ctx.measureText(line).width > width) {
            let cut = line.length;
            while (cut > 1 && ctx.measureText(line.slice(0, cut)).width > width) cut -= 1;
            out.push(line.slice(0, cut));
            line = line.slice(cut);
          }
        } else line = next;
      }
      out.push(line.trimEnd());
    }
    return out;
  };
  const text = (value: string, x: number, width: number, size: number, color: string, weight = 400, lh = 1.45, fam = family) => {
    font(size, weight, fam);
    ctx.fillStyle = color;
    for (const l of wrap(value, width)) {
      ensure(size * lh);
      ctx.fillText(l, x, y);
      y += size * lh;
    }
  };

  newPage();
  // Kopf
  font(20, 600);
  ctx.fillStyle = THIRD;
  ctx.fillText("berg:work Projects", M, y);
  y += 44;
  text(g.title, M, W - 2 * M, 38, INK, 700, 1.2);
  y += 12;
  text(g.intro, M, W - 2 * M, 20, SECOND, 400, 1.45);
  y += 22;

  // Schritte
  const textX = M + 56;
  const textW = W - textX - M;
  g.sections.forEach((sec, i) => {
    ensure(120);
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.arc(M + 18, y + 16, 18, 0, Math.PI * 2);
    ctx.fill();
    font(20, 700);
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.fillText(String(i + 1), M + 18, y + 5);
    ctx.textAlign = "left";
    text(sec.title, textX, textW, 24, INK, 650, 1.3);
    y += 4;
    for (const line of sec.lines) {
      font(19);
      const start = y;
      text(line, textX + 22, textW - 22, 19, SECOND, 400, 1.4);
      ctx.fillStyle = THIRD;
      ctx.fillRect(textX + 4, start + 11, 6, 6);
      y += 4;
      if (line === sec.lines[0] && sec.link) {
        // Freigabe-Link: blau, unterstrichen, anklickbar
        font(19, 500, mono);
        const lines = wrap(sec.link, textW - 44);
        const boxH = lines.length * 28 + 24;
        ensure(boxH + 8);
        ctx.fillStyle = "#f1f5fc";
        ctx.fillRect(textX + 22, y, textW - 22, boxH);
        ctx.fillStyle = ACCENT;
        let ly = y + 12;
        for (const l of lines) {
          ctx.fillText(l, textX + 34, ly);
          ctx.fillRect(textX + 34, ly + 23, ctx.measureText(l).width, 1.5);
          ly += 28;
        }
        links.push({ page: pages.length - 1, x: textX + 22, y, w: textW - 22, h: boxH, url: sec.link });
        y += boxH + 12;
      }
    }
    if (sec.code?.length) {
      font(17, 400, mono);
      const lines = sec.code.flatMap((c) => wrap(c, textW - 44));
      const boxH = lines.length * 26 + 20;
      ensure(boxH + 8);
      ctx.fillStyle = "#f3f2ef";
      ctx.fillRect(textX + 22, y, textW - 22, boxH);
      ctx.fillStyle = INK;
      let ly = y + 10;
      for (const l of lines) {
        ctx.fillText(l, textX + 34, ly);
        codeText.push({ page: pages.length - 1, x: textX + 34, y: ly, size: 17, width: ctx.measureText(l).width, text: l });
        ly += 26;
      }
      y += boxH + 8;
    }
    y += 16;
  });

  // Berechtigungen: je Recht der Grund in einem Satz (welcher Knopf es nutzt), über die ganze Breite, bei Bedarf auf
  // der nächsten Seite weiter (24 Zeilen passen nicht neben ein Bildschirmfoto)
  if (g.scopes.length) {
    ensure(120);
    text(t("itGuide.pdfScopes"), M, W - 2 * M, 21, INK, 650);
    y += 4;
    const whyX = M + 300;
    const whyW = W - whyX - M;
    for (const sc of g.scopes) {
      font(16);
      ensure(wrap(sc.why, whyW).length * 24 + 16);
      ctx.fillStyle = LINE;
      ctx.fillRect(M, y, W - 2 * M, 1);
      y += 8;
      const row = y;
      font(16, 500, mono);
      ctx.fillStyle = INK;
      ctx.fillText(sc.scope, M, row);
      text(sc.why, whyX, whyW, 16, SECOND, 400, 1.45);
      y = Math.max(y, row + 26) + 4;
    }
  }
  y += 20;

  // Fuß auf jeder Seite
  for (const c of pages) {
    const pc = c.getContext("2d")!;
    pc.font = `400 17px ${family}`;
    pc.fillStyle = THIRD;
    pc.textBaseline = "top";
    pc.fillText(g.footer, M, H - M + 20);
  }
  return buildPdf(pages, links, codeText);
}

async function buildPdf(pages: HTMLCanvasElement[], links: Link[], codeText: CodeText[]): Promise<Blob> {
  const jpegs = await Promise.all(pages.map(async (c) => new Uint8Array(await (await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/jpeg", 0.82))).arrayBuffer())));
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (data: Uint8Array | string) => {
    const bytes = typeof data === "string" ? enc.encode(data) : data;
    parts.push(bytes);
    length += bytes.length;
  };
  const pw = (W * PT).toFixed(2);
  const ph = (H * PT).toFixed(2);
  // Objekte: 1 Katalog, 2 Seiten, je Seite: Seite, Bild, Inhalt; danach Links
  const n = pages.length;
  const pageObj = (i: number) => 3 + i * 3;
  let next = 3 + n * 3;
  const linkObjs = links.map(() => next++);
  // Courier (Standardschrift, nicht eingebettet) für den unsichtbaren Text der Befehlszeilen
  const fontObj = next++;
  const obj = (id: number, body: string | (() => void)) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
    if (typeof body === "string") push(body);
    else body();
    push("\nendobj\n");
  };
  const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageObj(i)} 0 R`).join(" ")}] /Count ${n} >>`);
  pages.forEach((c, i) => {
    const annots = links.map((l, k) => (l.page === i ? `${linkObjs[k]} 0 R` : "")).filter(Boolean);
    obj(pageObj(i), `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${pageObj(i) + 1} 0 R >> /Font << /F1 ${fontObj} 0 R >> >> /Contents ${pageObj(i) + 2} 0 R${annots.length ? ` /Annots [${annots.join(" ")}]` : ""} >>`);
    const jpeg = jpegs[i]!;
    obj(pageObj(i) + 1, () => {
      push(`<< /Type /XObject /Subtype /Image /Width ${c.width} /Height ${c.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
      push(jpeg);
      push("\nendstream");
    });
    // Textdarstellung 3 = unsichtbar; Breite per Tz auf die gesetzte Zeile gestreckt (Courier: 0,6 em je Zeichen)
    const text = codeText
      .filter((c) => c.page === i)
      .map((c) => {
        const fs = c.size * PT;
        const tz = ((c.width * PT) / (c.text.length * 0.6 * fs)) * 100;
        return `BT 3 Tr /F1 ${fs.toFixed(2)} Tf ${tz.toFixed(1)} Tz 1 0 0 1 ${(c.x * PT).toFixed(2)} ${((H - c.y - c.size * 0.8) * PT).toFixed(2)} Tm (${esc(c.text.replace(/[^\x20-\x7e]/g, "?"))}) Tj ET`;
      })
      .join("\n");
    const draw = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q${text ? `\n${text}` : ""}`;
    obj(pageObj(i) + 2, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
  });
  links.forEach((l, k) => {
    const x1 = (l.x * PT).toFixed(2);
    const x2 = ((l.x + l.w) * PT).toFixed(2);
    const y1 = ((H - l.y - l.h) * PT).toFixed(2);
    const y2 = ((H - l.y) * PT).toFixed(2);
    obj(linkObjs[k]!, `<< /Type /Annot /Subtype /Link /Rect [${x1} ${y1} ${x2} ${y2}] /Border [0 0 0] /A << /S /URI /URI (${esc(l.url)}) >> >>`);
  });
  obj(fontObj, "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>");
  const count = next;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n${offsets.slice(1, count).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info << /Title (${esc(asciiTitle(pages.length ? "berg:work" : ""))}) >> >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: "application/pdf" });
}

const asciiTitle = (v: string) => v.replace(/[^\x20-\x7e]/g, "");
