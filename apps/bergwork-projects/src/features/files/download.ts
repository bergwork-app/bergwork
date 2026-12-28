// Echte Downloads: Text und Hochgeladenes unverändert, generierte Inhalte als echte Dateien
// (Bild → JPEG/PNG, PDF mit Seitenbild, XLSX, DOCX, DXF, LAS). Ordner und Mehrfachauswahl als ZIP.

import { createElement } from "react";
import { strToU8, zipSync, type Zippable } from "fflate";
import type { FileContent, FileNode, State } from "../../domain/types";
import { extOf, splitName, zipEntries } from "../../domain/files";
import { getBlob } from "../../domain/blobs";
import { downloadLocal, saveDownload } from "../../platform/filesync";
import { startTransfer, TransferCanceled, type TransferHandle } from "../../platform/transfers";
import { docData, planDxf, pointCloud, sheetData } from "../../demo/generated";
import { currentDemo } from "../../demo/useDemo";
import { artRatio, GeneratedArt } from "./previews";
import { t } from "../../i18n";

type Generated = Extract<FileContent, { type: "generated" }>;

/** Speichern: Desktop in den Download-Ordner, sonst über den Browser; erscheint in der Übertragungsliste */
export function saveBlob(blob: Blob, name: string, handle?: TransferHandle): Promise<void> {
  return saveDownload(blob, name, handle);
}

/** Fortschritt einer Teil-Datei (ZIP) als Anteil der ganzen Übertragung melden */
function part(parent: TransferHandle, base: number, total: number | undefined): TransferHandle {
  return {
    id: parent.id,
    progress: (loaded) => parent.progress(base + loaded, total),
    part: (nodeId, f) => parent.part(nodeId, f),
    done: () => undefined,
    fail: () => undefined,
    get canceled() {
      return parent.canceled;
    },
  };
}

/** Inhalt einer Datei als Blob plus tatsächlicher Dateiname */
export async function fileBlob(node: FileNode, handle?: TransferHandle): Promise<{ blob: Blob; name: string }> {
  const c = node.content;
  const type = node.mime ?? "application/octet-stream";
  if (!c) return { blob: new Blob([], { type }), name: node.name };
  if (c.type === "text") return { blob: new Blob([c.text], { type: type.startsWith("text/") ? `${type};charset=utf-8` : type }), name: node.name };
  // Nur online (OneDrive-Platzhalter): für ZIP/Download gezielt herunterladen statt leer einzupacken
  // mit `handle`: Fehler (OneDrive offline …) melden statt eine leere Datei zu speichern
  if (c.type === "blob" && node.cloud === "online") {
    if (handle) return { blob: (await downloadLocal(node, handle)) ?? new Blob([], { type }), name: node.name };
    // nicht herunterladbar (OneDrive offline …): Fehler weitergeben – nie eine leere Datei ins ZIP bzw. in den Download
    const blob = await downloadLocal(node);
    if (!blob) throw new Error(`not found: ${node.name}`);
    return { blob, name: node.name };
  }
  if (c.type === "blob") return { blob: (await getBlob(c.key)) ?? new Blob([], { type }), name: node.name };
  return generatedBlob(node, c);
}

async function generatedBlob(node: FileNode, c: Generated): Promise<{ blob: Blob; name: string }> {
  const ext = extOf(node.name);
  const [base] = splitName(node.name);
  if (["jpg", "jpeg"].includes(ext)) return { blob: await renderRaster(c, 2000, "image/jpeg"), name: node.name };
  if (["png", "gif", "webp", "tif", "tiff", "heic"].includes(ext)) return { blob: await renderRaster(c, 2000, "image/png"), name: `${base}.png` };
  if (ext === "pdf") return { blob: await renderPdf(c), name: node.name };
  if (["xlsx", "xls"].includes(ext)) return { blob: xlsx(c), name: `${base}.xlsx` };
  if (["docx", "doc"].includes(ext)) return { blob: docx(c), name: `${base}.docx` };
  if (["dwg", "dxf"].includes(ext)) return { blob: new Blob([planDxf(c.seed, currentDemo().profile)], { type: "image/vnd.dxf" }), name: `${base}.dxf` };
  if (["las", "laz"].includes(ext)) return { blob: las(c.seed), name: `${base}.las` };
  return { blob: await renderRaster(c, 2000, "image/png"), name: `${node.name}.png` };
}

