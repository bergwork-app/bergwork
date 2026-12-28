// Dateiendung aus dem Inhaltstyp (#189, Rückmeldung 25.11.2026: Bilder werden ohne Dateiendung gespeichert – „bilder kommen aus
// chat“). Teams-Bilder im Text (hostedContents) tragen keinen Dateinamen; ohne Endung öffnet Windows sie nicht. Wie
// Outlook/Teams beim Speichern: fehlt die Endung, kommt sie aus dem MIME-Typ; eine vorhandene bleibt unangetastet.

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/pjpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/tiff": "tif",
  "image/svg+xml": "svg",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/avif": "avif",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/csv": "csv",
  "text/html": "html",
  "text/markdown": "md",
  "application/json": "json",
  "application/xml": "xml",
  "text/xml": "xml",
  "application/zip": "zip",
  "message/rfc822": "eml",
  "application/vnd.ms-outlook": "msg",
  "application/msword": "doc",
  "application/vnd.ms-excel": "xls",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "video/mp4": "mp4",
  "audio/mpeg": "mp3",
};

/** Endung zum Inhaltstyp (ohne Punkt), unbekannt: "" */
export const extForMime = (mime: string | undefined): string => EXT[(mime ?? "").split(";")[0]!.trim().toLowerCase()] ?? "";

/** Hat der Name eine Endung? Nicht: „Bild 1“, „Stand 25.11.2026“, „Plan v2.final version“ (Zahlen, Leerzeichen, lang) */
export function hasExtension(name: string): boolean {
  const m = /\.([^.\s\\/]{1,8})$/.exec(name);
  return !!m && m.index > 0 && !/^\d+$/.test(m[1]!);
}

/** Name mit Endung aus dem Inhaltstyp, falls er keine hat („Bild 1“ + image/png → „Bild 1.png“) */
export function withExtension(name: string, mime: string | undefined): string {
  const ext = extForMime(mime);
  return !ext || hasExtension(name) ? name : `${name.replace(/[.\s]+$/, "")}.${ext}`;
}

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "jpe", "jfif", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif", "avif"]);
const sameImage = (a: string, b: string) => a === b || (["jpg", "jpeg", "jpe", "jfif"].includes(a) && ["jpg", "jpeg", "jpe", "jfif"].includes(b)) || (["tif", "tiff"].includes(a) && ["tif", "tiff"].includes(b));

/**
 * Bild mit Endung passend zur Bildart: fehlt sie, kommt sie dazu; eine falsche Bild-Endung („foto.png“ bei JPEG) wird
 * ersetzt. Abgleich (graph/map.ts) und Nachladen (features/chat/content.ts) rechnen gleich – der Name springt nicht.
 */
export function withImageExtension(name: string, mime: string): string {
  const ext = extForMime(mime);
  const m = /\.([^.\s\\/]{1,8})$/.exec(name);
  const has = m && m.index > 0 ? m[1]!.toLowerCase() : "";
  if (ext && IMAGE_EXT.has(has) && IMAGE_EXT.has(ext) && !sameImage(has, ext)) return `${name.slice(0, -has.length)}${ext}`;
  return withExtension(name, mime);
}

/** Bildart aus den ersten Bytes (Teams meldet beim Bild im Text keinen Typ); unbekannt: null */
export function sniffImageMime(b: Uint8Array): string | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (at(0, 0x42, 0x4d)) return "image/bmp";
  return null;
}
