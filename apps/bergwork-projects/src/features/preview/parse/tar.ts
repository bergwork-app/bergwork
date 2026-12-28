// TAR, TGZ und GZ (fflate, MIT – ist schon für ZIP da): Inhaltsliste, Einträge öffnen sich im selben Baustein.
// 7z und RAR nur über „Öffnen mit“ (RAR: Lizenz von UnRAR, Rückmeldung 21.11.).

import { gunzipSync } from "fflate";

export interface TarEntry {
  path: string;
  size: number;
  mtime?: number;
  folder: boolean;
  /** Anfang der Daten im entpackten Archiv */
  offset: number;
}

export interface TarListing {
  entries: TarEntry[];
  /** entpackte Bytes (für das Öffnen einzelner Einträge) */
  data: Uint8Array;
  /** GZ ohne TAR: eine einzelne Datei */
  single?: string;
}

const isGzip = (b: Uint8Array) => b[0] === 0x1f && b[1] === 0x8b;
const isTar = (b: Uint8Array) => b.length >= 262 && String.fromCharCode(...b.subarray(257, 262)) === "ustar";

function str(b: Uint8Array, start: number, len: number) {
  let end = start;
  while (end < start + len && b[end] !== 0) end += 1;
  return new TextDecoder().decode(b.subarray(start, end)); // kodierung-ok: Namen im TAR-Kopf (UTF-8 laut POSIX), nur Anzeige
}

function oct(b: Uint8Array, start: number, len: number) {
  const s = str(b, start, len).trim();
  return s ? parseInt(s, 8) : 0;
}

export function tarListing(bytes: Uint8Array, name: string): TarListing {
  const data = isGzip(bytes) ? gunzipSync(bytes) : bytes;
  if (!isTar(data) && isGzip(bytes)) {
    const single = name.replace(/\.(gz|tgz)$/i, (m) => (m.toLowerCase() === ".tgz" ? ".tar" : "")) || "datei";
    return { entries: [{ path: single, size: data.length, folder: false, offset: 0 }], data, single };
  }
  const entries: TarEntry[] = [];
  let p = 0;
  let longName: string | null = null;
  while (p + 512 <= data.length) {
    if (data[p] === 0) break;
    const size = oct(data, p + 124, 12);
    const type = String.fromCharCode(data[p + 156]!);
    const prefix = str(data, p + 345, 155);
    let path = longName ?? (prefix ? `${prefix}/${str(data, p, 100)}` : str(data, p, 100));
    longName = null;
    const body = p + 512;
    if (type === "L") {
      longName = str(data, body, size);
    } else if (type === "x" || type === "g") {
      const pax = new TextDecoder().decode(data.subarray(body, body + size)); // kodierung-ok: PAX-Kopf ist UTF-8 (POSIX)
      const m = /\d+ path=([^\n]+)\n/.exec(pax);
      if (m && type === "x") longName = m[1]!;
    } else if (type === "0" || type === "\0" || type === "5") {
      path = path.replace(/^\.\//, "");
      if (path) entries.push({ path: path.replace(/\/$/, ""), size, mtime: oct(data, p + 136, 12) * 1000, folder: type === "5" || path.endsWith("/"), offset: body });
    }
    p = body + Math.ceil(size / 512) * 512;
  }
  return { entries, data };
}