/**
 * Eine oder mehrere Dateien/Ordner herunterladen; mehr als eine Datei oder Ordner → ZIP. Der Fortschritt (Bytes, bei
 * Dateien „nur online“ der Ladestand von OneDrive) steht an der Datei und in der Übertragungsliste.
 */
export async function downloadNodes(s: State, nodes: FileNode[], zipName?: string) {
  if (nodes.length === 1 && nodes[0]!.kind === "file") {
    const node = nodes[0]!;
    // Abbrechen: gespeichert wird erst die fertige Datei – abgebrochen wird nichts abgelegt
    const handle = startTransfer({ name: node.name, kind: "download", total: node.size, nodeId: node.id, cancel: () => undefined });
    try {
      const { blob, name } = await fileBlob(node, handle);
      if (handle.canceled) throw new TransferCanceled();
      await saveBlob(blob, name, handle);
    } catch (error) {
      handle.fail(error);
      throw error;
    }
    return;
  }
  const entries = zipEntries(s, nodes);
  const total = entries.reduce((n, e) => n + (e.path.endsWith("/") ? 0 : (e.node.size ?? 0)), 0);
  const name = zipName ?? (nodes.length === 1 ? `${nodes[0]!.name}.zip` : `${t("common.files")}.zip`);
  const handle = startTransfer({ name, kind: "download", total, cancel: () => undefined });
  try {
    const files: Zippable = {};
    let base = 0;
    for (const { path, node } of entries) {
      if (handle.canceled) throw new TransferCanceled();
      if (path.endsWith("/")) {
        files[path] = new Uint8Array();
        continue;
      }
      const { blob, name: fileName } = await fileBlob(node, part(handle, base, total || undefined));
      const finalPath = path.slice(0, path.length - node.name.length) + fileName;
      files[finalPath] = [new Uint8Array(await blob.arrayBuffer()), { level: 6 }];
      base += node.size ?? blob.size;
      handle.progress(base, total || undefined);
    }
    if (handle.canceled) throw new TransferCanceled();
    const zipped = zipSync(files);
    await saveBlob(new Blob([zipped], { type: "application/zip" }), name, handle);
  } catch (error) {
    handle.fail(error);
    throw error;
  }
}

// ---------------------------------------------------------------- Raster aus SVG

async function svgMarkup(c: Generated, width: number, height: number): Promise<string> {
  const { renderToStaticMarkup } = await import("react-dom/server");
  return renderToStaticMarkup(createElement(GeneratedArt, { content: c, width, height }));
}

async function renderCanvas(c: Generated, longSide: number): Promise<HTMLCanvasElement> {
  const ratio = artRatio(c);
  const width = Math.round(ratio >= 1 ? longSide : longSide * ratio);
  const height = Math.round(ratio >= 1 ? longSide / ratio : longSide);
  const svg = await svgMarkup(c, width, height);
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  return canvas;
}

async function renderRaster(c: Generated, longSide: number, type: string): Promise<Blob> {
  const canvas = await renderCanvas(c, longSide);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b ?? new Blob()), type, 0.9));
}

// ---------------------------------------------------------------- PDF (eine Seite mit Bild)

async function renderPdf(c: Generated): Promise<Blob> {
  const canvas = await renderCanvas(c, 2400);
  const jpeg = new Uint8Array(await (await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), "image/jpeg", 0.88))).arrayBuffer());
  const portrait = canvas.height > canvas.width;
  const [W, H] = portrait ? [595.28, 841.89] : [841.89, 595.28];
  const enc = new TextEncoder();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (data: Uint8Array | string) => {
    const bytes = (typeof data === "string" ? enc.encode(data) : data) as Uint8Array<ArrayBuffer>;
    parts.push(bytes);
    length += bytes.length;
  };
  const obj = (n: number, body: string | (() => void)) => {
    offsets[n] = length;
    push(`${n} 0 obj\n`);
    if (typeof body === "string") push(body);
    else body();
    push("\nendobj\n");
  };
  const draw = `q ${W.toFixed(2)} 0 0 ${H.toFixed(2)} 0 0 cm /Im0 Do Q`;
  push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W.toFixed(2)} ${H.toFixed(2)}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  obj(4, () => {
    push(`<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
    push(jpeg);
    push("\nendstream");
  });
  obj(5, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
  const xref = length;
  push(`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`);
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: "application/pdf" });
}

// ---------------------------------------------------------------- Office

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function xlsx(c: Generated): Blob {
  const data = sheetData(c.seed, currentDemo().profile, c.title);
  const rows: (string | number)[][] = c.seed ? [[data.title], data.head, ...data.rows] : [];
  const col = (i: number) => String.fromCharCode(65 + i);
  const sheet = rows
    .map((row, r) => `<row r="${r + 1}">${row.map((v, i) => (typeof v === "number" ? `<c r="${col(i)}${r + 1}"><v>${v}</v></c>` : `<c r="${col(i)}${r + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`)).join("")}</row>`)
    .join("");
  const files: Zippable = {
    "[Content_Types].xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    ),
    "_rels/.rels": strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
    "xl/workbook.xml": strToU8(
      t("files.xmlVersion10Encoding"),
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    ),
    "xl/worksheets/sheet1.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheet}</sheetData></worksheet>`),
  };
  return new Blob([zipSync(files)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

function docx(c: Generated): Blob {
  const d = docData(c.seed, currentDemo().profile, c.title);
  const para = (text: string, bold = false) => `<w:p><w:r>${bold ? "<w:rPr><w:b/><w:sz w:val=\"32\"/></w:rPr>" : ""}<w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
  const body = [para(d.title, true), d.date ? para(d.date) : "", ...d.paragraphs.map((p) => para(p))].join("");
  const files: Zippable = {
    "[Content_Types].xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    "_rels/.rels": strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
  };
  return new Blob([zipSync(files)], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
}

// ---------------------------------------------------------------- Punktwolke

/** LAS 1.2, Punktformat 0 */
function las(seed: number): Blob {
  const pts = pointCloud(seed, 20_000);
  const header = 227;
  const rec = 20;
  const buf = new ArrayBuffer(header + pts.length * rec);
  const v = new DataView(buf);
  const u8 = new Uint8Array(buf);
  u8.set(new TextEncoder().encode("LASF"), 0);
  v.setUint8(24, 1);
  v.setUint8(25, 2);
  u8.set(new TextEncoder().encode("berg:work Projects"), 58);
  const today = new Date();
  const doy = Math.floor((today.getTime() - new Date(today.getFullYear(), 0, 0).getTime()) / 86_400_000);
  v.setUint16(90, doy, true);
  v.setUint16(92, today.getFullYear(), true);
  v.setUint16(94, header, true);
  v.setUint32(96, header, true);
  v.setUint32(100, 0, true);
  v.setUint8(104, 0);
  v.setUint16(105, rec, true);
  v.setUint32(107, pts.length, true);
  v.setUint32(111, pts.length, true);
  const scale = 0.001;
  const off = [32_500, 97_000, 480];
  for (let i = 0; i < 3; i += 1) v.setFloat64(131 + i * 8, scale, true);
  for (let i = 0; i < 3; i += 1) v.setFloat64(155 + i * 8, off[i]!, true);
  const xs = pts.map((p) => p.x * 60);
  const ys = pts.map((p) => p.y * 40);
  const zs = pts.map((p) => p.z * 32);
  const ext = [[Math.max(...xs), Math.min(...xs)], [Math.max(...ys), Math.min(...ys)], [Math.max(...zs), Math.min(...zs)]];
  ext.forEach(([max, min], i) => {
    v.setFloat64(179 + i * 16, off[i]! + max!, true);
    v.setFloat64(187 + i * 16, off[i]! + min!, true);
  });
  pts.forEach((_, i) => {
    const o = header + i * rec;
    v.setInt32(o, Math.round(xs[i]! / scale), true);
    v.setInt32(o + 4, Math.round(ys[i]! / scale), true);
    v.setInt32(o + 8, Math.round(zs[i]! / scale), true);
    v.setUint16(o + 12, 200 + Math.round(pts[i]!.z * 800), true);
    v.setUint8(o + 13, 0b00001001);
    v.setUint8(o + 14, 2);
  });
  return new Blob([buf], { type: "application/octet-stream" });
}
